pub mod commands;
pub mod db;
pub mod engine;
pub mod models;
pub mod platform;
pub mod state;
pub mod sync;

#[cfg(test)]
mod tests;

use crate::commands::windows::{toggle_popover_impl, PopoverVisibilityPayload};
use crate::db::queries::{get_settings, poll_due_reminders, save_settings};
use crate::db::Database;
use crate::engine::timer::TimerEngine;
use crate::models::{FiredReminderEvent, TimerPhase};
use crate::state::AppState;
use chrono::{Local, TimeZone};
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, RunEvent, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

/// For the tray, the title bar and the taskbar. Tauri's own default is the largest picture in the .ico, whose eyes are
/// too small there.
pub(crate) const SMALL_ICON: tauri::image::Image<'static> = tauri::include_image!("../src/assets/app-icon.png");

#[cfg(target_os = "windows")]
use crate::platform::windows::{browser_url, fullscreen, icons, overlay, power, watcher};

fn epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn format_lead_duration(sec: i64) -> String {
    let mins = ((sec.max(60) + 30) / 60).max(1);
    if mins >= 1440 {
        let days = mins / 1440;
        let rem_h = (mins % 1440) / 60;
        if rem_h > 0 {
            format!("{days}d {rem_h}h")
        } else {
            format!("{days}d")
        }
    } else if mins >= 60 {
        let hours = mins / 60;
        let rem_m = mins % 60;
        if rem_m > 0 {
            format!("{hours}h {rem_m}m")
        } else {
            format!("{hours}h")
        }
    } else {
        format!("{mins}m")
    }
}

