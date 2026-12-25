use crate::db::queries::{
    delete_app_rule, export_all_json, export_sessions_csv, get_settings, list_app_rules,
    normalize_reminder_mode, normalize_theme, save_settings, set_app_classification,
    upsert_app_rule,
};
use crate::models::{AppRule, AppSettings};
use crate::state::AppState;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;

#[cfg(target_os = "windows")]
use crate::platform::windows::overlay;

#[tauri::command]
pub fn fetch_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    get_settings(&state.db)
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    settings.pill_scale = if settings.pill_scale.is_finite() {
        settings.pill_scale.clamp(0.85, 1.4)
    } else {
        1.0
    };
    settings.notch_scale = if settings.notch_scale.is_finite() {
        settings.notch_scale.clamp(0.7, 2.0)
    } else {
        1.0
    };
    if settings.idle_pill_style != "orb" {
        settings.idle_pill_style = "notch".to_string();
    }
    settings.default_reminder_mode = normalize_reminder_mode(&settings.default_reminder_mode);
    settings.default_reminder_count = settings.default_reminder_count.clamp(0, 10);
    settings.default_reminder_spacing_sec =
        settings.default_reminder_spacing_sec.clamp(60, 604_800);
    settings
        .default_reminder_offsets_sec
        .retain(|&v| (60..=2_592_000).contains(&v));
    settings
        .default_reminder_offsets_sec
        .sort_unstable_by(|a, b| b.cmp(a));
    settings.default_reminder_offsets_sec.dedup();
    settings.default_reminder_offsets_sec.truncate(10);
    settings.theme = normalize_theme(&settings.theme);
    save_settings(&state.db, &settings)?;

    let prev_autostart = state
        .timer
        .lock()
        .ok()
        .map(|g| g.settings.autostart_enabled);
    if prev_autostart != Some(settings.autostart_enabled) {
        let autostart = app.autolaunch();
        if settings.autostart_enabled {
            let _ = autostart.enable();
        } else {
            let _ = autostart.disable();
        }
    }

    state
        .pill_scale_pct
        .store((settings.pill_scale * 100.0).round() as i32, Ordering::Relaxed);
    state
        .notch_scale_pct
        .store((settings.notch_scale * 100.0).round() as i32, Ordering::Relaxed);

    if let Some(popover) = app.get_webview_window("popover") {
        if popover.is_visible().unwrap_or(false) {
            let offset = state.pill_offset_x.load(Ordering::Relaxed);
            #[cfg(target_os = "windows")]
            overlay::position_popover_window(&popover, offset, settings.pill_scale);
        }
    }

    if let Some(dashboard) = app.get_webview_window("dashboard") {
        let native_theme = match settings.theme.as_str() {
            "light" => Some(tauri::Theme::Light),
            "dark" => Some(tauri::Theme::Dark),
            _ => None,
        };
        let _ = dashboard.set_theme(native_theme);
    }

    if let Ok(mut guard) = state.timer.lock() {
        guard.settings = settings.clone();
    }
    state.emit_snapshot(&app);
    let _ = app.emit("locus:settings-changed", &settings);
    state.sync.notify_local_data_changed();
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
    scope: Option<String>,
) -> Result<(), String> {
    let now_u = state.now_unbiased_ms();
    match scope.as_deref().unwrap_or("always") {
        "session" => {
            let label = display_label.unwrap_or_else(|| app_exe.clone());
            if let Ok(mut guard) = state.timer.lock() {
                guard.apply_session_override(&state.db, &app_exe, &label, &classification, now_u);
            }
        }
        "reset" => {
            let label = display_label.unwrap_or_else(|| app_exe.clone());
            if let Ok(mut guard) = state.timer.lock() {
                guard.reset_session_override(&state.db, &app_exe, &label, now_u);
            }
        }
        _ => {
            set_app_classification(&state.db, &app_exe, display_label.clone(), &classification)?;
            if let Ok(mut guard) = state.timer.lock() {
                guard.refresh_config(&state.db);
                guard.apply_default_classification_to_live(
                    &state.db,
                    &app_exe,
                    display_label.as_deref(),
                    &classification,
                    now_u,
                );
            }
        }
    }
    state.emit_snapshot(&app);
    let _ = app.emit("locus:activity-changed", ());
    state.sync.broadcast_live_activity(true);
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

/// Where exports and pictures go: the user's Downloads folder.
fn downloads_dir(state: &AppState) -> std::path::PathBuf {
    let dir = std::env::var_os("USERPROFILE")
        .map(|p| std::path::PathBuf::from(p).join("Downloads"))
        .unwrap_or_else(|| state.db.data_dir().to_path_buf());
    let _ = std::fs::create_dir_all(&dir);
    dir
}

#[tauri::command]
pub fn save_week_picture(
    state: State<'_, AppState>,
    week_start: String,
    png_base64: String,
) -> Result<String, String> {
    let path = write_week_picture(&downloads_dir(&state), &week_start, &png_base64)?;
    Ok(path.to_string_lossy().to_string())
}

const MAX_PICTURE_BYTES: usize = 30 * 1024 * 1024;

/// Writes "Locus week 2026-12-21.png" into `dir`, numbered if that name is taken.
pub(crate) fn write_week_picture(
    dir: &std::path::Path,
    week_start: &str,
    png_base64: &str,
) -> Result<std::path::PathBuf, String> {
    use base64::Engine;
    use std::io::Write;

    let date = chrono::NaiveDate::parse_from_str(week_start, "%Y-%m-%d")
        .map_err(|e| format!("Invalid week_start date: {e}"))?
        .format("%Y-%m-%d");
    if png_base64.len() > MAX_PICTURE_BYTES / 3 * 4 + 4 {
        return Err("The picture is too large".to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(png_base64)
        .map_err(|e| format!("Failed reading the picture: {e}"))?;
    if bytes.len() > MAX_PICTURE_BYTES {
        return Err("The picture is too large".to_string());
    }
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("The picture is not a PNG".to_string());
    }

    for n in 1..1000 {
        let name = match n {
            1 => format!("Locus week {date}.png"),
            _ => format!("Locus week {date} ({n}).png"),
        };
        let path = dir.join(name);
        // create_new fails if the file exists, so nothing is ever overwritten
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(&bytes)
                    .map_err(|e| format!("Failed writing the picture: {e}"))?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Failed writing the picture: {e}")),
        }
    }
    Err("Too many pictures of this week in Downloads".to_string())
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
    let out_dir = downloads_dir(&state);
    let full_path = out_dir.join(filename);
    std::fs::write(&full_path, content).map_err(|e| format!("Failed writing export: {e}"))?;
    Ok(full_path.to_string_lossy().to_string())
}
