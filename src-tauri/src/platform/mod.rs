#[cfg(target_os = "windows")]
pub mod windows;

#[cfg(not(target_os = "windows"))]
pub mod windows {
    use tauri::WebviewWindow;
    pub fn configure_pill_window(_w: &WebviewWindow, _active: bool, _offset_x: i32) {}
    pub fn configure_popover_window(_w: &WebviewWindow, _pill_w: Option<&WebviewWindow>, _offset_x: i32) {}
    pub fn unbiased_now_ms() -> u64 {
        0
    }
    pub fn idle_time_ms() -> u64 {
        0
    }
    pub fn is_fullscreen_active(_own_hwnds: &[isize]) -> bool {
        false
    }
    pub fn get_icon_data_uri(_exe_path: &str, _cache_dir: &std::path::Path) -> Option<String> {
        None
    }
}
