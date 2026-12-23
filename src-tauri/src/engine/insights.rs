use crate::db::Database;
use crate::engine::analytics::compute_break_impact_conn;
use crate::models::{
    CircadianCell, DayFingerprint, DistractionTrigger, InsightCard, PatternAnalytics,
    SurvivalPoint,
};
use std::collections::HashMap;

const MIN_SESSIONS_PATTERN: i64 = 10;
/// Answers to "How did that session feel?" before any card uses them, and in each group compared.
const MIN_FEEL_ANSWERS: usize = 10;
const MIN_FEEL_GROUP: usize = 3;
const FEEL_SCATTERED: i64 = 1;
const FEEL_LOCKED_IN: i64 = 3;

pub fn get_pattern_analytics(db: &Database) -> Result<PatternAnalytics, String> {
    db.with_conn(|conn| {
        // 1. Load all focus sessions
        let mut s_stmt = conn
            .prepare(
                "
                SELECT id, active_sec, overtime_sec, outcome, quality_score, deep_sec,
                       local_date, local_hour, local_dow
                FROM sessions
                WHERE kind = 'focus'
                ORDER BY started_at_utc ASC
                ",
            )
            .map_err(|e| e.to_string())?;

        #[allow(clippy::type_complexity)]
        let sessions: Vec<(
            String,
            i64,
            i64,
            String,
            Option<f64>,
            i64,
            String,
            i64,
            i64,
        )> = s_stmt
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let total_focus_sessions = sessions.len() as i64;

        let mut durations: Vec<i64> = sessions
            .iter()
            .map(|s| s.1 + s.2)
            .filter(|&d| d > 0)
            .collect();
        durations.sort();

        let median_session_sec = if durations.is_empty() {
            0
        } else {
            durations[durations.len() / 2]
        };
        let avg_session_sec = if durations.is_empty() {
            0
        } else {
            durations.iter().sum::<i64>() / durations.len() as i64
        };
        let p75_session_sec = if durations.is_empty() {
            0
        } else {
            durations[((durations.len() - 1) * 3) / 4]
        };

        // 2. Circadian Matrix (7 days x 24 hours)
        let mut grid: HashMap<(i64, i64), (i64, i64, f64, i64, i64)> = HashMap::new();
        let mut hour_agg: HashMap<i64, (i64, f64, i64)> = HashMap::new();

        for (_, act, ot, outcome, q_opt, _, _, hour, dow) in &sessions {
            let entry = grid.entry((*dow, *hour)).or_insert((0, 0, 0.0, 0, 0));
            entry.0 += 1;
            entry.1 += act + ot;
            if let Some(q) = q_opt {
                entry.2 += q;
                entry.3 += 1;
            }
            if outcome == "completed" || outcome == "extended" {
                entry.4 += 1;
            }

            let h_entry = hour_agg.entry(*hour).or_insert((0, 0.0, 0));
            h_entry.0 += 1;
            if let Some(q) = q_opt {
                h_entry.1 += q;
                h_entry.2 += 1;
            }
        }

        let mut circadian_matrix = Vec::with_capacity(7 * 24);
        for dow in 0..7 {
            for hour in 0..24 {
                let (cnt, tot_sec, q_sum, q_n, comp_n) =
                    grid.get(&(dow, hour)).copied().unwrap_or((0, 0, 0.0, 0, 0));
                circadian_matrix.push(CircadianCell {
                    dow,
                    hour,
                    session_count: cnt,
                    total_focus_sec: tot_sec,
                    avg_quality: if q_n > 0 {
                        Some(((q_sum / q_n as f64) * 10.0).round() / 10.0)
                    } else {
                        None
                    },
                    completion_rate: if cnt > 0 {
                        ((comp_n as f64 / cnt as f64) * 100.0).round()
                    } else {
                        0.0
                    },
                });
            }
        }

        // Peak & slump 2-hour sliding windows across hours with >= 2 sessions
        let (peak_window_label, peak_q, slump_window_label, slump_q) =
            find_peak_and_slump_windows(&hour_agg);

        // 3. Kaplan-Meier Survival Curve (minutes 1..=90)
        let survival_data: Vec<(i64, bool)> = sessions
            .iter()
            .map(|s| {
                let mins = ((s.1 + s.2) / 60).clamp(1, 90);
                let abandoned = s.3 == "abandoned";
                (mins, abandoned)
            })
            .collect();
        let survival_curve = compute_kaplan_meier(&survival_data);
        let natural_cliff_min = survival_curve
            .iter()
            .find(|p| p.at_risk_count >= 3 && p.survival_prob <= 0.72)
            .map(|p| p.minute);

        let (recommended_focus_min, recommended_break_min) = if total_focus_sessions >= 5 {
            let base = natural_cliff_min
                .unwrap_or_else(|| (p75_session_sec / 60).clamp(25, 60));
            let rounded_focus = (((base as f64) / 5.0).round() as i64 * 5).clamp(20, 90);
            let rec_break = if rounded_focus >= 75 {
                15
            } else if rounded_focus >= 45 {
                10
            } else {
                5
            };
            (Some(rounded_focus), Some(rec_break))
        } else {
            (None, None)
        };

        // 4. Productive Days Fingerprint + Start-Time Leverage
        let day_names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
        let mut r_stmt = conn
            .prepare(
                "
                SELECT local_date, deep_sec, avg_quality, first_session_minute_of_day, sessions_completed
                FROM daily_rollups
                WHERE focus_sec > 0
                ",
            )
            .map_err(|e| e.to_string())?;
        let rollup_rows: Vec<(String, i64, Option<f64>, Option<i64>, i64)> = r_stmt
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut dow_stats: HashMap<i64, (i64, i64, f64, i64, i64)> = HashMap::new();
        let mut early_deep = Vec::new();
        let mut late_deep = Vec::new();

        for (d_str, deep, q_opt, first_min, sess_n) in &rollup_rows {
            if let Ok(d) = chrono::NaiveDate::parse_from_str(d_str, "%Y-%m-%d") {
                use chrono::Datelike;
                let dow = d.weekday().num_days_from_monday() as i64;
                let e = dow_stats.entry(dow).or_insert((0, 0, 0.0, 0, 0));
                e.0 += 1;
                e.1 += deep;
                if let Some(q) = q_opt {
                    e.2 += q;
                    e.3 += 1;
                }
                e.4 += sess_n;
            }
            if let Some(fm) = first_min {
                if *fm <= 570 {
                    // <= 09:30
                    early_deep.push(*deep);
                } else if *fm >= 660 {
                    // >= 11:00
                    late_deep.push(*deep);
                }
            }
        }

        let day_fingerprints: Vec<DayFingerprint> = (0..7)
            .map(|dow| {
                let (days_n, deep_sum, q_sum, q_n, sess_n) =
                    dow_stats.get(&dow).copied().unwrap_or((0, 0, 0.0, 0, 0));
                DayFingerprint {
                    dow,
                    day_name: day_names[dow as usize].to_string(),
                    avg_deep_sec: if days_n > 0 { deep_sum / days_n } else { 0 },
                    avg_quality: if q_n > 0 {
                        Some(((q_sum / q_n as f64) * 10.0).round() / 10.0)
                    } else {
                        None
                    },
                    session_count: sess_n,
                }
            })
            .collect();

        let early_start_avg_deep_sec = if early_deep.len() >= 2 {
            Some(early_deep.iter().sum::<i64>() / early_deep.len() as i64)
        } else {
            None
        };
        let late_start_avg_deep_sec = if late_deep.len() >= 2 {
            Some(late_deep.iter().sum::<i64>() / late_deep.len() as i64)
        } else {
            None
        };

        // 5. Distraction Trigger Map: distracting apps preceding pauses or abandonments
        let mut trig_stmt = conn
            .prepare(
                "
                SELECT a.app_exe, a.app_name, s.local_hour, COUNT(*) AS cnt
                FROM activity_events a
                JOIN sessions s ON s.id = a.session_id
                WHERE a.classification = 'distracting'
                  AND a.duration_sec >= 5
                  AND (s.outcome = 'abandoned' OR s.pause_count > 0)
                GROUP BY a.app_exe, a.app_name, s.local_hour
                ORDER BY cnt DESC
                ",
            )
            .map_err(|e| e.to_string())?;
        let trig_rows: Vec<(String, String, i64, i64)> = trig_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut trig_map: HashMap<(String, String), (i64, Option<(i64, i64)>)> = HashMap::new();
        for (exe, name, hr, cnt) in trig_rows {
            let entry = trig_map.entry((exe, name)).or_insert((0, None));
            entry.0 += cnt;
            match entry.1 {
                Some((_, best_cnt)) if best_cnt >= cnt => {}
                _ => entry.1 = Some((hr, cnt)),
            }
        }
        let mut distraction_triggers: Vec<DistractionTrigger> = trig_map
            .into_iter()
            .map(|((app_exe, app_name), (trigger_count, peak))| DistractionTrigger {
                app_name,
                app_exe,
                trigger_count,
                peak_hour: peak.map(|(h, _)| h),
            })
            .collect();
        distraction_triggers.sort_by(|a, b| b.trigger_count.cmp(&a.trigger_count));
        distraction_triggers.truncate(8);

        let break_impact = compute_break_impact_conn(conn)?;

        // 6. Confidence-Gated Insight Digest Cards
        let mut insights = Vec::new();
        if total_focus_sessions < MIN_SESSIONS_PATTERN {
            let remaining = MIN_SESSIONS_PATTERN - total_focus_sessions;
            insights.push(InsightCard {
                id: "calibrating".to_string(),
                category: "peak".to_string(),
                title: format!(
                    "Calibrating your focus profile ({total_focus_sessions}/{MIN_SESSIONS_PATTERN} sessions)"
                ),
                body: format!(
                    "Complete {remaining} more focus sessions so Locus can statistically verify your peak circadian hours, natural focus cliff, and break recovery effect."
                ),
                metric_badge: format!("{total_focus_sessions}/{MIN_SESSIONS_PATTERN}"),
                sample_size: total_focus_sessions,
                confidence: "calibrating".to_string(),
            });
        } else {
            if let (Some(peak_lbl), Some(pq)) = (&peak_window_label, peak_q) {
                let slump_note = match (&slump_window_label, slump_q) {
                    (Some(sl), Some(sq)) if pq - sq >= 5.0 => {
                        format!(" vs {sl} ({sq:.0}/100)")
                    }
                    _ => String::new(),
                };
                insights.push(InsightCard {
                    id: "peak_window".to_string(),
                    category: "peak".to_string(),
                    title: format!("Peak focus window: {peak_lbl}"),
                    body: format!(
                        "Your Focus Quality averages {pq:.0}/100 during {peak_lbl}{slump_note}. Protect this window for your hardest analytical work."
                    ),
                    metric_badge: format!("{pq:.0}/100"),
                    sample_size: total_focus_sessions,
                    confidence: if total_focus_sessions >= 25 { "high" } else { "medium" }.to_string(),
                });
            }

            if let (Some(rf), Some(rb)) = (recommended_focus_min, recommended_break_min) {
                let cliff_desc = natural_cliff_min
                    .map(|c| format!("Your unbroken attention tends to dip around minute {c}. "))
                    .unwrap_or_default();
                insights.push(InsightCard {
                    id: "optimal_cycle".to_string(),
                    category: "cycle".to_string(),
                    title: format!("Recommended rhythm: {rf}m focus / {rb}m break"),
                    body: format!(
                        "{cliff_desc}With a median session of {}m and P75 of {}m, a {rf}/{rb} cadence fits your natural endurance.",
                        median_session_sec / 60,
                        p75_session_sec / 60
                    ),
                    metric_badge: format!("{rf}m / {rb}m"),
                    sample_size: total_focus_sessions,
                    confidence: if total_focus_sessions >= 20 { "high" } else { "medium" }.to_string(),
                });
            }

            if let (Some(e_deep), Some(l_deep)) = (early_start_avg_deep_sec, late_start_avg_deep_sec)
            {
                if e_deep > l_deep + 600 {
                    insights.push(InsightCard {
                        id: "start_time".to_string(),
                        category: "start_time".to_string(),
                        title: "Starting before 09:30 multiplies deep work".to_string(),
                        body: format!(
                            "Days when your first session begins by 09:30 average {}m of deep focus, compared to {}m when starting at 11:00 or later.",
                            e_deep / 60,
                            l_deep / 60
                        ),
                        metric_badge: format!("+{}m deep", (e_deep - l_deep) / 60),
                        sample_size: (early_deep.len() + late_deep.len()) as i64,
                        confidence: "medium".to_string(),
                    });
                }
            }

            if let Some(delta) = break_impact.delta_points {
                if break_impact.after_break_count >= 3 && break_impact.skipped_break_count >= 3 {
                    let sign = if delta >= 0.0 { "+" } else { "" };
                    insights.push(InsightCard {
                        id: "break_impact".to_string(),
                        category: "breaks".to_string(),
                        title: if delta >= 3.0 {
                            "Taking breaks measurably boosts your next session".to_string()
                        } else {
                            "Break impact on back-to-back sessions".to_string()
                        },
                        body: format!(
                            "Sessions following a completed break average {:.0}/100 vs {:.0}/100 when skipping breaks ({sign}{delta:.1} pts).",
                            break_impact.after_break_avg_quality.unwrap_or(0.0),
                            break_impact.skipped_break_avg_quality.unwrap_or(0.0)
                        ),
                        metric_badge: format!("{sign}{delta:.1} pts"),
                        sample_size: break_impact.after_break_count + break_impact.skipped_break_count,
                        confidence: "medium".to_string(),
                    });
                }
            }

            if let Some(top_trig) = distraction_triggers.first() {
                let hour_str = top_trig
                    .peak_hour
                    .map(|h| format!(" (most often around {:02}:00)", h))
                    .unwrap_or_default();
                insights.push(InsightCard {
                    id: "top_distraction".to_string(),
                    category: "distraction".to_string(),
                    title: format!("Top focus breaker: {}", top_trig.app_name),
                    body: format!(
                        "{} appeared in {} interrupted or abandoned sessions{hour_str}.",
                        top_trig.app_name, top_trig.trigger_count
                    ),
                    metric_badge: format!("{}×", top_trig.trigger_count),
                    sample_size: top_trig.trigger_count,
                    confidence: "medium".to_string(),
                });
            }

            insights.extend(feel_insights(conn)?);
        }

        Ok(PatternAnalytics {
            total_focus_sessions,
            min_sessions_required: MIN_SESSIONS_PATTERN,
            median_session_sec,
            avg_session_sec,
            p75_session_sec,
            peak_window_label,
            slump_window_label,
            recommended_focus_min,
            recommended_break_min,
            natural_cliff_min,
            early_start_avg_deep_sec,
            late_start_avg_deep_sec,
            circadian_matrix,
            survival_curve,
            day_fingerprints,
            distraction_triggers,
            insights,
        })
    })
}

