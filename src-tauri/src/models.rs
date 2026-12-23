use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub mode: String, // "pomodoro" | "free"
    pub focus_sec: i64,
    pub short_break_sec: i64,
    pub long_break_sec: i64,
    pub rounds_before_long: i64,
    pub allow_overtime: bool,
    pub is_default: bool,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    pub id: String,
    pub title: String,
    pub notes: Option<String>,
    pub tag: Option<String>,
    pub estimated_sec: Option<i64>,
    pub tracked_sec: i64,
    pub status: String, // "today" | "backlog" | "done" | "archived"
    pub sort_order: i64,
    pub created_at_utc: i64,
    pub completed_at_utc: Option<i64>,
    pub due_at_utc: Option<i64>,
    pub reminder_mode: String, // "none" | "spaced" | "custom"
    pub reminder_count: i64,
    pub reminder_spacing_sec: i64,
    pub remind_at_due: bool,
    pub reminder_offsets_sec: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FiredReminderEvent {
    pub task_id: String,
    pub task_title: String,
    pub due_at_utc: i64,
    pub is_at_due: bool,
    pub is_overdue_catchup: bool,
    pub remaining_sec: i64,
}

fn default_pill_scale() -> f64 {
    1.0
}

fn default_notch_scale() -> f64 {
    1.0
}

fn default_idle_pill_style() -> String {
    "notch".to_string()
}

fn default_reminder_mode() -> String {
    "custom".to_string()
}

fn default_reminder_count() -> i64 {
    2
}

fn default_reminder_spacing_sec() -> i64 {
    1800
}

fn default_true() -> bool {
    true
}

fn default_reminder_offsets_sec() -> Vec<i64> {
    vec![3600, 900]
}

