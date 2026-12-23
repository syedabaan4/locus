use crate::db::queries::get_activity_summary_for_date;
use crate::db::Database;
use crate::models::{
    ActivityEventRecord, BreakImpactSummary, DailyAnalytics, DailyTaskAllocation, MonthlyAnalytics,
    MonthlyDayPoint, MonthlyTagShare, QualityBreakdown, RibbonBlock, RibbonSegment,
    SessionSegmentRecord, TaskCalibrationPoint, WeeklyAnalytics, WeeklyDayPoint,
};
use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Timelike};
use rusqlite::params;
use std::collections::HashMap;

pub const DEEP_SPAN_MIN_SEC: i64 = 1200; // 20 continuous minutes

#[derive(Debug, Clone)]
pub struct ComputedSessionStats {
    pub deep_sec: i64,
    pub longest_span_sec: i64,
    pub context_switches: i64,
    pub breakdown: QualityBreakdown,
}

pub fn compute_session_stats(
    planned_sec: Option<i64>,
    active_sec: i64,
    overtime_sec: i64,
    pause_count: i64,
    outcome: &str,
    subjective_feel: Option<i64>,
    segments: &[SessionSegmentRecord],
    activities: &[ActivityEventRecord],
) -> ComputedSessionStats {
    let total_work = (active_sec + overtime_sec).max(0);
    let used_app_tracking = !activities.is_empty();

    let (deep_sec, longest_span_sec, context_switches, purity_score) = if used_app_tracking {
        let mut spans: Vec<i64> = Vec::new();
        let mut current_span = 0i64;
        let mut last_end: Option<i64> = None;
        let mut prev_exe: Option<&str> = None;
        let mut switches = 0i64;
        let mut focused_or_neutral = 0i64;
        let mut total_act = 0i64;

        for act in activities {
            if act.duration_sec <= 0 {
                continue;
            }
            total_act += act.duration_sec;

            if act.duration_sec >= 2 {
                if let Some(prev) = prev_exe {
                    if prev != act.app_exe {
                        switches += 1;
                    }
                }
                prev_exe = Some(act.app_exe.as_str());
            }

            let gap_break = last_end
                .map(|le| act.started_at_utc - le > 60)
                .unwrap_or(false);
            if gap_break && current_span > 0 {
                spans.push(current_span);
                current_span = 0;
            }

            if act.classification == "distracting" {
                if current_span > 0 {
                    spans.push(current_span);
                    current_span = 0;
                }
            } else {
                focused_or_neutral += act.duration_sec;
                current_span += act.duration_sec;
            }
            last_end = Some(act.started_at_utc + act.duration_sec);
        }
        if current_span > 0 {
            spans.push(current_span);
        }

        let deep = spans.iter().filter(|&&s| s >= DEEP_SPAN_MIN_SEC).sum();
        let longest = spans.into_iter().max().unwrap_or(0);
        let purity = if total_act > 0 {
            (focused_or_neutral as f64 / total_act as f64) * 100.0
        } else {
            100.0
        };
        (deep, longest, switches, purity)
    } else {
        // Fallback when app tracking is disabled: measure unbroken active/overtime segment runs
        let mut spans: Vec<i64> = Vec::new();
        let mut current_span = 0i64;
        for seg in segments {
            if seg.segment_type == "active" || seg.segment_type == "overtime" {
                current_span += seg.duration_sec.max(0);
            } else if current_span > 0 {
                spans.push(current_span);
                current_span = 0;
            }
        }
        if current_span > 0 {
            spans.push(current_span);
        }
        if spans.is_empty() && total_work > 0 {
            spans.push(total_work);
        }
        let deep = spans.iter().filter(|&&s| s >= DEEP_SPAN_MIN_SEC).sum();
        let longest = spans.into_iter().max().unwrap_or(0);
        (deep, longest, 0, 100.0)
    };

    let completion_score = match outcome {
        "completed" | "extended" => 100.0,
        _ => {
            if let Some(p) = planned_sec {
                if p > 0 {
                    ((total_work as f64 / p as f64).clamp(0.0, 1.0)) * 85.0
                } else {
                    ((total_work as f64 / 1500.0).clamp(0.2, 1.0)) * 100.0
                }
            } else {
                ((total_work as f64 / 1500.0).clamp(0.2, 1.0)) * 100.0
            }
        }
    };

    let span_ratio = if total_work > 0 {
        (longest_span_sec as f64 / total_work as f64).clamp(0.0, 1.0) * 100.0
    } else {
        0.0
    };
    let pause_penalty = ((pause_count as f64) * 4.0).min(20.0);
    let continuity_score = (span_ratio - pause_penalty).clamp(0.0, 100.0);

    let switches_per_30m = context_switches as f64 / (total_work.max(60) as f64 / 1800.0);
    let switching_score = if switches_per_30m <= 8.0 {
        100.0
    } else {
        (100.0 - (switches_per_30m - 8.0) * 3.5).clamp(0.0, 100.0)
    };

    let score = if used_app_tracking {
        0.25 * completion_score
            + 0.35 * purity_score
            + 0.25 * continuity_score
            + 0.15 * switching_score
    } else {
        let feel_score = match subjective_feel {
            Some(3) => 100.0,
            Some(2) => 80.0,
            Some(1) => 50.0,
            _ => 80.0,
        };
        0.45 * completion_score + 0.35 * continuity_score + 0.20 * feel_score
    };

    let score_rounded = (score.clamp(0.0, 100.0) * 10.0).round() / 10.0;
    let longest_min = (longest_span_sec as f64 / 60.0).round() as i64;
    let summary_line = if used_app_tracking {
        format!(
            "{:.0}/100: Purity {:.0}%, Longest span {}m, {} switches",
            score_rounded, purity_score, longest_min, context_switches
        )
    } else {
        format!(
            "{:.0}/100: Completion {:.0}%, Longest span {}m, {} pauses",
            score_rounded, completion_score, longest_min, pause_count
        )
    };

    ComputedSessionStats {
        deep_sec,
        longest_span_sec,
        context_switches,
        breakdown: QualityBreakdown {
            score: score_rounded,
            completion_score: (completion_score * 10.0).round() / 10.0,
            purity_score: (purity_score * 10.0).round() / 10.0,
            continuity_score: (continuity_score * 10.0).round() / 10.0,
            switching_score: (switching_score * 10.0).round() / 10.0,
            used_app_tracking,
            summary_line,
        },
    }
}

