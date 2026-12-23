use crate::models::{
    ActivityEventRecord, SyncPresetRow, SyncSessionBundle, SyncSettingEntry, SyncTaskRow,
    SyncTombstone,
};
use serde::{Deserialize, Deserializer, Serialize};

fn de_null_i64_default<'de, D>(deserializer: D) -> Result<i64, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(Option::<i64>::deserialize(deserializer)?.unwrap_or(0))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrPairPayload {
    pub v: u32,
    pub id: String,
    pub name: String,
    pub ips: Vec<String>,
    pub port: u16,
    pub token: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedEnvelope {
    pub iv: String,
    pub ct: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedInner {
    pub n: u64,
    pub msg: SyncMessage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HandshakeClientMsg {
    #[serde(rename_all = "camelCase")]
    PairQr {
        #[serde(default)]
        v: Option<u32>,
        #[serde(default)]
        token: Option<String>,
        device_id: String,
        #[serde(alias = "name")]
        device_name: String,
        platform: String,
        proof: String,
    },
    #[serde(rename_all = "camelCase")]
    PairCode {
        #[serde(default)]
        v: Option<u32>,
        device_id: String,
        #[serde(alias = "name")]
        device_name: String,
        platform: String,
        #[serde(default)]
        code: Option<String>,
        client_nonce: String,
    },
    #[serde(rename_all = "camelCase")]
    AuthHello {
        #[serde(default)]
        v: Option<u32>,
        device_id: String,
        #[serde(default)]
        client_now_ms: Option<i64>,
        client_nonce: String,
    },
    #[serde(rename_all = "camelCase")]
    AuthVerify {
        #[serde(default)]
        device_id: Option<String>,
        proof: String,
        #[serde(default)]
        client_now_ms: Option<i64>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HandshakeServerMsg {
    #[serde(rename_all = "camelCase")]
    PairOk {
        device_id: String,
        name: String,
        platform: String,
        server_now_ms: i64,
    },
    #[serde(rename_all = "camelCase")]
    PairCodeOk {
        device_id: String,
        name: String,
        platform: String,
        wrapped_key: String,
        iv: String,
        server_now_ms: i64,
    },
    #[serde(rename_all = "camelCase")]
    AuthChallenge {
        server_nonce: String,
        device_id: String,
        name: String,
        server_now_ms: i64,
    },
    #[serde(rename_all = "camelCase")]
    AuthOk {
        server_now_ms: i64,
        device_id: String,
        name: String,
    },
    AuthRevoked {
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    AuthError { message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTimerSyncState {
    pub owner_device_id: String,
    pub owner_name: String,
    pub owner_platform: String,
    pub revision: u64,
    pub action_at_ms: i64,
    pub session_id: Option<String>,
    pub phase: String,
    pub pre_pause_phase: Option<String>,
    pub kind: String,
    pub mode: String,
    pub preset_id: String,
    pub preset_name: String,
    pub cycle_group_id: Option<String>,
    pub round_index: i64,
    pub rounds_before_long: i64,
    pub active_task_id: Option<String>,
    pub active_task_title: Option<String>,
    pub planned_sec: Option<i64>,
    pub accumulated_active_sec: i64,
    pub accumulated_overtime_sec: i64,
    pub accumulated_paused_sec: i64,
    pub pause_count: i64,
    #[serde(default, deserialize_with = "de_null_i64_default")]
    pub run_start_utc_ms: i64,
    pub pause_start_utc_ms: Option<i64>,
    #[serde(default, deserialize_with = "de_null_i64_default")]
    pub session_started_utc: i64,
    /// Lets the phone place its own use in the session even if it missed some of the pauses.
    #[serde(default)]
    pub focus_runs: Vec<(i64, Option<i64>)>,
    pub away_sec: i64,
    pub break_complete: bool,
    pub host_idle_sec: i64,
    pub detached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SyncMessage {
    #[serde(rename_all = "camelCase")]
    DeltaRequest { since_utc: i64 },
    #[serde(rename_all = "camelCase")]
    DeltaBatch {
        server_now_utc: i64,
        tasks: Vec<SyncTaskRow>,
        presets: Vec<SyncPresetRow>,
        sessions: Vec<SyncSessionBundle>,
        shared_settings: Vec<SyncSettingEntry>,
        tombstones: Vec<SyncTombstone>,
    },
    #[serde(rename_all = "camelCase")]
    DeltaAck { synced_at_utc: i64 },
    TimerState(LiveTimerSyncState),
    #[serde(rename_all = "camelCase")]
    TimerCommand {
        command: String,
        preset_id: Option<String>,
        task_id: Option<String>,
        rounds: Option<i64>,
        away_action: Option<String>,
        /// The phone's own cycle and round, when a start continues them.
        #[serde(default)]
        cycle_group_id: Option<String>,
        #[serde(default)]
        round_index: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    ReminderAction {
        task_id: String,
        action: String,
        snooze_until_utc: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    PhoneActivity {
        session_id: String,
        app_exe: String,
        app_name: String,
        classification: String,
        started_at_utc: i64,
        duration_sec: i64,
    },
    #[serde(rename_all = "camelCase")]
    PhoneForeground {
        session_id: String,
        #[serde(default)]
        app_exe: Option<String>,
        #[serde(default)]
        app_name: Option<String>,
        #[serde(default)]
        classification: Option<String>,
        /// The phone's running total of pickups for this session. It rides on this message because
        /// a desktop that doesn't know a message type drops the connection, but ignores a field.
        #[serde(default)]
        pickup_count: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    LiveActivity {
        session_id: String,
        #[serde(default)]
        activities: Vec<ActivityEventRecord>,
        #[serde(default)]
        current_app_name: Option<String>,
        #[serde(default)]
        current_app_classification: Option<String>,
    },
    Unpair {},
    #[serde(rename_all = "camelCase")]
    Ping { ts_ms: i64 },
    #[serde(rename_all = "camelCase")]
    Pong { ts_ms: i64, server_now_ms: i64 },
}

/// Canonical HMAC message for QR pairing proof verification (`pair:<token>:<deviceId>`).
pub fn qr_pair_proof_message(token: &str, device_id: &str) -> String {
    format!("pair:{token}:{device_id}")
}

/// Canonical HMAC message for challenge-response authentication (`auth:<clientNonce>:<serverNonce>:<deviceId>`).
pub fn auth_verify_proof_message(
    client_nonce: &str,
    server_nonce: &str,
    device_id: &str,
) -> String {
    format!("auth:{client_nonce}:{server_nonce}:{device_id}")
}
