use crate::db::Database;
use crate::models::{
    ActivityEventRecord, AppRule, AppSettings, FiredReminderEvent, Preset, SessionRecord,
    SessionSegmentRecord, TaskItem, TodayActivitySummary, TodayAppBreakdown,
};
use chrono::{Datelike, Local, TimeZone};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use uuid::Uuid;

pub fn get_presets(db: &Database) -> Result<Vec<Preset>, String> {
    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "
                SELECT id, name, mode, focus_sec, short_break_sec, long_break_sec,
                       rounds_before_long, allow_overtime, is_default, sort_order
                FROM presets
                ORDER BY sort_order ASC, name ASC
                ",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Preset {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    mode: row.get(2)?,
                    focus_sec: row.get(3)?,
                    short_break_sec: row.get(4)?,
                    long_break_sec: row.get(5)?,
                    rounds_before_long: row.get(6)?,
                    allow_overtime: row.get::<_, i64>(7)? != 0,
                    is_default: row.get::<_, i64>(8)? != 0,
                    sort_order: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    })
}

pub fn get_preset_by_id(db: &Database, id: &str) -> Result<Option<Preset>, String> {
    db.with_conn(|conn| {
        conn.query_row(
            "
            SELECT id, name, mode, focus_sec, short_break_sec, long_break_sec,
                   rounds_before_long, allow_overtime, is_default, sort_order
            FROM presets
            WHERE id = ?1
            ",
            params![id],
            |row| {
                Ok(Preset {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    mode: row.get(2)?,
                    focus_sec: row.get(3)?,
                    short_break_sec: row.get(4)?,
                    long_break_sec: row.get(5)?,
                    rounds_before_long: row.get(6)?,
                    allow_overtime: row.get::<_, i64>(7)? != 0,
                    is_default: row.get::<_, i64>(8)? != 0,
                    sort_order: row.get(9)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    })
}

pub fn get_default_preset(db: &Database) -> Result<Preset, String> {
    let presets = get_presets(db)?;
    presets
        .iter()
        .find(|p| p.is_default)
        .cloned()
        .or_else(|| presets.into_iter().next())
        .ok_or_else(|| "No presets found in database".to_string())
}

pub fn upsert_preset(db: &Database, mut preset: Preset) -> Result<Preset, String> {
    preset.rounds_before_long = preset.rounds_before_long.clamp(2, 12);
    db.with_conn(|conn| {
        let id = if preset.id.trim().is_empty() {
            format!("preset_{}", Uuid::new_v4().simple())
        } else {
            preset.id.clone()
        };
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        if preset.is_default {
            tx.execute("UPDATE presets SET is_default = 0", [])
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "
            INSERT INTO presets (
                id, name, mode, focus_sec, short_break_sec, long_break_sec,
                rounds_before_long, allow_overtime, is_default, sort_order
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                mode = excluded.mode,
                focus_sec = excluded.focus_sec,
                short_break_sec = excluded.short_break_sec,
                long_break_sec = excluded.long_break_sec,
                rounds_before_long = excluded.rounds_before_long,
                allow_overtime = excluded.allow_overtime,
                is_default = excluded.is_default,
                sort_order = excluded.sort_order
            ",
            params![
                id,
                preset.name,
                preset.mode,
                preset.focus_sec,
                preset.short_break_sec,
                preset.long_break_sec,
                preset.rounds_before_long,
                if preset.allow_overtime { 1 } else { 0 },
                if preset.is_default { 1 } else { 0 },
                preset.sort_order,
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Preset { id, ..preset })
    })
}

pub const BUILTIN_PRESET_IDS: &[&str] = &[
    "preset_free",
    "preset_25_5",
    "preset_50_10",
    "preset_90_20",
];

pub fn delete_preset(db: &Database, id: &str) -> Result<(), String> {
    if BUILTIN_PRESET_IDS.contains(&id) {
        return Err("Built-in cadences cannot be deleted".to_string());
    }
    db.with_conn(|conn| {
        let is_default: Option<i64> = conn
            .query_row(
                "SELECT is_default FROM presets WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if is_default == Some(1) {
            return Err("Default cadence cannot be deleted".to_string());
        }
        conn.execute("DELETE FROM presets WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

fn parse_offsets_json(raw: &str) -> Vec<i64> {
    let mut parsed: Vec<i64> = serde_json::from_str(raw).unwrap_or_default();
    parsed.retain(|&v| (0..=2_592_000).contains(&v));
    parsed.sort_unstable_by(|a, b| b.cmp(a));
    parsed.dedup();
    parsed
}

pub fn normalize_theme(theme: &str) -> String {
    match theme {
        "light" => "light".to_string(),
        "system" => "system".to_string(),
        _ => "dark".to_string(),
    }
}

pub fn normalize_reminder_mode(mode: &str) -> String {
    match mode {
        "spaced" => "spaced".to_string(),
        "custom" => "custom".to_string(),
        _ => "none".to_string(),
    }
}

/// Computes deduplicated, descending lead-time offsets (seconds before deadline; `0` = at deadline).
pub fn compute_reminder_offsets(
    mode: &str,
    count: i64,
    spacing_sec: i64,
    remind_at_due: bool,
    custom_offsets_sec: &[i64],
) -> Vec<i64> {
    let mut out = Vec::new();
    match mode {
        "spaced" => {
            let n = count.clamp(0, 10);
            let step = spacing_sec.clamp(60, 604_800);
            for i in 1..=n {
                out.push(i * step);
            }
            if remind_at_due {
                out.push(0);
            }
        }
        "custom" => {
            for &off in custom_offsets_sec {
                if (60..=2_592_000).contains(&off) {
                    out.push(off);
                }
            }
            out.sort_unstable_by(|a, b| b.cmp(a));
            out.dedup();
            out.truncate(10);
            if remind_at_due {
                out.push(0);
            }
        }
        _ => {}
    }
    out.sort_unstable_by(|a, b| b.cmp(a));
    out.dedup();
    out
}

fn sync_task_reminders_conn(
    conn: &Connection,
    task_id: &str,
    status: &str,
    due_at_utc: Option<i64>,
    mode: &str,
    count: i64,
    spacing_sec: i64,
    remind_at_due: bool,
    custom_offsets_sec: &[i64],
    now_utc: i64,
) -> Result<(), String> {
    conn.execute(
        "DELETE FROM task_reminders WHERE task_id = ?1",
        params![task_id],
    )
    .map_err(|e| e.to_string())?;

    if status == "done" || status == "archived" {
        return Ok(());
    }
    let Some(due) = due_at_utc else {
        return Ok(());
    };
    let offsets = compute_reminder_offsets(
        mode,
        count,
        spacing_sec,
        remind_at_due,
        custom_offsets_sec,
    );
    for off in offsets {
        let fire_at = due - off;
        // Skip lead reminders that are already in the past when configuring/restoring
        if fire_at <= now_utc - 30 {
            continue;
        }
        conn.execute(
            "INSERT INTO task_reminders (task_id, fire_at_utc, offset_sec, fired_at_utc) VALUES (?1, ?2, ?3, NULL)",
            params![task_id, fire_at, off],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn map_task_row(row: &rusqlite::Row) -> rusqlite::Result<TaskItem> {
    let offsets_raw: String = row.get(15)?;
    Ok(TaskItem {
        id: row.get(0)?,
        title: row.get(1)?,
        notes: row.get(2)?,
        tag: row.get(3)?,
        estimated_sec: row.get(4)?,
        tracked_sec: row.get(5)?,
        status: row.get(6)?,
        sort_order: row.get(7)?,
        created_at_utc: row.get(8)?,
        completed_at_utc: row.get(9)?,
        due_at_utc: row.get(10)?,
        reminder_mode: row.get(11)?,
        reminder_count: row.get(12)?,
        reminder_spacing_sec: row.get(13)?,
        remind_at_due: row.get::<_, i64>(14)? != 0,
        reminder_offsets_sec: parse_offsets_json(&offsets_raw),
    })
}

pub fn list_tasks(db: &Database, status: Option<&str>) -> Result<Vec<TaskItem>, String> {
    db.with_conn(|conn| {
        let sql = if status.is_some() {
            "
            SELECT t.id, t.title, t.notes, t.tag, t.estimated_sec,
                   COALESCE((
                       SELECT SUM(s.duration_sec)
                       FROM session_segments s
                       WHERE s.task_id = t.id AND s.segment_type IN ('active', 'overtime')
                   ), 0) AS tracked_sec,
                   t.status, t.sort_order, t.created_at_utc, t.completed_at_utc,
                   t.due_at_utc, t.reminder_mode, t.reminder_count, t.reminder_spacing_sec,
                   t.remind_at_due, t.reminder_offsets_json
            FROM tasks t
            WHERE t.status = ?1
            ORDER BY t.sort_order ASC, t.created_at_utc DESC
            "
        } else {
            "
            SELECT t.id, t.title, t.notes, t.tag, t.estimated_sec,
                   COALESCE((
                       SELECT SUM(s.duration_sec)
                       FROM session_segments s
                       WHERE s.task_id = t.id AND s.segment_type IN ('active', 'overtime')
                   ), 0) AS tracked_sec,
                   t.status, t.sort_order, t.created_at_utc, t.completed_at_utc,
                   t.due_at_utc, t.reminder_mode, t.reminder_count, t.reminder_spacing_sec,
                   t.remind_at_due, t.reminder_offsets_json
            FROM tasks t
            WHERE t.status != 'archived'
            ORDER BY CASE t.status WHEN 'today' THEN 0 WHEN 'backlog' THEN 1 WHEN 'done' THEN 2 ELSE 3 END,
                     t.sort_order ASC, t.created_at_utc DESC
            "
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        if let Some(st) = status {
            let rows = stmt
                .query_map(params![st], map_task_row)
                .map_err(|e| e.to_string())?;
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
        } else {
            let rows = stmt
                .query_map([], map_task_row)
                .map_err(|e| e.to_string())?;
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
    })
}

pub fn get_task_by_id(db: &Database, id: &str) -> Result<Option<TaskItem>, String> {
    db.with_conn(|conn| {
        conn.query_row(
            "
            SELECT t.id, t.title, t.notes, t.tag, t.estimated_sec,
                   COALESCE((
                       SELECT SUM(s.duration_sec)
                       FROM session_segments s
                       WHERE s.task_id = t.id AND s.segment_type IN ('active', 'overtime')
                   ), 0) AS tracked_sec,
                   t.status, t.sort_order, t.created_at_utc, t.completed_at_utc,
                   t.due_at_utc, t.reminder_mode, t.reminder_count, t.reminder_spacing_sec,
                   t.remind_at_due, t.reminder_offsets_json
            FROM tasks t
            WHERE t.id = ?1
            ",
            params![id],
            map_task_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    })
}

pub fn create_task(
    db: &Database,
    raw_title: &str,
    tag: Option<String>,
    estimated_sec_override: Option<i64>,
    status: Option<String>,
) -> Result<TaskItem, String> {
    let clean_title = raw_title.trim().to_string();
    let est = estimated_sec_override;
    let st = status.unwrap_or_else(|| "today".to_string());
    let now = chrono::Utc::now().timestamp();
    let id = format!("task_{}", Uuid::new_v4().simple());

    db.with_conn(|conn| {
        let max_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM tasks WHERE status = ?1",
                params![&st],
                |row| row.get(0),
            )
            .unwrap_or(-1);
        let next_order = max_order + 1;
        conn.execute(
            "
            INSERT INTO tasks (
                id, title, notes, tag, estimated_sec, status, sort_order, created_at_utc, completed_at_utc,
                due_at_utc, reminder_mode, reminder_count, reminder_spacing_sec, remind_at_due, reminder_offsets_json
            )
            VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, NULL, NULL, 'none', 0, 1800, 1, '[]')
            ",
            params![&id, &clean_title, &tag, est, &st, next_order, now],
        )
        .map_err(|e| e.to_string())?;

        Ok(TaskItem {
            id,
            title: clean_title,
            notes: None,
            tag,
            estimated_sec: est,
            tracked_sec: 0,
            status: st,
            sort_order: next_order,
            created_at_utc: now,
            completed_at_utc: None,
            due_at_utc: None,
            reminder_mode: "none".to_string(),
            reminder_count: 0,
            reminder_spacing_sec: 1800,
            remind_at_due: true,
            reminder_offsets_sec: Vec::new(),
        })
    })
}

pub fn set_task_deadline(
    db: &Database,
    id: &str,
    due_at_utc: Option<i64>,
    reminder_mode: &str,
    reminder_count: i64,
    reminder_spacing_sec: i64,
    remind_at_due: bool,
    custom_offsets_sec: &[i64],
    now_utc: i64,
) -> Result<TaskItem, String> {
    let existing = get_task_by_id(db, id)?.ok_or_else(|| format!("Task not found: {id}"))?;
    let mode = if due_at_utc.is_some() {
        normalize_reminder_mode(reminder_mode)
    } else {
        "none".to_string()
    };
    let count = reminder_count.clamp(0, 10);
    let spacing = reminder_spacing_sec.clamp(60, 604_800);
    let mut clean_custom: Vec<i64> = custom_offsets_sec
        .iter()
        .copied()
        .filter(|&v| (60..=2_592_000).contains(&v))
        .collect();
    clean_custom.sort_unstable_by(|a, b| b.cmp(a));
    clean_custom.dedup();
    clean_custom.truncate(10);

    let stored_offsets = if mode == "custom" {
        clean_custom.clone()
    } else {
        compute_reminder_offsets(&mode, count, spacing, remind_at_due, &clean_custom)
    };
    let offsets_json = serde_json::to_string(&stored_offsets).unwrap_or_else(|_| "[]".to_string());

    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "
            UPDATE tasks
            SET due_at_utc = ?2,
                reminder_mode = ?3,
                reminder_count = ?4,
                reminder_spacing_sec = ?5,
                remind_at_due = ?6,
                reminder_offsets_json = ?7
            WHERE id = ?1
            ",
            params![
                id,
                due_at_utc,
                &mode,
                count,
                spacing,
                if remind_at_due { 1 } else { 0 },
                &offsets_json,
            ],
        )
        .map_err(|e| e.to_string())?;

        sync_task_reminders_conn(
            &tx,
            id,
            &existing.status,
            due_at_utc,
            &mode,
            count,
            spacing,
            remind_at_due,
            &clean_custom,
            now_utc,
        )?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })?;

    get_task_by_id(db, id)?.ok_or_else(|| "Task disappeared after deadline update".to_string())
}

pub fn snooze_task_reminder(
    db: &Database,
    task_id: &str,
    snooze_sec: i64,
    now_utc: i64,
) -> Result<(), String> {
    let existing =
        get_task_by_id(db, task_id)?.ok_or_else(|| format!("Task not found: {task_id}"))?;
    if existing.status == "done" || existing.status == "archived" {
        return Ok(());
    }
    let fire_at = now_utc + snooze_sec.clamp(60, 86_400);
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO task_reminders (task_id, fire_at_utc, offset_sec, fired_at_utc) VALUES (?1, ?2, 0, NULL)",
            params![task_id, fire_at],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

/// Checks for due unfired reminders, marks them fired, and coalesces multiple missed reminders
/// for the same task into a single notification event.
pub fn poll_due_reminders(
    db: &Database,
    now_utc: i64,
    in_focus: bool,
    hold_early_during_focus: bool,
) -> Result<Vec<FiredReminderEvent>, String> {
    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "
                SELECT r.id, r.task_id, t.title, t.due_at_utc, r.fire_at_utc, r.offset_sec
                FROM task_reminders r
                INNER JOIN tasks t ON t.id = r.task_id
                WHERE r.fired_at_utc IS NULL
                  AND r.fire_at_utc <= ?1
                  AND t.status IN ('today', 'backlog')
                ORDER BY r.fire_at_utc ASC, r.id ASC
                ",
            )
            .map_err(|e| e.to_string())?;

        struct DueRow {
            reminder_id: i64,
            task_id: String,
            task_title: String,
            due_at_utc: i64,
            offset_sec: i64,
        }

        let rows = stmt
            .query_map(params![now_utc], |row| {
                let due: Option<i64> = row.get(3)?;
                let fire: i64 = row.get(4)?;
                Ok(DueRow {
                    reminder_id: row.get(0)?,
                    task_id: row.get(1)?,
                    task_title: row.get(2)?,
                    due_at_utc: due.unwrap_or(fire),
                    offset_sec: row.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut due_rows = Vec::new();
        for r in rows {
            let item = r.map_err(|e| e.to_string())?;
            if in_focus && hold_early_during_focus && item.offset_sec > 0 {
                continue;
            }
            due_rows.push(item);
        }
        drop(stmt);

        if due_rows.is_empty() {
            return Ok(Vec::new());
        }

        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut order: Vec<String> = Vec::new();
        let mut latest_by_task: HashMap<String, DueRow> = HashMap::new();

        for row in due_rows {
            tx.execute(
                "UPDATE task_reminders SET fired_at_utc = ?2 WHERE id = ?1",
                params![row.reminder_id, now_utc],
            )
            .map_err(|e| e.to_string())?;

            if !latest_by_task.contains_key(&row.task_id) {
                order.push(row.task_id.clone());
            }
            // Rows are ordered by fire_at_utc ASC, so overwriting keeps the most recent/urgent one
            latest_by_task.insert(row.task_id.clone(), row);
        }
        tx.commit().map_err(|e| e.to_string())?;

        let mut events = Vec::new();
        for tid in order {
            if let Some(row) = latest_by_task.remove(&tid) {
                let remaining = row.due_at_utc - now_utc;
                events.push(FiredReminderEvent {
                    task_id: row.task_id,
                    task_title: row.task_title,
                    due_at_utc: row.due_at_utc,
                    is_at_due: row.offset_sec == 0 || remaining <= 60,
                    is_overdue_catchup: remaining < -60,
                    remaining_sec: remaining,
                });
            }
        }
        Ok(events)
    })
}

pub fn update_task(
    db: &Database,
    id: &str,
    title: Option<String>,
    notes: Option<String>,
    tag: Option<Option<String>>,
    estimated_sec: Option<Option<i64>>,
    status: Option<String>,
) -> Result<TaskItem, String> {
    let existing = get_task_by_id(db, id)?.ok_or_else(|| format!("Task not found: {id}"))?;
    let prev_status = existing.status.clone();
    let new_title = title.unwrap_or(existing.title);
    let new_notes = notes.or(existing.notes);
    let new_tag = tag.unwrap_or(existing.tag);
    let new_est = estimated_sec.unwrap_or(existing.estimated_sec);
    let new_status = status.unwrap_or(existing.status);
    let now = chrono::Utc::now().timestamp();
    let completed_at = if new_status == "done" {
        existing.completed_at_utc.or(Some(now))
    } else {
        None
    };

    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "
            UPDATE tasks
            SET title = ?2, notes = ?3, tag = ?4, estimated_sec = ?5, status = ?6, completed_at_utc = ?7
            WHERE id = ?1
            ",
            params![id, new_title, new_notes, new_tag, new_est, new_status, completed_at],
        )
        .map_err(|e| e.to_string())?;

        if new_status != prev_status {
            if new_status == "done" || new_status == "archived" {
                tx.execute(
                    "DELETE FROM task_reminders WHERE task_id = ?1 AND fired_at_utc IS NULL",
                    params![id],
                )
                .map_err(|e| e.to_string())?;
            } else if prev_status == "done" || prev_status == "archived" {
                sync_task_reminders_conn(
                    &tx,
                    id,
                    &new_status,
                    existing.due_at_utc,
                    &existing.reminder_mode,
                    existing.reminder_count,
                    existing.reminder_spacing_sec,
                    existing.remind_at_due,
                    &existing.reminder_offsets_sec,
                    now,
                )?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })?;

    get_task_by_id(db, id)?.ok_or_else(|| "Task disappeared after update".to_string())
}

pub fn reorder_tasks(db: &Database, ordered_ids: &[String]) -> Result<(), String> {
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (idx, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE tasks SET sort_order = ?2 WHERE id = ?1",
                params![id, idx as i64],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn delete_task(db: &Database, id: &str) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM tasks WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn get_settings(db: &Database) -> Result<AppSettings, String> {
    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare("SELECT key, value FROM settings")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut map = HashMap::new();
        for r in rows {
            let (k, v) = r.map_err(|e| e.to_string())?;
            map.insert(k, v);
        }
        let mut s = AppSettings::default();
        if let Some(v) = map.get("app_tracking_enabled") {
            if let Ok(b) = serde_json::from_str(v) {
                s.app_tracking_enabled = b;
            }
        }
        if let Some(v) = map.get("privacy_mode") {
            if let Ok(b) = serde_json::from_str(v) {
                s.privacy_mode = b;
            }
        }
        if let Some(v) = map.get("gentle_overtime") {
            if let Ok(b) = serde_json::from_str(v) {
                s.gentle_overtime = b;
            }
        }
        if let Some(v) = map.get("idle_threshold_sec") {
            if let Ok(n) = serde_json::from_str(v) {
                s.idle_threshold_sec = n;
            }
        }
        if let Some(v) = map.get("fullscreen_behavior") {
            if let Ok(str_v) = serde_json::from_str(v) {
                s.fullscreen_behavior = str_v;
            }
        }
        if let Some(v) = map.get("sound_enabled") {
            if let Ok(b) = serde_json::from_str(v) {
                s.sound_enabled = b;
            }
        }
        if let Some(v) = map.get("sound_volume") {
            if let Ok(n) = serde_json::from_str(v) {
                s.sound_volume = n;
            }
        }
        if let Some(v) = map.get("pill_offset_x") {
            if let Ok(n) = serde_json::from_str(v) {
                s.pill_offset_x = n;
            }
        }
        if let Some(v) = map.get("global_hotkey_start_pause") {
            if let Ok(str_v) = serde_json::from_str(v) {
                s.global_hotkey_start_pause = str_v;
            }
        }
        if let Some(v) = map.get("global_hotkey_toggle_popover") {
            if let Ok(str_v) = serde_json::from_str(v) {
                s.global_hotkey_toggle_popover = str_v;
            }
        }
        if let Some(v) = map.get("autostart_enabled") {
            if let Ok(b) = serde_json::from_str(v) {
                s.autostart_enabled = b;
            }
        }
        if let Some(v) = map.get("colored_idle_ring") {
            if let Ok(b) = serde_json::from_str(v) {
                s.colored_idle_ring = b;
            }
        }
        if let Some(v) = map.get("pill_scale") {
            if let Ok(n) = serde_json::from_str::<f64>(v) {
                if n.is_finite() {
                    s.pill_scale = n.clamp(0.85, 1.4);
                }
            }
        }
        if let Some(v) = map.get("idle_pill_style") {
            if let Ok(str_v) = serde_json::from_str::<String>(v) {
                if str_v == "orb" || str_v == "notch" {
                    s.idle_pill_style = str_v;
                }
            }
        }
        if let Some(v) = map.get("notch_scale") {
            if let Ok(n) = serde_json::from_str::<f64>(v) {
                if n.is_finite() {
                    s.notch_scale = n.clamp(0.7, 2.0);
                }
            }
        }
        if let Some(v) = map.get("notch_while_active") {
            if let Ok(b) = serde_json::from_str(v) {
                s.notch_while_active = b;
            }
        }
        if let Some(v) = map.get("default_reminder_mode") {
            if let Ok(str_v) = serde_json::from_str::<String>(v) {
                s.default_reminder_mode = normalize_reminder_mode(&str_v);
            }
        }
        if let Some(v) = map.get("default_reminder_count") {
            if let Ok(n) = serde_json::from_str::<i64>(v) {
                s.default_reminder_count = n.clamp(0, 10);
            }
        }
        if let Some(v) = map.get("default_reminder_spacing_sec") {
            if let Ok(n) = serde_json::from_str::<i64>(v) {
                s.default_reminder_spacing_sec = n.clamp(60, 604_800);
            }
        }
        if let Some(v) = map.get("default_remind_at_due") {
            if let Ok(b) = serde_json::from_str(v) {
                s.default_remind_at_due = b;
            }
        }
        if let Some(v) = map.get("default_reminder_offsets_sec") {
            let parsed = parse_offsets_json(v);
            s.default_reminder_offsets_sec = parsed.into_iter().filter(|&x| x >= 60).take(10).collect();
        }
        if let Some(v) = map.get("hold_reminders_during_focus") {
            if let Ok(b) = serde_json::from_str(v) {
                s.hold_reminders_during_focus = b;
            }
        }
        if let Some(v) = map.get("auto_sort_by_deadline") {
            if let Ok(b) = serde_json::from_str(v) {
                s.auto_sort_by_deadline = b;
            }
        }
        if let Some(v) = map.get("pill_deadline_indicator") {
            if let Ok(b) = serde_json::from_str(v) {
                s.pill_deadline_indicator = b;
            }
        }
        if let Some(v) = map.get("auto_check_updates") {
            if let Ok(b) = serde_json::from_str(v) {
                s.auto_check_updates = b;
            }
        }
        if let Some(v) = map.get("theme") {
            if let Ok(str_v) = serde_json::from_str::<String>(v) {
                s.theme = normalize_theme(&str_v);
            }
        }
        Ok(s)
    })
}

pub fn save_settings(db: &Database, s: &AppSettings) -> Result<(), String> {
    let pairs = [
        ("app_tracking_enabled", serde_json::to_string(&s.app_tracking_enabled).unwrap()),
        ("privacy_mode", serde_json::to_string(&s.privacy_mode).unwrap()),
        ("gentle_overtime", serde_json::to_string(&s.gentle_overtime).unwrap()),
        ("idle_threshold_sec", serde_json::to_string(&s.idle_threshold_sec).unwrap()),
        ("fullscreen_behavior", serde_json::to_string(&s.fullscreen_behavior).unwrap()),
        ("sound_enabled", serde_json::to_string(&s.sound_enabled).unwrap()),
        ("sound_volume", serde_json::to_string(&s.sound_volume).unwrap()),
        ("pill_offset_x", serde_json::to_string(&s.pill_offset_x).unwrap()),
        ("global_hotkey_start_pause", serde_json::to_string(&s.global_hotkey_start_pause).unwrap()),
        ("global_hotkey_toggle_popover", serde_json::to_string(&s.global_hotkey_toggle_popover).unwrap()),
        ("autostart_enabled", serde_json::to_string(&s.autostart_enabled).unwrap()),
        ("colored_idle_ring", serde_json::to_string(&s.colored_idle_ring).unwrap()),
        ("pill_scale", serde_json::to_string(&s.pill_scale.clamp(0.85, 1.4)).unwrap()),
        (
            "idle_pill_style",
            serde_json::to_string(if s.idle_pill_style == "orb" { "orb" } else { "notch" }).unwrap(),
        ),
        ("notch_scale", serde_json::to_string(&s.notch_scale.clamp(0.7, 2.0)).unwrap()),
        ("notch_while_active", serde_json::to_string(&s.notch_while_active).unwrap()),
        (
            "default_reminder_mode",
            serde_json::to_string(&normalize_reminder_mode(&s.default_reminder_mode)).unwrap(),
        ),
        (
            "default_reminder_count",
            serde_json::to_string(&s.default_reminder_count.clamp(0, 10)).unwrap(),
        ),
        (
            "default_reminder_spacing_sec",
            serde_json::to_string(&s.default_reminder_spacing_sec.clamp(60, 604_800)).unwrap(),
        ),
        (
            "default_remind_at_due",
            serde_json::to_string(&s.default_remind_at_due).unwrap(),
        ),
        (
            "default_reminder_offsets_sec",
            serde_json::to_string(
                &s.default_reminder_offsets_sec
                    .iter()
                    .copied()
                    .filter(|&x| (60..=2_592_000).contains(&x))
                    .take(10)
                    .collect::<Vec<_>>(),
            )
            .unwrap(),
        ),
        (
            "hold_reminders_during_focus",
            serde_json::to_string(&s.hold_reminders_during_focus).unwrap(),
        ),
        (
            "auto_sort_by_deadline",
            serde_json::to_string(&s.auto_sort_by_deadline).unwrap(),
        ),
        (
            "pill_deadline_indicator",
            serde_json::to_string(&s.pill_deadline_indicator).unwrap(),
        ),
        (
            "auto_check_updates",
            serde_json::to_string(&s.auto_check_updates).unwrap(),
        ),
        (
            "theme",
            serde_json::to_string(&normalize_theme(&s.theme)).unwrap(),
        ),
    ];
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (k, v) in &pairs {
            tx.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![k, v],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn list_app_rules(db: &Database) -> Result<Vec<AppRule>, String> {
    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "
                SELECT id, app_exe, title_pattern, display_label, classification, priority
                FROM app_rules
                ORDER BY priority DESC, id ASC
                ",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(AppRule {
                    id: row.get(0)?,
                    app_exe: row.get(1)?,
                    title_pattern: row.get(2)?,
                    display_label: row.get(3)?,
                    classification: row.get(4)?,
                    priority: row.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    })
}

pub fn upsert_app_rule(db: &Database, rule: AppRule) -> Result<AppRule, String> {
    let exe = rule.app_exe.trim().to_lowercase();
    if let Some(ref pat) = rule.title_pattern {
        if !pat.is_empty() {
            Regex::new(pat).map_err(|e| format!("Invalid title regex: {e}"))?;
        }
    }
    db.with_conn(|conn| {
        if rule.id > 0 {
            conn.execute(
                "
                UPDATE app_rules
                SET app_exe = ?2, title_pattern = ?3, display_label = ?4, classification = ?5, priority = ?6
                WHERE id = ?1
                ",
                params![
                    rule.id,
                    exe,
                    rule.title_pattern,
                    rule.display_label,
                    rule.classification,
                    rule.priority
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(AppRule { app_exe: exe, ..rule })
        } else {
            conn.execute(
                "
                INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority)
                VALUES (?1, ?2, ?3, ?4, ?5)
                ",
                params![
                    exe,
                    rule.title_pattern,
                    rule.display_label,
                    rule.classification,
                    rule.priority
                ],
            )
            .map_err(|e| e.to_string())?;
            let id = conn.last_insert_rowid();
            Ok(AppRule {
                id,
                app_exe: exe,
                ..rule
            })
        }
    })
}

pub fn set_app_classification(
    db: &Database,
    app_exe: &str,
    display_label: Option<String>,
    classification: &str,
) -> Result<(), String> {
    let exe = app_exe.trim().to_lowercase();
    let label = display_label
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        // First look for a specific display_label rule (e.g. "Video / Stream" on chrome.exe or "*")
        let label_rule_id: Option<i64> = if let Some(ref lbl) = label {
            tx.query_row(
                "
                SELECT id FROM app_rules
                WHERE (app_exe = ?1 OR app_exe = '*') AND display_label = ?2
                ORDER BY CASE WHEN app_exe = ?1 THEN 0 ELSE 1 END, priority DESC, id ASC
                LIMIT 1
                ",
                params![&exe, lbl],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            None
        };

        if let Some(id) = label_rule_id {
            tx.execute(
                "UPDATE app_rules SET classification = ?2 WHERE id = ?1",
                params![id, classification],
            )
            .map_err(|e| e.to_string())?;
        } else {
            let existing_id: Option<i64> = tx
                .query_row(
                    "SELECT id FROM app_rules WHERE app_exe = ?1 AND title_pattern IS NULL LIMIT 1",
                    params![&exe],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            if let Some(id) = existing_id {
                tx.execute(
                    "UPDATE app_rules SET classification = ?2, display_label = COALESCE(?3, display_label) WHERE id = ?1",
                    params![id, classification, &label],
                )
                .map_err(|e| e.to_string())?;
            } else {
                tx.execute(
                    "INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority) VALUES (?1, NULL, ?2, ?3, 60)",
                    params![&exe, &label, classification],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn delete_app_rule(db: &Database, id: i64) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM app_rules WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn save_checkpoint(db: &Database, state_json: &str) -> Result<(), String> {
    let now = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        conn.execute(
            "
            INSERT INTO active_checkpoint (id, state_json, updated_at_utc)
            VALUES (1, ?1, ?2)
            ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json, updated_at_utc = excluded.updated_at_utc
            ",
            params![state_json, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn load_checkpoint(db: &Database) -> Result<Option<(String, i64)>, String> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT state_json, updated_at_utc FROM active_checkpoint WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())
    })
}

pub fn clear_checkpoint(db: &Database) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM active_checkpoint WHERE id = 1", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

/// Atomically commits a finished session, its segments, its activity events, clears active_checkpoint,
/// and refreshes the daily_rollups row for `session.local_date` inside a single BEGIN IMMEDIATE transaction.
pub fn commit_session_tx(
    db: &Database,
    session: &SessionRecord,
    segments: &[SessionSegmentRecord],
    activities: &[ActivityEventRecord],
) -> Result<(), String> {
    db.with_conn(|conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;

        tx.execute(
            "
            INSERT INTO sessions (
                id, kind, mode, preset_id, cycle_group_id, round_index, planned_sec,
                active_sec, overtime_sec, paused_sec, pause_count, idle_trimmed_sec,
                outcome, subjective_feel, quality_score, deep_sec, longest_span_sec,
                context_switches, started_at_utc, ended_at_utc, local_date, local_hour, local_dow
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)
            ",
            params![
                session.id,
                session.kind,
                session.mode,
                session.preset_id,
                session.cycle_group_id,
                session.round_index,
                session.planned_sec,
                session.active_sec,
                session.overtime_sec,
                session.paused_sec,
                session.pause_count,
                session.idle_trimmed_sec,
                session.outcome,
                session.subjective_feel,
                session.quality_score,
                session.deep_sec,
                session.longest_span_sec,
                session.context_switches,
                session.started_at_utc,
                session.ended_at_utc,
                session.local_date,
                session.local_hour,
                session.local_dow,
            ],
        )
        .map_err(|e| format!("Failed inserting session: {e}"))?;

        for seg in segments {
            tx.execute(
                "
                INSERT INTO session_segments (session_id, task_id, segment_type, started_at_utc, ended_at_utc, duration_sec)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                ",
                params![
                    session.id,
                    seg.task_id,
                    seg.segment_type,
                    seg.started_at_utc,
                    seg.ended_at_utc,
                    seg.duration_sec,
                ],
            )
            .map_err(|e| format!("Failed inserting segment: {e}"))?;
        }

        for act in activities {
            tx.execute(
                "
                INSERT INTO activity_events (session_id, app_exe, app_name, title_hint, classification, started_at_utc, duration_sec)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                ",
                params![
                    session.id,
                    act.app_exe,
                    act.app_name,
                    act.title_hint,
                    act.classification,
                    act.started_at_utc,
                    act.duration_sec,
                ],
            )
            .map_err(|e| format!("Failed inserting activity event: {e}"))?;
        }

        tx.execute("DELETE FROM active_checkpoint WHERE id = 1", [])
            .map_err(|e| e.to_string())?;

        recompute_daily_rollup_tx(&tx, &session.local_date)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn delete_session(db: &Database, session_id: &str) -> Result<Option<String>, String> {
    db.with_conn(|conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;

        let local_date: Option<String> = tx
            .query_row(
                "SELECT local_date FROM sessions WHERE id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(date) = local_date else {
            return Ok(None);
        };

        tx.execute("DELETE FROM sessions WHERE id = ?1", params![session_id])
            .map_err(|e| format!("Failed deleting session: {e}"))?;

        recompute_daily_rollup_tx(&tx, &date)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some(date))
    })
}

pub fn recompute_daily_rollup_tx(conn: &Connection, local_date: &str) -> Result<(), String> {
    let session_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sessions WHERE local_date = ?1",
            params![local_date],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;

    if session_count == 0 {
        conn.execute(
            "DELETE FROM daily_rollups WHERE local_date = ?1",
            params![local_date],
        )
        .map_err(|e| e.to_string())?;
        return Ok(());
    }

    let (focus_sec, deep_sec, break_sec, completed, abandoned, avg_quality, min_start_utc): (
        i64,
        i64,
        i64,
        i64,
        i64,
        Option<f64>,
        Option<i64>,
    ) = conn
        .query_row(
            "
            SELECT
                COALESCE(SUM(CASE WHEN kind = 'focus' THEN active_sec + overtime_sec ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN kind = 'focus' THEN deep_sec ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN kind != 'focus' THEN active_sec ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN kind = 'focus' AND outcome IN ('completed', 'extended') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN kind = 'focus' AND outcome = 'abandoned' THEN 1 ELSE 0 END), 0),
                AVG(CASE WHEN kind = 'focus' THEN quality_score ELSE NULL END),
                MIN(CASE WHEN kind = 'focus' THEN started_at_utc ELSE NULL END)
            FROM sessions
            WHERE local_date = ?1
            ",
            params![local_date],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .map_err(|e| e.to_string())?;

    let distracted_sec: i64 = conn
        .query_row(
            "
            SELECT COALESCE(SUM(a.duration_sec), 0)
            FROM activity_events a
            JOIN sessions s ON s.id = a.session_id
            WHERE s.local_date = ?1 AND s.kind = 'focus' AND a.classification = 'distracting'
            ",
            params![local_date],
            |row| row.get(0),
        )
        .unwrap_or(0);

    let first_minute = min_start_utc.and_then(|ts| {
        Local.timestamp_opt(ts, 0).single().map(|dt| {
            use chrono::Timelike;
            (dt.hour() * 60 + dt.minute()) as i64
        })
    });

    conn.execute(
        "
        INSERT INTO daily_rollups (
            local_date, focus_sec, deep_sec, break_sec,
            sessions_completed, sessions_abandoned, avg_quality,
            first_session_minute_of_day, distracted_sec
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
        ON CONFLICT(local_date) DO UPDATE SET
            focus_sec = excluded.focus_sec,
            deep_sec = excluded.deep_sec,
            break_sec = excluded.break_sec,
            sessions_completed = excluded.sessions_completed,
            sessions_abandoned = excluded.sessions_abandoned,
            avg_quality = excluded.avg_quality,
            first_session_minute_of_day = excluded.first_session_minute_of_day,
            distracted_sec = excluded.distracted_sec
        ",
        params![
            local_date,
            focus_sec,
            deep_sec,
            break_sec,
            completed,
            abandoned,
            avg_quality,
            first_minute,
            distracted_sec,
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

pub fn set_session_subjective_feel(
    db: &Database,
    session_id: &str,
    feel: i64,
) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE sessions SET subjective_feel = ?2 WHERE id = ?1",
            params![session_id, feel],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn get_today_focus_sec(db: &Database, local_date: &str) -> Result<i64, String> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT COALESCE(focus_sec, 0) FROM daily_rollups WHERE local_date = ?1",
            params![local_date],
            |row| row.get(0),
        )
        .optional()
        .map(|opt| opt.unwrap_or(0))
        .map_err(|e| e.to_string())
    })
}

pub fn summarize_activity_rows(
    rows: Vec<(String, String, String, i64)>,
    icon_lookup: &dyn Fn(&str) -> Option<String>,
) -> TodayActivitySummary {
    let mut by_app: HashMap<(String, String, String), i64> = HashMap::new();
    let mut focused_sec = 0i64;
    let mut neutral_sec = 0i64;
    let mut distracting_sec = 0i64;

    for (exe, name, class, dur) in rows {
        if dur <= 0 {
            continue;
        }
        match class.as_str() {
            "focused" => focused_sec += dur,
            "distracting" => distracting_sec += dur,
            _ => neutral_sec += dur,
        }
        *by_app.entry((exe, name, class)).or_insert(0) += dur;
    }

    let total_tracked_sec = focused_sec + neutral_sec + distracting_sec;
    let focused_pct = if total_tracked_sec > 0 {
        ((focused_sec + neutral_sec) as f64 / total_tracked_sec as f64) * 100.0
    } else {
        100.0
    };

    let mut apps: Vec<TodayAppBreakdown> = by_app
        .into_iter()
        .map(|((app_exe, app_name, classification), duration_sec)| {
            let percentage = if total_tracked_sec > 0 {
                (duration_sec as f64 / total_tracked_sec as f64) * 100.0
            } else {
                0.0
            };
            let icon_data_uri = icon_lookup(&app_exe);
            TodayAppBreakdown {
                app_exe,
                app_name,
                classification,
                duration_sec,
                percentage,
                icon_data_uri,
                session_override: false,
                default_classification: None,
            }
        })
        .collect();

    apps.sort_by(|a, b| b.duration_sec.cmp(&a.duration_sec));
    TodayActivitySummary {
        total_tracked_sec,
        focused_sec,
        neutral_sec,
        distracting_sec,
        focused_pct,
        apps,
    }
}

pub fn summarize_live_activity(
    live_events: &[ActivityEventRecord],
    icon_lookup: &dyn Fn(&str) -> Option<String>,
) -> TodayActivitySummary {
    let rows = live_events
        .iter()
        .filter(|ev| ev.duration_sec > 0)
        .map(|ev| {
            (
                ev.app_exe.clone(),
                ev.app_name.clone(),
                ev.classification.clone(),
                ev.duration_sec,
            )
        })
        .collect();
    summarize_activity_rows(rows, icon_lookup)
}

pub fn get_activity_summary_for_date(
    db: &Database,
    local_date: &str,
    live_events: &[ActivityEventRecord],
    icon_lookup: &dyn Fn(&str) -> Option<String>,
) -> Result<TodayActivitySummary, String> {
    let mut rows: Vec<(String, String, String, i64)> = db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "
                SELECT a.app_exe, a.app_name, a.classification, SUM(a.duration_sec) AS dur
                FROM activity_events a
                JOIN sessions s ON s.id = a.session_id
                WHERE s.local_date = ?1 AND s.kind = 'focus'
                GROUP BY a.app_exe, a.app_name, a.classification
                ",
            )
            .map_err(|e| e.to_string())?;
        let iter = stmt
            .query_map(params![local_date], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .map_err(|e| e.to_string())?;
        let mut res = Vec::new();
        for item in iter {
            res.push(item.map_err(|e| e.to_string())?);
        }
        Ok(res)
    })?;

    let today_str = Local::now().format("%Y-%m-%d").to_string();
    if local_date == today_str {
        for ev in live_events {
            if ev.duration_sec > 0 {
                rows.push((
                    ev.app_exe.clone(),
                    ev.app_name.clone(),
                    ev.classification.clone(),
                    ev.duration_sec,
                ));
            }
        }
    }

    Ok(summarize_activity_rows(rows, icon_lookup))
}

pub fn classify_window(
    rules: &[AppRule],
    app_exe: &str,
    window_title: &str,
) -> (String, String, Option<String>) {
    classify_window_with_url(rules, app_exe, window_title, None)
}

pub fn classify_window_with_url(
    rules: &[AppRule],
    app_exe: &str,
    window_title: &str,
    url_host: Option<&str>,
) -> (String, String, Option<String>) {
    let exe_lower = app_exe.trim().to_lowercase();
    let host_clean = url_host.map(str::trim).filter(|s| !s.is_empty());
    let mut sorted: Vec<&AppRule> = rules.iter().collect();
    sorted.sort_by(|a, b| b.priority.cmp(&a.priority).then_with(|| a.id.cmp(&b.id)));

    let match_pattern = |rule: &AppRule, target: &str| -> Option<(String, String, Option<String>)> {
        let pat = rule.title_pattern.as_deref()?;
        if pat.is_empty() {
            return None;
        }
        let re = Regex::new(pat).ok()?;
        let m = re.find(target)?;
        let label = rule
            .display_label
            .clone()
            .unwrap_or_else(|| pretty_exe_name(&exe_lower));
        Some((
            label,
            rule.classification.clone(),
            Some(m.as_str().to_string()),
        ))
    };

    // 1. App-specific pattern rules (highest specificity: explicit exe + title/site pattern)
    for rule in &sorted {
        if rule.app_exe != exe_lower {
            continue;
        }
        if rule.title_pattern.as_deref().unwrap_or("").is_empty() {
            continue;
        }
        if let Some(host) = host_clean {
            if let Some(res) = match_pattern(rule, host) {
                return res;
            }
        }
        if let Some(res) = match_pattern(rule, window_title) {
            return res;
        }
    }

    // 2. Native non-browser exe rules (priority > 10) beat wildcard browser-site rules so
    //    dedicated desktop apps like ChatGPT, Claude, Figma, Obsidian, or VS Code (even when
    //    editing a file named `youtube.ts` or `reddit.rs`) keep their own app identity.
    //    Browsers use priority 10 fallbacks so site/URL rules still classify their tabs first.
    if host_clean.is_none() {
        for rule in &sorted {
            if rule.app_exe == exe_lower
                && rule.title_pattern.as_deref().unwrap_or("").is_empty()
                && rule.priority > 10
            {
                let label = rule
                    .display_label
                    .clone()
                    .unwrap_or_else(|| pretty_exe_name(&exe_lower));
                return (label, rule.classification.clone(), None);
            }
        }
    }

    // 3. Wildcard pattern rules matched against the active browser URL host first
    if let Some(host) = host_clean {
        for rule in &sorted {
            if rule.app_exe != "*" {
                continue;
            }
            if let Some(res) = match_pattern(rule, host) {
                return res;
            }
        }
    }

    // 4. Wildcard pattern rules matched against the window title
    for rule in &sorted {
        if rule.app_exe != "*" {
            continue;
        }
        if let Some(res) = match_pattern(rule, window_title) {
            return res;
        }
    }

    // 5. Exe-level fallback rules without a pattern (e.g. browsers at priority 10)
    for rule in &sorted {
        let exe_matches = rule.app_exe == "*" || rule.app_exe == exe_lower;
        if !exe_matches {
            continue;
        }
        if !rule.title_pattern.as_deref().unwrap_or("").is_empty() {
            continue;
        }
        let label = rule
            .display_label
            .clone()
            .unwrap_or_else(|| pretty_exe_name(&exe_lower));
        return (label, rule.classification.clone(), None);
    }

    (pretty_exe_name(&exe_lower), "neutral".to_string(), None)
}

pub fn pretty_exe_name(exe_lower: &str) -> String {
    let stem = exe_lower.strip_suffix(".exe").unwrap_or(exe_lower);
    let mut chars = stem.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => "App".to_string(),
    }
}

pub fn export_all_json(db: &Database) -> Result<String, String> {
    let tasks = list_tasks(db, None)?;
    let presets = get_presets(db)?;
    let rules = list_app_rules(db)?;
    let sessions: Vec<SessionRecord> = db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "
                SELECT id, kind, mode, preset_id, cycle_group_id, round_index, planned_sec,
                       active_sec, overtime_sec, paused_sec, pause_count, idle_trimmed_sec,
                       outcome, subjective_feel, quality_score, deep_sec, longest_span_sec,
                       context_switches, started_at_utc, ended_at_utc, local_date, local_hour, local_dow
                FROM sessions
                ORDER BY started_at_utc DESC
                ",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(SessionRecord {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    mode: row.get(2)?,
                    preset_id: row.get(3)?,
                    cycle_group_id: row.get(4)?,
                    round_index: row.get(5)?,
                    planned_sec: row.get(6)?,
                    active_sec: row.get(7)?,
                    overtime_sec: row.get(8)?,
                    paused_sec: row.get(9)?,
                    pause_count: row.get(10)?,
                    idle_trimmed_sec: row.get(11)?,
                    outcome: row.get(12)?,
                    subjective_feel: row.get(13)?,
                    quality_score: row.get(14)?,
                    deep_sec: row.get(15)?,
                    longest_span_sec: row.get(16)?,
                    context_switches: row.get(17)?,
                    started_at_utc: row.get(18)?,
                    ended_at_utc: row.get(19)?,
                    local_date: row.get(20)?,
                    local_hour: row.get(21)?,
                    local_dow: row.get(22)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    })?;

    let payload = serde_json::json!({
        "exportedAtUtc": chrono::Utc::now().timestamp(),
        "presets": presets,
        "tasks": tasks,
        "appRules": rules,
        "sessions": sessions,
    });
    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())
}

pub fn export_sessions_csv(db: &Database) -> Result<String, String> {
    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "
                SELECT id, local_date, local_hour, kind, mode, outcome, planned_sec,
                       active_sec, overtime_sec, paused_sec, pause_count, quality_score,
                       deep_sec, longest_span_sec, context_switches, subjective_feel,
                       started_at_utc, ended_at_utc
                FROM sessions
                ORDER BY started_at_utc DESC
                ",
            )
            .map_err(|e| e.to_string())?;
        let mut lines = vec![
            "id,local_date,local_hour,kind,mode,outcome,planned_sec,active_sec,overtime_sec,paused_sec,pause_count,quality_score,deep_sec,longest_span_sec,context_switches,subjective_feel,started_at_utc,ended_at_utc".to_string(),
        ];
        let rows = stmt
            .query_map([], |row| {
                let planned: Option<i64> = row.get(6)?;
                let quality: Option<f64> = row.get(11)?;
                let feel: Option<i64> = row.get(15)?;
                Ok(format!(
                    "{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    planned.map(|v| v.to_string()).unwrap_or_default(),
                    row.get::<_, i64>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, i64>(9)?,
                    row.get::<_, i64>(10)?,
                    quality.map(|v| format!("{v:.1}")).unwrap_or_default(),
                    row.get::<_, i64>(12)?,
                    row.get::<_, i64>(13)?,
                    row.get::<_, i64>(14)?,
                    feel.map(|v| v.to_string()).unwrap_or_default(),
                    row.get::<_, i64>(16)?,
                    row.get::<_, i64>(17)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            lines.push(r.map_err(|e| e.to_string())?);
        }
        Ok(lines.join("\n"))
    })
}

pub fn local_date_parts(utc_ts: i64) -> (String, i64, i64) {
    use chrono::Timelike;
    let dt = Local
        .timestamp_opt(utc_ts, 0)
        .single()
        .unwrap_or_else(Local::now);
    let date = dt.format("%Y-%m-%d").to_string();
    let hour = dt.hour() as i64;
    let dow = dt.weekday().num_days_from_monday() as i64; // 0=Mon..6=Sun
    (date, hour, dow)
}
