use std::sync::atomic::{AtomicI32, AtomicIsize, AtomicU32, Ordering};
use crate::models::PopoverSize;
use tauri::WebviewWindow;
use windows::Win32::Foundation::{BOOL, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
use windows::Win32::Graphics::Gdi::{
    CreateRectRgn, GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, SetWindowRgn, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    MONITOR_DEFAULTTOPRIMARY,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, IsWindow, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE,
    WM_NCACTIVATE, WM_NCPAINT, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_NOACTIVATE,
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

/// How far the user can scale the popover from the size its screen gives it. The smallest is also
/// held at `POPOVER_MIN_ZOOM`, and the largest at what fits below the pill.
pub const POPOVER_MIN_USER_SCALE: f64 = 0.75;
pub const POPOVER_MAX_USER_SCALE: f64 = 1.6;

/// The scale the user chose by dragging a corner, as `f32` bits. It multiplies the screen zoom.
static POPOVER_USER_SCALE: AtomicU32 = AtomicU32::new(0x3f80_0000); // 1.0

pub fn set_popover_user_scale(scale: f64) {
    let scale = if scale.is_finite() {
        scale.clamp(POPOVER_MIN_USER_SCALE, POPOVER_MAX_USER_SCALE)
    } else {
        1.0
    };
    POPOVER_USER_SCALE.store((scale as f32).to_bits(), Ordering::Relaxed);
}

/// The smallest and largest zoom the user can scale to, given the screen's own zoom and the zoom
/// at which the default panel just fits. Whole percents, and never excluding the screen's own.
pub fn popover_zoom_range(screen_zoom: f64, fit_zoom: f64) -> (f64, f64) {
    let min = (screen_zoom * POPOVER_MIN_USER_SCALE).max(POPOVER_MIN_ZOOM);
    let max = (screen_zoom * POPOVER_MAX_USER_SCALE).min(fit_zoom);
    (
        ((min * 100.0).round() / 100.0).min(screen_zoom),
        ((max * 100.0).floor() / 100.0).max(screen_zoom),
    )
}

struct PopoverLayout {
    work: RECT,
    scale: f64,
    /// The zoom this screen gets before the user's scale.
    screen_zoom: f64,
    /// The zoom in use: `screen_zoom` times the user's scale, within `zoom_range`.
    zoom: f64,
    zoom_range: (f64, f64),
    /// Lowest physical px the window may reach.
    bottom: i32,
    /// Window top in physical px, before any clamping to the screen.
    top: i32,
    max_panel: i32,
}

fn popover_layout(pill_scale: f64) -> PopoverLayout {
    let (work, scale) = primary_monitor_work_and_scale();
    let ps = pill_scale.clamp(0.85, 1.4);

    // Smaller screens get a proportionally smaller popover: the webview zooms its content and
    // the window shrinks by the same factor, so the page still lays out at its CSS size.
    let screen_zoom = popover_zoom_for((work.bottom - work.top) as f64 / scale);

    let pill_top_gutter = (PILL_TOP_GUTTER_LOGICAL as f64 * scale).round() as i32;
    let pill_visual_h = (PILL_VISUAL_HEIGHT_LOGICAL as f64 * ps * scale).round() as i32;
    // The gutter is inside the popover window, so it shrinks with the screen zoom. The page
    // cancels the user's scale out of it, so a bigger popover doesn't creep up over the pill.
    let pop_top_gutter = (POPOVER_TOP_GUTTER_LOGICAL as f64 * scale * screen_zoom).round() as i32;
    let top_margin = (TOP_MARGIN_LOGICAL as f64 * scale).round() as i32;
    let gap = (POPOVER_GAP_LOGICAL as f64 * scale).round() as i32;
    let top = work.top + top_margin + pill_top_gutter + pill_visual_h + gap - pop_top_gutter;

    let bottom = work.bottom - (POPOVER_BOTTOM_MARGIN_LOGICAL as f64 * scale).round() as i32;

    let fit_h = (bottom - top) as f64 / (POPOVER_HEIGHT_LOGICAL as f64 * scale);
    let fit_w = (work.right - work.left - 16) as f64 / (POPOVER_WIDTH_LOGICAL as f64 * scale);
    let zoom_range = popover_zoom_range(screen_zoom, fit_h.min(fit_w));
    let user_scale = f32::from_bits(POPOVER_USER_SCALE.load(Ordering::Relaxed)) as f64;
    let zoom = ((screen_zoom * user_scale * 100.0).round() / 100.0).clamp(zoom_range.0, zoom_range.1);
    let max_panel = popover_max_panel_height((bottom - top) as f64 / (scale * zoom));

    PopoverLayout {
        work,
        scale,
        screen_zoom,
        zoom,
        zoom_range,
        bottom,
        top,
        max_panel,
    }
}

impl PopoverLayout {
    /// The window's width in physical px: what the largest scale needs, rounded up to even so the
    /// panel is centred on a whole pixel.
    fn stage_width(&self) -> i32 {
        let w = POPOVER_WIDTH_LOGICAL as f64 * self.scale * self.zoom_range.1;
        (w / 2.0).ceil() as i32 * 2
    }

    fn panel_height(&self) -> i32 {
        POPOVER_PANEL_HEIGHT
            .load(Ordering::Relaxed)
            .clamp(POPOVER_PANEL_MIN_HEIGHT, self.max_panel)
    }
}

/// The panel's height and scale in use on the current screen, and how far each can go there.
pub fn popover_size(pill_scale: f64) -> PopoverSize {
    let layout = popover_layout(pill_scale);
    PopoverSize {
        height: layout.panel_height(),
        preferred_height: POPOVER_PANEL_HEIGHT.load(Ordering::Relaxed),
        max_height: layout.max_panel,
        scale: layout.zoom / layout.screen_zoom,
        min_scale: layout.zoom_range.0 / layout.screen_zoom,
        max_scale: layout.zoom_range.1 / layout.screen_zoom,
    }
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

/// The window in front before the pill or popover took over, to hand focus back to.
static PREVIOUS_FOREGROUND: AtomicIsize = AtomicIsize::new(0);

/// Remembers the window in front, unless it is one of `huds`. Called before the pill can be
/// clicked, because a click may put the pill itself in front.
pub fn remember_foreground(huds: &[&WebviewWindow]) {
    let fg = unsafe { GetForegroundWindow() };
    if fg.is_invalid() || huds.iter().any(|w| to_win_hwnd(w) == Some(fg)) {
        return;
    }
    PREVIOUS_FOREGROUND.store(fg.0 as isize, Ordering::Relaxed);
}

/// Hands focus from the pill back to the window that had it. Does nothing if the user has already
/// moved on to another window.
pub fn restore_foreground(pill: &WebviewWindow) {
    let previous = HWND(PREVIOUS_FOREGROUND.load(Ordering::Relaxed) as *mut _);
    unsafe {
        if to_win_hwnd(pill) == Some(GetForegroundWindow()) && IsWindow(previous).as_bool() {
            let _ = SetForegroundWindow(previous);
        }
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

        // The window is always as wide as the largest scale needs, centred on the panel, and
        // clipped to the panel's own width. Widening it only for a drag would move its left edge,
        // and Windows shows the page at the old offset for a frame when that happens. Clicks on
        // the clipped sides go to whatever is behind them.
        let stage_w = layout.stage_width().max(pw);
        let stage_x = x + pw / 2 - stage_w / 2;
        let side = (stage_w - pw) / 2;
        clip_window_sides(hwnd, side, stage_w - side);
        set_window_rect_exact(hwnd, stage_x, y, stage_w, ph);
    }
}

/// Undocumented messages the classic theme sends to draw a caption and a frame.
const WM_NCUAHDRAWCAPTION: u32 = 0x00AE;
const WM_NCUAHDRAWFRAME: u32 = 0x00AF;

/// Stops Windows drawing a title bar on the popover. tao gives even undecorated windows the
/// caption style, and puts it back whenever the window is shown. DWM normally keeps that out of
/// sight, but it stops looking after the frame of a window with a region (`clip_window_sides`),
/// and then the old-style title bar shows for a frame each time the popover opens. Call on the
/// main thread, once.
pub fn suppress_popover_title_bar(window: &WebviewWindow) {
    if let Some(hwnd) = to_win_hwnd(window) {
        unsafe {
            let _ = SetWindowSubclass(hwnd, Some(no_title_bar_proc), 1, 0);
        }
    }
}

unsafe extern "system" fn no_title_bar_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    match msg {
        WM_NCPAINT | WM_NCUAHDRAWCAPTION | WM_NCUAHDRAWFRAME => LRESULT(0),
        // -1 activates the window without repainting its title bar.
        WM_NCACTIVATE => DefSubclassProc(hwnd, msg, wparam, LPARAM(-1)),
        _ => DefSubclassProc(hwnd, msg, wparam, lparam),
    }
}

/// Shows only the part of the window between `left` and `right`, in px from its left edge.
unsafe fn clip_window_sides(hwnd: HWND, left: i32, right: i32) {
    // Taller than any window, so the height can change without a new region. Windows owns the
    // region from here on.
    let region = CreateRectRgn(left, 0, right, i16::MAX as i32);
    let _ = SetWindowRgn(hwnd, region, true);
}

/// Opens the window to the largest the popover can be scaled to, without zooming or moving the
/// panel in it, so the page can scale the panel under the pointer while a corner is dragged.
/// `position_popover_window` puts the window back around the panel.
pub fn open_popover_scale_stage(window: &WebviewWindow, pill_scale: f64) {
    let Some(hwnd) = to_win_hwnd(window) else {
        return;
    };
    let layout = popover_layout(pill_scale);
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return;
        }
        // Only the bottom edge moves, so the panel stays still.
        let w = rect.right - rect.left;
        let h = (layout.bottom - rect.top).max(rect.bottom - rect.top);
        clip_window_sides(hwnd, 0, w);
        set_window_rect_exact(hwnd, rect.left, rect.top, w, h);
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
