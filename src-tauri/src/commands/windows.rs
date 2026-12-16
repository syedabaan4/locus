use crate::db::queries::{get_settings, save_popover_height, save_settings};
use crate::models::PopoverHeight;
use crate::state::AppState;
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};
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

fn current_popover_height(state: &AppState) -> PopoverHeight {
    #[cfg(target_os = "windows")]
    {
        let pill_scale = state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
        let (height, max_height) = overlay::popover_panel_height(pill_scale);
        PopoverHeight { height, max_height }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = state;
        PopoverHeight {
            height: 528,
            max_height: 528,
        }
    }
}

#[tauri::command]
pub fn get_popover_height(state: State<'_, AppState>) -> PopoverHeight {
    current_popover_height(&state)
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
) -> Result<PopoverHeight, String> {
    #[cfg(target_os = "windows")]
    overlay::set_popover_panel_height(height);
    let result = current_popover_height(&state);

    if let Some(popover) = app.get_webview_window("popover") {
        let _ = &popover;
        #[cfg(target_os = "windows")]
        {
            let offset = state.pill_offset_x.load(Ordering::Relaxed);
            let pill_scale = state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
            overlay::position_popover_window(&popover, offset, pill_scale);
        }
    }

    if persist {
        // Save what fits here, so a drag past the bottom doesn't store a height no screen has.
        #[cfg(target_os = "windows")]
        overlay::set_popover_panel_height(result.height);
        save_popover_height(&state.db, result.height)?;
    }
    Ok(result)
}

#[tauri::command]
pub fn set_pill_hit_width(state: State<'_, AppState>, width: i32) {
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
