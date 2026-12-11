use tauri::WebviewWindow;
use windows::Win32::Foundation::{BOOL, HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowLongPtrW, GetWindowRect, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE,
    HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};

pub const PILL_STAGE_WIDTH_LOGICAL: i32 = 340;
pub const PILL_STAGE_HEIGHT_LOGICAL: i32 = 84;
pub const PILL_TOP_GUTTER_LOGICAL: i32 = 14;
pub const PILL_VISUAL_HEIGHT_LOGICAL: i32 = 28;
pub const POPOVER_WIDTH_LOGICAL: i32 = 448;
pub const POPOVER_HEIGHT_LOGICAL: i32 = 592;
pub const POPOVER_TOP_GUTTER_LOGICAL: i32 = 10;
pub const TOP_MARGIN_LOGICAL: i32 = 0;
pub const POPOVER_GAP_LOGICAL: i32 = 10;

fn to_win_hwnd(window: &WebviewWindow) -> Option<HWND> {
    window.hwnd().ok().map(|h| HWND(h.0 as *mut std::ffi::c_void))
}

fn primary_work_area() -> RECT {
    unsafe {
        let monitor = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(monitor, &mut info).as_bool() {
            info.rcWork
        } else {
            RECT {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1040,
            }
        }
    }
}

fn dpi_scale_for_hwnd(hwnd: HWND) -> f64 {
    unsafe {
        let dpi = GetDpiForWindow(hwnd);
        if dpi == 0 {
            1.0
        } else {
            dpi as f64 / 96.0
        }
    }
}

fn disable_dwm_transitions(hwnd: HWND) {
    unsafe {
        let val = BOOL(1);
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED,
            &val as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<BOOL>() as u32,
        );
    }
}

pub fn snap_offset_x(offset_x: i32) -> i32 {
    if offset_x.abs() <= 24 {
        0
    } else {
        offset_x
    }
}

pub fn configure_pill_window(window: &WebviewWindow, offset_x: i32) {
    let Some(hwnd) = to_win_hwnd(window) else {
        return;
    };

    unsafe {
        // Preserve existing extended style bits (including WS_EX_TRANSPARENT)
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let desired = ex_style
            | (WS_EX_TOOLWINDOW.0 as isize)
            | (WS_EX_NOACTIVATE.0 as isize)
            | (WS_EX_TOPMOST.0 as isize);
        if desired != ex_style {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired);
        }
        disable_dwm_transitions(hwnd);

        let scale = dpi_scale_for_hwnd(hwnd);
        let pw = (PILL_STAGE_WIDTH_LOGICAL as f64 * scale).round() as i32;
        let ph = (PILL_STAGE_HEIGHT_LOGICAL as f64 * scale).round() as i32;
        let top_margin = (TOP_MARGIN_LOGICAL as f64 * scale).round() as i32;
        let scaled_offset = (offset_x as f64 * scale).round() as i32;

        let work = primary_work_area();
        let center_x = work.left + (work.right - work.left) / 2 + scaled_offset;
        let min_x = work.left + 8;
        let max_x = (work.right - pw - 8).max(min_x);
        let x = (center_x - pw / 2).clamp(min_x, max_x);
        let y = work.top + top_margin;

        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            x,
            y,
            pw,
            ph,
            SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
    }
}

