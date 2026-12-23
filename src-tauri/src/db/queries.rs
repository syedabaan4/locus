use crate::db::Database;
use crate::models::{
    ActivityEventRecord, AppRule, AppSettings, ApplyDeltaResult, FiredReminderEvent,
    PairedDeviceInfo, Preset, SessionRecord, SessionSegmentRecord, SyncDeltaBatch, SyncPresetRow,
    SyncSessionBundle, SyncSettingEntry, SyncTaskRow, SyncTombstone, TaskItem,
    TodayActivitySummary, TodayAppBreakdown,
};
use chrono::{Datelike, Local, TimeZone};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub const SHARED_SETTING_KEYS: &[&str] = &[
    "gentle_overtime",
    "auto_sort_by_deadline",
    "hold_reminders_during_focus",
    "default_reminder_mode",
    "default_reminder_count",
    "default_reminder_spacing_sec",
    "default_remind_at_due",
    "default_reminder_offsets_sec",
    "phone_distraction_guard",
];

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

// Sync keeps the row with the later `updated_at_utc` and ignores a tie, and times are whole seconds.
// So every local edit writes `MAX(now, updated_at_utc + 1)`, or a second edit within the same second
// would never reach the other device. A delete is likewise never timed before the last edit.
pub fn upsert_preset(db: &Database, mut preset: Preset) -> Result<Preset, String> {
    preset.rounds_before_long = preset.rounds_before_long.clamp(2, 12);
    let now = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        let id = if preset.id.trim().is_empty() {
            format!("preset_{}", Uuid::new_v4().simple())
        } else {
            preset.id.clone()
        };
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        if preset.is_default {
            tx.execute(
                "UPDATE presets SET is_default = 0, updated_at_utc = MAX(?1, updated_at_utc + 1) WHERE is_default = 1",
                params![now],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "
            INSERT INTO presets (
                id, name, mode, focus_sec, short_break_sec, long_break_sec,
                rounds_before_long, allow_overtime, is_default, sort_order, updated_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                mode = excluded.mode,
                focus_sec = excluded.focus_sec,
                short_break_sec = excluded.short_break_sec,
                long_break_sec = excluded.long_break_sec,
                rounds_before_long = excluded.rounds_before_long,
                allow_overtime = excluded.allow_overtime,
                is_default = excluded.is_default,
                sort_order = excluded.sort_order,
                updated_at_utc = MAX(excluded.updated_at_utc, presets.updated_at_utc + 1)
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
                now,
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM sync_tombstones WHERE entity_type = 'preset' AND entity_id = ?1",
            params![&id],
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
    let now = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let is_default: Option<i64> = tx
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
        let device_id = get_or_create_device_id_conn(&tx)?;
        tx.execute(
            "
            INSERT OR REPLACE INTO sync_tombstones (entity_type, entity_id, deleted_at_utc, device_id)
            SELECT 'preset', id, MAX(?2, updated_at_utc), ?3 FROM presets WHERE id = ?1
            ",
            params![id, now, device_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM presets WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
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
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "
            INSERT INTO tasks (
                id, title, notes, tag, estimated_sec, status, sort_order, created_at_utc, completed_at_utc,
                due_at_utc, reminder_mode, reminder_count, reminder_spacing_sec, remind_at_due, reminder_offsets_json,
                updated_at_utc
            )
            VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, NULL, NULL, 'none', 0, 1800, 1, '[]', ?7)
            ",
            params![&id, &clean_title, &tag, est, &st, next_order, now],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM sync_tombstones WHERE entity_type = 'task' AND entity_id = ?1",
            params![&id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;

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
    let updated_now = chrono::Utc::now().timestamp();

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
                reminder_offsets_json = ?7,
                updated_at_utc = MAX(?8, updated_at_utc + 1)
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
                updated_now,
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
            SET title = ?2, notes = ?3, tag = ?4, estimated_sec = ?5, status = ?6, completed_at_utc = ?7, updated_at_utc = MAX(?8, updated_at_utc + 1)
            WHERE id = ?1
            ",
            params![id, new_title, new_notes, new_tag, new_est, new_status, completed_at, now],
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
    let now = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (idx, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE tasks SET sort_order = ?2, updated_at_utc = MAX(?3, updated_at_utc + 1) WHERE id = ?1",
                params![id, idx as i64, now],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn delete_task(db: &Database, id: &str) -> Result<(), String> {
    let now = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let device_id = get_or_create_device_id_conn(&tx)?;
        tx.execute(
            "
            INSERT OR REPLACE INTO sync_tombstones (entity_type, entity_id, deleted_at_utc, device_id)
            SELECT 'task', id, MAX(?2, updated_at_utc), ?3 FROM tasks WHERE id = ?1
            ",
            params![id, now, device_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM tasks WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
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

/// The popover panel height the user dragged to. Stored apart from `AppSettings`, like the
/// scale: they are a per-device window size, not a preference to sync, and a whole-settings save
/// from a window holding an older copy must not undo a drag.
pub fn get_popover_height(db: &Database) -> Option<i32> {
    get_window_value(db, "popover_height")
}

pub fn save_popover_height(db: &Database, height: i32) -> Result<(), String> {
    save_window_value(db, "popover_height", height.to_string())
}

/// The popover scale the user dragged to, relative to the size its screen gives it.
pub fn get_popover_scale(db: &Database) -> Option<f64> {
    get_window_value(db, "popover_scale")
}

pub fn save_popover_scale(db: &Database, scale: f64) -> Result<(), String> {
    save_window_value(db, "popover_scale", scale.to_string())
}

fn get_window_value<T: std::str::FromStr>(db: &Database, key: &str) -> Option<T> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![key],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    })
    .ok()
    .flatten()
    .and_then(|v| v.parse().ok())
}

fn save_window_value(db: &Database, key: &str, value: String) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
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
    let now = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (k, v) in &pairs {
            if SHARED_SETTING_KEYS.contains(k) {
                let existing: Option<String> = tx
                    .query_row(
                        "SELECT value FROM settings WHERE key = ?1",
                        params![k],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if existing.as_deref() != Some(v.as_str()) {
                    tx.execute(
                        "
                        INSERT INTO sync_setting_timestamps (key, updated_at_utc)
                        VALUES (?1, ?2)
                        ON CONFLICT(key) DO UPDATE SET updated_at_utc = MAX(excluded.updated_at_utc, sync_setting_timestamps.updated_at_utc + 1)
                        ",
                        params![k, now],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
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
    let now = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;

        let local_device_id = get_or_create_device_id_conn(&tx)?;
        let source_device_id = session
            .source_device_id
            .as_deref()
            .unwrap_or(&local_device_id);
        let source_platform = session.source_platform.as_deref().unwrap_or("windows");

        tx.execute(
            "
            INSERT INTO sessions (
                id, kind, mode, preset_id, cycle_group_id, round_index, planned_sec,
                active_sec, overtime_sec, paused_sec, pause_count, idle_trimmed_sec,
                outcome, subjective_feel, quality_score, deep_sec, longest_span_sec,
                context_switches, started_at_utc, ended_at_utc, local_date, local_hour, local_dow,
                source_device_id, source_platform, updated_at_utc, pickup_count
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27)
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
                source_device_id,
                source_platform,
                now,
                session.pickup_count,
            ],
        )
        .map_err(|e| format!("Failed inserting session: {e}"))?;

        tx.execute(
            "DELETE FROM sync_tombstones WHERE entity_type = 'session' AND entity_id = ?1",
            params![session.id],
        )
        .map_err(|e| e.to_string())?;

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
            let act_platform = act.source_platform.as_deref().unwrap_or("windows");
            tx.execute(
                "
                INSERT INTO activity_events (session_id, app_exe, app_name, title_hint, classification, started_at_utc, duration_sec, source_platform)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                ",
                params![
                    session.id,
                    act.app_exe,
                    act.app_name,
                    act.title_hint,
                    act.classification,
                    act.started_at_utc,
                    act.duration_sec,
                    act_platform,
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
    let now = chrono::Utc::now().timestamp();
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

        let device_id = get_or_create_device_id_conn(&tx)?;
        tx.execute(
            "
            INSERT OR REPLACE INTO sync_tombstones (entity_type, entity_id, deleted_at_utc, device_id)
            SELECT 'session', id, MAX(?2, updated_at_utc), ?3 FROM sessions WHERE id = ?1
            ",
            params![session_id, now, device_id],
        )
        .map_err(|e| e.to_string())?;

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

    let (sum_work_sec, sum_deep_sec, break_sec, completed, abandoned, avg_quality, min_start_utc): (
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

    // Merge overlapping focus intervals (e.g. concurrent PC + phone offline sessions)
    let mut focus_stmt = conn
        .prepare(
            "
            SELECT id, started_at_utc, active_sec, overtime_sec
            FROM sessions
            WHERE local_date = ?1 AND kind = 'focus'
            ",
        )
        .map_err(|e| e.to_string())?;
    let focus_sessions: Vec<(String, i64, i64, i64)> = focus_stmt
        .query_map(params![local_date], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut seg_stmt = conn
        .prepare(
            "
            SELECT started_at_utc, ended_at_utc
            FROM session_segments
            WHERE session_id = ?1 AND segment_type IN ('active', 'overtime')
            ",
        )
        .map_err(|e| e.to_string())?;

    let mut intervals: Vec<(i64, i64)> = Vec::new();
    for (sid, s_start, active_sec, overtime_sec) in &focus_sessions {
        let mut seg_intervals: Vec<(i64, i64)> = Vec::new();
        let seg_rows = seg_stmt
            .query_map(params![sid], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for r in seg_rows {
            let (st, en) = r.map_err(|e| e.to_string())?;
            if en > st {
                seg_intervals.push((st, en));
            }
        }
        if seg_intervals.is_empty() {
            let work = active_sec + overtime_sec;
            if work > 0 {
                intervals.push((*s_start, s_start + work));
            }
        } else {
            intervals.extend(seg_intervals);
        }
    }

    let union_work_sec = if intervals.is_empty() {
        0
    } else {
        intervals.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let mut total = 0i64;
        let mut cur_start = intervals[0].0;
        let mut cur_end = intervals[0].1;
        for &(st, en) in &intervals[1..] {
            if st <= cur_end {
                if en > cur_end {
                    cur_end = en;
                }
            } else {
                total += cur_end - cur_start;
                cur_start = st;
                cur_end = en;
            }
        }
        total += cur_end - cur_start;
        total
    };

    let focus_sec = sum_work_sec.min(union_work_sec);
    let deep_sec = sum_deep_sec.min(focus_sec);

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
    let now = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE sessions SET subjective_feel = ?2, updated_at_utc = MAX(?3, updated_at_utc + 1) WHERE id = ?1",
            params![session_id, feel, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

/// The longest focus session on `local_date` other than `except_id`, or 0 if there is none.
pub fn get_longest_focus_sec(db: &Database, local_date: &str, except_id: &str) -> Result<i64, String> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT COALESCE(MAX(active_sec + overtime_sec), 0) FROM sessions
             WHERE kind = 'focus' AND local_date = ?1 AND id <> ?2",
            params![local_date, except_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())
    })
}

pub fn get_cycle_focus_sec(db: &Database, cycle_group_id: &str) -> Result<i64, String> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT COALESCE(SUM(active_sec + overtime_sec), 0) FROM sessions
             WHERE kind = 'focus' AND cycle_group_id = ?1",
            params![cycle_group_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())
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
                       context_switches, started_at_utc, ended_at_utc, local_date, local_hour, local_dow,
                       source_device_id, source_platform, pickup_count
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
                    source_device_id: row.get(23)?,
                    source_platform: row.get(24)?,
                    pickup_count: row.get(25)?,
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

fn get_or_create_device_id_conn(conn: &Connection) -> Result<String, String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM sync_meta WHERE key = 'device_id'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(id) = existing {
        let trimmed = id.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    let id = format!("dev_{}", Uuid::new_v4().simple());
    conn.execute(
        "
        INSERT INTO sync_meta (key, value)
        VALUES ('device_id', ?1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        ",
        params![&id],
    )
    .map_err(|e| e.to_string())?;
    Ok(id)
}

pub fn get_or_create_device_id(db: &Database) -> Result<String, String> {
    db.with_conn(|conn| get_or_create_device_id_conn(conn))
}

fn default_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Desktop".to_string())
}

pub fn get_device_name(db: &Database) -> Result<String, String> {
    db.with_conn(|conn| {
        let existing: Option<String> = conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'device_name'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(name) = existing {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed.to_string());
            }
        }
        Ok(default_device_name())
    })
}

pub fn set_device_name(db: &Database, name: &str) -> Result<String, String> {
    let clean = name.trim();
    let final_name = if clean.is_empty() {
        default_device_name()
    } else {
        clean.to_string()
    };
    db.with_conn(|conn| {
        conn.execute(
            "
            INSERT INTO sync_meta (key, value)
            VALUES ('device_name', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            ",
            params![&final_name],
        )
        .map_err(|e| e.to_string())?;
        Ok(final_name)
    })
}

pub fn get_phone_distraction_guard(db: &Database) -> Result<bool, String> {
    db.with_conn(|conn| {
        let from_settings: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'phone_distraction_guard'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(val) = from_settings {
            return Ok(!matches!(
                val.trim().to_ascii_lowercase().as_str(),
                "false" | "0"
            ));
        }

        let existing: Option<String> = conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'phone_distraction_guard'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(match existing.as_deref() {
            Some("0") | Some("false") => false,
            _ => true,
        })
    })
}

pub fn set_phone_distraction_guard(db: &Database, enabled: bool) -> Result<bool, String> {
    let val_meta = if enabled { "1" } else { "0" };
    let val_setting = if enabled { "true" } else { "false" };
    let now_utc = chrono::Utc::now().timestamp();
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let prev_ts: i64 = tx
            .query_row(
                "SELECT updated_at_utc FROM sync_setting_timestamps WHERE key = 'phone_distraction_guard'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(0);
        let ts = now_utc.max(prev_ts + 1);

        tx.execute(
            "
            INSERT INTO settings (key, value)
            VALUES ('phone_distraction_guard', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            ",
            params![val_setting],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "
            INSERT INTO sync_setting_timestamps (key, updated_at_utc)
            VALUES ('phone_distraction_guard', ?1)
            ON CONFLICT(key) DO UPDATE SET updated_at_utc = excluded.updated_at_utc
            ",
            params![ts],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "
            INSERT INTO sync_meta (key, value)
            VALUES ('phone_distraction_guard', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            ",
            params![val_meta],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(enabled)
    })
}

fn map_paired_device_row(row: &rusqlite::Row) -> rusqlite::Result<PairedDeviceInfo> {
    Ok(PairedDeviceInfo {
        device_id: row.get(0)?,
        name: row.get(1)?,
        platform: row.get(2)?,
        shared_key_b64: row.get(3)?,
        last_host: row.get(4)?,
        last_port: row.get(5)?,
        last_synced_at_utc: row.get(6)?,
        created_at_utc: row.get(7)?,
    })
}

pub fn list_paired_devices(db: &Database) -> Result<Vec<PairedDeviceInfo>, String> {
    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "
                SELECT device_id, name, platform, shared_key_b64, last_host, last_port,
                       last_synced_at_utc, created_at_utc
                FROM paired_devices
                ORDER BY created_at_utc DESC
                ",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], map_paired_device_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    })
}

pub fn get_paired_device(db: &Database, device_id: &str) -> Result<Option<PairedDeviceInfo>, String> {
    db.with_conn(|conn| {
        conn.query_row(
            "
            SELECT device_id, name, platform, shared_key_b64, last_host, last_port,
                   last_synced_at_utc, created_at_utc
            FROM paired_devices
            WHERE device_id = ?1
            ",
            params![device_id],
            map_paired_device_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    })
}

pub fn upsert_paired_device(db: &Database, device: &PairedDeviceInfo) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute(
            "
            INSERT INTO paired_devices (
                device_id, name, platform, shared_key_b64, last_host, last_port,
                last_synced_at_utc, created_at_utc
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            ON CONFLICT(device_id) DO UPDATE SET
                name = excluded.name,
                platform = excluded.platform,
                shared_key_b64 = excluded.shared_key_b64,
                last_host = excluded.last_host,
                last_port = excluded.last_port,
                last_synced_at_utc = excluded.last_synced_at_utc,
                created_at_utc = excluded.created_at_utc
            ",
            params![
                device.device_id,
                device.name,
                device.platform,
                device.shared_key_b64,
                device.last_host,
                device.last_port,
                device.last_synced_at_utc,
                device.created_at_utc,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn update_paired_device_sync(
    db: &Database,
    device_id: &str,
    host: Option<&str>,
    port: Option<i64>,
    synced_at_utc: i64,
) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute(
            "
            UPDATE paired_devices
            SET last_host = COALESCE(?2, last_host),
                last_port = COALESCE(?3, last_port),
                last_synced_at_utc = ?4
            WHERE device_id = ?1
            ",
            params![device_id, host, port, synced_at_utc],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn delete_paired_device(
    db: &Database,
    device_id: &str,
) -> Result<Option<PairedDeviceInfo>, String> {
    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let existing = tx
            .query_row(
                "
                SELECT device_id, name, platform, shared_key_b64, last_host, last_port,
                       last_synced_at_utc, created_at_utc
                FROM paired_devices
                WHERE device_id = ?1
                ",
                params![device_id],
                map_paired_device_row,
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if existing.is_some() {
            tx.execute(
                "DELETE FROM paired_devices WHERE device_id = ?1",
                params![device_id],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(existing)
    })
}

pub fn prune_old_tombstones(db: &Database, cutoff_utc: i64) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM sync_tombstones WHERE deleted_at_utc < ?1",
            params![cutoff_utc],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn collect_delta_since(db: &Database, since_utc: i64) -> Result<SyncDeltaBatch, String> {
    let server_now_utc = chrono::Utc::now().timestamp();
    let effective_since = if since_utc <= 0 {
        0
    } else {
        (since_utc - 120).max(1)
    };
    db.with_conn(|conn| {
        let mut tasks_stmt = conn
            .prepare(
                "
                SELECT id, title, notes, tag, estimated_sec, status, sort_order,
                       created_at_utc, completed_at_utc, due_at_utc, reminder_mode,
                       reminder_count, reminder_spacing_sec, remind_at_due,
                       reminder_offsets_json, updated_at_utc
                FROM tasks
                WHERE (?1 <= 0 OR updated_at_utc >= ?1)
                ORDER BY updated_at_utc ASC, id ASC
                ",
            )
            .map_err(|e| e.to_string())?;
        let tasks = tasks_stmt
            .query_map(params![effective_since], |row| {
                let offsets_raw: String = row.get(14)?;
                Ok(SyncTaskRow {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    notes: row.get(2)?,
                    tag: row.get(3)?,
                    estimated_sec: row.get(4)?,
                    status: row.get(5)?,
                    sort_order: row.get(6)?,
                    created_at_utc: row.get(7)?,
                    completed_at_utc: row.get(8)?,
                    due_at_utc: row.get(9)?,
                    reminder_mode: row.get(10)?,
                    reminder_count: row.get(11)?,
                    reminder_spacing_sec: row.get(12)?,
                    remind_at_due: row.get::<_, i64>(13)? != 0,
                    reminder_offsets_sec: parse_offsets_json(&offsets_raw),
                    updated_at_utc: row.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut presets_stmt = conn
            .prepare(
                "
                SELECT id, name, mode, focus_sec, short_break_sec, long_break_sec,
                       rounds_before_long, allow_overtime, is_default, sort_order, updated_at_utc
                FROM presets
                WHERE (?1 <= 0 OR updated_at_utc >= ?1)
                ORDER BY sort_order ASC, name ASC
                ",
            )
            .map_err(|e| e.to_string())?;
        let presets = presets_stmt
            .query_map(params![effective_since], |row| {
                Ok(SyncPresetRow {
                    preset: Preset {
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
                    },
                    updated_at_utc: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut sess_stmt = conn
            .prepare(
                "
                SELECT id, kind, mode, preset_id, cycle_group_id, round_index, planned_sec,
                       active_sec, overtime_sec, paused_sec, pause_count, idle_trimmed_sec,
                       outcome, subjective_feel, quality_score, deep_sec, longest_span_sec,
                       context_switches, started_at_utc, ended_at_utc, local_date, local_hour,
                       local_dow, source_device_id, source_platform, updated_at_utc, pickup_count
                FROM sessions
                WHERE (?1 <= 0 OR updated_at_utc >= ?1)
                ORDER BY started_at_utc ASC, id ASC
                ",
            )
            .map_err(|e| e.to_string())?;
        let sess_rows: Vec<(SessionRecord, i64)> = sess_stmt
            .query_map(params![effective_since], |row| {
                Ok((
                    SessionRecord {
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
                        source_device_id: row.get(23)?,
                        source_platform: row.get(24)?,
                        pickup_count: row.get(26)?,
                    },
                    row.get(25)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut seg_stmt = conn
            .prepare(
                "
                SELECT id, session_id, task_id, segment_type, started_at_utc, ended_at_utc, duration_sec
                FROM session_segments
                WHERE session_id = ?1
                ORDER BY started_at_utc ASC, id ASC
                ",
            )
            .map_err(|e| e.to_string())?;
        let mut act_stmt = conn
            .prepare(
                "
                SELECT id, session_id, app_exe, app_name, title_hint, classification,
                       started_at_utc, duration_sec, source_platform
                FROM activity_events
                WHERE session_id = ?1
                ORDER BY started_at_utc ASC, id ASC
                ",
            )
            .map_err(|e| e.to_string())?;

        let mut sessions = Vec::with_capacity(sess_rows.len());
        for (session, updated_at_utc) in sess_rows {
            let segments = seg_stmt
                .query_map(params![&session.id], |row| {
                    Ok(SessionSegmentRecord {
                        id: row.get(0)?,
                        session_id: row.get(1)?,
                        task_id: row.get(2)?,
                        segment_type: row.get(3)?,
                        started_at_utc: row.get(4)?,
                        ended_at_utc: row.get(5)?,
                        duration_sec: row.get(6)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            let activities = act_stmt
                .query_map(params![&session.id], |row| {
                    Ok(ActivityEventRecord {
                        id: row.get(0)?,
                        session_id: row.get(1)?,
                        app_exe: row.get(2)?,
                        app_name: row.get(3)?,
                        title_hint: row.get(4)?,
                        classification: row.get(5)?,
                        started_at_utc: row.get(6)?,
                        duration_sec: row.get(7)?,
                        source_platform: row.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            sessions.push(SyncSessionBundle {
                session,
                updated_at_utc,
                segments,
                activities,
            });
        }

        let mut settings_stmt = conn
            .prepare(
                "
                SELECT s.key, s.value, COALESCE(t.updated_at_utc, 0)
                FROM settings s
                LEFT JOIN sync_setting_timestamps t ON t.key = s.key
                ",
            )
            .map_err(|e| e.to_string())?;
        let mut shared_settings = Vec::new();
        let settings_rows = settings_stmt
            .query_map([], |row| {
                Ok(SyncSettingEntry {
                    key: row.get(0)?,
                    value: row.get(1)?,
                    updated_at_utc: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in settings_rows {
            let entry = r.map_err(|e| e.to_string())?;
            if SHARED_SETTING_KEYS.contains(&entry.key.as_str())
                && (effective_since <= 0 || entry.updated_at_utc >= effective_since)
            {
                shared_settings.push(entry);
            }
        }

        let mut tomb_stmt = conn
            .prepare(
                "
                SELECT entity_type, entity_id, deleted_at_utc, device_id
                FROM sync_tombstones
                WHERE (?1 <= 0 OR deleted_at_utc >= ?1)
                ORDER BY deleted_at_utc ASC
                ",
            )
            .map_err(|e| e.to_string())?;
        let tombstones = tomb_stmt
            .query_map(params![effective_since], |row| {
                Ok(SyncTombstone {
                    entity_type: row.get(0)?,
                    entity_id: row.get(1)?,
                    deleted_at_utc: row.get(2)?,
                    device_id: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        Ok(SyncDeltaBatch {
            server_now_utc,
            tasks,
            presets,
            sessions,
            shared_settings,
            tombstones,
        })
    })
}

pub fn apply_delta_batch(
    db: &Database,
    batch: &SyncDeltaBatch,
    now_utc: i64,
) -> Result<ApplyDeltaResult, String> {
    db.with_conn(|conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;

        let mut result = ApplyDeltaResult::default();
        let mut touched_dates: HashSet<String> = HashSet::new();

        // 1. Tombstones
        for t in &batch.tombstones {
            if t.entity_type != "task" && t.entity_type != "preset" && t.entity_type != "session" {
                continue;
            }
            if t.entity_type == "preset" && BUILTIN_PRESET_IDS.contains(&t.entity_id.as_str()) {
                continue;
            }
            tx.execute(
                "
                INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at_utc, device_id)
                VALUES (?1, ?2, ?3, ?4)
                ON CONFLICT(entity_type, entity_id) DO UPDATE SET
                    deleted_at_utc = excluded.deleted_at_utc,
                    device_id = excluded.device_id
                WHERE excluded.deleted_at_utc > sync_tombstones.deleted_at_utc
                ",
                params![t.entity_type, t.entity_id, t.deleted_at_utc, t.device_id],
            )
            .map_err(|e| e.to_string())?;

            match t.entity_type.as_str() {
                "task" => {
                    let local_ts: Option<i64> = tx
                        .query_row(
                            "SELECT updated_at_utc FROM tasks WHERE id = ?1",
                            params![&t.entity_id],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if let Some(ts) = local_ts {
                        if ts <= t.deleted_at_utc {
                            tx.execute("DELETE FROM tasks WHERE id = ?1", params![&t.entity_id])
                                .map_err(|e| e.to_string())?;
                            result.tasks_changed = true;
                        }
                    }
                }
                "preset" => {
                    let local_row: Option<(i64, i64)> = tx
                        .query_row(
                            "SELECT updated_at_utc, is_default FROM presets WHERE id = ?1",
                            params![&t.entity_id],
                            |row| Ok((row.get(0)?, row.get(1)?)),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if let Some((ts, is_def)) = local_row {
                        if ts <= t.deleted_at_utc {
                            tx.execute("DELETE FROM presets WHERE id = ?1", params![&t.entity_id])
                                .map_err(|e| e.to_string())?;
                            if is_def != 0 {
                                tx.execute(
                                    "UPDATE presets SET is_default = 1 WHERE id = 'preset_25_5'",
                                    [],
                                )
                                .map_err(|e| e.to_string())?;
                            }
                            result.presets_changed = true;
                        }
                    }
                }
                "session" => {
                    let local_row: Option<(i64, String)> = tx
                        .query_row(
                            "SELECT updated_at_utc, local_date FROM sessions WHERE id = ?1",
                            params![&t.entity_id],
                            |row| Ok((row.get(0)?, row.get(1)?)),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if let Some((ts, local_date)) = local_row {
                        if ts <= t.deleted_at_utc {
                            tx.execute(
                                "DELETE FROM sessions WHERE id = ?1",
                                params![&t.entity_id],
                            )
                            .map_err(|e| e.to_string())?;
                            touched_dates.insert(local_date);
                            result.sessions_changed = true;
                        }
                    }
                }
                _ => {}
            }
        }

        // 2. Presets
        for row in &batch.presets {
            let tomb_ts: Option<i64> = tx
                .query_row(
                    "SELECT deleted_at_utc FROM sync_tombstones WHERE entity_type = 'preset' AND entity_id = ?1",
                    params![&row.preset.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(del_ts) = tomb_ts {
                if del_ts >= row.updated_at_utc {
                    continue;
                }
                tx.execute(
                    "DELETE FROM sync_tombstones WHERE entity_type = 'preset' AND entity_id = ?1",
                    params![&row.preset.id],
                )
                .map_err(|e| e.to_string())?;
            }

            let local_ts: Option<i64> = tx
                .query_row(
                    "SELECT updated_at_utc FROM presets WHERE id = ?1",
                    params![&row.preset.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(ts) = local_ts {
                if row.updated_at_utc <= ts {
                    continue;
                }
            }

            let effective_is_default = if row.preset.is_default {
                let newer_local_default: bool = tx
                    .query_row(
                        "SELECT 1 FROM presets WHERE is_default = 1 AND id != ?1 AND updated_at_utc > ?2 LIMIT 1",
                        params![&row.preset.id, row.updated_at_utc],
                        |_| Ok(true),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .unwrap_or(false);
                if newer_local_default {
                    false
                } else {
                    tx.execute("UPDATE presets SET is_default = 0 WHERE id != ?1", params![&row.preset.id])
                        .map_err(|e| e.to_string())?;
                    true
                }
            } else {
                false
            };

            let rounds = row.preset.rounds_before_long.clamp(2, 12);
            tx.execute(
                "
                INSERT INTO presets (
                    id, name, mode, focus_sec, short_break_sec, long_break_sec,
                    rounds_before_long, allow_overtime, is_default, sort_order, updated_at_utc
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    mode = excluded.mode,
                    focus_sec = excluded.focus_sec,
                    short_break_sec = excluded.short_break_sec,
                    long_break_sec = excluded.long_break_sec,
                    rounds_before_long = excluded.rounds_before_long,
                    allow_overtime = excluded.allow_overtime,
                    is_default = excluded.is_default,
                    sort_order = excluded.sort_order,
                    updated_at_utc = excluded.updated_at_utc
                ",
                params![
                    row.preset.id,
                    row.preset.name,
                    row.preset.mode,
                    row.preset.focus_sec,
                    row.preset.short_break_sec,
                    row.preset.long_break_sec,
                    rounds,
                    if row.preset.allow_overtime { 1 } else { 0 },
                    if effective_is_default { 1 } else { 0 },
                    row.preset.sort_order,
                    row.updated_at_utc,
                ],
            )
            .map_err(|e| e.to_string())?;
            result.presets_changed = true;
        }

        // 3. Tasks
        for t in &batch.tasks {
            let tomb_ts: Option<i64> = tx
                .query_row(
                    "SELECT deleted_at_utc FROM sync_tombstones WHERE entity_type = 'task' AND entity_id = ?1",
                    params![&t.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(del_ts) = tomb_ts {
                if del_ts >= t.updated_at_utc {
                    continue;
                }
                tx.execute(
                    "DELETE FROM sync_tombstones WHERE entity_type = 'task' AND entity_id = ?1",
                    params![&t.id],
                )
                .map_err(|e| e.to_string())?;
            }

            let local_ts: Option<i64> = tx
                .query_row(
                    "SELECT updated_at_utc FROM tasks WHERE id = ?1",
                    params![&t.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(ts) = local_ts {
                if t.updated_at_utc <= ts {
                    continue;
                }
            }

            let mode = normalize_reminder_mode(&t.reminder_mode);
            let count = t.reminder_count.clamp(0, 10);
            let spacing = t.reminder_spacing_sec.clamp(60, 604_800);
            let mut clean_offsets: Vec<i64> = t
                .reminder_offsets_sec
                .iter()
                .copied()
                .filter(|&v| (0..=2_592_000).contains(&v))
                .collect();
            clean_offsets.sort_unstable_by(|a, b| b.cmp(a));
            clean_offsets.dedup();
            let offsets_json =
                serde_json::to_string(&clean_offsets).unwrap_or_else(|_| "[]".to_string());

            tx.execute(
                "
                INSERT INTO tasks (
                    id, title, notes, tag, estimated_sec, status, sort_order,
                    created_at_utc, completed_at_utc, due_at_utc, reminder_mode,
                    reminder_count, reminder_spacing_sec, remind_at_due,
                    reminder_offsets_json, updated_at_utc
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
                ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    notes = excluded.notes,
                    tag = excluded.tag,
                    estimated_sec = excluded.estimated_sec,
                    status = excluded.status,
                    sort_order = excluded.sort_order,
                    created_at_utc = excluded.created_at_utc,
                    completed_at_utc = excluded.completed_at_utc,
                    due_at_utc = excluded.due_at_utc,
                    reminder_mode = excluded.reminder_mode,
                    reminder_count = excluded.reminder_count,
                    reminder_spacing_sec = excluded.reminder_spacing_sec,
                    remind_at_due = excluded.remind_at_due,
                    reminder_offsets_json = excluded.reminder_offsets_json,
                    updated_at_utc = excluded.updated_at_utc
                ",
                params![
                    t.id,
                    t.title,
                    t.notes,
                    t.tag,
                    t.estimated_sec,
                    t.status,
                    t.sort_order,
                    t.created_at_utc,
                    t.completed_at_utc,
                    t.due_at_utc,
                    &mode,
                    count,
                    spacing,
                    if t.remind_at_due { 1 } else { 0 },
                    &offsets_json,
                    t.updated_at_utc,
                ],
            )
            .map_err(|e| e.to_string())?;

            let custom_only: Vec<i64> = clean_offsets.into_iter().filter(|&v| v >= 60).collect();
            sync_task_reminders_conn(
                &tx,
                &t.id,
                &t.status,
                t.due_at_utc,
                &mode,
                count,
                spacing,
                t.remind_at_due,
                &custom_only,
                now_utc,
            )?;
            result.tasks_changed = true;
        }

        // 4. Sessions
        for bundle in &batch.sessions {
            let s = &bundle.session;
            let tomb_ts: Option<i64> = tx
                .query_row(
                    "SELECT deleted_at_utc FROM sync_tombstones WHERE entity_type = 'session' AND entity_id = ?1",
                    params![&s.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(del_ts) = tomb_ts {
                if del_ts >= bundle.updated_at_utc {
                    continue;
                }
                tx.execute(
                    "DELETE FROM sync_tombstones WHERE entity_type = 'session' AND entity_id = ?1",
                    params![&s.id],
                )
                .map_err(|e| e.to_string())?;
            }

            let local_row: Option<(i64, String)> = tx
                .query_row(
                    "SELECT updated_at_utc, local_date FROM sessions WHERE id = ?1",
                    params![&s.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some((ts, old_date)) = local_row {
                if bundle.updated_at_utc <= ts {
                    continue;
                }
                touched_dates.insert(old_date);
            }

            let safe_preset_id: Option<&str> = match s.preset_id.as_deref() {
                Some(pid) => {
                    let exists: bool = tx
                        .query_row("SELECT 1 FROM presets WHERE id = ?1", params![pid], |_| Ok(true))
                        .optional()
                        .map_err(|e| e.to_string())?
                        .unwrap_or(false);
                    if exists {
                        Some(pid)
                    } else {
                        None
                    }
                }
                None => None,
            };

            tx.execute(
                "
                INSERT INTO sessions (
                    id, kind, mode, preset_id, cycle_group_id, round_index, planned_sec,
                    active_sec, overtime_sec, paused_sec, pause_count, idle_trimmed_sec,
                    outcome, subjective_feel, quality_score, deep_sec, longest_span_sec,
                    context_switches, started_at_utc, ended_at_utc, local_date, local_hour,
                    local_dow, source_device_id, source_platform, updated_at_utc, pickup_count
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27)
                ON CONFLICT(id) DO UPDATE SET
                    kind = excluded.kind,
                    mode = excluded.mode,
                    preset_id = excluded.preset_id,
                    cycle_group_id = excluded.cycle_group_id,
                    round_index = excluded.round_index,
                    planned_sec = excluded.planned_sec,
                    active_sec = excluded.active_sec,
                    overtime_sec = excluded.overtime_sec,
                    paused_sec = excluded.paused_sec,
                    pause_count = excluded.pause_count,
                    idle_trimmed_sec = excluded.idle_trimmed_sec,
                    outcome = excluded.outcome,
                    subjective_feel = excluded.subjective_feel,
                    quality_score = excluded.quality_score,
                    deep_sec = excluded.deep_sec,
                    longest_span_sec = excluded.longest_span_sec,
                    context_switches = excluded.context_switches,
                    started_at_utc = excluded.started_at_utc,
                    ended_at_utc = excluded.ended_at_utc,
                    local_date = excluded.local_date,
                    local_hour = excluded.local_hour,
                    local_dow = excluded.local_dow,
                    source_device_id = excluded.source_device_id,
                    source_platform = excluded.source_platform,
                    updated_at_utc = excluded.updated_at_utc,
                    -- An older app sends no count, which must not erase the stored one
                    pickup_count = NULLIF(MAX(COALESCE(excluded.pickup_count, -1), COALESCE(sessions.pickup_count, -1)), -1)
                ",
                params![
                    s.id,
                    s.kind,
                    s.mode,
                    safe_preset_id,
                    s.cycle_group_id,
                    s.round_index,
                    s.planned_sec,
                    s.active_sec,
                    s.overtime_sec,
                    s.paused_sec,
                    s.pause_count,
                    s.idle_trimmed_sec,
                    s.outcome,
                    s.subjective_feel,
                    s.quality_score,
                    s.deep_sec,
                    s.longest_span_sec,
                    s.context_switches,
                    s.started_at_utc,
                    s.ended_at_utc,
                    s.local_date,
                    s.local_hour,
                    s.local_dow,
                    s.source_device_id,
                    s.source_platform,
                    bundle.updated_at_utc,
                    s.pickup_count,
                ],
            )
            .map_err(|e| format!("Failed applying synced session: {e}"))?;

            tx.execute(
                "DELETE FROM session_segments WHERE session_id = ?1",
                params![&s.id],
            )
            .map_err(|e| e.to_string())?;
            for seg in &bundle.segments {
                let safe_task_id: Option<&str> = match seg.task_id.as_deref() {
                    Some(tid) => {
                        let exists: bool = tx
                            .query_row("SELECT 1 FROM tasks WHERE id = ?1", params![tid], |_| Ok(true))
                            .optional()
                            .map_err(|e| e.to_string())?
                            .unwrap_or(false);
                        if exists {
                            Some(tid)
                        } else {
                            None
                        }
                    }
                    None => None,
                };
                tx.execute(
                    "
                    INSERT INTO session_segments (session_id, task_id, segment_type, started_at_utc, ended_at_utc, duration_sec)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                    ",
                    params![
                        &s.id,
                        safe_task_id,
                        seg.segment_type,
                        seg.started_at_utc,
                        seg.ended_at_utc,
                        seg.duration_sec,
                    ],
                )
                .map_err(|e| format!("Failed applying synced segment: {e}"))?;
            }

            tx.execute(
                "DELETE FROM activity_events WHERE session_id = ?1",
                params![&s.id],
            )
            .map_err(|e| e.to_string())?;
            for act in &bundle.activities {
                if act.duration_sec <= 0 {
                    continue;
                }
                let act_platform = act
                    .source_platform
                    .as_deref()
                    .or(s.source_platform.as_deref())
                    .unwrap_or("windows");
                tx.execute(
                    "
                    INSERT INTO activity_events (session_id, app_exe, app_name, title_hint, classification, started_at_utc, duration_sec, source_platform)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                    ",
                    params![
                        &s.id,
                        act.app_exe,
                        act.app_name,
                        act.title_hint,
                        act.classification,
                        act.started_at_utc,
                        act.duration_sec,
                        act_platform,
                    ],
                )
                .map_err(|e| format!("Failed applying synced activity event: {e}"))?;
            }

            touched_dates.insert(s.local_date.clone());
            result.sessions_changed = true;
        }

        // 5. Shared settings
        for entry in &batch.shared_settings {
            if !SHARED_SETTING_KEYS.contains(&entry.key.as_str()) {
                continue;
            }
            let local_ts: i64 = tx
                .query_row(
                    "SELECT updated_at_utc FROM sync_setting_timestamps WHERE key = ?1",
                    params![&entry.key],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or(0);
            if entry.updated_at_utc > local_ts {
                tx.execute(
                    "
                    INSERT INTO settings (key, value)
                    VALUES (?1, ?2)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                    ",
                    params![&entry.key, &entry.value],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "
                    INSERT INTO sync_setting_timestamps (key, updated_at_utc)
                    VALUES (?1, ?2)
                    ON CONFLICT(key) DO UPDATE SET updated_at_utc = excluded.updated_at_utc
                    ",
                    params![&entry.key, entry.updated_at_utc],
                )
                .map_err(|e| e.to_string())?;
                if entry.key == "phone_distraction_guard" {
                    let meta_val = if matches!(
                        entry.value.trim().to_ascii_lowercase().as_str(),
                        "false" | "0"
                    ) {
                        "0"
                    } else {
                        "1"
                    };
                    tx.execute(
                        "
                        INSERT INTO sync_meta (key, value)
                        VALUES ('phone_distraction_guard', ?1)
                        ON CONFLICT(key) DO UPDATE SET value = excluded.value
                        ",
                        params![meta_val],
                    )
                    .map_err(|e| e.to_string())?;
                }
                result.settings_changed = true;
            }
        }

        // 6. Recompute affected daily rollups
        for date in &touched_dates {
            recompute_daily_rollup_tx(&tx, date)?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(result)
    })
}

pub fn apply_remote_reminder_action(
    db: &Database,
    task_id: &str,
    action: &str,
    snooze_until_utc: Option<i64>,
    now_utc: i64,
) -> Result<bool, String> {
    match action {
        "dismiss" => db.with_conn(|conn| {
            let updated = conn
                .execute(
                    "UPDATE task_reminders SET fired_at_utc = ?2 WHERE task_id = ?1 AND fired_at_utc IS NULL",
                    params![task_id, now_utc],
                )
                .map_err(|e| e.to_string())?;
            Ok(updated > 0)
        }),
        "snooze" => db.with_conn(|conn| {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            let updated = tx
                .execute(
                    "UPDATE task_reminders SET fired_at_utc = ?2 WHERE task_id = ?1 AND fired_at_utc IS NULL",
                    params![task_id, now_utc],
                )
                .map_err(|e| e.to_string())?;
            let mut inserted = false;
            if let Some(fire_at) = snooze_until_utc {
                if fire_at > now_utc - 30 {
                    tx.execute(
                        "INSERT INTO task_reminders (task_id, fire_at_utc, offset_sec, fired_at_utc) VALUES (?1, ?2, 0, NULL)",
                        params![task_id, fire_at],
                    )
                    .map_err(|e| e.to_string())?;
                    inserted = true;
                }
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(updated > 0 || inserted)
        }),
        _ => Ok(false),
    }
}
