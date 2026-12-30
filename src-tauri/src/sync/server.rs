use crate::db::queries::{
    apply_delta_batch, apply_remote_reminder_action, collect_delta_since, delete_paired_device,
    get_device_name, get_or_create_device_id, get_paired_device, get_phone_distraction_guard,
    get_settings, list_paired_devices, set_device_name as db_set_device_name,
    set_phone_distraction_guard as db_set_phone_distraction_guard, update_paired_device_sync,
    update_task, upsert_paired_device,
};
use crate::db::Database;
use crate::engine::timer::{TimerEngine, TimerSideEffect};
use crate::models::{
    ActivityEventRecord, PairedDeviceInfo, PairingSessionInfo, SyncDeltaBatch, SyncStatus,
    TimerPhase,
};
use crate::state::AppState;
use crate::sync::crypto::{
    decrypt_frame, encrypt_frame, generate_pair_code, generate_random_hex,
    generate_shared_key_b64, render_qr_svg, verify_hmac_hex, wrap_key_with_code,
};
use crate::sync::protocol::{
    auth_verify_proof_message, qr_pair_proof_message, EncryptedEnvelope, EncryptedInner,
    HandshakeClientMsg, HandshakeServerMsg, LiveTimerSyncState, QrPairPayload, SyncMessage,
};
use futures_util::{SinkExt, StreamExt};
use mdns_sd::{IfKind, ServiceDaemon, ServiceInfo};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener as StdTcpListener};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::{accept_async, tungstenite::Message};

const PREFERRED_PORT: u16 = 48219;
const MDNS_SERVICE_TYPE: &str = "_locus-sync._tcp.local.";
const PAIRING_TTL_SEC: i64 = 300;
const PAIRING_MAX_ATTEMPTS: u8 = 5;
const HANDSHAKE_TIMEOUT_SEC: u64 = 15;
const KEEPALIVE_PING_SEC: u64 = 15;
const STALE_PEER_TIMEOUT_MS: i64 = 35_000;
const SYNC_IN_FLIGHT_TIMEOUT_MS: i64 = 15_000;
const PHONE_FOREGROUND_STALE_MS: i64 = 15_000;

pub struct SyncBridge {
    pub app: AppHandle,
    pub db: Database,
    pub timer: Arc<Mutex<TimerEngine>>,
}

#[derive(Debug, Clone)]
struct ActivePairingInternal {
    qr_svg: String,
    token: String,
    key_b64: String,
    pair_code: String,
    attempts_left: u8,
    expires_at_utc: i64,
    ips: Vec<String>,
}

#[derive(Debug, Clone)]
struct RemotePhoneForeground {
    session_id: String,
    app_name: String,
    classification: String,
    updated_at_ms: i64,
}

struct SyncInner {
    db: Database,
    bridge: Mutex<Option<SyncBridge>>,
    server_running: AtomicBool,
    port: AtomicU16,
    pairing: Mutex<Option<ActivePairingInternal>>,
    peer_tx: Mutex<Option<(String, u64, mpsc::UnboundedSender<SyncMessage>)>>,
    next_conn_id: AtomicU64,
    pull_in_flight: AtomicBool,
    push_in_flight: AtomicBool,
    sync_started_ms: AtomicI64,
    last_error: Mutex<Option<String>>,
    last_sync_utc: Mutex<Option<i64>>,
    last_unpaired: Mutex<Option<PairedDeviceInfo>>,
    remote_phone_foreground: Mutex<Option<RemotePhoneForeground>>,
    local_revision: AtomicU64,
    local_action_at_ms: AtomicI64,
    last_host_broadcast: Mutex<Option<String>>,
    last_live_activity_sig: Mutex<Option<String>>,
    mdns_shutdown: Mutex<Option<ServiceDaemon>>,
}

#[derive(Clone)]
pub struct SyncManager {
    inner: Arc<SyncInner>,
}

impl SyncManager {
    pub fn new(db: Database) -> Self {
        Self {
            inner: Arc::new(SyncInner {
                db,
                bridge: Mutex::new(None),
                server_running: AtomicBool::new(false),
                port: AtomicU16::new(0),
                pairing: Mutex::new(None),
                peer_tx: Mutex::new(None),
                next_conn_id: AtomicU64::new(1),
                pull_in_flight: AtomicBool::new(false),
                push_in_flight: AtomicBool::new(false),
                sync_started_ms: AtomicI64::new(0),
                last_error: Mutex::new(None),
                last_sync_utc: Mutex::new(None),
                last_unpaired: Mutex::new(None),
                remote_phone_foreground: Mutex::new(None),
                local_revision: AtomicU64::new(0),
                local_action_at_ms: AtomicI64::new(0),
                last_host_broadcast: Mutex::new(None),
                last_live_activity_sig: Mutex::new(None),
                mdns_shutdown: Mutex::new(None),
            }),
        }
    }

    pub fn attach_bridge(&self, app: AppHandle, db: Database, timer: Arc<Mutex<TimerEngine>>) {
        if let Ok(mut guard) = self.inner.bridge.lock() {
            *guard = Some(SyncBridge { app, db, timer });
        }
    }

    pub fn get_status(&self) -> Result<SyncStatus, String> {
        let device_id = get_or_create_device_id(&self.inner.db)?;
        let device_name = get_device_name(&self.inner.db)?;
        let paired_devices = list_paired_devices(&self.inner.db)?;
        let phone_distraction_guard = get_phone_distraction_guard(&self.inner.db)?;

        let server_running = self.inner.server_running.load(Ordering::Relaxed);
        let raw_port = self.inner.port.load(Ordering::Relaxed);
        let port = if server_running && raw_port > 0 {
            Some(raw_port)
        } else {
            None
        };

        let paired_device = paired_devices.into_iter().next();
        let connected = self
            .inner
            .peer_tx
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false);

        let last_error = self.inner.last_error.lock().ok().and_then(|g| g.clone());
        let last_synced_at_utc = self
            .inner
            .last_sync_utc
            .lock()
            .ok()
            .and_then(|g| *g)
            .or_else(|| {
                paired_device
                    .as_ref()
                    .map(|d| d.last_synced_at_utc)
                    .filter(|&ts| ts > 0)
            });

        let now_utc = chrono::Utc::now().timestamp();
        let pairing = {
            let mut expired = false;
            let info = self.inner.pairing.lock().ok().and_then(|g| {
                g.as_ref().and_then(|p| {
                    if now_utc > p.expires_at_utc {
                        expired = true;
                        None
                    } else {
                        Some(PairingSessionInfo {
                            qr_svg: p.qr_svg.clone(),
                            ips: p.ips.clone(),
                            port: raw_port,
                            pair_code: p.pair_code.clone(),
                            expires_at_utc: p.expires_at_utc,
                        })
                    }
                })
            });
            if expired {
                if let Ok(mut g) = self.inner.pairing.lock() {
                    *g = None;
                }
            }
            info
        };

