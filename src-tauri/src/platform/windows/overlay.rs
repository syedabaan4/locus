use std::sync::atomic::{AtomicI32, Ordering};
use tauri::WebviewWindow;
use windows::Win32::Foundation::{BOOL, HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    MONITOR_DEFAULTTOPRIMARY,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI};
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

/// Usable height (logical px, taskbar excluded) of the screen the popover was designed on: a
/// 27" 1920x1080 monitor at 100%. The popover keeps the share of the screen it has there.
pub const POPOVER_REFERENCE_WORK_HEIGHT_LOGICAL: f64 = 1032.0;
/// A 13" 1080p laptop at 150% needs about 0.65 to keep the same share of the screen; below 0.6
/// the 13px body text would get too small to read.
pub const POPOVER_MIN_ZOOM: f64 = 0.6;
/// Never enlarged: a big screen at 100% is usually chosen for room, not bigger UI.
pub const POPOVER_MAX_ZOOM: f64 = 1.0;

/// The popover panel's default height, which is also the shortest it can be dragged to. Like
/// every popover size it is in CSS px, before the screen zoom.
pub const POPOVER_PANEL_MIN_HEIGHT: i32 = 528;
/// What the window adds around the panel: the top gutter and the room below it.
const POPOVER_WINDOW_EXTRA_HEIGHT: i32 = POPOVER_HEIGHT_LOGICAL - POPOVER_PANEL_MIN_HEIGHT;
/// Space kept between the window and the bottom of the usable screen.
const POPOVER_BOTTOM_MARGIN_LOGICAL: i32 = 8;

/// The panel height the user chose by dragging. Kept as asked, so a taller choice comes back on
/// a bigger screen; each screen clamps it to what fits.
static POPOVER_PANEL_HEIGHT: AtomicI32 = AtomicI32::new(POPOVER_PANEL_MIN_HEIGHT);

pub fn set_popover_panel_height(height: i32) {
    POPOVER_PANEL_HEIGHT.store(height.max(POPOVER_PANEL_MIN_HEIGHT), Ordering::Relaxed);
}

/// The tallest panel that fits when the window can be `available_window_height` CSS px tall.
pub fn popover_max_panel_height(available_window_height: f64) -> i32 {
    if !(available_window_height > 0.0) {
        return POPOVER_PANEL_MIN_HEIGHT;
    }
    (available_window_height.floor() as i32 - POPOVER_WINDOW_EXTRA_HEIGHT).max(POPOVER_PANEL_MIN_HEIGHT)
}

struct PopoverLayout {
    work: RECT,
    scale: f64,
    zoom: f64,
    /// Window top in physical px, before any clamping to the screen.
    top: i32,
    max_panel: i32,
}

fn popover_layout(pill_scale: f64) -> PopoverLayout {
    let (work, scale) = primary_monitor_work_and_scale();
    let ps = pill_scale.clamp(0.85, 1.4);

    // Smaller screens get a proportionally smaller popover: the webview zooms its content and
    // the window shrinks by the same factor, so the page still lays out at its CSS size.
    let zoom = popover_zoom_for((work.bottom - work.top) as f64 / scale);

    let pill_top_gutter = (PILL_TOP_GUTTER_LOGICAL as f64 * scale).round() as i32;
    let pill_visual_h = (PILL_VISUAL_HEIGHT_LOGICAL as f64 * ps * scale).round() as i32;
    // The gutter is inside the popover window, so it shrinks with the zoom.
    let pop_top_gutter = (POPOVER_TOP_GUTTER_LOGICAL as f64 * scale * zoom).round() as i32;
    let top_margin = (TOP_MARGIN_LOGICAL as f64 * scale).round() as i32;
    let gap = (POPOVER_GAP_LOGICAL as f64 * scale).round() as i32;
    let top = work.top + top_margin + pill_top_gutter + pill_visual_h + gap - pop_top_gutter;

    let bottom = work.bottom - (POPOVER_BOTTOM_MARGIN_LOGICAL as f64 * scale).round() as i32;
    let max_panel = popover_max_panel_height((bottom - top) as f64 / (scale * zoom));

    PopoverLayout {
        work,
        scale,
        zoom,
        top,
        max_panel,
    }
}

impl PopoverLayout {
    fn panel_height(&self) -> i32 {
        POPOVER_PANEL_HEIGHT
            .load(Ordering::Relaxed)
            .clamp(POPOVER_PANEL_MIN_HEIGHT, self.max_panel)
    }
}

