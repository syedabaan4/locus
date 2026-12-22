use crate::db::queries::{get_settings, save_popover_height, save_popover_scale, save_settings};
use crate::models::PopoverSize;
use crate::state::AppState;
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

#[cfg(target_os = "windows")]
use crate::platform::windows::overlay;

#[derive(Clone, serde::Serialize)]
pub struct PopoverVisibilityPayload {
    pub open: bool,
    pub instant: bool,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_dashboard_tab(tab: Option<String>) -> String {
    match tab.as_deref() {
        Some("weekly") => "weekly".to_string(),
        Some("monthly") => "monthly".to_string(),
        Some("patterns") => "patterns".to_string(),
        Some("settings") => "settings".to_string(),
        // "settings:<section>" opens Settings at that section; the dashboard checks the name.
        Some(t)
            if t.strip_prefix("settings:").is_some_and(|s| {
                !s.is_empty() && s.len() <= 24 && s.bytes().all(|b| b.is_ascii_lowercase())
            }) =>
        {
            t.to_string()
        }
        _ => "daily".to_string(),
    }
}

pub fn toggle_popover_impl(
    app: &AppHandle,
    state: &AppState,
    instant: bool,
) -> Result<bool, String> {
    let Some(popover) = app.get_webview_window("popover") else {
        return Err("Popover window not found".to_string());
    };
    let visible = popover.is_visible().unwrap_or(false);
    let last_hide = state.last_popover_hide_ms.load(Ordering::Relaxed);
    let now_ms = now_epoch_ms();

    if visible {
        let _ = popover.hide();
        state.last_popover_hide_ms.store(now_ms, Ordering::Relaxed);
        let _ = app.emit(
            "locus:popover-visibility",
            PopoverVisibilityPayload {
                open: false,
                instant: true,
            },
        );
        return Ok(false);
    }

    // Debounce blur->click race when clicking the pill right as popover blurs
    if now_ms.saturating_sub(last_hide) < 220 {
        return Ok(false);
    }

    remember_foreground(app);
    let offset = state.pill_offset_x.load(Ordering::Relaxed);
    let pill_scale = state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
    #[cfg(target_os = "windows")]
    overlay::position_popover_window(&popover, offset, pill_scale);

    let _ = popover.show();
    // Re-enforce exact target-monitor size/position after showing in case transitioning
    // from hidden to visible across a DPI change triggered a late WM_DPICHANGED resize.
    #[cfg(target_os = "windows")]
    overlay::position_popover_window(&popover, offset, pill_scale);
    let _ = popover.set_focus();
    let _ = app.emit(
        "locus:popover-visibility",
        PopoverVisibilityPayload {
            open: true,
            instant,
        },
    );
    Ok(true)
}

/// See `overlay::remember_foreground`.
pub fn remember_foreground(app: &AppHandle) {
    #[cfg(target_os = "windows")]
    if let (Some(pill), Some(popover)) =
        (app.get_webview_window("pill"), app.get_webview_window("popover"))
    {
        overlay::remember_foreground(&[&pill, &popover]);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOpenPayload {
    via_shortcut: bool,
}

/// Gives the pill the keyboard and opens its box for a stray thought. An open popover closes by
/// itself when it loses focus.
pub fn open_capture_impl(app: &AppHandle, via_shortcut: bool) {
    let Some(pill) = app.get_webview_window("pill") else {
        return;
    };
    remember_foreground(app);
    // Over a fullscreen app the pill may be hidden; the ticker hides it again afterwards.
    if !pill.is_visible().unwrap_or(true) {
        let _ = pill.show();
    }
    let _ = pill.set_focus();
    let _ = app.emit("locus:capture-open", CaptureOpenPayload { via_shortcut });
}

#[tauri::command]
pub fn open_capture(app: AppHandle) {
    open_capture_impl(&app, false);
}

#[tauri::command]
pub fn close_capture(app: AppHandle) {
    #[cfg(target_os = "windows")]
    if let Some(pill) = app.get_webview_window("pill") {
        overlay::restore_foreground(&pill);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

#[tauri::command]
pub fn toggle_popover(app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    toggle_popover_impl(&app, &state, false)
}

#[tauri::command]
pub fn hide_popover(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if let Some(popover) = app.get_webview_window("popover") {
        let _ = popover.hide();
        state
            .last_popover_hide_ms
            .store(now_epoch_ms(), Ordering::Relaxed);
        let _ = app.emit(
            "locus:popover-visibility",
            PopoverVisibilityPayload {
                open: false,
                instant: true,
            },
        );
    }
    Ok(())
}

#[tauri::command]
pub fn set_pill_offset(
    app: AppHandle,
    state: State<'_, AppState>,
    offset_x: i32,
    persist: bool,
) -> Result<i32, String> {
    #[cfg(target_os = "windows")]
    let snapped = overlay::snap_offset_x(offset_x);
    #[cfg(not(target_os = "windows"))]
    let snapped = offset_x;

    state.pill_offset_x.store(snapped, Ordering::Relaxed);

    if let Some(pill) = app.get_webview_window("pill") {
        let _ = &pill;
        #[cfg(target_os = "windows")]
        overlay::configure_pill_window(&pill, snapped);
    }

    if let Some(popover) = app.get_webview_window("popover") {
        if popover.is_visible().unwrap_or(false) {
            let pill_scale = state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
            #[cfg(target_os = "windows")]
            overlay::position_popover_window(&popover, snapped, pill_scale);
        }
    }

    if persist {
        if let Ok(mut s) = get_settings(&state.db) {
            s.pill_offset_x = snapped;
            let _ = save_settings(&state.db, &s);
            if let Ok(mut guard) = state.timer.lock() {
                guard.settings.pill_offset_x = snapped;
            }
        }
    }

    Ok(snapped)
}

fn current_popover_size(state: &AppState) -> PopoverSize {
    #[cfg(target_os = "windows")]
    {
        let pill_scale = state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
        overlay::popover_size(pill_scale)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = state;
        PopoverSize {
            height: 528,
            preferred_height: 528,
            max_height: 528,
            scale: 1.0,
            min_scale: 1.0,
            max_scale: 1.0,
        }
    }
}

#[tauri::command]
pub fn get_popover_size(state: State<'_, AppState>) -> PopoverSize {
    current_popover_size(&state)
}

fn reposition_popover(app: &AppHandle, state: &AppState) {
    if let Some(popover) = app.get_webview_window("popover") {
        let _ = (&popover, state);
        #[cfg(target_os = "windows")]
        {
            let offset = state.pill_offset_x.load(Ordering::Relaxed);
            let pill_scale = state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
            overlay::position_popover_window(&popover, offset, pill_scale);
        }
    }
}

/// Resizes the popover panel to `height` CSS px, clamped to what fits on this screen. While
/// dragging the frontend asks for more than fits, so the window opens to its tallest and the
/// panel can follow the pointer inside it; `persist` on release saves the final height.
#[tauri::command]
pub fn set_popover_height(
    app: AppHandle,
    state: State<'_, AppState>,
    height: i32,
    persist: bool,
) -> Result<PopoverSize, String> {
    #[cfg(target_os = "windows")]
    overlay::set_popover_panel_height(height);
    let result = current_popover_size(&state);
    reposition_popover(&app, &state);

    if persist {
        // Save what fits here, so a drag past the bottom doesn't store a height no screen has.
        #[cfg(target_os = "windows")]
        overlay::set_popover_panel_height(result.height);
        save_popover_height(&state.db, result.height)?;
    }
    Ok(result)
}

/// Makes room around the popover for a corner drag, which scales the panel inside the page.
#[tauri::command]
pub fn begin_popover_scale(app: AppHandle, state: State<'_, AppState>) {
    if let Some(popover) = app.get_webview_window("popover") {
        let _ = (&popover, &state);
        #[cfg(target_os = "windows")]
        {
            let pill_scale = state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
            overlay::open_popover_scale_stage(&popover, pill_scale);
        }
    }
}

/// Scales the whole popover, clamped to what fits on this screen, and saves it.
#[tauri::command]
pub fn set_popover_scale(
    app: AppHandle,
    state: State<'_, AppState>,
    scale: f64,
) -> Result<PopoverSize, String> {
    #[cfg(target_os = "windows")]
    overlay::set_popover_user_scale(scale);
    #[cfg(not(target_os = "windows"))]
    let _ = scale;
    let result = current_popover_size(&state);
    reposition_popover(&app, &state);
    // Save what fits here, as with the height.
    #[cfg(target_os = "windows")]
    overlay::set_popover_user_scale(result.scale);
    save_popover_scale(&state.db, result.scale)?;
    Ok(result)
}

/// Sizes offered in the pill's right-click menu, as percentages. They span the same ranges as
/// the sliders in Settings (pill 85-140%, notch 70-200%).
const PILL_MENU_SIZES: [u32; 5] = [85, 100, 115, 130, 140];
const NOTCH_MENU_SIZES: [u32; 5] = [70, 100, 130, 160, 200];
const PILL_SIZE_ID: &str = "pill_size:";
const NOTCH_SIZE_ID: &str = "notch_size:";

fn size_submenu(
    app: &AppHandle,
    label: &str,
    id_prefix: &str,
    sizes: &[u32],
    current: f64,
) -> tauri::Result<Submenu<tauri::Wry>> {
    let current_pct = (current * 100.0).round() as u32;
    let submenu = Submenu::new(app, label, true)?;
    for &pct in sizes {
        let item = CheckMenuItem::with_id(
            app,
            format!("{id_prefix}{pct}"),
            format!("{pct}%"),
            true,
            pct == current_pct,
            None::<&str>,
        )?;
        submenu.append(&item)?;
    }
    Ok(submenu)
}

/// Opens the pill's right-click menu at the cursor: its size, the notch's size, and Settings at
/// the Pill section.
/// `notch_shown` puts the notch sizes first while the notch is what's on screen. Choices arrive
/// in the app's menu handler, see `apply_pill_menu_choice`.
#[tauri::command]
pub fn show_pill_menu(
    app: AppHandle,
    state: State<'_, AppState>,
    notch_shown: bool,
) -> Result<(), String> {
    let settings = get_settings(&state.db)?;
    let pill = app
        .get_webview_window("pill")
        .ok_or_else(|| "pill window not found".to_string())?;

    let build = || -> tauri::Result<Menu<tauri::Wry>> {
        let menu = Menu::new(&app)?;
        // Text after a tab lines up on the right, where menus show shortcuts. A real accelerator
        // would fight with the global one.
        menu.append(&MenuItem::with_id(&app, "capture_thought", "Save a thought\tCtrl+Alt+N", true, None::<&str>)?)?;
        menu.append(&PredefinedMenuItem::separator(&app)?)?;
        let pill_sizes = size_submenu(&app, "Pill size", PILL_SIZE_ID, &PILL_MENU_SIZES, settings.pill_scale)?;
        if settings.idle_pill_style == "notch" {
            let notch_sizes =
                size_submenu(&app, "Notch size", NOTCH_SIZE_ID, &NOTCH_MENU_SIZES, settings.notch_scale)?;
            if notch_shown {
                menu.append(&notch_sizes)?;
                menu.append(&pill_sizes)?;
            } else {
                menu.append(&pill_sizes)?;
                menu.append(&notch_sizes)?;
            }
        } else {
            menu.append(&pill_sizes)?;
        }
        menu.append(&PredefinedMenuItem::separator(&app)?)?;
        menu.append(&MenuItem::with_id(&app, "open_pill_settings", "Settings…", true, None::<&str>)?)?;
        Ok(menu)
    };
    let menu = build().map_err(|e| e.to_string())?;
    pill.popup_menu(&menu).map_err(|e| e.to_string())
}

/// Applies a size picked in the pill's menu, and ignores any other menu id.
pub fn apply_pill_menu_choice(app: &AppHandle, id: &str) {
    let (is_pill, pct) = if let Some(v) = id.strip_prefix(PILL_SIZE_ID) {
        (true, v)
    } else if let Some(v) = id.strip_prefix(NOTCH_SIZE_ID) {
        (false, v)
    } else {
        return;
    };
    let Ok(pct) = pct.parse::<u32>() else {
        return;
    };
    let state = app.state::<AppState>();
    if let Ok(mut settings) = get_settings(&state.db) {
        let scale = pct as f64 / 100.0;
        if is_pill {
            settings.pill_scale = scale;
        } else {
            settings.notch_scale = scale;
        }
        // The same path as Settings, so every window and the hit-testing pick it up.
        let _ = crate::commands::settings::update_settings(app.clone(), state, settings);
    }
}

#[tauri::command]
pub fn set_pill_hit_width(state: State<'_, AppState>, width: i32, held_open: bool) {
    state.pill_held_open.store(held_open, Ordering::Relaxed);
    state
        .pill_hit_width
        .store(width.clamp(20, 320), Ordering::Relaxed);
}

#[tauri::command]
pub fn set_pill_dragging(app: AppHandle, state: State<'_, AppState>, dragging: bool) {
    state.pill_dragging.store(dragging, Ordering::Relaxed);
    if dragging {
        if let Some(pill) = app.get_webview_window("pill") {
            let _ = pill.set_ignore_cursor_events(false);
        }
    }
}

#[tauri::command]
pub fn get_dashboard_tab(state: State<'_, AppState>) -> String {
    state
        .dashboard_tab
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "daily".to_string())
}

pub fn open_dashboard_blocking(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    let target_tab = normalize_dashboard_tab(tab);
    {
        let state = app.state::<AppState>();
        if let Ok(mut guard) = state.dashboard_tab.lock() {
            *guard = target_tab.clone();
        };
    }

    // Hide popover cleanly when opening the full analytics dashboard
    if let Some(popover) = app.get_webview_window("popover") {
        let _ = popover.hide();
        let _ = app.emit(
            "locus:popover-visibility",
            PopoverVisibilityPayload {
                open: false,
                instant: true,
            },
        );
    }

    if let Some(existing) = app.get_webview_window("dashboard") {
        let _ = app.emit("locus:dashboard-tab", &target_tab);
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let theme_setting = {
        let state = app.state::<AppState>();
        state
            .timer
            .lock()
            .ok()
            .map(|g| g.settings.theme.clone())
            .unwrap_or_else(|| "dark".to_string())
    };
    let (native_theme, bg_color) = match theme_setting.as_str() {
        "light" => (
            Some(tauri::Theme::Light),
            tauri::window::Color(246, 246, 248, 255),
        ),
        "system" => {
            let is_light = app
                .get_webview_window("popover")
                .and_then(|w| w.theme().ok())
                .map(|t| t == tauri::Theme::Light)
                .unwrap_or(false);
            let bg = if is_light {
                tauri::window::Color(246, 246, 248, 255)
            } else {
                tauri::window::Color(18, 18, 21, 255)
            };
            (None, bg)
        }
        _ => (
            Some(tauri::Theme::Dark),
            tauri::window::Color(18, 18, 21, 255),
        ),
    };

    let mut builder = WebviewWindowBuilder::new(&app, "dashboard", WebviewUrl::App("dashboard.html".into()))
        .title("Locus — Focus & Analytics")
        .theme(native_theme)
        .background_color(bg_color)
        .inner_size(1160.0, 760.0)
        .min_inner_size(900.0, 620.0)
        .center()
        .resizable(true)
        .decorations(true)
        .visible(true);
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone()).map_err(|e| format!("Failed setting dashboard icon: {e}"))?;
    }
    let win = builder
        .build()
        .map_err(|e| format!("Failed opening dashboard window: {e}"))?;

    let app_handle = app.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(pill) = app_handle.get_webview_window("pill") {
                let _ = pill.show();
                #[cfg(target_os = "windows")]
                overlay::keep_pill_topmost(&pill);
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn open_dashboard(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_dashboard_blocking(app, tab))
        .await
        .map_err(|e| format!("Failed spawning dashboard window: {e}"))?
}
