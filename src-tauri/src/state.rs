use crate::db::Database;
use crate::engine::timer::{TimerEngine, TimerSideEffect};
use crate::models::{TimerPhase, TimerSnapshot, UpdateInfo};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

#[cfg(target_os = "windows")]
use crate::platform::windows::{overlay, power};

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub timer: Arc<Mutex<TimerEngine>>,
    pub last_popover_hide_ms: Arc<AtomicU64>,
    pub pill_offset_x: Arc<AtomicI32>,
    pub pill_hit_width: Arc<AtomicI32>,
    pub pill_scale_pct: Arc<AtomicI32>,
    pub notch_scale_pct: Arc<AtomicI32>,
    pub pill_notch_active: Arc<AtomicBool>,
    pub pill_dragging: Arc<AtomicBool>,
    pub dashboard_tab: Arc<Mutex<String>>,
    pub pending_update: Arc<Mutex<Option<UpdateInfo>>>,
    pub is_quitting: Arc<AtomicBool>,
}

impl AppState {
    pub fn new(db: Database, engine: TimerEngine) -> Self {
        let initial_offset = engine.settings.pill_offset_x;
        let initial_scale = engine.settings.pill_scale.clamp(0.85, 1.4);
        let initial_scale_pct = (initial_scale * 100.0).round() as i32;
        let initial_notch_scale = engine.settings.notch_scale.clamp(0.7, 2.0);
        let initial_notch_scale_pct = (initial_notch_scale * 100.0).round() as i32;
        let initial_notch_active = engine.settings.idle_pill_style != "orb"
            && (engine.phase == TimerPhase::Idle || engine.settings.notch_while_active);
        let initial_hit_width = if initial_notch_active {
            (40.0 * initial_notch_scale).round() as i32
        } else if engine.phase == TimerPhase::Idle {
            (26.0 * initial_scale).round() as i32
        } else {
            (104.0 * initial_scale).round() as i32
        };
        Self {
            db,
            timer: Arc::new(Mutex::new(engine)),
            last_popover_hide_ms: Arc::new(AtomicU64::new(0)),
            pill_offset_x: Arc::new(AtomicI32::new(initial_offset)),
            pill_hit_width: Arc::new(AtomicI32::new(initial_hit_width)),
            pill_scale_pct: Arc::new(AtomicI32::new(initial_scale_pct)),
            notch_scale_pct: Arc::new(AtomicI32::new(initial_notch_scale_pct)),
            pill_notch_active: Arc::new(AtomicBool::new(initial_notch_active)),
            pill_dragging: Arc::new(AtomicBool::new(false)),
            dashboard_tab: Arc::new(Mutex::new("daily".to_string())),
            pending_update: Arc::new(Mutex::new(None)),
            is_quitting: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn now_unbiased_ms(&self) -> u64 {
        #[cfg(target_os = "windows")]
        {
            power::unbiased_now_ms()
        }
        #[cfg(not(target_os = "windows"))]
        {
            0
        }
    }

    pub fn now_utc(&self) -> i64 {
        chrono::Utc::now().timestamp()
    }

    pub fn emit_snapshot(&self, app: &AppHandle) {
        if let Ok(guard) = self.timer.lock() {
            let notch_active = guard.settings.idle_pill_style != "orb"
                && (guard.phase == TimerPhase::Idle || guard.settings.notch_while_active);
            self.pill_notch_active.store(notch_active, Ordering::Relaxed);
            let snap = guard.snapshot(self.now_unbiased_ms(), self.now_utc());
            let _ = app.emit("locus:timer-state", &snap);
        }
    }

    pub fn current_snapshot(&self) -> Result<TimerSnapshot, String> {
        let guard = self
            .timer
            .lock()
            .map_err(|_| "Timer state mutex poisoned".to_string())?;
        Ok(guard.snapshot(self.now_unbiased_ms(), self.now_utc()))
    }

    pub fn handle_side_effects(&self, app: &AppHandle, effects: Vec<TimerSideEffect>) {
        let mut needs_pill_resize = None;
        for fx in effects {
            match fx {
                TimerSideEffect::Chime(kind) => {
                    let _ = app.emit("locus:chime", kind);
                }
                TimerSideEffect::Notify(title, body) => {
                    let popover_visible = app
                        .get_webview_window("popover")
                        .and_then(|w| w.is_visible().ok())
                        .unwrap_or(false);
                    if !popover_visible {
                        let _ = app.notification().builder().title(&title).body(&body).show();
                    }
                }
                TimerSideEffect::PhaseChanged(phase) => {
                    needs_pill_resize = Some(phase);
                }
            }
        }
        if let Some(phase) = needs_pill_resize {
            let (notch_active, pill_scale, notch_scale) = if let Ok(guard) = self.timer.lock() {
                (
                    guard.settings.idle_pill_style != "orb"
                        && (phase == TimerPhase::Idle || guard.settings.notch_while_active),
                    guard.settings.pill_scale.clamp(0.85, 1.4),
                    guard.settings.notch_scale.clamp(0.7, 2.0),
                )
            } else {
                (false, 1.0, 1.0)
            };
            self.pill_notch_active.store(notch_active, Ordering::Relaxed);
            let hit_w = if notch_active {
                (40.0 * notch_scale).round() as i32
            } else if phase == TimerPhase::Idle {
                (26.0 * pill_scale).round() as i32
            } else {
                (104.0 * pill_scale).round() as i32
            };
            self.pill_hit_width.store(hit_w, Ordering::Relaxed);
            if let Some(pill) = app.get_webview_window("pill") {
                let _ = &pill;
                #[cfg(target_os = "windows")]
                overlay::keep_pill_topmost(&pill);
            }
        }
    }
}
