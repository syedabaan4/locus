use crate::db::queries::{
    delete_preset, get_default_preset, get_presets, set_session_subjective_feel, upsert_preset,
};
use crate::models::{Preset, TimerPhase, TimerSnapshot};
use crate::state::AppState;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub fn get_timer_state(state: State<'_, AppState>) -> Result<TimerSnapshot, String> {
    state.current_snapshot()
}

#[tauri::command]
pub fn start_focus(
    app: AppHandle,
    state: State<'_, AppState>,
    preset_id: Option<String>,
    task_id: Option<String>,
) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.start_focus(&state.db, preset_id, task_id, now_u, now_utc)?
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.current_snapshot()
}

#[tauri::command]
pub fn pause_timer(app: AppHandle, state: State<'_, AppState>) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.pause(&state.db, now_u, now_utc)
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.current_snapshot()
}

#[tauri::command]
pub fn resume_timer(app: AppHandle, state: State<'_, AppState>) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.resume(&state.db, now_u, now_utc)
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.current_snapshot()
}

#[tauri::command]
pub fn toggle_pause(app: AppHandle, state: State<'_, AppState>) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        match guard.phase {
            TimerPhase::Idle => guard.start_focus(&state.db, None, None, now_u, now_utc)?,
            TimerPhase::Paused => guard.resume(&state.db, now_u, now_utc),
            TimerPhase::RunningFocus | TimerPhase::OvertimeFocus | TimerPhase::RunningBreak => {
                guard.pause(&state.db, now_u, now_utc)
            }
            TimerPhase::AwayPrompt => Vec::new(),
        }
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.current_snapshot()
}

#[tauri::command]
pub fn stop_timer(app: AppHandle, state: State<'_, AppState>) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.stop_and_end_cycle(&state.db, now_u, now_utc)?
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.sync.notify_local_data_changed();
    let _ = app.emit("locus:tasks-changed", ());
    let _ = app.emit("locus:activity-changed", ());
    let _ = app.emit("locus:sessions-changed", ());
    state.current_snapshot()
}

#[tauri::command]
pub fn discard_session(app: AppHandle, state: State<'_, AppState>) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.discard_session(&state.db, now_u, now_utc)
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    let _ = app.emit("locus:activity-changed", ());
    state.current_snapshot()
}

#[tauri::command]
pub fn restore_discarded_session(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.restore_discarded_session(&state.db, now_u, now_utc)
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    let _ = app.emit("locus:activity-changed", ());
    state.current_snapshot()
}

#[tauri::command]
pub fn start_break_now(app: AppHandle, state: State<'_, AppState>) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.transition_overtime_to_break(&state.db, now_u, now_utc)?
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.sync.notify_local_data_changed();
    let _ = app.emit("locus:tasks-changed", ());
    let _ = app.emit("locus:sessions-changed", ());
    state.current_snapshot()
}

#[tauri::command]
pub fn skip_break(app: AppHandle, state: State<'_, AppState>) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.finish_break_and_start_next(&state.db, now_u, now_utc)?
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.sync.notify_local_data_changed();
    let _ = app.emit("locus:sessions-changed", ());
    state.current_snapshot()
}

#[tauri::command]
pub fn dismiss_break_complete(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TimerSnapshot, String> {
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.dismiss_break_complete()
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.current_snapshot()
}

#[tauri::command]
pub fn resolve_away(
    app: AppHandle,
    state: State<'_, AppState>,
    action: String,
) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    let now_utc = state.now_utc();
    let fx = {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.resolve_away(&state.db, &action, now_u, now_utc)?
    };
    state.handle_side_effects(&app, fx);
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.sync.notify_local_data_changed();
    let _ = app.emit("locus:tasks-changed", ());
    let _ = app.emit("locus:activity-changed", ());
    let _ = app.emit("locus:sessions-changed", ());
    state.current_snapshot()
}

#[tauri::command]
pub fn select_preset(
    app: AppHandle,
    state: State<'_, AppState>,
    preset_id: String,
) -> Result<TimerSnapshot, String> {
    {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.select_preset(&state.db, &preset_id)?;
    }
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.current_snapshot()
}

#[tauri::command]
pub fn set_rounds(
    app: AppHandle,
    state: State<'_, AppState>,
    rounds: i64,
) -> Result<TimerSnapshot, String> {
    let now_u = state.now_unbiased_ms();
    {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.set_rounds(&state.db, rounds, now_u)?;
    }
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.current_snapshot()
}

#[tauri::command]
pub fn set_active_task(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: Option<String>,
) -> Result<TimerSnapshot, String> {
    let now_utc = state.now_utc();
    {
        let mut guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.set_active_task(&state.db, task_id, now_utc)?;
    }
    state.emit_snapshot(&app);
    state.sync.broadcast_local_timer_state(true);
    state.current_snapshot()
}

#[tauri::command]
pub fn submit_subjective_feel(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    feel: i64,
) -> Result<(), String> {
    set_session_subjective_feel(&state.db, &session_id, feel.clamp(1, 3))?;
    if let Ok(mut guard) = state.timer.lock() {
        guard.show_feel_prompt_until_utc = None;
    }
    state.emit_snapshot(&app);
    state.sync.notify_local_data_changed();
    Ok(())
}

#[tauri::command]
pub fn list_presets(state: State<'_, AppState>) -> Result<Vec<Preset>, String> {
    get_presets(&state.db)
}

#[tauri::command]
pub fn save_preset(
    app: AppHandle,
    state: State<'_, AppState>,
    preset: Preset,
) -> Result<Preset, String> {
    let saved = upsert_preset(&state.db, preset)?;
    if let Ok(mut guard) = state.timer.lock() {
        if guard.preset.id == saved.id || saved.is_default {
            guard.preset = saved.clone();
        }
    }
    state.emit_snapshot(&app);
    state.sync.notify_local_data_changed();
    Ok(saved)
}

#[tauri::command]
pub fn remove_preset(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    delete_preset(&state.db, &id)?;
    let mut changed_active = false;
    if let Ok(mut guard) = state.timer.lock() {
        if guard.preset.id == id {
            if let Ok(fallback) = get_default_preset(&state.db) {
                guard.preset = fallback;
                if guard.phase == TimerPhase::Idle {
                    guard.round_index = 1;
                }
                changed_active = true;
            }
        }
    }
    if changed_active {
        state.emit_snapshot(&app);
    }
    state.sync.notify_local_data_changed();
    Ok(())
}