fn default_theme() -> String {
    "dark".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub app_tracking_enabled: bool,
    pub privacy_mode: bool,
    pub gentle_overtime: bool,
    pub idle_threshold_sec: i64,
    pub fullscreen_behavior: String, // "hide" | "dim" | "off"
    pub sound_enabled: bool,
    pub sound_volume: f64,
    pub pill_offset_x: i32,
    pub global_hotkey_start_pause: String,
    pub global_hotkey_toggle_popover: String,
    pub autostart_enabled: bool,
    #[serde(default = "default_pill_scale")]
    pub pill_scale: f64,
    #[serde(default = "default_idle_pill_style")]
    pub idle_pill_style: String, // "notch" | "orb"
    #[serde(default = "default_notch_scale")]
    pub notch_scale: f64,
    #[serde(default)]
    pub notch_while_active: bool,
    #[serde(default = "default_reminder_mode")]
    pub default_reminder_mode: String, // "spaced" | "custom" | "none"
    #[serde(default = "default_reminder_count")]
    pub default_reminder_count: i64,
    #[serde(default = "default_reminder_spacing_sec")]
    pub default_reminder_spacing_sec: i64,
    #[serde(default = "default_true")]
    pub default_remind_at_due: bool,
    #[serde(default = "default_reminder_offsets_sec")]
    pub default_reminder_offsets_sec: Vec<i64>,
    #[serde(default)]
    pub hold_reminders_during_focus: bool,
    #[serde(default)]
    pub auto_sort_by_deadline: bool,
    #[serde(default = "default_true")]
    pub pill_deadline_indicator: bool,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_theme")]
    pub theme: String, // "system" | "dark" | "light"
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            app_tracking_enabled: true,
            privacy_mode: false,
            gentle_overtime: true,
            idle_threshold_sec: 300,
            fullscreen_behavior: "hide".to_string(),
            sound_enabled: true,
            sound_volume: 0.65,
            pill_offset_x: 0,
            global_hotkey_start_pause: "Ctrl+Alt+S".to_string(),
            global_hotkey_toggle_popover: "Ctrl+Alt+L".to_string(),
            autostart_enabled: false,
            pill_scale: 1.0,
            idle_pill_style: "notch".to_string(),
            notch_scale: 1.0,
            notch_while_active: false,
            default_reminder_mode: "custom".to_string(),
            default_reminder_count: 2,
            default_reminder_spacing_sec: 1800,
            default_remind_at_due: true,
            default_reminder_offsets_sec: vec![3600, 900],
            hold_reminders_during_focus: false,
            auto_sort_by_deadline: false,
            pill_deadline_indicator: true,
            auto_check_updates: true,
            theme: "dark".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub available: bool,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: String, // "downloading" | "installing" | "restarting"
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRule {
    pub id: i64,
    pub app_exe: String,
    pub title_pattern: Option<String>,
    pub display_label: Option<String>,
    pub classification: String, // "focused" | "neutral" | "distracting"
    pub priority: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub id: String,
    pub kind: String, // "focus" | "short_break" | "long_break"
    pub mode: String, // "pomodoro" | "free"
    pub preset_id: Option<String>,
    pub cycle_group_id: Option<String>,
    pub round_index: Option<i64>,
    pub planned_sec: Option<i64>,
    pub active_sec: i64,
    pub overtime_sec: i64,
    pub paused_sec: i64,
    pub pause_count: i64,
    pub idle_trimmed_sec: i64,
    pub outcome: String, // "completed" | "extended" | "abandoned" | "skipped"
    pub subjective_feel: Option<i64>,
    pub quality_score: Option<f64>,
    pub deep_sec: i64,
    pub longest_span_sec: i64,
    pub context_switches: i64,
    pub started_at_utc: i64,
    pub ended_at_utc: i64,
    pub local_date: String,
    pub local_hour: i64,
    pub local_dow: i64,
    #[serde(default)]
    pub source_device_id: Option<String>,
    #[serde(default)]
    pub source_platform: Option<String>,
    /// Times the phone was picked up during focus. None when nothing measured it.
    #[serde(default)]
    pub pickup_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSegmentRecord {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub task_id: Option<String>,
    pub segment_type: String, // "active" | "paused" | "idle" | "overtime"
    pub started_at_utc: i64,
    pub ended_at_utc: i64,
    pub duration_sec: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEventRecord {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub session_id: String,
    pub app_exe: String,
    pub app_name: String,
    #[serde(default)]
    pub title_hint: Option<String>,
    pub classification: String, // "focused" | "neutral" | "distracting"
    pub started_at_utc: i64,
    pub duration_sec: i64,
    #[serde(default)]
    pub source_platform: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayAppBreakdown {
    pub app_exe: String,
    pub app_name: String,
    pub classification: String,
    pub duration_sec: i64,
    pub percentage: f64,
    pub icon_data_uri: Option<String>,
    #[serde(default)]
    pub session_override: bool,
    #[serde(default)]
    pub default_classification: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayActivitySummary {
    pub total_tracked_sec: i64,
    pub focused_sec: i64,
    pub neutral_sec: i64,
    pub distracting_sec: i64,
    pub focused_pct: f64,
    pub apps: Vec<TodayAppBreakdown>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TimerPhase {
    Idle,
    RunningFocus,
    OvertimeFocus,
    RunningBreak,
    Paused,
    AwayPrompt,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerSnapshot {
    pub phase: TimerPhase,
    pub pre_pause_phase: Option<TimerPhase>,
    pub kind: String, // "focus" | "short_break" | "long_break"
    pub mode: String, // "pomodoro" | "free"
    pub preset_id: String,
    pub preset_name: String,
    pub cycle_group_id: Option<String>,
    pub round_index: i64,
    pub rounds_before_long: i64,
    pub active_task_id: Option<String>,
    pub active_task_title: Option<String>,
    pub planned_sec: Option<i64>,
    pub elapsed_sec: i64,
    pub remaining_sec: Option<i64>,
    pub overtime_sec: i64,
    pub paused_sec: i64,
    pub pause_count: i64,
    pub break_at_local: Option<String>,
    pub away_sec: i64,
    pub idle_sec: i64,
    pub fullscreen_dimmed: bool,
    pub fullscreen_hidden: bool,
    pub today_focus_sec: i64,
    pub last_finished_session_id: Option<String>,
    pub show_feel_prompt: bool,
    pub current_app_name: Option<String>,
    pub current_app_classification: Option<String>,
    #[serde(default)]
    pub break_complete: bool,
}

/// What the pill shows for a few seconds when a focus session ends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionFinish {
    pub focus_sec: i64,
    pub deep_sec: i64,
    /// Clearly longer than every other focus session that day.
    pub longest_today: bool,
    pub mode: String,
    pub round_index: i64,
    pub rounds_total: i64,
    /// Focus across the whole cycle, when this session completed its last round.
    pub cycle_focus_sec: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityBreakdown {
    pub score: f64,
    pub completion_score: f64,
    pub purity_score: f64,
    pub continuity_score: f64,
    pub switching_score: f64,
    pub used_app_tracking: bool,
    pub summary_line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RibbonBlock {
    pub session_id: String,
    pub kind: String,
    pub outcome: String,
    pub start_minute: f64, // minutes from midnight local
    pub end_minute: f64,
    pub active_sec: i64,
    pub overtime_sec: i64,
    pub quality_score: Option<f64>,
    pub task_title: Option<String>,
    pub segments: Vec<RibbonSegment>,
    pub distraction_ticks: Vec<f64>, // minutes from midnight
    #[serde(default)]
    pub source_platform: Option<String>,
    #[serde(default)]
    pub pickup_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RibbonSegment {
    pub segment_type: String,
    pub start_minute: f64,
    pub end_minute: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyTaskAllocation {
    pub task_id: Option<String>,
    pub title: String,
    pub duration_sec: i64,
    pub percentage: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyAnalytics {
    pub date: String,
    pub total_focus_sec: i64,
    pub deep_sec: i64,
    pub fragmented_sec: i64,
    pub break_sec: i64,
    pub completed_count: i64,
    pub extended_count: i64,
    pub abandoned_count: i64,
    pub avg_quality: Option<f64>,
    pub quality_breakdown: Option<QualityBreakdown>,
    pub weekday_baseline_focus_sec: Option<i64>,
    pub weekday_baseline_quality: Option<f64>,
    pub weekday_sample_days: i64,
    pub ribbon: Vec<RibbonBlock>,
    pub task_allocations: Vec<DailyTaskAllocation>,
    pub app_breakdown: TodayActivitySummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyDayPoint {
    pub date: String,
    pub day_label: String,
    pub deep_sec: i64,
    pub fragmented_sec: i64,
    pub break_sec: i64,
    pub avg_quality: Option<f64>,
    pub completed_count: i64,
    pub extended_count: i64,
    pub abandoned_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCalibrationPoint {
    pub task_id: String,
    pub title: String,
    pub estimated_sec: i64,
    pub actual_sec: i64,
    pub ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakImpactSummary {
    pub after_break_avg_quality: Option<f64>,
    pub after_break_count: i64,
    pub skipped_break_avg_quality: Option<f64>,
    pub skipped_break_count: i64,
    pub delta_points: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyAnalytics {
    pub week_start: String,
    pub week_end: String,
    pub total_focus_sec: i64,
    pub total_deep_sec: i64,
    pub total_fragmented_sec: i64,
    pub avg_quality: Option<f64>,
    pub days: Vec<WeeklyDayPoint>,
    pub calibration: Vec<TaskCalibrationPoint>,
    pub avg_estimation_ratio: Option<f64>,
    pub break_impact: BreakImpactSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthlyDayPoint {
    pub date: String,
    pub focus_sec: i64,
    pub deep_sec: i64,
    pub avg_quality: Option<f64>,
    pub rolling_7d_focus_sec: f64,
    pub rolling_7d_quality: Option<f64>,
    pub distracted_share_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthlyTagShare {
    pub label: String,
    pub duration_sec: i64,
    pub percentage: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthlyAnalytics {
    pub year_month: String,
    pub total_focus_sec: i64,
    pub total_deep_sec: i64,
    pub active_days: i64,
    pub avg_quality: Option<f64>,
    pub days: Vec<MonthlyDayPoint>,
    pub tag_shares: Vec<MonthlyTagShare>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CircadianCell {
    pub dow: i64,  // 0=Mon..6=Sun
    pub hour: i64, // 0..23
    pub session_count: i64,
    pub total_focus_sec: i64,
    pub avg_quality: Option<f64>,
    pub completion_rate: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurvivalPoint {
    pub minute: i64,
    pub survival_prob: f64, // 0.0..1.0
    pub at_risk_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayFingerprint {
    pub dow: i64,
    pub day_name: String,
    pub avg_deep_sec: i64,
    pub avg_quality: Option<f64>,
    pub session_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistractionTrigger {
    pub app_name: String,
    pub app_exe: String,
    pub trigger_count: i64,
    pub peak_hour: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsightCard {
    pub id: String,
    pub category: String, // "peak" | "cycle" | "start_time" | "breaks" | "distraction" | "calibration"
    pub title: String,
    pub body: String,
    pub metric_badge: String,
    pub sample_size: i64,
    pub confidence: String, // "high" | "medium" | "calibrating"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatternAnalytics {
    pub total_focus_sessions: i64,
    pub min_sessions_required: i64,
    pub median_session_sec: i64,
    pub avg_session_sec: i64,
    pub p75_session_sec: i64,
    pub peak_window_label: Option<String>,
    pub slump_window_label: Option<String>,
    pub recommended_focus_min: Option<i64>,
    pub recommended_break_min: Option<i64>,
    pub natural_cliff_min: Option<i64>,
    pub early_start_avg_deep_sec: Option<i64>,
    pub late_start_avg_deep_sec: Option<i64>,
    pub circadian_matrix: Vec<CircadianCell>,
    pub survival_curve: Vec<SurvivalPoint>,
    pub day_fingerprints: Vec<DayFingerprint>,
    pub distraction_triggers: Vec<DistractionTrigger>,
    pub insights: Vec<InsightCard>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDeviceInfo {
    pub device_id: String,
    pub name: String,
    pub platform: String,
    #[serde(skip_serializing, default)]
    pub shared_key_b64: String,
    pub last_host: Option<String>,
    pub last_port: Option<i64>,
    pub last_synced_at_utc: i64,
    pub created_at_utc: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingSessionInfo {
    pub qr_svg: String,
    pub ips: Vec<String>,
    pub port: u16,
    pub pair_code: String,
    pub expires_at_utc: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub device_id: String,
    pub device_name: String,
    pub phone_distraction_guard: bool,
    pub server_running: bool,
    pub port: Option<u16>,
    pub paired_device: Option<PairedDeviceInfo>,
    pub connected: bool,
    pub syncing: bool,
    pub last_synced_at_utc: Option<i64>,
    pub last_error: Option<String>,
    pub pairing: Option<PairingSessionInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTaskRow {
    pub id: String,
    pub title: String,
    pub notes: Option<String>,
    pub tag: Option<String>,
    pub estimated_sec: Option<i64>,
    pub status: String,
    pub sort_order: i64,
    pub created_at_utc: i64,
    pub completed_at_utc: Option<i64>,
    pub due_at_utc: Option<i64>,
    pub reminder_mode: String,
    pub reminder_count: i64,
    pub reminder_spacing_sec: i64,
    pub remind_at_due: bool,
    pub reminder_offsets_sec: Vec<i64>,
    pub updated_at_utc: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPresetRow {
    pub preset: Preset,
    pub updated_at_utc: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSessionBundle {
    pub session: SessionRecord,
    pub updated_at_utc: i64,
    pub segments: Vec<SessionSegmentRecord>,
    pub activities: Vec<ActivityEventRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSettingEntry {
    pub key: String,
    pub value: String,
    pub updated_at_utc: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTombstone {
    pub entity_type: String,
    pub entity_id: String,
    pub deleted_at_utc: i64,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncDeltaBatch {
    pub server_now_utc: i64,
    pub tasks: Vec<SyncTaskRow>,
    pub presets: Vec<SyncPresetRow>,
    pub sessions: Vec<SyncSessionBundle>,
    pub shared_settings: Vec<SyncSettingEntry>,
    pub tombstones: Vec<SyncTombstone>,
}

#[derive(Debug, Clone, Default)]
pub struct ApplyDeltaResult {
    pub tasks_changed: bool,
    pub presets_changed: bool,
    pub sessions_changed: bool,
    pub settings_changed: bool,
}

/// The popover panel's size on the current screen, and how far it can be resized there. Heights
/// are CSS px; scales are relative to the size the screen gives the popover by default.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PopoverSize {
    pub height: i32,
    /// The height the user asked for, which may not fit at this scale.
    pub preferred_height: i32,
    pub max_height: i32,
    pub scale: f64,
    pub min_scale: f64,
    pub max_scale: f64,
}