        Ok(SyncStatus {
            device_id,
            device_name,
            phone_distraction_guard,
            server_running,
            port,
            paired_device,
            connected,
            syncing: is_syncing(&self.inner),
            last_synced_at_utc,
            last_error,
            pairing,
        })
    }

    pub fn start_if_paired(&self) {
        if let Ok(devices) = list_paired_devices(&self.inner.db) {
            if !devices.is_empty() {
                if let Err(err) = self.ensure_server_started() {
                    set_last_error(&self.inner, Some(err));
                }
            }
        }
    }

    pub fn start_pairing(&self) -> Result<PairingSessionInfo, String> {
        self.ensure_server_started()?;

        let device_id = get_or_create_device_id(&self.inner.db)?;
        let device_name = get_device_name(&self.inner.db)?;
        let port = self.inner.port.load(Ordering::Relaxed);
        let ips = collect_lan_ipv4();
        let token = generate_random_hex(16);
        let key_b64 = generate_shared_key_b64();
        let pair_code = generate_pair_code();
        let expires_at_utc = chrono::Utc::now().timestamp() + PAIRING_TTL_SEC;

        let qr_struct = QrPairPayload {
            v: 1,
            id: device_id,
            name: device_name,
            ips: ips.clone(),
            port,
            token: token.clone(),
            key: key_b64.clone(),
        };
        let qr_payload = serde_json::to_string(&qr_struct).map_err(|e| e.to_string())?;
        let qr_svg = render_qr_svg(&qr_payload)?;

        let internal = ActivePairingInternal {
            qr_svg: qr_svg.clone(),
            token,
            key_b64,
            pair_code: pair_code.clone(),
            attempts_left: PAIRING_MAX_ATTEMPTS,
            expires_at_utc,
            ips: ips.clone(),
        };

        if let Ok(mut guard) = self.inner.pairing.lock() {
            *guard = Some(internal);
        }

        emit_sync_status(&self.inner);

        Ok(PairingSessionInfo {
            qr_svg,
            ips,
            port,
            pair_code,
            expires_at_utc,
        })
    }

    pub fn cancel_pairing(&self) {
        if let Ok(mut guard) = self.inner.pairing.lock() {
            *guard = None;
        }
        emit_sync_status(&self.inner);
    }

    pub fn unpair_device(
        &self,
        device_id: Option<String>,
    ) -> Result<Option<PairedDeviceInfo>, String> {
        let target_id = match device_id {
            Some(id) => id,
            None => {
                let devices = list_paired_devices(&self.inner.db)?;
                match devices.into_iter().next() {
                    Some(d) => d.device_id,
                    None => return Ok(None),
                }
            }
        };

        // Notify connected peer before removing credentials & dropping channel.
        self.send_to_peer_if(&target_id, SyncMessage::Unpair {});

        let removed = delete_paired_device(&self.inner.db, &target_id)?;
        if let Some(ref dev) = removed {
            if let Ok(mut cache) = self.inner.last_unpaired.lock() {
                *cache = Some(dev.clone());
            }
        }

        let mut disconnected_peer = false;
        if let Ok(mut guard) = self.inner.peer_tx.lock() {
            if let Some((ref id, _, _)) = *guard {
                if id == &target_id {
                    *guard = None;
                    disconnected_peer = true;
                }
            }
        }
        clear_all_syncing(&self.inner);

        let had_phone_fg = clear_remote_phone_foreground(&self.inner);

        if disconnected_peer || had_phone_fg {
            emit_snapshot(&self.inner);
        }
        emit_sync_status(&self.inner);
        Ok(removed)
    }

    pub fn restore_unpaired_device(&self, mut device: PairedDeviceInfo) -> Result<(), String> {
        if device.shared_key_b64.is_empty() {
            if let Ok(cache) = self.inner.last_unpaired.lock() {
                if let Some(ref cached) = *cache {
                    if cached.device_id == device.device_id {
                        device.shared_key_b64 = cached.shared_key_b64.clone();
                    }
                }
            }
        }
        if device.shared_key_b64.is_empty() {
            return Err("Missing pairing key for restore".to_string());
        }
        upsert_paired_device(&self.inner.db, &device)?;
        self.start_if_paired();
        emit_sync_status(&self.inner);
        Ok(())
    }

    pub fn trigger_sync_now(&self) -> Result<(), String> {
        let peer_id = self
            .inner
            .peer_tx
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|(id, _, _)| id.clone()))
            .ok_or_else(|| "No companion device connected".to_string())?;

        let since_utc = get_paired_device(&self.inner.db, &peer_id)?
            .map(|d| d.last_synced_at_utc)
            .unwrap_or(0);

        send_to_peer(&self.inner, SyncMessage::DeltaRequest { since_utc })?;
        set_pull_syncing(&self.inner, true);
        emit_sync_status(&self.inner);
        push_delta_to_peer(&self.inner, since_utc);
        Ok(())
    }

    pub fn set_device_name(&self, name: &str) -> Result<SyncStatus, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Device name cannot be empty".to_string());
        }
        db_set_device_name(&self.inner.db, trimmed)?;
        if self.inner.server_running.load(Ordering::Relaxed) {
            let port = self.inner.port.load(Ordering::Relaxed);
            if port > 0 {
                let _ = register_mdns(&self.inner, port, &collect_lan_ipv4());
            }
        }
        emit_sync_status(&self.inner);
        self.get_status()
    }

    pub fn set_phone_distraction_guard(&self, enabled: bool) -> Result<SyncStatus, String> {
        db_set_phone_distraction_guard(&self.inner.db, enabled)?;
        if !enabled && clear_remote_phone_foreground(&self.inner) {
            emit_snapshot(&self.inner);
        }
        self.notify_local_data_changed();
        emit_sync_status(&self.inner);
        self.get_status()
    }

    pub fn notify_local_data_changed(&self) {
        let Some(peer_id) = self
            .inner
            .peer_tx
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|(id, _, _)| id.clone()))
        else {
            return;
        };

        let since_utc = get_paired_device(&self.inner.db, &peer_id)
            .ok()
            .flatten()
            .map(|d| d.last_synced_at_utc)
            .unwrap_or(0);

        push_delta_to_peer(&self.inner, since_utc);
    }

    pub fn notify_reminder_action(
        &self,
        task_id: &str,
        action: &str,
        snooze_until_utc: Option<i64>,
    ) {
        let _ = send_to_peer(
            &self.inner,
            SyncMessage::ReminderAction {
                task_id: task_id.to_string(),
                action: action.to_string(),
                snooze_until_utc,
            },
        );
    }

    pub fn broadcast_local_timer_state(&self, is_action: bool) {
        let now_ms = chrono::Utc::now().timestamp_millis();
        if is_action {
            self.inner
                .local_action_at_ms
                .store(now_ms, Ordering::SeqCst);
        }

        let has_peer = self
            .inner
            .peer_tx
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false);
        if !has_peer {
            return;
        }

        let Some(state) = build_local_live_state(&self.inner, is_action, now_ms) else {
            return;
        };

        let dedup_sig = format!(
            "{}:{:?}:{:?}:{}:{}:{}:{}:{:?}:{}:{}:{}:{}:{}",
            state.phase,
            state.pre_pause_phase,
            state.session_id,
            state.kind,
            state.preset_id,
            state.round_index,
            state.rounds_before_long,
            state.active_task_id,
            state.accumulated_active_sec,
            state.accumulated_overtime_sec,
            state.accumulated_paused_sec,
            state.pause_count,
            state.break_complete,
        );

        let should_send = if is_action {
            if let Ok(mut last) = self.inner.last_host_broadcast.lock() {
                *last = Some(dedup_sig);
            }
            true
        } else if let Ok(mut last) = self.inner.last_host_broadcast.lock() {
            if last.as_deref() == Some(dedup_sig.as_str()) {
                false
            } else {
                *last = Some(dedup_sig);
                true
            }
        } else {
            true
        };

        if should_send {
            let _ = send_to_peer(&self.inner, SyncMessage::TimerState(state));
        }
    }

    pub fn broadcast_live_activity(&self, force: bool) {
        let has_peer = self
            .inner
            .peer_tx
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false);
        if !has_peer {
            return;
        }

        let Some((app, _, timer)) = clone_bridge(&self.inner) else {
            return;
        };
        let (now_u, _) = bridge_timestamps(&app);
        let snapshot_data = {
            let Ok(guard) = timer.lock() else {
                return;
            };
            let is_active_focus = guard.kind == "focus"
                && matches!(
                    guard.phase,
                    TimerPhase::RunningFocus | TimerPhase::OvertimeFocus | TimerPhase::Paused
                );
            let Some(sid) = guard.session_id.clone() else {
                return;
            };
            if !is_active_focus {
                return;
            }
            let events = guard.live_activity_events(now_u);
            let (curr_name, curr_cls) = match &guard.current_activity {
                Some(curr) => (Some(curr.app_name.clone()), Some(curr.classification.clone())),
                None => (None, None),
            };
            (sid, events, curr_name, curr_cls)
        };

        let (session_id, raw_activities, current_app_name, current_app_classification) =
            snapshot_data;
        let activities = compact_live_activities(raw_activities, 80);

        let mut sig = format!(
            "{}:{:?}:{:?}",
            session_id, current_app_name, current_app_classification
        );
        for a in &activities {
            sig.push('|');
            sig.push_str(&format!(
                "{}:{}:{}:{}",
                a.app_exe, a.app_name, a.classification, a.duration_sec
            ));
        }

        let should_send = if force {
            if let Ok(mut last) = self.inner.last_live_activity_sig.lock() {
                *last = Some(sig);
            }
            true
        } else if let Ok(mut last) = self.inner.last_live_activity_sig.lock() {
            if last.as_deref() == Some(sig.as_str()) {
                false
            } else {
                *last = Some(sig);
                true
            }
        } else {
            true
        };

        if should_send {
            let _ = send_to_peer(
                &self.inner,
                SyncMessage::LiveActivity {
                    session_id,
                    activities,
                    current_app_name,
                    current_app_classification,
                },
            );
        }
    }

    pub fn active_phone_distraction(
        &self,
        local_session_id: Option<&str>,
        now_ms: i64,
    ) -> Option<String> {
        let sid = local_session_id?;
        let guard = self.inner.remote_phone_foreground.lock().ok()?;
        let fg = guard.as_ref()?;
        if fg.session_id == sid
            && fg.classification == "distracting"
            && now_ms.saturating_sub(fg.updated_at_ms) <= PHONE_FOREGROUND_STALE_MS
        {
            Some(fg.app_name.clone())
        } else {
            None
        }
    }

    #[cfg(test)]
    pub(crate) fn set_test_phone_foreground(
        &self,
        session_id: &str,
        app_name: &str,
        classification: &str,
        updated_at_ms: i64,
    ) {
        if let Ok(mut guard) = self.inner.remote_phone_foreground.lock() {
            *guard = Some(RemotePhoneForeground {
                session_id: session_id.to_string(),
                app_name: format_phone_app_name(app_name),
                classification: classification.to_string(),
                updated_at_ms,
            });
        }
    }

    #[cfg(test)]
    pub(crate) fn set_test_pairing_expiry(&self, pair_code: &str, expires_at_utc: i64) {
        if let Ok(mut guard) = self.inner.pairing.lock() {
            *guard = Some(ActivePairingInternal {
                qr_svg: String::new(),
                token: "test_token".to_string(),
                key_b64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".to_string(),
                pair_code: pair_code.to_string(),
                attempts_left: 5,
                expires_at_utc,
                ips: Vec::new(),
            });
        }
    }

    #[cfg(test)]
    pub(crate) fn set_test_syncing_since(&self, pull: bool, push: bool, started_ms: i64) {
        self.inner.pull_in_flight.store(pull, Ordering::Relaxed);
        self.inner.push_in_flight.store(push, Ordering::Relaxed);
        self.inner.sync_started_ms.store(started_ms, Ordering::Relaxed);
    }

    pub fn check_sync_housekeeping_tick(&self, now_ms: i64) {
        let mut snapshot_changed = false;
        let mut status_changed = false;

        if let Ok(mut fg_guard) = self.inner.remote_phone_foreground.lock() {
            if let Some(ref fg) = *fg_guard {
                if now_ms.saturating_sub(fg.updated_at_ms) > PHONE_FOREGROUND_STALE_MS {
                    *fg_guard = None;
                    snapshot_changed = true;
                }
            }
        }

        let now_utc = now_ms / 1000;
        if let Ok(mut pairing_guard) = self.inner.pairing.lock() {
            if let Some(ref pairing) = *pairing_guard {
                if now_utc > pairing.expires_at_utc {
                    *pairing_guard = None;
                    status_changed = true;
                }
            }
        }

        let started_ms = self.inner.sync_started_ms.load(Ordering::Relaxed);
        if started_ms > 0
            && is_syncing(&self.inner)
            && now_ms.saturating_sub(started_ms) > SYNC_IN_FLIGHT_TIMEOUT_MS
            && clear_all_syncing(&self.inner)
        {
            status_changed = true;
        }

        if snapshot_changed {
            emit_snapshot(&self.inner);
        }
        if status_changed {
            emit_sync_status(&self.inner);
        }
    }

    fn ensure_server_started(&self) -> Result<(), String> {
        if self
            .inner
            .server_running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Ok(());
        }

        let listener_res = StdTcpListener::bind(("0.0.0.0", PREFERRED_PORT))
            .or_else(|_| StdTcpListener::bind(("0.0.0.0", 0)));
        let std_listener = match listener_res {
            Ok(l) => l,
            Err(e) => {
                self.inner.server_running.store(false, Ordering::SeqCst);
                return Err(format!("Failed binding sync WebSocket server: {e}"));
            }
        };

        let port = match std_listener.local_addr() {
            Ok(addr) => addr.port(),
            Err(e) => {
                self.inner.server_running.store(false, Ordering::SeqCst);
                return Err(format!("Failed reading bound sync port: {e}"));
            }
        };

        if let Err(e) = std_listener.set_nonblocking(true) {
            self.inner.server_running.store(false, Ordering::SeqCst);
            return Err(format!("Failed setting sync listener nonblocking: {e}"));
        }

        self.inner.port.store(port, Ordering::Relaxed);
        let ips = collect_lan_ipv4();
        if let Err(e) = register_mdns(&self.inner, port, &ips) {
            set_last_error(&self.inner, Some(format!("mDNS warning: {e}")));
        }

        let inner = Arc::clone(&self.inner);
        tauri::async_runtime::spawn(async move {
            run_accept_loop(inner, std_listener).await;
        });

        emit_sync_status(&self.inner);
        Ok(())
    }

    fn send_to_peer_if(&self, expected_device_id: &str, msg: SyncMessage) {
        let tx = self.inner.peer_tx.lock().ok().and_then(|g| {
            g.as_ref()
                .filter(|(id, _, _)| id == expected_device_id)
                .map(|(_, _, tx)| tx.clone())
        });
        if let Some(tx) = tx {
            let _ = tx.send(msg);
        }
    }
}