/// The panel height in use on the current screen, and the tallest it can go there.
pub fn popover_panel_height(pill_scale: f64) -> (i32, i32) {
    let layout = popover_layout(pill_scale);
    (layout.panel_height(), layout.max_panel)
}

fn to_win_hwnd(window: &WebviewWindow) -> Option<HWND> {
    window.hwnd().ok().map(|h| HWND(h.0 as *mut std::ffi::c_void))
}

fn primary_monitor_work_and_scale() -> (RECT, f64) {
    unsafe {
        let monitor = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let work = if GetMonitorInfoW(monitor, &mut info).as_bool() {
            info.rcWork
        } else {
            RECT {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1040,
            }
        };

        let mut dpi_x: u32 = 96;
        let mut dpi_y: u32 = 96;
        let scale = if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok()
            && dpi_x > 0
        {
            dpi_x as f64 / 96.0
        } else {
            1.0
        };

        (work, scale)
    }
}

fn dpi_scale_for_hwnd(hwnd: HWND) -> f64 {
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut dpi_x: u32 = 96;
        let mut dpi_y: u32 = 96;
        if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok() && dpi_x > 0
        {
            return dpi_x as f64 / 96.0;
        }
        let dpi = GetDpiForWindow(hwnd);
        if dpi == 0 {
            1.0
        } else {
            dpi as f64 / 96.0
        }
    }
}

unsafe fn set_window_rect_exact(hwnd: HWND, x: i32, y: i32, pw: i32, ph: i32) {
    let _ = SetWindowPos(
        hwnd,
        HWND_TOPMOST,
        x,
        y,
        pw,
        ph,
        SWP_NOACTIVATE | SWP_FRAMECHANGED,
    );
    // Moving across a DPI boundary can trigger WM_DPICHANGED synchronously and resize/shift
    // the window using the OS-suggested rect; re-apply our exact target rect if that happened.
    let mut actual = RECT::default();
    if GetWindowRect(hwnd, &mut actual).is_ok()
        && (actual.left != x
            || actual.top != y
            || (actual.right - actual.left) != pw
            || (actual.bottom - actual.top) != ph)
    {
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

        let (work, scale) = primary_monitor_work_and_scale();
        let pw = (PILL_STAGE_WIDTH_LOGICAL as f64 * scale).round() as i32;
        let ph = (PILL_STAGE_HEIGHT_LOGICAL as f64 * scale).round() as i32;
        let top_margin = (TOP_MARGIN_LOGICAL as f64 * scale).round() as i32;
        let scaled_offset = (offset_x as f64 * scale).round() as i32;

        let center_x = work.left + (work.right - work.left) / 2 + scaled_offset;
        let min_x = work.left + 8;
        let max_x = (work.right - pw - 8).max(min_x);
        let x = (center_x - pw / 2).clamp(min_x, max_x);
        let y = work.top + top_margin;

        set_window_rect_exact(hwnd, x, y, pw, ph);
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

/// How much to zoom the popover on a screen whose usable height is `work_height_logical`, so it
/// keeps the share of the screen it has on the reference monitor. Rounded to 1% so small
/// differences between screens don't produce odd zoom levels.
pub fn popover_zoom_for(work_height_logical: f64) -> f64 {
    if !(work_height_logical > 0.0) {
        return POPOVER_MAX_ZOOM;
    }
    let z = (work_height_logical / POPOVER_REFERENCE_WORK_HEIGHT_LOGICAL)
        .clamp(POPOVER_MIN_ZOOM, POPOVER_MAX_ZOOM);
    (z * 100.0).round() / 100.0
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

        let layout = popover_layout(pill_scale);
        let (work, scale, zoom) = (layout.work, layout.scale, layout.zoom);
        let _ = window.set_zoom(zoom);

        let panel_h = layout.panel_height();
        let pw = (POPOVER_WIDTH_LOGICAL as f64 * scale * zoom).round() as i32;
        let ph = ((panel_h + POPOVER_WINDOW_EXTRA_HEIGHT) as f64 * scale * zoom).round() as i32;
        let scaled_offset = (offset_x as f64 * scale).round() as i32;

        let center_x = work.left + (work.right - work.left) / 2 + scaled_offset;
        let min_x = work.left + 8;
        let max_x = (work.right - pw - 8).max(min_x);
        let x = (center_x - pw / 2).clamp(min_x, max_x);
        let y = layout.top.min(work.bottom - ph - 8).max(work.top + 8);

        set_window_rect_exact(hwnd, x, y, pw, ph);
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