struct FeltSession {
    feel: i64,
    hour: i64,
    work_sec: i64,
    switches: i64,
    tracked: bool,
}

/// Cards from how sessions felt: the time of day, and app switching. Neither shows without a clear
/// difference. `feelInsights` in the phone's `insights.ts` works the same way.
fn feel_insights(conn: &rusqlite::Connection) -> Result<Vec<InsightCard>, String> {
    let mut stmt = conn
        .prepare(
            "
            SELECT subjective_feel, local_hour, active_sec + overtime_sec, context_switches,
                   EXISTS (SELECT 1 FROM activity_events a WHERE a.session_id = s.id)
            FROM sessions s
            WHERE kind = 'focus' AND subjective_feel IS NOT NULL
            ",
        )
        .map_err(|e| e.to_string())?;
    let felt: Vec<FeltSession> = stmt
        .query_map([], |r| {
            Ok(FeltSession {
                feel: r.get(0)?,
                hour: r.get(1)?,
                work_sec: r.get(2)?,
                switches: r.get(3)?,
                tracked: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut cards = Vec::new();
    if felt.len() < MIN_FEEL_ANSWERS {
        return Ok(cards);
    }

    let (morning, later): (Vec<&FeltSession>, Vec<&FeltSession>) =
        felt.iter().partition(|s| s.hour < 12);
    if morning.len() >= MIN_FEEL_GROUP && later.len() >= MIN_FEEL_GROUP {
        let share = |list: &[&FeltSession]| {
            list.iter().filter(|s| s.feel == FEEL_LOCKED_IN).count() as f64 / list.len() as f64 * 100.0
        };
        let (am, pm) = (share(&morning), share(&later));
        if (am - pm).abs() >= 15.0 {
            let (title, body) = if am > pm {
                (
                    "Mornings feel better",
                    format!("You felt locked in for {am:.0}% of sessions before noon, and {pm:.0}% after."),
                )
            } else {
                (
                    "Later sessions feel better",
                    format!("You felt locked in for {pm:.0}% of sessions after noon, and {am:.0}% before."),
                )
            };
            cards.push(InsightCard {
                id: "feel_time".to_string(),
                category: "feel".to_string(),
                title: title.to_string(),
                body,
                metric_badge: format!("{:.0}%", am.max(pm)),
                sample_size: felt.len() as i64,
                confidence: if felt.len() >= 25 { "high" } else { "medium" }.to_string(),
            });
        }
    }

    // Per half hour of focus, so long sessions don't look more scattered
    let switching = |feel: i64| {
        let list: Vec<&FeltSession> = felt
            .iter()
            .filter(|s| s.feel == feel && s.tracked && s.work_sec > 0)
            .collect();
        let work: i64 = list.iter().map(|s| s.work_sec).sum();
        let switches: i64 = list.iter().map(|s| s.switches).sum();
        (list.len() >= MIN_FEEL_GROUP).then(|| (switches as f64 * 1800.0 / work as f64, list.len()))
    };
    if let (Some((scattered, n1)), Some((locked, n2))) =
        (switching(FEEL_SCATTERED), switching(FEEL_LOCKED_IN))
    {
        if scattered >= locked * 1.5 && scattered - locked >= 2.0 {
            cards.push(InsightCard {
                id: "feel_switching".to_string(),
                category: "feel".to_string(),
                title: "What scattered looks like".to_string(),
                body: format!(
                    "Sessions that felt scattered had {scattered:.0} app switches every 30 minutes. Locked in ones had {locked:.0}."
                ),
                metric_badge: format!("{scattered:.0} switches"),
                sample_size: (n1 + n2) as i64,
                confidence: "medium".to_string(),
            });
        }
    }
    Ok(cards)
}

pub fn find_peak_and_slump_windows(
    hour_agg: &HashMap<i64, (i64, f64, i64)>,
) -> (Option<String>, Option<f64>, Option<String>, Option<f64>) {
    let mut best: Option<(i64, f64)> = None;
    let mut worst: Option<(i64, f64)> = None;

    for h in 0..23 {
        let (c1, q1, n1) = hour_agg.get(&h).copied().unwrap_or((0, 0.0, 0));
        let (c2, q2, n2) = hour_agg.get(&(h + 1)).copied().unwrap_or((0, 0.0, 0));
        let total_c = c1 + c2;
        let total_n = n1 + n2;
        if total_c < 2 || total_n == 0 {
            continue;
        }
        let avg_q = (q1 + q2) / total_n as f64;
        match best {
            Some((_, bq)) if bq >= avg_q => {}
            _ => best = Some((h, avg_q)),
        }
        match worst {
            Some((_, wq)) if wq <= avg_q => {}
            _ => worst = Some((h, avg_q)),
        }
    }

    (
        best.map(|(h, _)| format!("{:02}:00–{:02}:00", h, h + 2)),
        best.map(|(_, q)| (q * 10.0).round() / 10.0),
        worst.map(|(h, _)| format!("{:02}:00–{:02}:00", h, h + 2)),
        worst.map(|(_, q)| (q * 10.0).round() / 10.0),
    )
}

/// Computes Kaplan-Meier survival probabilities over minutes 1..=90.
/// Each sample is `(duration_minutes, did_abandon)`.
pub fn compute_kaplan_meier(samples: &[(i64, bool)]) -> Vec<SurvivalPoint> {
    if samples.is_empty() {
        return Vec::new();
    }
    let max_min = samples.iter().map(|s| s.0).max().unwrap_or(25).clamp(15, 90);
    let mut curve = Vec::with_capacity(max_min as usize);
    let mut surv = 1.0f64;

    for t in 1..=max_min {
        let at_risk = samples.iter().filter(|(d, _)| *d >= t).count() as i64;
        let events = samples
            .iter()
            .filter(|(d, abandoned)| *abandoned && *d == t)
            .count() as i64;
        if at_risk > 0 && events > 0 {
            surv *= 1.0 - (events as f64 / at_risk as f64);
        }
        curve.push(SurvivalPoint {
            minute: t,
            survival_prob: (surv * 1000.0).round() / 1000.0,
            at_risk_count: at_risk,
        });
    }
    curve
}