fn format_reminder_notification(ev: &FiredReminderEvent) -> (String, String) {
    let due_time = Local
        .timestamp_opt(ev.due_at_utc, 0)
        .single()
        .map(|dt| dt.format("%H:%M").to_string())
        .unwrap_or_default();
    if ev.is_overdue_catchup {
        (
            "Missed deadline".to_string(),
            if due_time.is_empty() {
                ev.task_title.clone()
            } else {
                format!("{} — was due at {}", ev.task_title, due_time)
            },
        )
    } else if ev.is_at_due {
        ("Task due now".to_string(), ev.task_title.clone())
    } else {
        let lead = format_lead_duration(ev.remaining_sec);
        (
            format!("Upcoming deadline (in {lead})"),
            if due_time.is_empty() {
                ev.task_title.clone()
            } else {
                format!("{} — due at {}", ev.task_title, due_time)
            },
        )
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db = Database::open_default().expect("Failed initializing Locus SQLite database");
    let engine = TimerEngine::new(&db).expect("Failed initializing Locus timer engine");
    let app_state = AppState::new(db, engine);
    let exit_state = app_state.clone();

    let shortcut_start_pause = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyS);
    let shortcut_capture = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN);
    let shortcut_toggle_popover =
        Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyL);

    let builder = tauri::Builder::default()
        .manage(app_state.clone())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let state = app.state::<AppState>();
            let _ = toggle_popover_impl(app, &state, false);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let state = app.state::<AppState>();
                    if shortcut == &shortcut_toggle_popover {
                        let _ = toggle_popover_impl(app, &state, true);
                    } else if shortcut == &shortcut_capture {
                        commands::windows::open_capture_impl(app, true);
                    } else if shortcut == &shortcut_start_pause {
                        let now_u = state.now_unbiased_ms();
                        let now_utc = state.now_utc();
                        let fx = {
                            if let Ok(mut guard) = state.timer.lock() {
                                match guard.phase {
                                    TimerPhase::Idle => guard
                                        .start_focus(&state.db, None, None, now_u, now_utc)
                                        .unwrap_or_default(),
                                    TimerPhase::Paused => guard.resume(&state.db, now_u, now_utc),
                                    TimerPhase::RunningFocus
                                    | TimerPhase::OvertimeFocus
                                    | TimerPhase::RunningBreak => {
                                        guard.pause(&state.db, now_u, now_utc)
                                    }
                                    TimerPhase::AwayPrompt => Vec::new(),
                                }
                            } else {
                                Vec::new()
                            }
                        };
                        state.handle_side_effects(app, fx);
                        state.emit_snapshot(app);
                        state.sync.broadcast_local_timer_state(true);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            commands::timer::get_timer_state,
            commands::timer::start_focus,
            commands::timer::pause_timer,
            commands::timer::resume_timer,
            commands::timer::toggle_pause,
            commands::timer::stop_timer,
            commands::timer::discard_session,
            commands::timer::restore_discarded_session,
            commands::timer::start_break_now,
            commands::timer::skip_break,
            commands::timer::dismiss_break_complete,
            commands::timer::resolve_away,
            commands::timer::select_preset,
            commands::timer::set_rounds,
            commands::timer::set_active_task,
            commands::timer::submit_subjective_feel,
            commands::timer::list_presets,
            commands::timer::save_preset,
            commands::timer::remove_preset,
            commands::tasks::get_tasks,
            commands::tasks::add_task,
            commands::tasks::edit_task,
            commands::tasks::set_task_deadline,
            commands::tasks::snooze_task_reminder,
            commands::tasks::reorder_task_list,
            commands::tasks::remove_task,
            commands::analytics::get_today_activity,
            commands::analytics::get_session_activity,
            commands::analytics::get_daily_view,
            commands::analytics::get_weekly_view,
            commands::analytics::get_monthly_view,
            commands::analytics::get_patterns_view,
            commands::analytics::remove_session,
            commands::settings::fetch_settings,
            commands::settings::update_settings,
            commands::settings::get_app_rules,
            commands::settings::save_app_rule,
            commands::settings::reclassify_app,
            commands::settings::remove_app_rule,
            commands::settings::export_data,
            commands::settings::save_week_picture,
            commands::windows::toggle_popover,
            commands::windows::hide_popover,
            commands::windows::set_pill_offset,
            commands::windows::set_pill_hit_width,
            commands::windows::show_pill_menu,
            commands::windows::open_capture,
            commands::windows::close_capture,
            commands::windows::get_popover_size,
            commands::windows::set_popover_height,
            commands::windows::begin_popover_scale,
            commands::windows::set_popover_scale,
            commands::windows::set_pill_dragging,
            commands::windows::get_dashboard_tab,
            commands::windows::open_dashboard,
            commands::updater::get_app_version,
            commands::updater::get_cached_update,
            commands::updater::check_for_update,
            commands::updater::install_update,
            commands::sync::get_sync_status,
            commands::sync::start_pairing,
            commands::sync::cancel_pairing,
            commands::sync::unpair_device,
            commands::sync::restore_unpaired_device,
            commands::sync::trigger_sync_now,
            commands::sync::set_sync_device_name,
            commands::sync::set_phone_distraction_guard,
        ])
        .setup(move |app| {
            app_state.sync.attach_bridge(
                app.handle().clone(),
                app_state.db.clone(),
                app_state.timer.clone(),
            );
            app_state.sync.start_if_paired();

            // Configure constant-stage floating pill & pre-warmed popover
            if let Some(pill) = app.get_webview_window("pill") {
                let offset = app_state.pill_offset_x.load(Ordering::Relaxed);
                #[cfg(target_os = "windows")]
                overlay::configure_pill_window(&pill, offset);
                let _ = pill.show();

                let pill_app = app.handle().clone();
                pill.on_window_event(move |event| {
                    if let WindowEvent::ScaleFactorChanged { .. } = event {
                        let app_h = pill_app.clone();
                        let _ = pill_app.run_on_main_thread(move || {
                            let state = app_h.state::<AppState>();
                            let offset = state.pill_offset_x.load(Ordering::Relaxed);
                            if let Some(p) = app_h.get_webview_window("pill") {
                                #[cfg(target_os = "windows")]
                                overlay::configure_pill_window(&p, offset);
                            }
                        });
                    }
                });
            }

            #[cfg(target_os = "windows")]
            if let Some(height) = db::queries::get_popover_height(&app_state.db) {
                overlay::set_popover_panel_height(height);
            }
            #[cfg(target_os = "windows")]
            if let Some(scale) = db::queries::get_popover_scale(&app_state.db) {
                overlay::set_popover_user_scale(scale);
            }

            if let Some(popover) = app.get_webview_window("popover") {
                let offset = app_state.pill_offset_x.load(Ordering::Relaxed);
                let pill_scale = app_state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
                #[cfg(target_os = "windows")]
                {
                    overlay::suppress_popover_title_bar(&popover);
                    overlay::position_popover_window(&popover, offset, pill_scale);
                }

                let app_handle = app.handle().clone();
                let pop_clone = popover.clone();
                popover.on_window_event(move |event| match event {
                    WindowEvent::Focused(false) => {
                        let _ = pop_clone.hide();
                        let state = app_handle.state::<AppState>();
                        state
                            .last_popover_hide_ms
                            .store(epoch_ms(), Ordering::Relaxed);
                        let _ = app_handle.emit(
                            "locus:popover-visibility",
                            PopoverVisibilityPayload {
                                open: false,
                                instant: true,
                            },
                        );
                    }
                    WindowEvent::ScaleFactorChanged { .. } => {
                        let app_h = app_handle.clone();
                        let _ = app_handle.run_on_main_thread(move || {
                            let state = app_h.state::<AppState>();
                            let offset = state.pill_offset_x.load(Ordering::Relaxed);
                            let pill_scale =
                                state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
                            if let Some(pop) = app_h.get_webview_window("popover") {
                                #[cfg(target_os = "windows")]
                                overlay::position_popover_window(&pop, offset, pill_scale);
                            }
                        });
                    }
                    _ => {}
                });
            }

            // System Tray
            let toggle_panel =
                MenuItem::with_id(app, "toggle_panel", "Show / Hide Panel", true, None::<&str>)?;
            let toggle_focus =
                MenuItem::with_id(app, "toggle_focus", "Start / Pause Focus", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let open_analytics =
                MenuItem::with_id(app, "open_analytics", "Open Analytics…", true, None::<&str>)?;
            let open_settings =
                MenuItem::with_id(app, "open_settings", "Settings…", true, None::<&str>)?;
            let toggle_tracking = MenuItem::with_id(
                app,
                "toggle_tracking",
                "Toggle App Tracking",
                true,
                None::<&str>,
            )?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Locus", true, None::<&str>)?;
            let tray_menu = Menu::with_items(
                app,
                &[
                    &toggle_panel,
                    &toggle_focus,
                    &sep1,
                    &open_analytics,
                    &open_settings,
                    &toggle_tracking,
                    &sep2,
                    &quit_item,
                ],
            )?;

            let _tray = TrayIconBuilder::with_id("locus-tray")
                .icon(SMALL_ICON)
                .tooltip("Locus — Focus & Insights")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        let state = app.state::<AppState>();
                        let _ = toggle_popover_impl(app, &state, false);
                    }
                })
                .build(app)?;

            app.on_menu_event(|app_handle, event| {
                let state = app_handle.state::<AppState>();
                match event.id.as_ref() {
                    "toggle_panel" => {
                        let _ = toggle_popover_impl(app_handle, &state, false);
                    }
                    "toggle_focus" => {
                        let now_u = state.now_unbiased_ms();
                        let now_utc = state.now_utc();
                        let fx = if let Ok(mut guard) = state.timer.lock() {
                            match guard.phase {
                                TimerPhase::Idle => guard
                                    .start_focus(&state.db, None, None, now_u, now_utc)
                                    .unwrap_or_default(),
                                TimerPhase::Paused => guard.resume(&state.db, now_u, now_utc),
                                TimerPhase::RunningFocus
                                | TimerPhase::OvertimeFocus
                                | TimerPhase::RunningBreak => {
                                    guard.pause(&state.db, now_u, now_utc)
                                }
                                TimerPhase::AwayPrompt => Vec::new(),
                            }
                        } else {
                            Vec::new()
                        };
                        state.handle_side_effects(app_handle, fx);
                        state.emit_snapshot(app_handle);
                        state.sync.broadcast_local_timer_state(true);
                    }
                    "open_analytics" => {
                        let handle = app_handle.clone();
                        std::thread::spawn(move || {
                            let _ = commands::windows::open_dashboard_blocking(
                                handle,
                                Some("daily".into()),
                            );
                        });
                    }
                    "open_settings" => {
                        let handle = app_handle.clone();
                        std::thread::spawn(move || {
                            let _ = commands::windows::open_dashboard_blocking(
                                handle,
                                Some("settings".into()),
                            );
                        });
                    }
                    "capture_thought" => commands::windows::open_capture_impl(app_handle, false),
                    "open_pill_settings" => {
                        let handle = app_handle.clone();
                        std::thread::spawn(move || {
                            let _ = commands::windows::open_dashboard_blocking(
                                handle,
                                Some("settings:pill".into()),
                            );
                        });
                    }
                    "toggle_tracking" => {
                        if let Ok(mut s) = get_settings(&state.db) {
                            s.app_tracking_enabled = !s.app_tracking_enabled;
                            let _ = save_settings(&state.db, &s);
                            if let Ok(mut guard) = state.timer.lock() {
                                guard.settings = s.clone();
                            }
                            let _ = app_handle.emit("locus:settings-changed", &s);
                            state.emit_snapshot(app_handle);
                        }
                    }
                    "quit" => {
                        state.is_quitting.store(true, Ordering::SeqCst);
                        state.db.checkpoint_truncate();
                        app_handle.exit(0);
                    }
                    // Sizes picked in the pill's right-click menu.
                    id => {
                        commands::windows::apply_pill_menu_choice(app_handle, id);
                    }
                }
            });

            // Register Global Shortcuts (best-effort; never panic if another app owns keybind)
            let _ = app.global_shortcut().register(shortcut_start_pause);
            let _ = app.global_shortcut().register(shortcut_toggle_popover);
            let _ = app.global_shortcut().register(shortcut_capture);

            // Spawn Windows Power + Foreground Watcher + 1 Hz Timer Loop
            #[cfg(target_os = "windows")]
            let tick_fg_tx = {
                let (power_tx, power_rx) = mpsc::channel();
                power::spawn_power_monitor(power_tx);

                let power_app = app.handle().clone();
                let power_state = app_state.clone();
                std::thread::Builder::new()
                    .name("locus-power-handler".to_string())
                    .spawn(move || {
                        let sync_overlays = |app_h: &tauri::AppHandle, st: &AppState| {
                            let app_m = app_h.clone();
                            let offset = st.pill_offset_x.load(Ordering::Relaxed);
                            let pill_scale = st.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
                            let _ = app_h.run_on_main_thread(move || {
                                if let Some(pill) = app_m.get_webview_window("pill") {
                                    overlay::configure_pill_window(&pill, offset);
                                }
                                if let Some(popover) = app_m.get_webview_window("popover") {
                                    overlay::position_popover_window(&popover, offset, pill_scale);
                                }
                            });
                        };
                        let display_seq = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));

                        while let Ok(ev) = power_rx.recv() {
                            let now_u = power_state.now_unbiased_ms();
                            let now_utc = power_state.now_utc();
                            match ev {
                                power::PowerEvent::Suspended | power::PowerEvent::SessionLocked => {
                                    let fx = if let Ok(mut g) = power_state.timer.lock() {
                                        if matches!(ev, power::PowerEvent::SessionLocked) {
                                            g.on_lock(&power_state.db, now_u, now_utc)
                                        } else {
                                            g.on_power_suspend_or_lock(&power_state.db, now_u, now_utc)
                                        }
                                    } else {
                                        Vec::new()
                                    };
                                    power_state.handle_side_effects(&power_app, fx);
                                    power_state.emit_snapshot(&power_app);
                                    power_state.sync.broadcast_local_timer_state(false);
                                }
                                power::PowerEvent::Resumed | power::PowerEvent::SessionUnlocked => {
                                    let fx = if let Ok(mut g) = power_state.timer.lock() {
                                        g.on_power_resume_or_unlock(
                                            &power_state.db,
                                            now_u,
                                            now_utc,
                                        )
                                    } else {
                                        Vec::new()
                                    };
                                    power_state.handle_side_effects(&power_app, fx);
                                    power_state.emit_snapshot(&power_app);
                                    power_state.sync.broadcast_local_timer_state(false);
                                    sync_overlays(&power_app, &power_state);
                                }
                                power::PowerEvent::DisplayChanged => {
                                    sync_overlays(&power_app, &power_state);
                                    // Re-sync once Windows finishes settling work area & DPI after screen switch
                                    let seq = display_seq.fetch_add(1, Ordering::Relaxed) + 1;
                                    let seq_ref = display_seq.clone();
                                    let delayed_app = power_app.clone();
                                    let delayed_state = power_state.clone();
                                    std::thread::spawn(move || {
                                        std::thread::sleep(Duration::from_millis(350));
                                        if seq_ref.load(Ordering::Relaxed) == seq {
                                            let app_m = delayed_app.clone();
                                            let offset =
                                                delayed_state.pill_offset_x.load(Ordering::Relaxed);
                                            let pill_scale = delayed_state
                                                .pill_scale_pct
                                                .load(Ordering::Relaxed)
                                                as f64
                                                / 100.0;
                                            let _ = delayed_app.run_on_main_thread(move || {
                                                if let Some(pill) = app_m.get_webview_window("pill")
                                                {
                                                    overlay::configure_pill_window(&pill, offset);
                                                }
                                                if let Some(popover) =
                                                    app_m.get_webview_window("popover")
                                                {
                                                    overlay::position_popover_window(
                                                        &popover, offset, pill_scale,
                                                    );
                                                }
                                            });
                                        }
                                    });
                                }
                            }
                        }
                    })
                    .ok();

                let (fg_tx, fg_rx) = mpsc::channel();
                watcher::spawn_foreground_watcher(fg_tx.clone());

                let fg_app = app.handle().clone();
                let fg_state = app_state.clone();
                std::thread::Builder::new()
                    .name("locus-fg-handler".to_string())
                    .spawn(move || {
                        let icon_dir = fg_state.db.icon_cache_dir();
                        let url_reader = browser_url::BrowserUrlReader::new();
                        let mut last_url_lookup: Option<(isize, String, String, Option<String>)> =
                            None;
                        while let Ok(change) = fg_rx.recv() {
                            if change.app_exe == "locus.exe" {
                                continue;
                            }
                            let tracking_active = fg_state
                                .timer
                                .lock()
                                .ok()
                                .map(|g| {
                                    g.settings.app_tracking_enabled
                                        && matches!(
                                            g.phase,
                                            TimerPhase::RunningFocus | TimerPhase::OvertimeFocus
                                        )
                                })
                                .unwrap_or(false);
                            if !tracking_active {
                                continue;
                            }

                            let _ = icons::ensure_exe_icon_cached(
                                &change.app_exe,
                                &change.exe_path,
                                &icon_dir,
                            );

                            let url_host = if browser_url::is_browser_exe(&change.app_exe) {
                                let cached = last_url_lookup.as_ref().and_then(|(h, exe, t, host)| {
                                    if *h == change.hwnd
                                        && exe == &change.app_exe
                                        && t == &change.title
                                    {
                                        host.clone()
                                    } else {
                                        None
                                    }
                                });
                                if cached.is_some() {
                                    cached
                                } else {
                                    let host = url_reader.read_host(change.hwnd, &change.app_exe);
                                    last_url_lookup = Some((
                                        change.hwnd,
                                        change.app_exe.clone(),
                                        change.title.clone(),
                                        host.clone(),
                                    ));
                                    host
                                }
                            } else {
                                None
                            };

                            let now_u = fg_state.now_unbiased_ms();
                            let now_utc = fg_state.now_utc();
                            let changed = if let Ok(mut g) = fg_state.timer.lock() {
                                g.on_foreground_change_with_url(
                                    &change.app_exe,
                                    &change.title,
                                    url_host.as_deref(),
                                    now_u,
                                    now_utc,
                                )
                            } else {
                                false
                            };
                            if changed {
                                fg_state.emit_snapshot(&fg_app);
                                let _ = fg_app.emit("locus:activity-changed", ());
                                fg_state.sync.broadcast_live_activity(false);
                            }
                        }
                    })
                    .ok();

                // Precision hit-test loop for constant-stage pill click-through & hover expansion
                let ht_app = app.handle().clone();
                let ht_state = app_state.clone();
                std::thread::Builder::new()
                    .name("locus-pill-hittest".to_string())
                    .spawn(move || {
                        let mut currently_ignoring: Option<bool> = None;
                        let mut outside_streak: u8 = 0;
                        loop {
                            let Some(pill) = ht_app.get_webview_window("pill") else {
                                std::thread::sleep(Duration::from_millis(150));
                                continue;
                            };
                            if !pill.is_visible().unwrap_or(false) {
                                if currently_ignoring == Some(false) {
                                    let _ = ht_app.emit("locus:pill-hover", false);
                                    let _ = pill.set_ignore_cursor_events(true);
                                    currently_ignoring = Some(true);
                                    outside_streak = 0;
                                }
                                std::thread::sleep(Duration::from_millis(150));
                                continue;
                            }

                            if ht_state.pill_dragging.load(Ordering::Relaxed) {
                                if currently_ignoring != Some(false) {
                                    let _ = pill.set_ignore_cursor_events(false);
                                    currently_ignoring = Some(false);
                                }
                                std::thread::sleep(Duration::from_millis(16));
                                continue;
                            }

                            let hit_w = ht_state.pill_hit_width.load(Ordering::Relaxed);
                            let pill_scale = ht_state.pill_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
                            let notch_scale = ht_state.notch_scale_pct.load(Ordering::Relaxed) as f64 / 100.0;
                            let is_notch_mode = ht_state.pill_notch_active.load(Ordering::Relaxed);
                            let popover_visible = ht_app
                                .get_webview_window("popover")
                                .and_then(|w| w.is_visible().ok())
                                .unwrap_or(false);
                            let notch_collapsed = is_notch_mode
                                && currently_ignoring != Some(false)
                                && !popover_visible
                                && !ht_state.pill_held_open.load(Ordering::Relaxed);
                            let mut sleep_ms = 60u64;
                            if let Some((inside, near_band)) = overlay::pill_cursor_hit_state(
                                &pill,
                                hit_w,
                                pill_scale,
                                notch_scale,
                                is_notch_mode,
                                notch_collapsed,
                            ) {
                                if inside {
                                    outside_streak = 0;
                                    if currently_ignoring != Some(false) {
                                        commands::windows::remember_foreground(&ht_app);
                                        let _ = pill.set_ignore_cursor_events(false);
                                        currently_ignoring = Some(false);
                                        let _ = ht_app.emit("locus:pill-hover", true);
                                    }
                                } else if currently_ignoring.is_none() {
                                    let _ = pill.set_ignore_cursor_events(true);
                                    currently_ignoring = Some(true);
                                } else if currently_ignoring == Some(false) {
                                    outside_streak = outside_streak.saturating_add(1);
                                    if outside_streak >= 5 {
                                        let _ = ht_app.emit("locus:pill-hover", false);
                                        let _ = pill.set_ignore_cursor_events(true);
                                        currently_ignoring = Some(true);
                                        outside_streak = 0;
                                    }
                                }
                                if near_band || currently_ignoring == Some(false) {
                                    sleep_ms = 16;
                                }
                            }
                            std::thread::sleep(Duration::from_millis(sleep_ms));
                        }
                    })
                    .ok();

                fg_tx
            };

            // 1 Hz ticker thread
            let tick_app = app.handle().clone();
            let tick_state = app_state.clone();
            std::thread::Builder::new()
                .name("locus-timer-ticker".to_string())
                .spawn(move || {
                    let mut tick_count: u64 = 0;
                    #[cfg(target_os = "windows")]
                    let mut last_polled_fg: Option<(isize, String, String)> = None;
                    loop {
                        std::thread::sleep(Duration::from_secs(1));
                        tick_count += 1;

                        let now_u = tick_state.now_unbiased_ms();
                        let now_utc = tick_state.now_utc();

                        // Fallback foreground/title poll during active focus:
                        // captures sessions started via hotkey and browsers that skip NAMECHANGE.
                        #[cfg(target_os = "windows")]
                        {
                            let (tracking_active, needs_initial) = tick_state
                                .timer
                                .lock()
                                .ok()
                                .map(|g| {
                                    (
                                        g.settings.app_tracking_enabled
                                            && matches!(
                                                g.phase,
                                                TimerPhase::RunningFocus
                                                    | TimerPhase::OvertimeFocus
                                            ),
                                        g.current_activity.is_none(),
                                    )
                                })
                                .unwrap_or((false, false));
                            if tracking_active {
                                if let Some(fg) = watcher::inspect_foreground() {
                                    if fg.app_exe != "locus.exe" {
                                        let key = (fg.hwnd, fg.app_exe.clone(), fg.title.clone());
                                        if needs_initial || last_polled_fg.as_ref() != Some(&key) {
                                            last_polled_fg = Some(key);
                                            let _ = tick_fg_tx.send(fg);
                                        }
                                    }
                                }
                            } else {
                                last_polled_fg = None;
                            }
                        }

                        #[cfg(target_os = "windows")]
                        let idle_ms = power::idle_time_ms();
                        #[cfg(not(target_os = "windows"))]
                        let idle_ms = 0;

                        // Fullscreen check every 2 seconds
                        #[cfg(target_os = "windows")]
                        if tick_count % 2 == 0 {
                            let mut own_hwnds = Vec::new();
                            for label in ["pill", "popover", "dashboard"] {
                                if let Some(w) = tick_app.get_webview_window(label) {
                                    if let Some(h) = overlay::raw_hwnd_isize(&w) {
                                        own_hwnds.push(h);
                                    }
                                }
                            }
                            let fs_active = fullscreen::is_fullscreen_active(&own_hwnds);
                            let mut pill_visibility_target: Option<bool> = None;
                            if let Ok(mut guard) = tick_state.timer.lock() {
                                let behavior = guard.settings.fullscreen_behavior.as_str();
                                let new_hidden = behavior == "hide" && fs_active;
                                let new_dimmed = behavior == "dim" && fs_active;
                                if guard.fullscreen_hidden != new_hidden {
                                    guard.fullscreen_hidden = new_hidden;
                                    pill_visibility_target = Some(!new_hidden);
                                }
                                guard.fullscreen_dimmed = new_dimmed;
                            }
                            if let Some(show_pill) = pill_visibility_target {
                                if let Some(pill) = tick_app.get_webview_window("pill") {
                                    if show_pill {
                                        let _ = pill.show();
                                        overlay::keep_pill_topmost(&pill);
                                    } else {
                                        let _ = pill.hide();
                                    }
                                }
                            }
                        }

                        tick_state
                            .sync
                            .check_sync_housekeeping_tick(chrono::Utc::now().timestamp_millis());

                        let (fx, should_emit, emit_activity, phase_changed, session_committed, keep_awake) =
                            if let Ok(mut guard) = tick_state.timer.lock() {
                                let prev_phase = guard.phase;
                                let fx = guard
                                    .tick(&tick_state.db, now_u, now_utc, idle_ms)
                                    .unwrap_or_default();
                                let phase_changed = prev_phase != guard.phase;
                                let session_committed = phase_changed
                                    && prev_phase != TimerPhase::Idle
                                    && !matches!(
                                        guard.phase,
                                        TimerPhase::OvertimeFocus
                                            | TimerPhase::Paused
                                            | TimerPhase::AwayPrompt
                                    );
                                let active = guard.phase != TimerPhase::Idle
                                    || guard.show_feel_prompt_until_utc.is_some()
                                    || phase_changed;
                                let act_ping = tick_count % 3 == 0
                                    && matches!(
                                        guard.phase,
                                        TimerPhase::RunningFocus | TimerPhase::OvertimeFocus
                                    );
                                // Nobody is typing, but the phone's session runs here.
                                let keep_awake = guard.phone_led(now_utc)
                                    && matches!(
                                        guard.phase,
                                        TimerPhase::RunningFocus
                                            | TimerPhase::OvertimeFocus
                                            | TimerPhase::RunningBreak
                                    );
                                (fx, active, act_ping, phase_changed, session_committed, keep_awake)
                            } else {
                                (Vec::new(), false, false, false, false, false)
                            };

                        #[cfg(target_os = "windows")]
                        if keep_awake {
                            power::keep_awake();
                        }

                        let had_fx = !fx.is_empty();
                        if had_fx {
                            tick_state.handle_side_effects(&tick_app, fx);
                        }
                        if should_emit {
                            tick_state.emit_snapshot(&tick_app);
                        }
                        if emit_activity {
                            let _ = tick_app.emit("locus:activity-changed", ());
                            tick_state.sync.broadcast_live_activity(false);
                        }
                        if phase_changed || had_fx {
                            tick_state.sync.broadcast_local_timer_state(false);
                        }
                        if session_committed {
                            tick_state.sync.notify_local_data_changed();
                        }

                        // Poll task deadline reminders every 5 seconds
                        if tick_count % 5 == 1 {
                            let (in_focus, hold_early) = if let Ok(g) = tick_state.timer.lock() {
                                (
                                    matches!(
                                        g.phase,
                                        TimerPhase::RunningFocus | TimerPhase::OvertimeFocus
                                    ),
                                    g.settings.hold_reminders_during_focus,
                                )
                            } else {
                                (false, false)
                            };
                            if let Ok(fired) = poll_due_reminders(
                                &tick_state.db,
                                now_utc,
                                in_focus,
                                hold_early,
                            ) {
                                if !fired.is_empty() {
                                    let _ = tick_app.emit("locus:chime", "reminder");
                                    for ev in &fired {
                                        let (title, body) = format_reminder_notification(ev);
                                        let _ = tick_app
                                            .notification()
                                            .builder()
                                            .title(&title)
                                            .body(&body)
                                            .show();
                                        let _ = tick_app.emit("locus:reminder-fired", ev);
                                    }
                                    let _ = tick_app.emit("locus:tasks-changed", ());
                                }
                            }
                        }
                    }
                })
                .ok();

            // Quiet background update check on startup (only if user opted in)
            let upd_app = app.handle().clone();
            let upd_state = app_state.clone();
            std::thread::Builder::new()
                .name("locus-update-delay".to_string())
                .spawn(move || {
                    std::thread::sleep(Duration::from_secs(12));
                    let enabled = upd_state
                        .timer
                        .lock()
                        .ok()
                        .map(|g| g.settings.auto_check_updates)
                        .unwrap_or(false);
                    if enabled {
                        tauri::async_runtime::spawn(async move {
                            let _ = commands::updater::run_update_check(&upd_app, &upd_state).await;
                        });
                    }
                })
                .ok();

            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("Failed building Locus application");

    app.run(move |_app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            if !exit_state.is_quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
            } else {
                exit_state.db.checkpoint_truncate();
            }
        }
        RunEvent::Exit => {
            exit_state.db.checkpoint_truncate();
        }
        _ => {}
    });
}
