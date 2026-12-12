use crate::models::{UpdateInfo, UpdateProgressEvent};
use crate::state::AppState;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::UpdaterExt;

#[tauri::command]
pub fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub fn get_cached_update(state: State<'_, AppState>) -> Option<UpdateInfo> {
    state.pending_update.lock().ok().and_then(|g| g.clone())
}

pub async fn run_update_check(app: &AppHandle, state: &AppState) -> Result<UpdateInfo, String> {
    let current_version = app.package_info().version.to_string();
    let updater = app
        .updater()
        .map_err(|e| format!("Updater unavailable: {e}"))?;
    let maybe_update = updater
        .check()
        .await
        .map_err(|e| format!("Update check failed: {e}"))?;

    if let Some(update) = maybe_update {
        let info = UpdateInfo {
            current_version,
            available: true,
            version: Some(update.version.clone()),
            notes: update.body.clone(),
            pub_date: update.date.map(|d| d.to_string()),
        };
        if let Ok(mut guard) = state.pending_update.lock() {
            *guard = Some(info.clone());
        }
        let _ = app.emit("locus:update-available", &info);
        Ok(info)
    } else {
        if let Ok(mut guard) = state.pending_update.lock() {
            *guard = None;
        }
        Ok(UpdateInfo {
            current_version,
            available: false,
            version: None,
            notes: None,
            pub_date: None,
        })
    }
}

#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateInfo, String> {
    run_update_check(&app, &state).await
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let updater = app
        .updater()
        .map_err(|e| format!("Updater unavailable: {e}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("Update check failed: {e}"))?
    else {
        return Err("Locus is already up to date.".to_string());
    };

    let progress_app = app.clone();
    let finish_app = app.clone();
    let mut downloaded: u64 = 0;

    update
        .download_and_install(
            move |chunk_length, content_length| {
                downloaded = downloaded.saturating_add(chunk_length as u64);
                let _ = progress_app.emit(
                    "locus:update-progress",
                    UpdateProgressEvent {
                        stage: "downloading".to_string(),
                        downloaded_bytes: downloaded,
                        total_bytes: content_length,
                    },
                );
            },
            move || {
                let _ = finish_app.emit(
                    "locus:update-progress",
                    UpdateProgressEvent {
                        stage: "installing".to_string(),
                        downloaded_bytes: 0,
                        total_bytes: None,
                    },
                );
            },
        )
        .await
        .map_err(|e| format!("Failed installing update: {e}"))?;

    let _ = app.emit(
        "locus:update-progress",
        UpdateProgressEvent {
            stage: "restarting".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
        },
    );

    // Allow clean exit on RunEvent::ExitRequested so Windows passive NSIS installer can finish and relaunch
    state.is_quitting.store(true, Ordering::SeqCst);
    state.db.checkpoint_truncate();
    app.restart();
}
