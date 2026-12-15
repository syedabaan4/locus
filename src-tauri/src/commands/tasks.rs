use crate::db::queries::{
    create_task, delete_task, list_tasks, reorder_tasks,
    set_task_deadline as db_set_task_deadline, snooze_task_reminder as db_snooze_task_reminder,
    update_task,
};
use crate::models::TaskItem;
use crate::state::AppState;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub fn get_tasks(
    state: State<'_, AppState>,
    status: Option<String>,
) -> Result<Vec<TaskItem>, String> {
    list_tasks(&state.db, status.as_deref())
}

#[tauri::command]
pub fn add_task(
    app: AppHandle,
    state: State<'_, AppState>,
    title: String,
    tag: Option<String>,
    estimated_sec: Option<i64>,
    status: Option<String>,
) -> Result<TaskItem, String> {
    let item = create_task(&state.db, &title, tag, estimated_sec, status)?;
    let _ = app.emit("locus:tasks-changed", ());
    state.sync.notify_local_data_changed();
    Ok(item)
}

#[tauri::command]
pub fn edit_task(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    title: Option<String>,
    notes: Option<String>,
    tag: Option<Option<String>>,
    estimated_sec: Option<Option<i64>>,
    status: Option<String>,
) -> Result<TaskItem, String> {
    let item = update_task(&state.db, &id, title, notes, tag, estimated_sec, status)?;
    if let Ok(mut guard) = state.timer.lock() {
        if guard.active_task_id.as_deref() == Some(id.as_str()) {
            guard.active_task_title = Some(item.title.clone());
        }
    }
    state.emit_snapshot(&app);
    let _ = app.emit("locus:tasks-changed", ());
    if item.status == "done" {
        state.sync.notify_reminder_action(&id, "dismiss", None);
    }
    state.sync.notify_local_data_changed();
    Ok(item)
}

#[tauri::command]
pub fn set_task_deadline(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    due_at_utc: Option<i64>,
    reminder_mode: String,
    reminder_count: i64,
    reminder_spacing_sec: i64,
    remind_at_due: bool,
    reminder_offsets_sec: Vec<i64>,
) -> Result<TaskItem, String> {
    let now_utc = state.now_utc();
    let item = db_set_task_deadline(
        &state.db,
        &id,
        due_at_utc,
        &reminder_mode,
        reminder_count,
        reminder_spacing_sec,
        remind_at_due,
        &reminder_offsets_sec,
        now_utc,
    )?;
    let _ = app.emit("locus:tasks-changed", ());
    state.sync.notify_local_data_changed();
    Ok(item)
}

#[tauri::command]
pub fn snooze_task_reminder(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    snooze_sec: i64,
) -> Result<(), String> {
    let now_utc = state.now_utc();
    db_snooze_task_reminder(&state.db, &id, snooze_sec, now_utc)?;
    let _ = app.emit("locus:tasks-changed", ());
    state.sync.notify_reminder_action(
        &id,
        "snooze",
        Some(now_utc + snooze_sec.clamp(60, 86_400)),
    );
    Ok(())
}

#[tauri::command]
pub fn reorder_task_list(
    app: AppHandle,
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
) -> Result<(), String> {
    reorder_tasks(&state.db, &ordered_ids)?;
    let _ = app.emit("locus:tasks-changed", ());
    state.sync.notify_local_data_changed();
    Ok(())
}

#[tauri::command]
pub fn remove_task(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    delete_task(&state.db, &id)?;
    if let Ok(mut guard) = state.timer.lock() {
        if guard.active_task_id.as_deref() == Some(id.as_str()) {
            guard.active_task_id = None;
            guard.active_task_title = None;
        }
    }
    state.emit_snapshot(&app);
    let _ = app.emit("locus:tasks-changed", ());
    state.sync.notify_local_data_changed();
    Ok(())
}
