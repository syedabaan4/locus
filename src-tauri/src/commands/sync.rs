use crate::models::{PairedDeviceInfo, PairingSessionInfo, SyncStatus};
use crate::state::AppState;
use tauri::State;

#[tauri::command]
pub fn get_sync_status(state: State<'_, AppState>) -> Result<SyncStatus, String> {
    state.sync.get_status()
}

#[tauri::command]
pub fn start_pairing(state: State<'_, AppState>) -> Result<PairingSessionInfo, String> {
    state.sync.start_pairing()
}

#[tauri::command]
pub fn cancel_pairing(state: State<'_, AppState>) -> Result<(), String> {
    state.sync.cancel_pairing();
    Ok(())
}

#[tauri::command]
pub fn unpair_device(
    state: State<'_, AppState>,
    device_id: Option<String>,
) -> Result<Option<PairedDeviceInfo>, String> {
    state.sync.unpair_device(device_id)
}

#[tauri::command]
pub fn restore_unpaired_device(
    state: State<'_, AppState>,
    device: PairedDeviceInfo,
) -> Result<(), String> {
    state.sync.restore_unpaired_device(device)
}

#[tauri::command]
pub fn trigger_sync_now(state: State<'_, AppState>) -> Result<(), String> {
    state.sync.trigger_sync_now()
}

#[tauri::command]
pub fn set_sync_device_name(
    state: State<'_, AppState>,
    name: String,
) -> Result<SyncStatus, String> {
    state.sync.set_device_name(&name)
}

#[tauri::command]
pub fn set_phone_distraction_guard(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<SyncStatus, String> {
    state.sync.set_phone_distraction_guard(enabled)
}