/// Returns `(is_cursor_inside_pill_halo, is_cursor_in_upper_screen_band)` using the
/// visual pill width centered inside the constant-size transparent stage window.
pub fn pill_cursor_hit_state(
    window: &WebviewWindow,
    hit_width_logical: i32,
    pill_scale: f64,
    notch_scale: f64,
    is_notch_mode: bool,
    notch_collapsed: bool,
) -> Option<(bool, bool)> {
    let hwnd = to_win_hwnd(window)?;
    unsafe {
        let mut pt = POINT::default();
        if GetCursorPos(&mut pt).is_err() {
            return None;
        }
        let mut wrect = RECT::default();
        if GetWindowRect(hwnd, &mut wrect).is_err() {
            return None;
        }
        let scale = dpi_scale_for_hwnd(hwnd);
        let ps = pill_scale.clamp(0.85, 1.4);
        let ns = notch_scale.clamp(0.7, 2.0);
        let visual_h = (PILL_VISUAL_HEIGHT_LOGICAL as f64 * ps).round();
        let win_center_x = (wrect.left + wrect.right) / 2;
        let (half_w, hit_top, hit_bottom) = if notch_collapsed {
            let notch_h = (7.0 * ns).round();
            let hw = (((hit_width_logical.clamp(20, 320) + 16) as f64) * scale / 2.0).round() as i32;
            let ht = wrect.top;
            let hb = wrect.top + ((notch_h + 7.0).max(14.0) * scale).round() as i32;
            (hw, ht, hb)
        } else {
            let hw = (((hit_width_logical.clamp(20, 320) + 10) as f64) * scale / 2.0).round() as i32;
            let ht = if is_notch_mode {
                wrect.top
            } else {
                wrect.top + ((PILL_TOP_GUTTER_LOGICAL - 4) as f64 * scale).round() as i32
            };
            let hb = wrect.top
                + ((PILL_TOP_GUTTER_LOGICAL as f64 + visual_h + 8.0) * scale).round() as i32;
            (hw, ht, hb)
        };
        let hit_left = win_center_x - half_w;
        let hit_right = win_center_x + half_w;

        let inside =
            pt.x >= hit_left && pt.x <= hit_right && pt.y >= hit_top && pt.y <= hit_bottom;
        let near_band = pt.y <= wrect.bottom + (80.0 * scale) as i32;
        Some((inside, near_band))
    }
}

pub fn position_popover_window(window: &WebviewWindow, offset_x: i32, pill_scale: f64) {
    let Some(hwnd) = to_win_hwnd(window) else {
        return;
    };

    unsafe {
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let desired = (ex_style | (WS_EX_TOOLWINDOW.0 as isize) | (WS_EX_TOPMOST.0 as isize))
            & !(WS_EX_NOACTIVATE.0 as isize);
        if desired != ex_style {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired);
        }
        disable_dwm_transitions(hwnd);

        let scale = dpi_scale_for_hwnd(hwnd);
        let ps = pill_scale.clamp(0.85, 1.4);
        let pw = (POPOVER_WIDTH_LOGICAL as f64 * scale).round() as i32;
        let ph = (POPOVER_HEIGHT_LOGICAL as f64 * scale).round() as i32;
        let pill_top_gutter = (PILL_TOP_GUTTER_LOGICAL as f64 * scale).round() as i32;
        let pill_visual_h = (PILL_VISUAL_HEIGHT_LOGICAL as f64 * ps * scale).round() as i32;
        let pop_top_gutter = (POPOVER_TOP_GUTTER_LOGICAL as f64 * scale).round() as i32;
        let top_margin = (TOP_MARGIN_LOGICAL as f64 * scale).round() as i32;
        let gap = (POPOVER_GAP_LOGICAL as f64 * scale).round() as i32;
        let scaled_offset = (offset_x as f64 * scale).round() as i32;

        let work = primary_work_area();
        let center_x = work.left + (work.right - work.left) / 2 + scaled_offset;
        let min_x = work.left + 8;
        let max_x = (work.right - pw - 8).max(min_x);
        let x = (center_x - pw / 2).clamp(min_x, max_x);
        let y = (work.top + top_margin + pill_top_gutter + pill_visual_h + gap - pop_top_gutter)
            .min(work.bottom - ph - 8)
            .max(work.top + 8);

        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            x,
            y,
            pw,
            ph,
            SWP_FRAMECHANGED | SWP_NOACTIVATE,
        );
    }
}

pub fn keep_pill_topmost(window: &WebviewWindow) {
    if let Some(hwnd) = to_win_hwnd(window) {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

pub fn raw_hwnd_isize(window: &WebviewWindow) -> Option<isize> {
    to_win_hwnd(window).map(|h| h.0 as isize)
}