async fn run_accept_loop(inner: Arc<SyncInner>, std_listener: StdTcpListener) {
    let listener = match TcpListener::from_std(std_listener) {
        Ok(l) => l,
        Err(e) => {
            set_last_error(&inner, Some(format!("Async listener error: {e}")));
            inner.server_running.store(false, Ordering::SeqCst);
            emit_sync_status(&inner);
            return;
        }
    };

    loop {
        match listener.accept().await {
            Ok((stream, addr)) => {
                let conn_inner = Arc::clone(&inner);
                tauri::async_runtime::spawn(async move {
                    handle_connection(conn_inner, stream, addr).await;
                });
            }
            Err(e) => {
                set_last_error(&inner, Some(format!("Accept error: {e}")));
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }
}

#[derive(Debug, Clone)]
struct AuthenticatedPeer {
    device_id: String,
    shared_key_b64: String,
}

async fn handle_connection(inner: Arc<SyncInner>, stream: TcpStream, addr: SocketAddr) {
    let ws = match accept_async(stream).await {
        Ok(ws) => ws,
        Err(_) => return,
    };
    let (mut ws_tx, mut ws_rx) = ws.split();

    let peer = match perform_handshake(&inner, &mut ws_tx, &mut ws_rx, addr).await {
        Some(p) => p,
        None => return,
    };

    let conn_id = inner.next_conn_id.fetch_add(1, Ordering::SeqCst);
    let (tx, mut rx) = mpsc::unbounded_channel::<SyncMessage>();
    register_active_peer(&inner, &peer, conn_id, &tx);

    let shared_key = peer.shared_key_b64.clone();
    let mut send_seq: u64 = 1;
    let mut last_recv_seq: u64 = 0;
    let mut last_rx_ms: i64 = chrono::Utc::now().timestamp_millis();
    let mut ping_interval = tokio::time::interval(Duration::from_secs(KEEPALIVE_PING_SEC));
    ping_interval.tick().await;

    loop {
        tokio::select! {
            maybe_out = rx.recv() => {
                let Some(msg) = maybe_out else {
                    break;
                };
                let is_unpair = matches!(msg, SyncMessage::Unpair {});
                let inner_frame = EncryptedInner { n: send_seq, msg };
                send_seq += 1;
                let Ok(json) = serde_json::to_string(&inner_frame) else {
                    continue;
                };
                match encrypt_frame(&shared_key, &json) {
                    Ok((iv, ct)) => {
                        let env = EncryptedEnvelope { iv, ct };
                        if let Ok(env_json) = serde_json::to_string(&env) {
                            if ws_tx.send(Message::Text(env_json)).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(e) => {
                        set_last_error(&inner, Some(e));
                        break;
                    }
                }
                if is_unpair {
                    break;
                }
            }
            _ = ping_interval.tick() => {
                let now_ms = chrono::Utc::now().timestamp_millis();
                if now_ms.saturating_sub(last_rx_ms) > STALE_PEER_TIMEOUT_MS {
                    set_last_error(&inner, Some("Sync connection timed out".to_string()));
                    break;
                }
                let _ = tx.send(SyncMessage::Ping { ts_ms: now_ms });
            }
            maybe_in = ws_rx.next() => {
                match maybe_in {
                    Some(Ok(Message::Text(text))) => {
                        let Ok(env) = serde_json::from_str::<EncryptedEnvelope>(&text) else {
                            set_last_error(&inner, Some("Malformed encrypted envelope".to_string()));
                            break;
                        };
                        let Ok(plaintext) = decrypt_frame(&shared_key, &env.iv, &env.ct) else {
                            set_last_error(&inner, Some("Frame decryption failed".to_string()));
                            break;
                        };
                        let frame = match serde_json::from_str::<EncryptedInner>(&plaintext) {
                            Ok(f) => f,
                            Err(e) => {
                                set_last_error(&inner, Some(format!("Malformed decrypted frame: {e}")));
                                break;
                            }
                        };
                        if frame.n <= last_recv_seq {
                            set_last_error(&inner, Some("Replay or out-of-order sync frame".to_string()));
                            break;
                        }
                        last_recv_seq = frame.n;
                        last_rx_ms = chrono::Utc::now().timestamp_millis();

                        let is_still_active = inner
                            .peer_tx
                            .lock()
                            .ok()
                            .and_then(|g| g.as_ref().map(|(_, active_id, _)| *active_id == conn_id))
                            .unwrap_or(false);
                        if !is_still_active {
                            break;
                        }

                        let should_close = handle_sync_message(&inner, &peer, frame.msg);
                        if should_close {
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        last_rx_ms = chrono::Utc::now().timestamp_millis();
                        if ws_tx.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {
                        last_rx_ms = chrono::Utc::now().timestamp_millis();
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => {
                        break;
                    }
                    _ => {}
                }
            }
        }
    }

    // Clear active peer only if this connection is still the registered one.
    let mut cleared = false;
    if let Ok(mut guard) = inner.peer_tx.lock() {
        if let Some((_, active_id, _)) = *guard {
            if active_id == conn_id {
                *guard = None;
                cleared = true;
            }
        }
    }

    if cleared {
        let had_phone_fg = clear_remote_phone_foreground(&inner);
        clear_all_syncing(&inner);
        emit_sync_status(&inner);
        if had_phone_fg {
            emit_snapshot(&inner);
        }
    }
}

fn register_active_peer(
    inner: &Arc<SyncInner>,
    peer: &AuthenticatedPeer,
    conn_id: u64,
    tx: &mpsc::UnboundedSender<SyncMessage>,
) {
    clear_all_syncing(inner);
    if let Ok(mut guard) = inner.peer_tx.lock() {
        *guard = Some((peer.device_id.clone(), conn_id, tx.clone()));
    }
    if let Ok(mut b) = inner.last_host_broadcast.lock() {
        *b = None;
    }
    if let Ok(mut a) = inner.last_live_activity_sig.lock() {
        *a = None;
    }
    set_last_error(inner, None);

    let since_utc = get_paired_device(&inner.db, &peer.device_id)
        .ok()
        .flatten()
        .map(|d| d.last_synced_at_utc)
        .unwrap_or(0);
    if tx.send(SyncMessage::DeltaRequest { since_utc }).is_ok() {
        set_pull_syncing(inner, true);
    }

    emit_sync_status(inner);
    emit_snapshot(inner);

    if let Some(local_state) =
        build_local_live_state(inner, false, chrono::Utc::now().timestamp_millis())
    {
        let _ = tx.send(SyncMessage::TimerState(local_state));
        SyncManager {
            inner: Arc::clone(inner),
        }
        .broadcast_live_activity(true);
    }
}

async fn perform_handshake<S, R>(
    inner: &Arc<SyncInner>,
    ws_tx: &mut S,
    ws_rx: &mut R,
    addr: SocketAddr,
) -> Option<AuthenticatedPeer>
where
    S: SinkExt<Message> + Unpin,
    R: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let first_msg = read_handshake_msg(ws_rx).await?;
    let desktop_id = get_or_create_device_id(&inner.db).ok()?;
    let desktop_name = get_device_name(&inner.db).ok()?;
    let now_utc = chrono::Utc::now().timestamp();
    let now_ms = chrono::Utc::now().timestamp_millis();
    let peer_host = addr.ip().to_string();
    let peer_port = addr.port() as i64;

    match first_msg {
        HandshakeClientMsg::PairQr {
            v: _,
            token,
            device_id,
            device_name,
            platform,
            proof,
        } => {
            let pairing_opt = inner.pairing.lock().ok().and_then(|g| g.clone());
            let Some(p) = pairing_opt else {
                let _ = send_handshake(
                    ws_tx,
                    &HandshakeServerMsg::AuthError {
                        message: "No active pairing session".to_string(),
                    },
                )
                .await;
                return None;
            };
            if now_utc > p.expires_at_utc {
                if let Ok(mut g) = inner.pairing.lock() {
                    *g = None;
                }
                emit_sync_status(inner);
                let _ = send_handshake(
                    ws_tx,
                    &HandshakeServerMsg::AuthError {
                        message: "Pairing session expired".to_string(),
                    },
                )
                .await;
                return None;
            }
            if let Some(ref tok) = token {
                if !constant_time_eq(tok.as_bytes(), p.token.as_bytes()) {
                    let _ = send_handshake(
                        ws_tx,
                        &HandshakeServerMsg::AuthError {
                            message: "Pairing token mismatch".to_string(),
                        },
                    )
                    .await;
                    return None;
                }
            }

            let expected_msg = qr_pair_proof_message(&p.token, &device_id);
            let valid = verify_hmac_hex(&p.key_b64, &expected_msg, &proof).unwrap_or(false);
            if !valid {
                let _ = send_handshake(
                    ws_tx,
                    &HandshakeServerMsg::AuthError {
                        message: "Invalid QR pairing proof".to_string(),
                    },
                )
                .await;
                return None;
            }

            let dev = PairedDeviceInfo {
                device_id: device_id.clone(),
                name: device_name,
                platform,
                shared_key_b64: p.key_b64.clone(),
                last_host: Some(peer_host),
                last_port: Some(peer_port),
                last_synced_at_utc: 0,
                created_at_utc: now_utc,
            };
            if let Err(e) = upsert_paired_device(&inner.db, &dev) {
                let _ = send_handshake(
                    ws_tx,
                    &HandshakeServerMsg::AuthError { message: e },
                )
                .await;
                return None;
            }

            if let Ok(mut g) = inner.pairing.lock() {
                *g = None;
            }
            let _ = send_handshake(
                ws_tx,
                &HandshakeServerMsg::PairOk {
                    device_id: desktop_id,
                    name: desktop_name,
                    platform: "windows".to_string(),
                    server_now_ms: now_ms,
                },
            )
            .await;

            Some(AuthenticatedPeer {
                device_id,
                shared_key_b64: p.key_b64,
            })
        }

        HandshakeClientMsg::PairCode {
            v: _,
            device_id,
            device_name,
            platform,
            code,
            client_nonce,
        } => {
            let attempt_res = {
                let Ok(mut g) = inner.pairing.lock() else {
                    return None;
                };
                match g.as_mut() {
                    None => Err("No active pairing session".to_string()),
                    Some(p) => {
                        if now_utc > p.expires_at_utc || p.attempts_left == 0 {
                            *g = None;
                            Err("Pairing session expired".to_string())
                        } else {
                            p.attempts_left = p.attempts_left.saturating_sub(1);
                            let matches = code
                                .as_deref()
                                .map(|supplied| {
                                    constant_time_eq(
                                        supplied.trim().as_bytes(),
                                        p.pair_code.as_bytes(),
                                    )
                                })
                                .unwrap_or(false);
                            if matches {
                                let key_b64 = p.key_b64.clone();
                                let pair_code = p.pair_code.clone();
                                *g = None;
                                Ok((pair_code, key_b64))
                            } else {
                                if p.attempts_left == 0 {
                                    *g = None;
                                }
                                Err("Invalid pairing code".to_string())
                            }
                        }
                    }
                }
            };

            let (pair_code, key_b64) = match attempt_res {
                Ok(pair) => pair,
                Err(message) => {
                    emit_sync_status(inner);
                    let _ = send_handshake(ws_tx, &HandshakeServerMsg::AuthError { message }).await;
                    return None;
                }
            };

            let Ok((iv, wrapped_key)) = wrap_key_with_code(&pair_code, &client_nonce, &key_b64)
            else {
                let _ = send_handshake(
                    ws_tx,
                    &HandshakeServerMsg::AuthError {
                        message: "Key wrapping failed".to_string(),
                    },
                )
                .await;
                return None;
            };

            let dev = PairedDeviceInfo {
                device_id: device_id.clone(),
                name: device_name,
                platform,
                shared_key_b64: key_b64.clone(),
                last_host: Some(peer_host),
                last_port: Some(peer_port),
                last_synced_at_utc: 0,
                created_at_utc: now_utc,
            };

            if let Err(e) = upsert_paired_device(&inner.db, &dev) {
                let _ = send_handshake(ws_tx, &HandshakeServerMsg::AuthError { message: e }).await;
                return None;
            }

            let _ = send_handshake(
                ws_tx,
                &HandshakeServerMsg::PairCodeOk {
                    device_id: desktop_id,
                    name: desktop_name,
                    platform: "windows".to_string(),
                    wrapped_key,
                    iv,
                    server_now_ms: now_ms,
                },
            )
            .await;

            Some(AuthenticatedPeer {
                device_id,
                shared_key_b64: key_b64,
            })
        }

        HandshakeClientMsg::AuthHello {
            v: _,
            device_id,
            client_now_ms: _,
            client_nonce,
        } => {
            let Ok(Some(device)) = get_paired_device(&inner.db, &device_id) else {
                let _ = send_handshake(
                    ws_tx,
                    &HandshakeServerMsg::AuthRevoked {
                        reason: Some("Device was unpaired".to_string()),
                    },
                )
                .await;
                return None;
            };

            let server_nonce = generate_random_hex(32);
            if !send_handshake(
                ws_tx,
                &HandshakeServerMsg::AuthChallenge {
                    server_nonce: server_nonce.clone(),
                    device_id: desktop_id.clone(),
                    name: desktop_name.clone(),
                    server_now_ms: now_ms,
                },
            )
            .await
            {
                return None;
            }

            let Some(HandshakeClientMsg::AuthVerify {
                device_id: _,
                proof,
                client_now_ms: _,
            }) = read_handshake_msg(ws_rx).await
            else {
                let _ = send_handshake(
                    ws_tx,
                    &HandshakeServerMsg::AuthError {
                        message: "Expected auth_verify".to_string(),
                    },
                )
                .await;
                return None;
            };

            let transcript = auth_verify_proof_message(&client_nonce, &server_nonce, &device_id);
            let valid =
                verify_hmac_hex(&device.shared_key_b64, &transcript, &proof).unwrap_or(false);
            if !valid {
                let _ = send_handshake(
                    ws_tx,
                    &HandshakeServerMsg::AuthError {
                        message: "Authentication failed".to_string(),
                    },
                )
                .await;
                return None;
            }

            let server_ok_ms = chrono::Utc::now().timestamp_millis();
            let _ = update_paired_device_sync(
                &inner.db,
                &device_id,
                Some(&peer_host),
                Some(peer_port),
                device.last_synced_at_utc,
            );
            let _ = send_handshake(
                ws_tx,
                &HandshakeServerMsg::AuthOk {
                    server_now_ms: server_ok_ms,
                    device_id: desktop_id,
                    name: desktop_name,
                },
            )
            .await;

            Some(AuthenticatedPeer {
                device_id: device.device_id,
                shared_key_b64: device.shared_key_b64,
            })
        }

        HandshakeClientMsg::AuthVerify { .. } => {
            let _ = send_handshake(
                ws_tx,
                &HandshakeServerMsg::AuthError {
                    message: "Unexpected auth_verify before auth_hello".to_string(),
                },
            )
            .await;
            None
        }
    }
}

async fn read_handshake_msg<R>(ws_rx: &mut R) -> Option<HandshakeClientMsg>
where
    R: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let timeout = Duration::from_secs(HANDSHAKE_TIMEOUT_SEC);
    let next = tokio::time::timeout(timeout, ws_rx.next()).await.ok()??;
    match next {
        Ok(Message::Text(txt)) => serde_json::from_str::<HandshakeClientMsg>(&txt).ok(),
        _ => None,
    }
}

async fn send_handshake<S>(ws_tx: &mut S, msg: &HandshakeServerMsg) -> bool
where
    S: SinkExt<Message> + Unpin,
{
    let Ok(txt) = serde_json::to_string(msg) else {
        return false;
    };
    ws_tx.send(Message::Text(txt)).await.is_ok()
}

fn handle_sync_message(
    inner: &Arc<SyncInner>,
    peer: &AuthenticatedPeer,
    msg: SyncMessage,
) -> bool {
    match msg {
        SyncMessage::DeltaRequest { since_utc } => {
            push_delta_to_peer(inner, since_utc);
            false
        }

        SyncMessage::DeltaBatch {
            server_now_utc,
            tasks,
            presets,
            sessions,
            shared_settings,
            tombstones,
        } => {
            set_pull_syncing(inner, true);
            emit_sync_status(inner);

            let now_utc = chrono::Utc::now().timestamp();
            let batch = SyncDeltaBatch {
                server_now_utc,
                tasks,
                presets,
                sessions,
                shared_settings,
                tombstones,
            };
            match apply_delta_batch(&inner.db, &batch, now_utc) {
                Ok(applied) => {
                    let _ = update_paired_device_sync(
                        &inner.db,
                        &peer.device_id,
                        None,
                        None,
                        server_now_utc,
                    );
                    if let Ok(mut ls) = inner.last_sync_utc.lock() {
                        *ls = Some(server_now_utc);
                    }
                    let _ = send_to_peer(
                        inner,
                        SyncMessage::DeltaAck {
                            synced_at_utc: server_now_utc,
                        },
                    );
                    if let Some((app, db, timer)) = clone_bridge(inner) {
                        if let Ok(mut guard) = timer.lock() {
                            guard.refresh_config(&db);
                            guard.refresh_today_cache(&db);
                            guard.refresh_active_task_title(&db);
                        }
                        if applied.tasks_changed {
                            let _ = app.emit("locus:tasks-changed", ());
                        }
                        if applied.sessions_changed {
                            let _ = app.emit("locus:sessions-changed", ());
                            let _ = app.emit("locus:activity-changed", ());
                        }
                        if applied.settings_changed {
                            if let Ok(fresh) = get_settings(&db) {
                                let _ = app.emit("locus:settings-changed", &fresh);
                            }
                            if !get_phone_distraction_guard(&db).unwrap_or(true) {
                                clear_remote_phone_foreground(inner);
                            }
                        }
                        if applied.presets_changed {
                            let _ = app.emit("locus:presets-changed", ());
                        }
                    }
                    emit_snapshot(inner);
                }
                Err(e) => {
                    set_last_error(inner, Some(format!("Delta apply error: {e}")));
                }
            }

            set_pull_syncing(inner, false);
            emit_sync_status(inner);
            false
        }

        SyncMessage::DeltaAck { synced_at_utc } => {
            let _ = update_paired_device_sync(
                &inner.db,
                &peer.device_id,
                None,
                None,
                synced_at_utc,
            );
            if let Ok(mut ls) = inner.last_sync_utc.lock() {
                *ls = Some(synced_at_utc);
            }
            set_push_syncing(inner, false);
            emit_sync_status(inner);
            false
        }

        SyncMessage::TimerState(_) | SyncMessage::LiveActivity { .. } => false,

        SyncMessage::TimerCommand {
            command,
            preset_id,
            task_id,
            rounds,
            away_action,
            cycle_group_id,
            round_index,
        } => {
            let cycle = cycle_group_id.zip(round_index);
            handle_remote_timer_command(
                inner, &command, preset_id, task_id, rounds, away_action, cycle,
            );
            false
        }

        SyncMessage::ReminderAction {
            task_id,
            action,
            snooze_until_utc,
        } => {
            let now_utc = chrono::Utc::now().timestamp();
            let changed = match action.as_str() {
                "done" | "complete" => update_task(
                    &inner.db,
                    &task_id,
                    None,
                    None,
                    None,
                    Some("done".to_string()),
                )
                .is_ok(),
                _ => apply_remote_reminder_action(
                    &inner.db,
                    &task_id,
                    &action,
                    snooze_until_utc,
                    now_utc,
                )
                .unwrap_or(false),
            };
            if changed {
                if let Some((app, _, _)) = clone_bridge(inner) {
                    let _ = app.emit("locus:tasks-changed", ());
                }
                let mgr = SyncManager {
                    inner: Arc::clone(inner),
                };
                mgr.notify_local_data_changed();
            }
            false
        }

        SyncMessage::PhoneActivity {
            session_id,
            app_exe,
            app_name,
            classification,
            started_at_utc,
            duration_sec,
        } => {
            let guard_enabled = get_phone_distraction_guard(&inner.db).unwrap_or(true);
            if guard_enabled && classification == "distracting" {
                if let Some((app, db, timer)) = clone_bridge(inner) {
                    let (now_u, _) = bridge_timestamps(&app);
                    let ingested = timer
                        .lock()
                        .ok()
                        .map(|mut g| {
                            if g.session_id.as_deref() == Some(session_id.as_str()) {
                                g.ingest_remote_phone_activity(
                                    &db,
                                    &app_exe,
                                    &app_name,
                                    started_at_utc,
                                    duration_sec,
                                    now_u,
                                )
                            } else {
                                false
                            }
                        })
                        .unwrap_or(false);
                    if ingested {
                        let _ = app.emit("locus:activity-changed", ());
                        emit_snapshot(inner);
                        SyncManager {
                            inner: Arc::clone(inner),
                        }
                        .broadcast_live_activity(true);
                    }
                }
            }
            false
        }

        SyncMessage::PhoneForeground {
            session_id,
            app_exe: _,
            app_name,
            classification,
            pickup_count,
        } => {
            let guard_enabled = get_phone_distraction_guard(&inner.db).unwrap_or(true);
            if let (true, Some(count)) = (guard_enabled, pickup_count) {
                if let Some((app, db, timer)) = clone_bridge(inner) {
                    let (now_u, _) = bridge_timestamps(&app);
                    if let Ok(mut g) = timer.lock() {
                        g.ingest_remote_pickups(&db, &session_id, count, now_u);
                    }
                }
            }
            let local_active = clone_bridge(inner)
                .and_then(|(_, _, timer)| {
                    timer.lock().ok().map(|g| {
                        g.session_id.as_deref() == Some(session_id.as_str())
                            && matches!(
                                g.phase,
                                TimerPhase::RunningFocus | TimerPhase::OvertimeFocus
                            )
                    })
                })
                .unwrap_or(false);

            let trimmed_name = app_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
            let next_fg = if guard_enabled
                && local_active
                && classification.as_deref() == Some("distracting")
            {
                trimmed_name.map(|name| RemotePhoneForeground {
                    session_id: session_id.clone(),
                    app_name: format_phone_app_name(name),
                    classification: "distracting".to_string(),
                    updated_at_ms: chrono::Utc::now().timestamp_millis(),
                })
            } else {
                None
            };

            let mut should_emit = false;
            if let Ok(mut fg_guard) = inner.remote_phone_foreground.lock() {
                match (&*fg_guard, &next_fg) {
                    (Some(prev), Some(next)) => {
                        should_emit = prev.session_id != next.session_id
                            || prev.app_name != next.app_name
                            || prev.classification != next.classification;
                        *fg_guard = Some(next.clone());
                    }
                    (None, Some(next)) => {
                        *fg_guard = Some(next.clone());
                        should_emit = true;
                    }
                    (Some(_), None) => {
                        *fg_guard = None;
                        should_emit = true;
                    }
                    (None, None) => {}
                }
            }
            if should_emit {
                emit_snapshot(inner);
            }
            false
        }

        SyncMessage::Unpair {} => {
            let _ = delete_paired_device(&inner.db, &peer.device_id);
            clear_remote_phone_foreground(inner);
            emit_snapshot(inner);
            emit_sync_status(inner);
            true
        }

        SyncMessage::Ping { ts_ms } => {
            let _ = send_to_peer(
                inner,
                SyncMessage::Pong {
                    ts_ms,
                    server_now_ms: chrono::Utc::now().timestamp_millis(),
                },
            );
            false
        }

        SyncMessage::Pong { .. } => false,
    }
}

fn handle_remote_timer_command(
    inner: &Arc<SyncInner>,
    command: &str,
    preset_id: Option<String>,
    task_id: Option<String>,
    rounds: Option<i64>,
    away_action: Option<String>,
    cycle: Option<(String, i64)>,
) {
    let Some((app, db, timer)) = clone_bridge(inner) else {
        return;
    };
    let (now_u, now_utc) = bridge_timestamps(&app);
    let mut emit_tasks = false;
    let mut emit_sessions = false;
    let mut emit_activity = false;

    let fx: Result<Vec<TimerSideEffect>, String> = {
        let Ok(mut guard) = timer.lock() else {
            return;
        };
        guard.phone_control_utc = Some(now_utc);
        match command {
            "start" | "start_focus" => {
                if let Some((group, round)) = cycle {
                    if let Err(e) =
                        guard.continue_phone_cycle(&db, preset_id.as_deref(), group, round)
                    {
                        eprintln!("Couldn't continue the phone's cycle: {e}");
                    }
                }
                guard.start_focus(&db, preset_id, task_id, now_u, now_utc).map(|fx| {
                    if let Some(r) = rounds {
                        let _ = guard.set_rounds(&db, r, now_u);
                    }
                    fx
                })
            }
            "pause" => Ok(guard.pause(&db, now_u, now_utc)),
            "resume" => Ok(guard.resume(&db, now_u, now_utc)),
            "toggle_pause" => match guard.phase {
                TimerPhase::Idle => guard.start_focus(&db, preset_id, task_id, now_u, now_utc),
                TimerPhase::Paused => Ok(guard.resume(&db, now_u, now_utc)),
                TimerPhase::RunningFocus | TimerPhase::OvertimeFocus | TimerPhase::RunningBreak => {
                    Ok(guard.pause(&db, now_u, now_utc))
                }
                TimerPhase::AwayPrompt => Ok(Vec::new()),
            },
            "stop" => {
                emit_tasks = true;
                emit_sessions = true;
                emit_activity = true;
                guard.stop_and_end_cycle(&db, now_u, now_utc)
            }
            "discard" => {
                emit_activity = true;
                Ok(guard.discard_session(&db, now_u, now_utc))
            }
            "start_break" => {
                emit_tasks = true;
                emit_sessions = true;
                guard.transition_overtime_to_break(&db, now_u, now_utc)
            }
            "skip_break" => {
                emit_sessions = true;
                guard.finish_break_and_start_next(&db, now_u, now_utc)
            }
            "dismiss_break_complete" => Ok(guard.dismiss_break_complete()),
            "resolve_away" => {
                emit_tasks = true;
                emit_sessions = true;
                emit_activity = true;
                guard.resolve_away(&db, away_action.as_deref().unwrap_or("keep"), now_u, now_utc)
            }
            "select_preset" => {
                if let Some(pid) = preset_id {
                    guard.select_preset(&db, &pid).map(|()| Vec::new())
                } else {
                    Ok(Vec::new())
                }
            }
            "set_rounds" => {
                if let Some(r) = rounds {
                    guard.set_rounds(&db, r, now_u).map(|()| Vec::new())
                } else {
                    Ok(Vec::new())
                }
            }
            "set_active_task" => guard.set_active_task(&db, task_id, now_utc).map(|()| Vec::new()),
            _ => Ok(Vec::new()),
        }
    };

    match fx {
        Ok(effects) => {
            handle_bridge_side_effects(&app, effects);
            emit_snapshot(inner);
            if emit_tasks {
                let _ = app.emit("locus:tasks-changed", ());
            }
            if emit_activity {
                let _ = app.emit("locus:activity-changed", ());
            }
            if emit_sessions {
                let _ = app.emit("locus:sessions-changed", ());
            }
            let mgr = SyncManager {
                inner: Arc::clone(inner),
            };
            mgr.broadcast_local_timer_state(true);
            if emit_sessions || emit_tasks {
                mgr.notify_local_data_changed();
            }
        }
        Err(e) => {
            set_last_error(inner, Some(e));
        }
    }
}

fn is_syncing(inner: &SyncInner) -> bool {
    inner.pull_in_flight.load(Ordering::Relaxed) || inner.push_in_flight.load(Ordering::Relaxed)
}

fn set_pull_syncing(inner: &SyncInner, active: bool) {
    inner.pull_in_flight.store(active, Ordering::Relaxed);
    if active {
        inner
            .sync_started_ms
            .compare_exchange(
                0,
                chrono::Utc::now().timestamp_millis().max(1),
                Ordering::Relaxed,
                Ordering::Relaxed,
            )
            .ok();
    } else if !inner.push_in_flight.load(Ordering::Relaxed) {
        inner.sync_started_ms.store(0, Ordering::Relaxed);
    }
}

fn set_push_syncing(inner: &SyncInner, active: bool) {
    inner.push_in_flight.store(active, Ordering::Relaxed);
    if active {
        inner
            .sync_started_ms
            .compare_exchange(
                0,
                chrono::Utc::now().timestamp_millis().max(1),
                Ordering::Relaxed,
                Ordering::Relaxed,
            )
            .ok();
    } else if !inner.pull_in_flight.load(Ordering::Relaxed) {
        inner.sync_started_ms.store(0, Ordering::Relaxed);
    }
}

fn clear_all_syncing(inner: &SyncInner) -> bool {
    let was_pull = inner.pull_in_flight.swap(false, Ordering::Relaxed);
    let was_push = inner.push_in_flight.swap(false, Ordering::Relaxed);
    inner.sync_started_ms.store(0, Ordering::Relaxed);
    was_pull || was_push
}

fn push_delta_to_peer(inner: &Arc<SyncInner>, since_utc: i64) {
    match collect_delta_since(&inner.db, since_utc) {
        Ok(batch) => {
            if send_to_peer(
                inner,
                SyncMessage::DeltaBatch {
                    server_now_utc: batch.server_now_utc,
                    tasks: batch.tasks,
                    presets: batch.presets,
                    sessions: batch.sessions,
                    shared_settings: batch.shared_settings,
                    tombstones: batch.tombstones,
                },
            )
            .is_ok()
            {
                set_push_syncing(inner, true);
                emit_sync_status(inner);
            } else {
                set_push_syncing(inner, false);
                emit_sync_status(inner);
            }
        }
        Err(e) => {
            set_last_error(inner, Some(format!("Delta collect error: {e}")));
            set_push_syncing(inner, false);
            emit_sync_status(inner);
        }
    }
}

fn build_local_live_state(
    inner: &Arc<SyncInner>,
    bump_revision: bool,
    now_ms: i64,
) -> Option<LiveTimerSyncState> {
    let owner_device_id = get_or_create_device_id(&inner.db).ok()?;
    let owner_name = get_device_name(&inner.db).ok()?;
    let (app, _, timer) = clone_bridge(inner)?;
    let (now_u, _now_utc) = bridge_timestamps(&app);

    let guard = timer.lock().ok()?;
    let rev = if bump_revision {
        inner.local_revision.fetch_add(1, Ordering::SeqCst) + 1
    } else {
        inner.local_revision.load(Ordering::SeqCst)
    };
    let action_at_ms = {
        let val = inner.local_action_at_ms.load(Ordering::Relaxed);
        if val > 0 { val } else { now_ms }
    };

    let run_start_utc_ms = if matches!(
        guard.phase,
        TimerPhase::RunningFocus | TimerPhase::OvertimeFocus | TimerPhase::RunningBreak
    ) {
        let elapsed_ms = now_u.saturating_sub(guard.run_start_unbiased_ms) as i64;
        now_ms - elapsed_ms
    } else {
        guard.run_start_utc * 1000
    };

    Some(LiveTimerSyncState {
        owner_device_id,
        owner_name,
        owner_platform: "windows".to_string(),
        revision: rev,
        action_at_ms,
        session_id: guard.session_id.clone(),
        phase: timer_phase_to_str(guard.phase).to_string(),
        pre_pause_phase: guard
            .pre_pause_phase
            .map(|p| timer_phase_to_str(p).to_string()),
        kind: guard.kind.clone(),
        mode: guard.preset.mode.clone(),
        preset_id: guard.preset.id.clone(),
        preset_name: guard.preset.name.clone(),
        cycle_group_id: guard.cycle_group_id.clone(),
        round_index: guard.round_index,
        rounds_before_long: guard.preset.rounds_before_long,
        active_task_id: guard.active_task_id.clone(),
        active_task_title: guard.active_task_title.clone(),
        planned_sec: guard.planned_sec,
        accumulated_active_sec: guard.accumulated_active_sec,
        accumulated_overtime_sec: guard.accumulated_overtime_sec,
        accumulated_paused_sec: guard.accumulated_paused_sec,
        pause_count: guard.pause_count,
        run_start_utc_ms,
        pause_start_utc_ms: guard.pause_start_utc.map(|s| s * 1000),
        session_started_utc: guard.session_started_utc,
        focus_runs: guard.focus_runs(),
        away_sec: guard.away_total_sec(now_ms / 1000),
        break_complete: guard.phase == TimerPhase::Idle && guard.break_complete,
        host_idle_sec: guard.idle_sec,
        detached: false,
    })
}

fn send_to_peer(inner: &Arc<SyncInner>, msg: SyncMessage) -> Result<(), String> {
    let tx = inner
        .peer_tx
        .lock()
        .map_err(|_| "Sync peer mutex poisoned".to_string())?
        .as_ref()
        .map(|(_, _, tx)| tx.clone())
        .ok_or_else(|| "No companion device connected".to_string())?;
    tx.send(msg)
        .map_err(|_| "Companion connection closed".to_string())
}

fn clone_bridge(inner: &Arc<SyncInner>) -> Option<(AppHandle, Database, Arc<Mutex<TimerEngine>>)> {
    inner.bridge.lock().ok().and_then(|g| {
        g.as_ref()
            .map(|b| (b.app.clone(), b.db.clone(), Arc::clone(&b.timer)))
    })
}

fn bridge_timestamps(app: &AppHandle) -> (u64, i64) {
    if let Some(state) = app.try_state::<AppState>() {
        (state.now_unbiased_ms(), state.now_utc())
    } else {
        (0, chrono::Utc::now().timestamp())
    }
}

fn emit_snapshot(inner: &Arc<SyncInner>) {
    if let Some((app, _, _)) = clone_bridge(inner) {
        if let Some(state) = app.try_state::<AppState>() {
            state.emit_snapshot(&app);
        }
    }
}

fn handle_bridge_side_effects(app: &AppHandle, effects: Vec<TimerSideEffect>) {
    if let Some(state) = app.try_state::<AppState>() {
        state.handle_side_effects(app, effects);
    }
}

fn emit_sync_status(inner: &Arc<SyncInner>) {
    let Some((app, _, _)) = clone_bridge(inner) else {
        return;
    };
    let mgr = SyncManager {
        inner: Arc::clone(inner),
    };
    if let Ok(status) = mgr.get_status() {
        let _ = app.emit("locus:sync-status", &status);
    }
}

fn set_last_error(inner: &Arc<SyncInner>, err: Option<String>) {
    if let Ok(mut guard) = inner.last_error.lock() {
        *guard = err;
    }
}

fn register_mdns(inner: &Arc<SyncInner>, port: u16, ips: &[String]) -> Result<(), String> {
    let device_id = get_or_create_device_id(&inner.db)?;
    let device_name = get_device_name(&inner.db)?;
    let short_id = &device_id[..device_id.len().min(8)];
    let instance_name = format!("Locus-{short_id}");
    let host_name = format!("locus-{short_id}.local.");
    let ip_addrs: Vec<IpAddr> = ips
        .iter()
        .filter_map(|s| s.parse::<IpAddr>().ok())
        .collect();

    let daemon = ServiceDaemon::new().map_err(|e| format!("Failed creating mDNS daemon: {e}"))?;
    // The server only listens on IPv4, so don't advertise addresses that nothing answers on.
    daemon
        .disable_interface(IfKind::IPv6)
        .map_err(|e| format!("Failed limiting mDNS to IPv4: {e}"))?;
    let props: [(&str, &str); 3] = [
        ("id", device_id.as_str()),
        ("name", device_name.as_str()),
        ("v", "1"),
    ];
    let info = ServiceInfo::new(
        MDNS_SERVICE_TYPE,
        &instance_name,
        &host_name,
        ip_addrs.as_slice(),
        port,
        &props[..],
    )
    .map_err(|e| format!("Failed creating mDNS service info: {e}"))?
    .enable_addr_auto();

    daemon
        .register(info)
        .map_err(|e| format!("Failed registering mDNS service: {e}"))?;

    if let Ok(mut guard) = inner.mdns_shutdown.lock() {
        if let Some(old) = guard.take() {
            let _ = old.shutdown();
        }
        *guard = Some(daemon);
    }
    Ok(())
}

fn collect_lan_ipv4() -> Vec<String> {
    let Ok(ifaces) = local_ip_address::list_afinet_netifas() else {
        return Vec::new();
    };
    let mut addrs: Vec<Ipv4Addr> = ifaces
        .into_iter()
        .filter_map(|(_name, ip)| match ip {
            IpAddr::V4(v4)
                if !v4.is_loopback()
                    && !v4.is_link_local()
                    && !v4.is_unspecified()
                    && !v4.is_multicast() =>
            {
                Some(v4)
            }
            _ => None,
        })
        .collect();

    addrs.sort_by_key(|ip| {
        let oct = ip.octets();
        let rank = match oct {
            [192, 168, ..] => 0,
            [10, ..] => 1,
            [172, b, ..] if (16..=31).contains(&b) => 2,
            _ => 3,
        };
        (rank, oct)
    });
    addrs.dedup();
    addrs.into_iter().map(|ip| ip.to_string()).collect()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn timer_phase_to_str(phase: TimerPhase) -> &'static str {
    match phase {
        TimerPhase::Idle => "idle",
        TimerPhase::RunningFocus => "runningFocus",
        TimerPhase::OvertimeFocus => "overtimeFocus",
        TimerPhase::RunningBreak => "runningBreak",
        TimerPhase::Paused => "paused",
        TimerPhase::AwayPrompt => "awayPrompt",
    }
}

fn compact_live_activities(
    raw: Vec<ActivityEventRecord>,
    max_len: usize,
) -> Vec<ActivityEventRecord> {
    let mut list: Vec<ActivityEventRecord> =
        raw.into_iter().filter(|a| a.duration_sec > 0).collect();
    if list.len() <= max_len {
        return list;
    }
    let mut grouped: HashMap<(String, String, String, Option<String>), ActivityEventRecord> =
        HashMap::new();
    for act in list.drain(..) {
        let key = (
            act.app_exe.clone(),
            act.app_name.clone(),
            act.classification.clone(),
            act.source_platform.clone(),
        );
        grouped
            .entry(key)
            .and_modify(|e| {
                e.duration_sec += act.duration_sec;
                if act.started_at_utc > 0
                    && (e.started_at_utc == 0 || act.started_at_utc < e.started_at_utc)
                {
                    e.started_at_utc = act.started_at_utc;
                }
            })
            .or_insert(act);
    }
    let mut out: Vec<ActivityEventRecord> = grouped.into_values().collect();
    out.sort_by_key(|a| a.started_at_utc);
    out
}

fn format_phone_app_name(app_name: &str) -> String {
    let trimmed = app_name.trim();
    if trimmed.ends_with(" (Phone)") {
        trimmed.to_string()
    } else {
        format!("{trimmed} (Phone)")
    }
}

fn clear_remote_phone_foreground(inner: &Arc<SyncInner>) -> bool {
    if let Ok(mut guard) = inner.remote_phone_foreground.lock() {
        return guard.take().is_some();
    }
    false
}
