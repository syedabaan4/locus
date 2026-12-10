use crate::db::queries::{create_task, delete_task, list_tasks, reorder_tasks, update_task};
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
    Ok(item)
}

#[tauri::command]
pub fn reorder_task_list(
    app: AppHandle,
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
) -> Result<(), String> {
    reorder_tasks(&state.db, &ordered_ids)?;
    let _ = app.emit("locus:tasks-changed", ());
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
    Ok(())
}