fn utc_to_minute_of_day(ts: i64, date_str: &str) -> f64 {
    if let Ok(naive) = NaiveDate::parse_from_str(date_str, "%Y-%m-%d") {
        if let Some(midnight) = naive.and_hms_opt(0, 0, 0) {
            if let Some(local_mid) = Local.from_local_datetime(&midnight).single() {
                let diff = ts - local_mid.timestamp();
                return (diff as f64 / 60.0).clamp(0.0, 1440.0);
            }
        }
    }
    let dt = Local
        .timestamp_opt(ts, 0)
        .single()
        .unwrap_or_else(Local::now);
    (dt.hour() * 60 + dt.minute()) as f64 + (dt.second() as f64 / 60.0)
}

pub fn get_daily_analytics(
    db: &Database,
    date: &str,
    live_events: &[ActivityEventRecord],
    icon_lookup: &dyn Fn(&str) -> Option<String>,
) -> Result<DailyAnalytics, String> {
    let app_breakdown = get_activity_summary_for_date(db, date, live_events, icon_lookup)?;

    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "
                SELECT id, kind, outcome, active_sec, overtime_sec, paused_sec, pause_count,
                       planned_sec, quality_score, deep_sec, longest_span_sec, context_switches,
                       subjective_feel, started_at_utc, ended_at_utc, source_platform, pickup_count
                FROM sessions
                WHERE local_date = ?1
                ORDER BY started_at_utc ASC
                ",
            )
            .map_err(|e| e.to_string())?;

        #[allow(clippy::type_complexity)]
        let sessions: Vec<(
            String,
            String,
            String,
            i64,
            i64,
            i64,
            i64,
            Option<i64>,
            Option<f64>,
            i64,
            i64,
            i64,
            Option<i64>,
            i64,
            i64,
            Option<String>,
            Option<i64>,
        )> = stmt
            .query_map(params![date], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                    row.get(10)?,
                    row.get(11)?,
                    row.get(12)?,
                    row.get(13)?,
                    row.get(14)?,
                    row.get(15)?,
                    row.get(16)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut total_focus_sec = 0i64;
        let mut deep_sec = 0i64;
        let mut break_sec = 0i64;
        let mut completed_count = 0i64;
        let mut extended_count = 0i64;
        let mut abandoned_count = 0i64;
        let mut quality_sum = 0.0f64;
        let mut quality_n = 0i64;
        let mut ribbon = Vec::new();
        let mut task_totals: HashMap<Option<String>, i64> = HashMap::new();
        let mut last_breakdown: Option<QualityBreakdown> = None;

        for (
            sid,
            kind,
            outcome,
            active_sec,
            overtime_sec,
            _paused_sec,
            pause_count,
            planned_sec,
            q_score,
            s_deep,
            _longest,
            _switches,
            feel,
            started,
            ended,
            source_platform,
            pickup_count,
        ) in &sessions
        {
            if kind == "focus" {
                total_focus_sec += active_sec + overtime_sec;
                deep_sec += s_deep;
                match outcome.as_str() {
                    "completed" => completed_count += 1,
                    "extended" => {
                        completed_count += 1;
                        extended_count += 1;
                    }
                    "abandoned" => abandoned_count += 1,
                    _ => {}
                }
                if let Some(q) = q_score {
                    quality_sum += q;
                    quality_n += 1;
                }
            } else {
                break_sec += active_sec;
            }

            // Load segments for ribbon & task totals
            let mut seg_stmt = conn
                .prepare(
                    "
                    SELECT task_id, segment_type, started_at_utc, ended_at_utc, duration_sec
                    FROM session_segments
                    WHERE session_id = ?1
                    ORDER BY started_at_utc ASC
                    ",
                )
                .map_err(|e| e.to_string())?;
            let segs: Vec<SessionSegmentRecord> = seg_stmt
                .query_map(params![sid], |r| {
                    Ok(SessionSegmentRecord {
                        id: None,
                        session_id: sid.clone(),
                        task_id: r.get(0)?,
                        segment_type: r.get(1)?,
                        started_at_utc: r.get(2)?,
                        ended_at_utc: r.get(3)?,
                        duration_sec: r.get(4)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            let mut primary_task_id: Option<String> = None;
            let mut ribbon_segs = Vec::new();
            for seg in &segs {
                if kind == "focus" && (seg.segment_type == "active" || seg.segment_type == "overtime") {
                    *task_totals.entry(seg.task_id.clone()).or_insert(0) += seg.duration_sec;
                    if primary_task_id.is_none() && seg.task_id.is_some() {
                        primary_task_id = seg.task_id.clone();
                    }
                }
                ribbon_segs.push(RibbonSegment {
                    segment_type: seg.segment_type.clone(),
                    start_minute: utc_to_minute_of_day(seg.started_at_utc, date),
                    end_minute: utc_to_minute_of_day(seg.ended_at_utc, date),
                });
            }

            let primary_task_title = if let Some(ref tid) = primary_task_id {
                conn.query_row(
                    "SELECT title FROM tasks WHERE id = ?1",
                    params![tid],
                    |r| r.get::<_, String>(0),
                )
                .ok()
            } else {
                None
            };

            let mut act_stmt = conn
                .prepare(
                    "
                    SELECT app_exe, app_name, title_hint, classification, started_at_utc, duration_sec, source_platform
                    FROM activity_events
                    WHERE session_id = ?1
                    ORDER BY started_at_utc ASC
                    ",
                )
                .map_err(|e| e.to_string())?;
            let acts: Vec<ActivityEventRecord> = act_stmt
                .query_map(params![sid], |r| {
                    Ok(ActivityEventRecord {
                        id: None,
                        session_id: sid.clone(),
                        app_exe: r.get(0)?,
                        app_name: r.get(1)?,
                        title_hint: r.get(2)?,
                        classification: r.get(3)?,
                        started_at_utc: r.get(4)?,
                        duration_sec: r.get(5)?,
                        source_platform: r.get(6)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            let distraction_ticks: Vec<f64> = acts
                .iter()
                .filter(|a| a.classification == "distracting" && a.duration_sec >= 5)
                .map(|a| utc_to_minute_of_day(a.started_at_utc, date))
                .collect();

            if kind == "focus" {
                let stats = compute_session_stats(
                    *planned_sec,
                    *active_sec,
                    *overtime_sec,
                    *pause_count,
                    outcome,
                    *feel,
                    &segs,
                    &acts,
                );
                last_breakdown = Some(stats.breakdown);
            }

            ribbon.push(RibbonBlock {
                session_id: sid.clone(),
                kind: kind.clone(),
                outcome: outcome.clone(),
                start_minute: utc_to_minute_of_day(*started, date),
                end_minute: utc_to_minute_of_day(*ended, date),
                active_sec: *active_sec,
                overtime_sec: *overtime_sec,
                quality_score: *q_score,
                task_title: primary_task_title,
                segments: ribbon_segs,
                distraction_ticks,
                source_platform: source_platform.clone(),
                pickup_count: *pickup_count,
            });
        }

        // Same-weekday rolling 28-day baseline
        let (baseline_focus, baseline_quality, sample_days) = if let Ok(target_dt) =
            NaiveDate::parse_from_str(date, "%Y-%m-%d")
        {
            let target_dow = target_dt.weekday().num_days_from_monday() as i64;
            let start_window = (target_dt - Duration::days(28))
                .format("%Y-%m-%d")
                .to_string();
            let mut b_stmt = conn
                .prepare(
                    "
                    SELECT r.local_date, r.focus_sec, r.avg_quality
                    FROM daily_rollups r
                    WHERE r.local_date >= ?1 AND r.local_date < ?2 AND r.focus_sec > 0
                    ",
                )
                .map_err(|e| e.to_string())?;
            let mut f_vals = Vec::new();
            let mut q_vals = Vec::new();
            let rows = b_stmt
                .query_map(params![start_window, date], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, Option<f64>>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (d_str, f_sec, q_opt) = row.map_err(|e| e.to_string())?;
                if let Ok(d) = NaiveDate::parse_from_str(&d_str, "%Y-%m-%d") {
                    if d.weekday().num_days_from_monday() as i64 == target_dow {
                        f_vals.push(f_sec);
                        if let Some(q) = q_opt {
                            q_vals.push(q);
                        }
                    }
                }
            }
            let n = f_vals.len() as i64;
            f_vals.sort();
            let med_f = if f_vals.is_empty() {
                None
            } else {
                Some(f_vals[f_vals.len() / 2])
            };
            let avg_q = if q_vals.is_empty() {
                None
            } else {
                Some(q_vals.iter().sum::<f64>() / q_vals.len() as f64)
            };
            (med_f, avg_q, n)
        } else {
            (None, None, 0)
        };

        let total_task_sec: i64 = task_totals.values().sum();
        let mut task_allocations = Vec::new();
        for (tid_opt, dur) in task_totals {
            if dur <= 0 {
                continue;
            }
            let title = match &tid_opt {
                Some(tid) => conn
                    .query_row("SELECT title FROM tasks WHERE id = ?1", params![tid], |r| {
                        r.get::<_, String>(0)
                    })
                    .unwrap_or_else(|_| "Deleted task".to_string()),
                None => "Unassigned focus".to_string(),
            };
            let pct = if total_task_sec > 0 {
                (dur as f64 / total_task_sec as f64) * 100.0
            } else {
                0.0
            };
            task_allocations.push(DailyTaskAllocation {
                task_id: tid_opt,
                title,
                duration_sec: dur,
                percentage: pct,
            });
        }
        task_allocations.sort_by(|a, b| b.duration_sec.cmp(&a.duration_sec));

        let fragmented_sec = (total_focus_sec - deep_sec).max(0);
        let avg_quality = if quality_n > 0 {
            Some(((quality_sum / quality_n as f64) * 10.0).round() / 10.0)
        } else {
            None
        };

        // Aggregate average breakdown across day's focus sessions when > 1
        let quality_breakdown = if let Some(avg_q) = avg_quality {
            last_breakdown.map(|mut b| {
                b.score = avg_q;
                b
            })
        } else {
            last_breakdown
        };

        Ok(DailyAnalytics {
            date: date.to_string(),
            total_focus_sec,
            deep_sec,
            fragmented_sec,
            break_sec,
            completed_count,
            extended_count,
            abandoned_count,
            avg_quality,
            quality_breakdown,
            weekday_baseline_focus_sec: baseline_focus,
            weekday_baseline_quality: baseline_quality,
            weekday_sample_days: sample_days,
            ribbon,
            task_allocations,
            app_breakdown,
        })
    })
}

pub fn get_weekly_analytics(db: &Database, week_start: &str) -> Result<WeeklyAnalytics, String> {
    let start_date = NaiveDate::parse_from_str(week_start, "%Y-%m-%d")
        .map_err(|e| format!("Invalid week_start date: {e}"))?;
    let end_date = start_date + Duration::days(6);
    let end_str = end_date.format("%Y-%m-%d").to_string();

    db.with_conn(|conn| {
        let mut days = Vec::with_capacity(7);
        let mut total_focus_sec = 0i64;
        let mut total_deep_sec = 0i64;
        let mut quality_sum = 0.0f64;
        let mut quality_n = 0i64;

        for i in 0..7 {
            let d = start_date + Duration::days(i);
            let d_str = d.format("%Y-%m-%d").to_string();
            let day_label = d.format("%a").to_string();

            let row: Option<(i64, i64, i64, i64, i64, Option<f64>)> = conn
                .query_row(
                    "
                    SELECT focus_sec, deep_sec, break_sec, sessions_completed, sessions_abandoned, avg_quality
                    FROM daily_rollups
                    WHERE local_date = ?1
                    ",
                    params![&d_str],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .ok();

            let (focus_sec, deep_sec, break_sec, completed_count, abandoned_count, avg_q) =
                row.unwrap_or((0, 0, 0, 0, 0, None));
            let extended_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sessions WHERE local_date = ?1 AND kind = 'focus' AND outcome = 'extended'",
                    params![&d_str],
                    |r| r.get(0),
                )
                .unwrap_or(0);

            let frag = (focus_sec - deep_sec).max(0);
            total_focus_sec += focus_sec;
            total_deep_sec += deep_sec;
            if let Some(q) = avg_q {
                quality_sum += q;
                quality_n += 1;
            }

            days.push(WeeklyDayPoint {
                date: d_str,
                day_label,
                deep_sec,
                fragmented_sec: frag,
                break_sec,
                avg_quality: avg_q.map(|v| (v * 10.0).round() / 10.0),
                completed_count,
                extended_count,
                abandoned_count,
            });
        }

        // Task estimation calibration across tasks worked on this week (or overall with estimates)
        let mut cal_stmt = conn
            .prepare(
                "
                SELECT t.id, t.title, t.estimated_sec,
                       COALESCE((
                           SELECT SUM(seg.duration_sec)
                           FROM session_segments seg
                           WHERE seg.task_id = t.id AND seg.segment_type IN ('active', 'overtime')
                       ), 0) AS actual_sec
                FROM tasks t
                WHERE t.estimated_sec IS NOT NULL AND t.estimated_sec > 0
                ORDER BY t.created_at_utc DESC
                LIMIT 20
                ",
            )
            .map_err(|e| e.to_string())?;
        let mut calibration = Vec::new();
        let cal_rows = cal_stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut ratio_sum = 0.0f64;
        let mut ratio_n = 0i64;
        for row in cal_rows {
            let (task_id, title, estimated_sec, actual_sec) = row.map_err(|e| e.to_string())?;
            if actual_sec <= 0 {
                continue;
            }
            let ratio = actual_sec as f64 / estimated_sec as f64;
            ratio_sum += ratio;
            ratio_n += 1;
            calibration.push(TaskCalibrationPoint {
                task_id,
                title,
                estimated_sec,
                actual_sec,
                ratio: (ratio * 100.0).round() / 100.0,
            });
        }

        // Break adherence impact across historical sessions
        let break_impact = compute_break_impact_conn(conn)?;

        Ok(WeeklyAnalytics {
            week_start: week_start.to_string(),
            week_end: end_str,
            total_focus_sec,
            total_deep_sec,
            total_fragmented_sec: (total_focus_sec - total_deep_sec).max(0),
            avg_quality: if quality_n > 0 {
                Some(((quality_sum / quality_n as f64) * 10.0).round() / 10.0)
            } else {
                None
            },
            days,
            calibration,
            avg_estimation_ratio: if ratio_n > 0 {
                Some(((ratio_sum / ratio_n as f64) * 100.0).round() / 100.0)
            } else {
                None
            },
            break_impact,
        })
    })
}

pub fn compute_break_impact_conn(conn: &rusqlite::Connection) -> Result<BreakImpactSummary, String> {
    let mut stmt = conn
        .prepare(
            "
            SELECT kind, outcome, quality_score, started_at_utc, ended_at_utc
            FROM sessions
            ORDER BY started_at_utc ASC
            ",
        )
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, String, Option<f64>, i64, i64)> = stmt
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut after_break_qs = Vec::new();
    let mut skipped_break_qs = Vec::new();

    for i in 1..rows.len() {
        let (kind, _outcome, q_opt, start, _end) = &rows[i];
        if kind != "focus" {
            continue;
        }
        let Some(q) = q_opt else {
            continue;
        };
        let (prev_kind, prev_outcome, _, _prev_start, prev_end) = &rows[i - 1];
        let gap = start - prev_end;
        // Only compare chained sessions within 45 minutes of each other
        if gap < 0 || gap > 2700 {
            continue;
        }
        if prev_kind != "focus" && prev_outcome != "skipped" {
            after_break_qs.push(*q);
        } else if (prev_kind != "focus" && prev_outcome == "skipped")
            || (prev_kind == "focus" && gap < 90)
        {
            skipped_break_qs.push(*q);
        }
    }

    let after_avg = if !after_break_qs.is_empty() {
        Some(
            ((after_break_qs.iter().sum::<f64>() / after_break_qs.len() as f64) * 10.0).round()
                / 10.0,
        )
    } else {
        None
    };
    let skipped_avg = if !skipped_break_qs.is_empty() {
        Some(
            ((skipped_break_qs.iter().sum::<f64>() / skipped_break_qs.len() as f64) * 10.0)
                .round()
                / 10.0,
        )
    } else {
        None
    };
    let delta = match (after_avg, skipped_avg) {
        (Some(a), Some(s)) => Some(((a - s) * 10.0).round() / 10.0),
        _ => None,
    };

    Ok(BreakImpactSummary {
        after_break_avg_quality: after_avg,
        after_break_count: after_break_qs.len() as i64,
        skipped_break_avg_quality: skipped_avg,
        skipped_break_count: skipped_break_qs.len() as i64,
        delta_points: delta,
    })
}

pub fn get_monthly_analytics(db: &Database, year_month: &str) -> Result<MonthlyAnalytics, String> {
    let first_str = format!("{year_month}-01");
    let first_date = NaiveDate::parse_from_str(&first_str, "%Y-%m-%d")
        .map_err(|e| format!("Invalid year_month: {e}"))?;
    let next_month = if first_date.month() == 12 {
        NaiveDate::from_ymd_opt(first_date.year() + 1, 1, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(first_date.year(), first_date.month() + 1, 1).unwrap()
    };
    let num_days = (next_month - first_date).num_days();
    let lookback_start = (first_date - Duration::days(6))
        .format("%Y-%m-%d")
        .to_string();
    let month_end_str = (next_month - Duration::days(1))
        .format("%Y-%m-%d")
        .to_string();

    db.with_conn(|conn| {
        let mut rollup_map: HashMap<String, (i64, i64, Option<f64>, i64)> = HashMap::new();
        let mut r_stmt = conn
            .prepare(
                "
                SELECT local_date, focus_sec, deep_sec, avg_quality, distracted_sec
                FROM daily_rollups
                WHERE local_date >= ?1 AND local_date <= ?2
                ",
            )
            .map_err(|e| e.to_string())?;
        let r_rows = r_stmt
            .query_map(params![&lookback_start, &month_end_str], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in r_rows {
            let (d, f, deep, q, dist) = row.map_err(|e| e.to_string())?;
            rollup_map.insert(d, (f, deep, q, dist));
        }

        let mut days = Vec::with_capacity(num_days as usize);
        let mut total_focus_sec = 0i64;
        let mut total_deep_sec = 0i64;
        let mut active_days = 0i64;
        let mut q_sum = 0.0f64;
        let mut q_n = 0i64;

        for i in 0..num_days {
            let d = first_date + Duration::days(i);
            let d_str = d.format("%Y-%m-%d").to_string();
            let (f, deep, q, dist) = rollup_map.get(&d_str).copied().unwrap_or((0, 0, None, 0));

            total_focus_sec += f;
            total_deep_sec += deep;
            if f > 0 {
                active_days += 1;
            }
            if let Some(qv) = q {
                q_sum += qv;
                q_n += 1;
            }

            // 7-day rolling window ending at d
            let mut r7_focus = 0i64;
            let mut r7_q_sum = 0.0f64;
            let mut r7_q_n = 0i64;
            for back in 0..7 {
                let bd = (d - Duration::days(back)).format("%Y-%m-%d").to_string();
                if let Some((bf, _, bq, _)) = rollup_map.get(&bd) {
                    r7_focus += *bf;
                    if let Some(qv) = bq {
                        r7_q_sum += *qv;
                        r7_q_n += 1;
                    }
                }
            }

            let distracted_share_pct = if f > 0 {
                ((dist as f64 / f as f64) * 100.0).clamp(0.0, 100.0)
            } else {
                0.0
            };

            days.push(MonthlyDayPoint {
                date: d_str,
                focus_sec: f,
                deep_sec: deep,
                avg_quality: q.map(|v| (v * 10.0).round() / 10.0),
                rolling_7d_focus_sec: (r7_focus as f64 / 7.0).round(),
                rolling_7d_quality: if r7_q_n > 0 {
                    Some(((r7_q_sum / r7_q_n as f64) * 10.0).round() / 10.0)
                } else {
                    None
                },
                distracted_share_pct: (distracted_share_pct * 10.0).round() / 10.0,
            });
        }

        // Tag / task share for the month
        let mut tag_stmt = conn
            .prepare(
                "
                SELECT COALESCE(NULLIF(t.tag, ''), t.title, 'Unassigned') AS label,
                       SUM(seg.duration_sec) AS dur
                FROM session_segments seg
                JOIN sessions s ON s.id = seg.session_id
                LEFT JOIN tasks t ON t.id = seg.task_id
                WHERE s.local_date >= ?1 AND s.local_date <= ?2
                  AND s.kind = 'focus'
                  AND seg.segment_type IN ('active', 'overtime')
                GROUP BY label
                ORDER BY dur DESC
                LIMIT 8
                ",
            )
            .map_err(|e| e.to_string())?;
        let tag_rows: Vec<(String, i64)> = tag_stmt
            .query_map(params![&first_str, &month_end_str], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let tag_total: i64 = tag_rows.iter().map(|(_, d)| *d).sum();
        let tag_shares = tag_rows
            .into_iter()
            .map(|(label, duration_sec)| MonthlyTagShare {
                label,
                duration_sec,
                percentage: if tag_total > 0 {
                    (duration_sec as f64 / tag_total as f64) * 100.0
                } else {
                    0.0
                },
            })
            .collect();

        Ok(MonthlyAnalytics {
            year_month: year_month.to_string(),
            total_focus_sec,
            total_deep_sec,
            active_days,
            avg_quality: if q_n > 0 {
                Some(((q_sum / q_n as f64) * 10.0).round() / 10.0)
            } else {
                None
            },
            days,
            tag_shares,
        })
    })
}
