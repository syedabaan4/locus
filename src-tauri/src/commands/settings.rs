use crate::db::queries::{
    delete_app_rule, export_all_json, export_sessions_csv, get_settings, list_app_rules,
    save_settings, set_app_classification, upsert_app_rule,
};
use crate::models::{AppRule, AppSettings};
use crate::state::AppState;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_autostart::ManagerExt;

#[tauri::command]
pub fn fetch_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    get_settings(&state.db)
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    save_settings(&state.db, &settings)?;

    // Sync Windows autostart registry via plugin if toggled
    let autostart = app.autolaunch();
    if settings.autostart_enabled {
        let _ = autostart.enable();
    } else {
        let _ = autostart.disable();
    }

    if let Ok(mut guard) = state.timer.lock() {
        guard.settings = settings.clone();
    }
    state.emit_snapshot(&app);
    let _ = app.emit("locus:settings-changed", &settings);
    Ok(settings)
}

#[tauri::command]
pub fn get_app_rules(state: State<'_, AppState>) -> Result<Vec<AppRule>, String> {
    list_app_rules(&state.db)
}

#[tauri::command]
pub fn save_app_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule: AppRule,
) -> Result<AppRule, String> {
    let saved = upsert_app_rule(&state.db, rule)?;
    if let Ok(mut guard) = state.timer.lock() {
        guard.refresh_config(&state.db);
    }
    let _ = app.emit("locus:activity-changed", ());
    Ok(saved)
}

#[tauri::command]
pub fn reclassify_app(
    app: AppHandle,
    state: State<'_, AppState>,
    app_exe: String,
    display_label: Option<String>,
    classification: String,
) -> Result<(), String> {
    set_app_classification(&state.db, &app_exe, display_label, &classification)?;
    if let Ok(mut guard) = state.timer.lock() {
        guard.refresh_config(&state.db);
        if let Some(ref mut act) = guard.current_activity {
            if act.app_exe == app_exe.to_lowercase() {
                act.classification = classification.clone();
            }
        }
        for act in &mut guard.activities {
            if act.app_exe == app_exe.to_lowercase() {
                act.classification = classification.clone();
            }
        }
    }
    state.emit_snapshot(&app);
    let _ = app.emit("locus:activity-changed", ());
    Ok(())
}

#[tauri::command]
pub fn remove_app_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Result<(), String> {
    delete_app_rule(&state.db, id)?;
    if let Ok(mut guard) = state.timer.lock() {
        guard.refresh_config(&state.db);
    }
    let _ = app.emit("locus:activity-changed", ());
    Ok(())
}

#[tauri::command]
pub fn export_data(state: State<'_, AppState>, format: String) -> Result<String, String> {
    let content = match format.as_str() {
        "csv" => export_sessions_csv(&state.db)?,
        _ => export_all_json(&state.db)?,
    };
    let ext = if format == "csv" { "csv" } else { "json" };
    let filename = format!(
        "locus-export-{}.{ext}",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    );
    let out_dir = std::env::var_os("USERPROFILE")
        .map(|p| std::path::PathBuf::from(p).join("Downloads"))
        .unwrap_or_else(|| state.db.data_dir().to_path_buf());
    let _ = std::fs::create_dir_all(&out_dir);
    let full_path = out_dir.join(filename);
    std::fs::write(&full_path, content).map_err(|e| format!("Failed writing export: {e}"))?;
    Ok(full_path.to_string_lossy().to_string())
}
