use crate::db::queries::{
    classify_window_with_url, clear_checkpoint, commit_session_tx, get_cycle_focus_sec,
    get_default_preset, get_longest_focus_sec, get_preset_by_id, get_settings, get_task_by_id, get_today_focus_sec, list_app_rules,
    load_checkpoint, local_date_parts, save_checkpoint,
};
use crate::db::Database;
use crate::engine::analytics::compute_session_stats;
use crate::models::{
    ActivityEventRecord, AppRule, AppSettings, Preset, SessionFinish, SessionRecord, SessionSegmentRecord,
    TimerPhase, TimerSnapshot,
};
use chrono::{Duration, Local};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

pub const MIN_ROUNDS: i64 = 2;
pub const MAX_ROUNDS: i64 = 12;
pub const PHONE_DISTRACTION_MIN_SEC: i64 = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveActivity {
    pub app_exe: String,
    pub app_name: String,
    pub title_hint: Option<String>,
    pub classification: String,
    pub started_at_utc: i64,
    pub started_unbiased_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckpointData {
    pub session_id: String,
    pub kind: String,
    pub preset: Preset,
    pub cycle_group_id: Option<String>,
    pub round_index: i64,
    pub active_task_id: Option<String>,
    pub active_task_title: Option<String>,
    pub planned_sec: Option<i64>,
    pub accumulated_active_sec: i64,
    pub accumulated_overtime_sec: i64,
    pub accumulated_paused_sec: i64,
    pub pause_count: i64,
    pub idle_trimmed_sec: i64,
    pub session_started_utc: i64,
    pub segments: Vec<SessionSegmentRecord>,
    pub activities: Vec<ActivityEventRecord>,
    pub was_overtime: bool,
    #[serde(default)]
    pub session_overrides: Vec<(String, String, String)>,
    #[serde(default)]
    pub pickup_count: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct DiscardedSession {
    pub phase: TimerPhase,
    pub pre_pause_phase: Option<TimerPhase>,
    pub session_id: String,
    pub kind: String,
    pub preset: Preset,
    pub cycle_group_id: Option<String>,
    pub round_index: i64,
    pub active_task_id: Option<String>,
    pub active_task_title: Option<String>,
    pub planned_sec: Option<i64>,
    pub accumulated_active_sec: i64,
    pub accumulated_overtime_sec: i64,
    pub accumulated_paused_sec: i64,
    pub pause_count: i64,
    pub idle_trimmed_sec: i64,
    pub away_start_utc: Option<i64>,
    pub away_sec: i64,
    pub idle_pending_trim_sec: i64,
    pub session_started_utc: i64,
    pub segments: Vec<SessionSegmentRecord>,
    pub activities: Vec<ActivityEventRecord>,
    pub session_overrides: HashMap<(String, String), String>,
    pub pickup_count: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TimerSideEffect {
    Chime(String),            // "focus_done" | "break_done" | "start"
    Notify(String, String),   // title, body
    PhaseChanged(TimerPhase), // resize pill if needed
    SessionFinished(SessionFinish),
}

/// Shorter sessions end without a finish on the pill, so it doesn't become noise.
const FINISH_MIN_SEC: i64 = 300;
/// How long "How did that session feel?" stays when no break follows. During a break it stays until
/// the break ends.
const FEEL_PROMPT_IDLE_SEC: i64 = 300;
/// How much longer a session must be to count as the day's longest. Rounds of the same preset
/// differ by a few seconds, which isn't worth pointing out.
const LONGEST_MARGIN_SEC: i64 = 60;

pub struct TimerEngine {
    pub phase: TimerPhase,
    pub pre_pause_phase: Option<TimerPhase>,
    pub session_id: Option<String>,
    pub kind: String,
    pub preset: Preset,
    pub cycle_group_id: Option<String>,
    pub round_index: i64,
    pub active_task_id: Option<String>,
    pub active_task_title: Option<String>,
    pub planned_sec: Option<i64>,
    pub accumulated_active_sec: i64,
    pub accumulated_overtime_sec: i64,
    pub accumulated_paused_sec: i64,
    pub pause_count: i64,
    pub idle_trimmed_sec: i64,
    pub run_start_unbiased_ms: u64,
    pub run_start_utc: i64,
    pub pause_start_utc: Option<i64>,
    pub away_start_utc: Option<i64>,
    pub idle_pending_trim_sec: i64,
    pub session_started_utc: i64,
    pub segments: Vec<SessionSegmentRecord>,
    pub current_segment_start_utc: i64,
    pub current_segment_type: String,
    pub current_segment_task_id: Option<String>,
    pub activities: Vec<ActivityEventRecord>,
    pub current_activity: Option<LiveActivity>,
    pub fullscreen_dimmed: bool,
    pub fullscreen_hidden: bool,
    pub idle_sec: i64,
    pub today_focus_sec_cached: i64,
    pub today_date_cached: String,
    pub last_finished_session_id: Option<String>,
    pub show_feel_prompt_until_utc: Option<i64>,
    pub last_checkpoint_utc: i64,
    pub settings: AppSettings,
    pub rules: Vec<AppRule>,
    pub session_overrides: HashMap<(String, String), String>,
    pub last_discarded: Option<DiscardedSession>,
    pub break_complete: bool,
    /// When the paired phone last controlled the timer. See [`TimerEngine::phone_led`].
    pub phone_control_utc: Option<i64>,
    /// Times the paired phone was picked up during this session, as last reported by the phone.
    pub pickup_count: Option<i64>,
}

impl TimerEngine {
    pub fn new(db: &Database) -> Result<Self, String> {
        let preset = get_default_preset(db)?;
        let settings = get_settings(db)?;
        let rules = list_app_rules(db)?;
        let today = Local::now().format("%Y-%m-%d").to_string();
        let today_focus = get_today_focus_sec(db, &today).unwrap_or(0);

        let mut engine = Self {
            phase: TimerPhase::Idle,
            pre_pause_phase: None,
            session_id: None,
            kind: "focus".to_string(),
            preset,
            cycle_group_id: None,
            round_index: 1,
            active_task_id: None,
            active_task_title: None,
            planned_sec: None,
            accumulated_active_sec: 0,
            accumulated_overtime_sec: 0,
            accumulated_paused_sec: 0,
            pause_count: 0,
            idle_trimmed_sec: 0,
            run_start_unbiased_ms: 0,
            run_start_utc: 0,
            pause_start_utc: None,
            away_start_utc: None,
            idle_pending_trim_sec: 0,
            session_started_utc: 0,
            segments: Vec::new(),
            current_segment_start_utc: 0,
            current_segment_type: "active".to_string(),
            current_segment_task_id: None,
            activities: Vec::new(),
            current_activity: None,
            fullscreen_dimmed: false,
            fullscreen_hidden: false,
            idle_sec: 0,
            today_focus_sec_cached: today_focus,
            today_date_cached: today,
            last_finished_session_id: None,
            show_feel_prompt_until_utc: None,
            last_checkpoint_utc: 0,
            settings,
            rules,
            session_overrides: HashMap::new(),
            last_discarded: None,
            break_complete: false,
            phone_control_utc: None,
            pickup_count: None,
        };

        engine.restore_from_checkpoint(db, chrono::Utc::now().timestamp());
        Ok(engine)
    }

    fn restore_from_checkpoint(&mut self, db: &Database, now_utc: i64) {
        if let Ok(Some((json, updated_at))) = load_checkpoint(db) {
            if now_utc - updated_at <= 86_400 {
                if let Ok(cp) = serde_json::from_str::<CheckpointData>(&json) {
                    let pre_phase = if cp.was_overtime {
                        TimerPhase::OvertimeFocus
                    } else if cp.kind == "focus" {
                        TimerPhase::RunningFocus
                    } else {
                        TimerPhase::RunningBreak
                    };
                    self.phase = TimerPhase::Paused;
                    self.pre_pause_phase = Some(pre_phase);
                    self.session_id = Some(cp.session_id);
                    self.kind = cp.kind;
                    self.preset = cp.preset;
                    self.cycle_group_id = cp.cycle_group_id;
                    self.round_index = cp.round_index;
                    self.active_task_id = cp.active_task_id;
                    self.active_task_title = cp.active_task_title;
                    self.planned_sec = cp.planned_sec;
                    self.accumulated_active_sec = cp.accumulated_active_sec;
                    self.accumulated_overtime_sec = cp.accumulated_overtime_sec;
                    self.accumulated_paused_sec = cp.accumulated_paused_sec;
                    self.pause_count = cp.pause_count;
                    self.idle_trimmed_sec = cp.idle_trimmed_sec;
                    self.session_started_utc = cp.session_started_utc;
                    self.segments = cp.segments;
                    self.activities = cp.activities;
                    self.pickup_count = cp.pickup_count;
                    self.session_overrides = cp
                        .session_overrides
                        .into_iter()
                        .map(|(exe, name, cls)| ((exe, name), cls))
                        .collect();
                    self.pause_start_utc = Some(now_utc);
                    self.current_segment_start_utc = now_utc;
                    self.current_segment_type = "paused".to_string();
                    self.current_segment_task_id = self.active_task_id.clone();
                    return;
                }
            }
            let _ = clear_checkpoint(db);
        }
    }

    pub fn refresh_config(&mut self, db: &Database) {
        if let Ok(s) = get_settings(db) {
            self.settings = s;
        }
        if let Ok(r) = list_app_rules(db) {
            self.rules = r;
        }
    }

    pub fn refresh_today_cache(&mut self, db: &Database) {
        let today = Local::now().format("%Y-%m-%d").to_string();
        self.today_date_cached = today.clone();
        self.today_focus_sec_cached = get_today_focus_sec(db, &today).unwrap_or(0);
    }

    /// Picks up a new name for the task in focus after it was renamed on the phone.
    pub fn refresh_active_task_title(&mut self, db: &Database) {
        let Some(id) = self.active_task_id.as_deref() else {
            return;
        };
        if let Ok(Some(task)) = get_task_by_id(db, id) {
            self.active_task_title = Some(task.title);
        }
    }

    /// The phone controlled the timer and nobody has touched the computer since. The user is
    /// focusing somewhere else, so an idle computer doesn't mean they're away, and whatever window
    /// was left open isn't what they're doing.
    pub fn phone_led(&self, now_utc: i64) -> bool {
        self.phone_control_utc
            .is_some_and(|t| now_utc - self.idle_sec <= t + 2)
    }

    /// Picks up a cycle the phone started on its own, so its next round here keeps its number.
    pub fn continue_phone_cycle(
        &mut self,
        db: &Database,
        preset_id: Option<&str>,
        cycle_group_id: String,
        round_index: i64,
    ) -> Result<(), String> {
        if self.phase != TimerPhase::Idle {
            return Ok(());
        }
        if let Some(pid) = preset_id {
            self.select_preset(db, pid)?;
        }
        if self.preset.mode == "pomodoro" {
            if self.cycle_group_id.as_deref() != Some(cycle_group_id.as_str()) {
                self.session_overrides.clear();
            }
            self.cycle_group_id = Some(cycle_group_id);
            self.round_index = round_index.clamp(1, MAX_ROUNDS);
        }
        Ok(())
    }

    pub fn select_preset(&mut self, db: &Database, preset_id: &str) -> Result<(), String> {
        if preset_id == self.preset.id {
            return Ok(());
        }
        let p = get_preset_by_id(db, preset_id)?
            .ok_or_else(|| format!("Preset not found: {preset_id}"))?;
        self.preset = p;
        if self.phase == TimerPhase::Idle {
            self.round_index = 1;
            self.cycle_group_id = None;
            self.session_overrides.clear();
            self.break_complete = false;
        } else if self.round_index > self.preset.rounds_before_long {
            self.round_index = self.preset.rounds_before_long.max(MIN_ROUNDS);
        }
        Ok(())
    }

    pub fn set_rounds(
        &mut self,
        db: &Database,
        rounds: i64,
        now_unbiased_ms: u64,
    ) -> Result<(), String> {
        let clamped = rounds.clamp(MIN_ROUNDS, MAX_ROUNDS);
        self.preset.rounds_before_long = clamped;
        if self.round_index > clamped {
            self.round_index = clamped;
        }
        if self.phase != TimerPhase::Idle {
            self.persist_checkpoint(db, now_unbiased_ms);
        }
        Ok(())
    }

    pub fn set_active_task(
        &mut self,
        db: &Database,
        task_id: Option<String>,
        now_utc: i64,
    ) -> Result<(), String> {
        let title = if let Some(ref tid) = task_id {
            get_task_by_id(db, tid)?.map(|t| t.title)
        } else {
            None
        };
        let task_changed = self.active_task_id != task_id;
        if matches!(
            self.phase,
            TimerPhase::RunningFocus | TimerPhase::OvertimeFocus
        ) && task_changed
        {
            self.close_current_segment(now_utc);
            self.current_segment_task_id = task_id.clone();
            self.current_segment_start_utc = now_utc;
            self.current_segment_type = if self.phase == TimerPhase::OvertimeFocus {
                "overtime".to_string()
            } else {
                "active".to_string()
            };
        }
        if task_changed {
            self.session_overrides.clear();
        }
        self.active_task_id = task_id;
        self.active_task_title = title;
        Ok(())
    }

    pub fn clear_session_overrides(&mut self) {
        self.session_overrides.clear();
    }

    pub fn default_classification_for_app(&self, app_exe_lower: &str, app_name: &str) -> String {
        let mut sorted: Vec<&AppRule> = self.rules.iter().collect();
        sorted.sort_by(|a, b| b.priority.cmp(&a.priority).then_with(|| a.id.cmp(&b.id)));
        // First try an exact label match (covers browser title-pattern categories like "Video / Stream")
        for rule in &sorted {
            let exe_ok = rule.app_exe == "*" || rule.app_exe == app_exe_lower;
            if exe_ok && rule.display_label.as_deref() == Some(app_name) {
                return rule.classification.clone();
            }
        }
        // Fallback to exe-level rule without title pattern
        for rule in &sorted {
            let exe_ok = rule.app_exe == "*" || rule.app_exe == app_exe_lower;
            if exe_ok && rule.title_pattern.as_deref().unwrap_or("").is_empty() {
                return rule.classification.clone();
            }
        }
        "neutral".to_string()
    }

    pub fn apply_session_override(
        &mut self,
        db: &Database,
        app_exe: &str,
        app_name: &str,
        classification: &str,
        now_unbiased_ms: u64,
    ) {
        let exe = app_exe.trim().to_lowercase();
        let name = app_name.trim().to_string();
        let cls = classification.to_string();
        self.session_overrides
            .insert((exe.clone(), name.clone()), cls.clone());
        if let Some(ref mut curr) = self.current_activity {
            if curr.app_exe == exe && curr.app_name == name {
                curr.classification = cls.clone();
            }
        }
        for act in &mut self.activities {
            if act.app_exe == exe && act.app_name == name {
                act.classification = cls.clone();
            }
        }
        if self.phase != TimerPhase::Idle {
            self.persist_checkpoint(db, now_unbiased_ms);
        }
    }

    pub fn reset_session_override(
        &mut self,
        db: &Database,
        app_exe: &str,
        app_name: &str,
        now_unbiased_ms: u64,
    ) {
        let exe = app_exe.trim().to_lowercase();
        let name = app_name.trim().to_string();
        self.session_overrides.remove(&(exe.clone(), name.clone()));
        let fallback = self.default_classification_for_app(&exe, &name);
        if let Some(ref mut curr) = self.current_activity {
            if curr.app_exe == exe && curr.app_name == name {
                curr.classification = fallback.clone();
            }
        }
        for act in &mut self.activities {
            if act.app_exe == exe && act.app_name == name {
                act.classification = fallback.clone();
            }
        }
        if self.phase != TimerPhase::Idle {
            self.persist_checkpoint(db, now_unbiased_ms);
        }
    }

    pub fn apply_default_classification_to_live(
        &mut self,
        db: &Database,
        app_exe: &str,
        app_name: Option<&str>,
        classification: &str,
        now_unbiased_ms: u64,
    ) {
        let exe = app_exe.trim().to_lowercase();
        let cls = classification.to_string();
        if let Some(name) = app_name {
            self.session_overrides
                .remove(&(exe.clone(), name.to_string()));
        } else {
            self.session_overrides.retain(|(e, _), _| e != &exe);
        }
        if let Some(ref mut curr) = self.current_activity {
            let name_ok = app_name.map(|n| curr.app_name == n).unwrap_or(true);
            if curr.app_exe == exe && name_ok {
                curr.classification = cls.clone();
            }
        }
        for act in &mut self.activities {
            let name_ok = app_name.map(|n| act.app_name == n).unwrap_or(true);
            if act.app_exe == exe && name_ok {
                act.classification = cls.clone();
            }
        }
        if self.phase != TimerPhase::Idle {
            self.persist_checkpoint(db, now_unbiased_ms);
        }
    }

    pub fn start_focus(
        &mut self,
        db: &Database,
        preset_id: Option<String>,
        task_id: Option<String>,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> Result<Vec<TimerSideEffect>, String> {
        let mut effects = Vec::new();
        if self.phase != TimerPhase::Idle {
            let mut end_fx = self.stop_and_commit(db, now_unbiased_ms, now_utc, false)?;
            // Already focusing again, so there is no moment to show the finish in.
            end_fx.retain(|fx| !matches!(fx, TimerSideEffect::SessionFinished(_)));
            effects.append(&mut end_fx);
        }

        if let Some(pid) = preset_id {
            if pid != self.preset.id {
                self.select_preset(db, &pid)?;
            }
        }
        if task_id.is_some() {
            self.set_active_task(db, task_id, now_utc)?;
        }

        if self.cycle_group_id.is_none() && self.preset.mode == "pomodoro" {
            self.cycle_group_id = Some(format!("cyc_{}", Uuid::new_v4().simple()));
            self.round_index = 1;
            self.session_overrides.clear();
        } else if self.preset.mode != "pomodoro" {
            self.session_overrides.clear();
        }

        self.session_id = Some(format!("ses_{}", Uuid::new_v4().simple()));
        self.kind = "focus".to_string();
        self.planned_sec = if self.preset.mode == "pomodoro" && self.preset.focus_sec > 0 {
            Some(self.preset.focus_sec)
        } else {
            None
        };
        self.accumulated_active_sec = 0;
        self.accumulated_overtime_sec = 0;
        self.accumulated_paused_sec = 0;
        self.pause_count = 0;
        self.idle_trimmed_sec = 0;
        self.away_start_utc = None;
        self.idle_pending_trim_sec = 0;
        self.pause_start_utc = None;
        self.segments.clear();
        self.activities.clear();
        self.pickup_count = None;
        self.current_activity = None;
        self.session_started_utc = now_utc;
        self.run_start_unbiased_ms = now_unbiased_ms;
        self.run_start_utc = now_utc;
        self.current_segment_start_utc = now_utc;
        self.current_segment_type = "active".to_string();
        self.current_segment_task_id = self.active_task_id.clone();
        self.show_feel_prompt_until_utc = None;
        self.last_finished_session_id = None;
        self.last_discarded = None;
        self.last_checkpoint_utc = now_utc;
        self.pre_pause_phase = None;
        self.break_complete = false;
        self.phase = TimerPhase::RunningFocus;

        self.persist_checkpoint(db, now_unbiased_ms);
        effects.push(TimerSideEffect::Chime("start".to_string()));
        effects.push(TimerSideEffect::PhaseChanged(self.phase));
        Ok(effects)
    }

    pub fn start_break(
        &mut self,
        db: &Database,
        is_long: bool,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> Result<Vec<TimerSideEffect>, String> {
        let mut effects = Vec::new();
        if self.phase != TimerPhase::Idle {
            let mut end_fx = self.stop_and_commit(db, now_unbiased_ms, now_utc, false)?;
            effects.append(&mut end_fx);
        }

        let break_kind = if is_long { "long_break" } else { "short_break" };
        let break_sec = if is_long {
            self.preset.long_break_sec.max(60)
        } else {
            self.preset.short_break_sec.max(60)
        };

        self.session_id = Some(format!("ses_{}", Uuid::new_v4().simple()));
        self.kind = break_kind.to_string();
        self.planned_sec = Some(break_sec);
        self.accumulated_active_sec = 0;
        self.accumulated_overtime_sec = 0;
        self.accumulated_paused_sec = 0;
        self.pause_count = 0;
        self.idle_trimmed_sec = 0;
        self.away_start_utc = None;
        self.idle_pending_trim_sec = 0;
        self.pause_start_utc = None;
        self.segments.clear();
        self.activities.clear();
        self.pickup_count = None;
        self.current_activity = None;
        self.session_started_utc = now_utc;
        self.run_start_unbiased_ms = now_unbiased_ms;
        self.run_start_utc = now_utc;
        self.current_segment_start_utc = now_utc;
        self.current_segment_type = "active".to_string();
        self.current_segment_task_id = None;
        self.last_discarded = None;
        self.pre_pause_phase = None;
        self.break_complete = false;
        self.phase = TimerPhase::RunningBreak;

        self.persist_checkpoint(db, now_unbiased_ms);
        effects.push(TimerSideEffect::PhaseChanged(self.phase));
        Ok(effects)
    }

    pub fn pause(&mut self, db: &Database, now_unbiased_ms: u64, now_utc: i64) -> Vec<TimerSideEffect> {
        if !matches!(
            self.phase,
            TimerPhase::RunningFocus | TimerPhase::OvertimeFocus | TimerPhase::RunningBreak
        ) {
            return Vec::new();
        }
        self.flush_run_to_accumulated(now_unbiased_ms);
        self.close_current_activity(now_unbiased_ms, now_utc);
        self.close_current_segment(now_utc);

        self.pre_pause_phase = Some(self.phase);
        self.phase = TimerPhase::Paused;
        self.pause_count += 1;
        self.pause_start_utc = Some(now_utc);
        self.current_segment_start_utc = now_utc;
        self.current_segment_type = "paused".to_string();
        self.persist_checkpoint(db, now_unbiased_ms);

        vec![TimerSideEffect::PhaseChanged(self.phase)]
    }

    pub fn resume(&mut self, db: &Database, now_unbiased_ms: u64, now_utc: i64) -> Vec<TimerSideEffect> {
        if self.phase != TimerPhase::Paused {
            return Vec::new();
        }
        self.away_start_utc = None;
        if let Some(p_start) = self.pause_start_utc.take() {
            self.accumulated_paused_sec += (now_utc - p_start).max(0);
        }
        self.close_current_segment(now_utc);

        let target_phase = self.pre_pause_phase.take().unwrap_or(TimerPhase::RunningFocus);
        self.phase = target_phase;
        self.run_start_unbiased_ms = now_unbiased_ms;
        self.run_start_utc = now_utc;
        self.current_segment_start_utc = now_utc;
        self.current_segment_type = if target_phase == TimerPhase::OvertimeFocus {
            "overtime".to_string()
        } else {
            "active".to_string()
        };
        self.current_segment_task_id = if self.kind == "focus" {
            self.active_task_id.clone()
        } else {
            None
        };
        self.persist_checkpoint(db, now_unbiased_ms);
        vec![TimerSideEffect::PhaseChanged(self.phase)]
    }

    pub fn on_lock(&mut self, db: &Database, now_unbiased_ms: u64, now_utc: i64) -> Vec<TimerSideEffect> {
        // The screen locked by itself while the user is focusing with the phone.
        if self.phone_led(now_utc) {
            return Vec::new();
        }
        self.on_power_suspend_or_lock(db, now_unbiased_ms, now_utc)
    }

    pub fn on_power_suspend_or_lock(&mut self, db: &Database, now_unbiased_ms: u64, now_utc: i64) -> Vec<TimerSideEffect> {
        if matches!(
            self.phase,
            TimerPhase::RunningFocus | TimerPhase::OvertimeFocus | TimerPhase::RunningBreak
        ) {
            self.away_start_utc = Some(now_utc);
            return self.pause(db, now_unbiased_ms, now_utc);
        }
        Vec::new()
    }

    pub fn on_power_resume_or_unlock(&mut self, db: &Database, now_unbiased_ms: u64, now_utc: i64) -> Vec<TimerSideEffect> {
        if self.phase == TimerPhase::Paused {
            if let Some(away_start) = self.away_start_utc {
                let away = (now_utc - away_start).max(0);
                if away >= 120 && self.kind == "focus" {
                    self.phase = TimerPhase::AwayPrompt;
                    return vec![TimerSideEffect::PhaseChanged(self.phase)];
                } else {
                    self.away_start_utc = None;
                    return self.resume(db, now_unbiased_ms, now_utc);
                }
            }
        }
        Vec::new()
    }

    pub fn resolve_away(
        &mut self,
        db: &Database,
        action: &str, // "resume" | "count_offline"; older phones also send "keep_pre_lock" and "discard"
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> Result<Vec<TimerSideEffect>, String> {
        if self.phase != TimerPhase::AwayPrompt {
            return Ok(Vec::new());
        }
        match action {
            "discard" => Ok(self.discard_session(db, now_unbiased_ms, now_utc)),
            "keep_pre_lock" => {
                self.leave_out_idle();
                self.phase = TimerPhase::Paused;
                let res = self.stop_and_commit(db, now_unbiased_ms, now_utc, false);
                self.session_overrides.clear();
                res
            }
            "count_offline" => {
                self.idle_pending_trim_sec = 0;
                self.away_start_utc = None;
                let target = self.pre_pause_phase.take().unwrap_or(TimerPhase::RunningFocus);
                if let Some(start) = self.pause_start_utc.take() {
                    self.count_as_focus(start, now_utc, target);
                }
                self.phase = target;
                self.run_start_unbiased_ms = now_unbiased_ms;
                self.run_start_utc = now_utc;
                self.current_segment_start_utc = now_utc;
                self.current_segment_type = if target == TimerPhase::OvertimeFocus {
                    "overtime".to_string()
                } else {
                    "active".to_string()
                };
                self.persist_checkpoint(db, now_unbiased_ms);
                Ok(vec![TimerSideEffect::PhaseChanged(self.phase)])
            }
            _ => {
                // "resume"
                self.leave_out_idle();
                self.phase = TimerPhase::Paused;
                Ok(self.resume(db, now_unbiased_ms, now_utc))
            }
        }
    }

    /// How long the user has been away: the idle time before the pause, and everything since.
    /// Counting the away time adds exactly this.
    pub fn away_total_sec(&self, now_utc: i64) -> i64 {
        if self.phase != TimerPhase::AwayPrompt {
            return 0;
        }
        let since_pause = self.pause_start_utc.map_or(0, |p| (now_utc - p).max(0));
        self.idle_pending_trim_sec.max(0) + since_pause
    }

    /// Takes out the idle time that was recorded before the away prompt came up, overtime first. If
    /// the user left before the round was over, the round picks up where they left.
    fn leave_out_idle(&mut self) {
        let trim = std::mem::take(&mut self.idle_pending_trim_sec).max(0);
        let from_overtime = trim.min(self.accumulated_overtime_sec);
        let from_active = (trim - from_overtime).min(self.accumulated_active_sec);
        self.accumulated_overtime_sec -= from_overtime;
        self.accumulated_active_sec -= from_active;
        self.idle_trimmed_sec += from_overtime + from_active;
        if from_active > 0 && self.pre_pause_phase == Some(TimerPhase::OvertimeFocus) {
            self.pre_pause_phase = Some(TimerPhase::RunningFocus);
        }
    }

    /// Adds `start..end` as focus. What doesn't fit in the round is overtime; `tick` then ends the
    /// round as usual.
    fn count_as_focus(&mut self, start: i64, end: i64, phase: TimerPhase) {
        let total = (end - start).max(0);
        let active = match (phase, self.planned_sec) {
            (TimerPhase::OvertimeFocus, _) => 0,
            (_, Some(planned)) => total.min((planned - self.accumulated_active_sec).max(0)),
            (_, None) => total,
        };
        self.accumulated_active_sec += active;
        self.accumulated_overtime_sec += total - active;
        for (segment_type, from, to) in
            [("active", start, start + active), ("overtime", start + active, start + total)]
        {
            if to > from {
                self.segments.push(SessionSegmentRecord {
                    id: None,
                    session_id: self.session_id.clone().unwrap_or_default(),
                    task_id: self.active_task_id.clone(),
                    segment_type: segment_type.to_string(),
                    started_at_utc: from,
                    ended_at_utc: to,
                    duration_sec: to - from,
                });
            }
        }
    }

    pub fn finish_break_and_start_next(
        &mut self,
        db: &Database,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> Result<Vec<TimerSideEffect>, String> {
        let mut fx = Vec::new();
        if self.kind != "focus" && self.phase != TimerPhase::Idle {
            let mut stop_fx = self.stop_and_commit(db, now_unbiased_ms, now_utc, true)?;
            fx.append(&mut stop_fx);
        }
        if self.round_index >= self.preset.rounds_before_long {
            self.round_index = 1;
            self.cycle_group_id = Some(format!("cyc_{}", Uuid::new_v4().simple()));
            self.session_overrides.clear();
        } else {
            self.round_index += 1;
        }
        let mut start_fx = self.start_focus(db, None, None, now_unbiased_ms, now_utc)?;
        fx.append(&mut start_fx);
        Ok(fx)
    }

    pub fn transition_overtime_to_break(
        &mut self,
        db: &Database,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> Result<Vec<TimerSideEffect>, String> {
        let is_long = self.preset.mode == "pomodoro"
            && self.round_index >= self.preset.rounds_before_long;
        let mut fx = self.stop_and_commit(db, now_unbiased_ms, now_utc, false)?;
        let mut brk_fx = self.start_break(db, is_long, now_unbiased_ms, now_utc)?;
        fx.append(&mut brk_fx);
        Ok(fx)
    }

    pub fn stop_and_commit(
        &mut self,
        db: &Database,
        now_unbiased_ms: u64,
        now_utc: i64,
        skipped: bool,
    ) -> Result<Vec<TimerSideEffect>, String> {
        if self.phase == TimerPhase::Idle || self.session_id.is_none() {
            return Ok(Vec::new());
        }
        self.flush_run_to_accumulated(now_unbiased_ms);
        self.close_current_activity(now_unbiased_ms, now_utc);
        if self.phase == TimerPhase::Paused {
            if let Some(p_start) = self.pause_start_utc.take() {
                self.accumulated_paused_sec += (now_utc - p_start).max(0);
            }
        }
        self.close_current_segment(now_utc);

        let sid = self.session_id.take().unwrap();
        let active_sec = self.accumulated_active_sec.max(0);
        let overtime_sec = self.accumulated_overtime_sec.max(0);
        let total_work = active_sec + overtime_sec;

        // Avoid polluting analytics with < 15s accidental focus clicks unless skipped break
        let should_persist = if self.kind == "focus" {
            total_work >= 15
        } else {
            active_sec >= 5 || skipped
        };

        let mut effects = Vec::new();
        if should_persist {
            let outcome = if skipped {
                "skipped".to_string()
            } else if overtime_sec > 0 {
                "extended".to_string()
            } else if let Some(p) = self.planned_sec {
                if active_sec + 2 >= p {
                    "completed".to_string()
                } else {
                    "abandoned".to_string()
                }
            } else {
                // Free focus mode: >= 5 min counts completed, < 5 min abandoned
                if active_sec >= 300 {
                    "completed".to_string()
                } else {
                    "abandoned".to_string()
                }
            };

            let (deep_sec, longest_span_sec, context_switches, quality_score) =
                if self.kind == "focus" {
                    let stats = compute_session_stats(
                        self.planned_sec,
                        active_sec,
                        overtime_sec,
                        self.pause_count,
                        &outcome,
                        &self.segments,
                        &self.activities,
                    );
                    (
                        stats.deep_sec,
                        stats.longest_span_sec,
                        stats.context_switches,
                        Some(stats.breakdown.score),
                    )
                } else {
                    (0, 0, 0, None)
                };

            let (local_date, local_hour, local_dow) = local_date_parts(self.session_started_utc);
            let record = SessionRecord {
                id: sid.clone(),
                kind: self.kind.clone(),
                mode: self.preset.mode.clone(),
                preset_id: Some(self.preset.id.clone()),
                cycle_group_id: self.cycle_group_id.clone(),
                round_index: if self.preset.mode == "pomodoro" {
                    Some(self.round_index)
                } else {
                    None
                },
                planned_sec: self.planned_sec,
                active_sec,
                overtime_sec,
                paused_sec: self.accumulated_paused_sec,
                pause_count: self.pause_count,
                idle_trimmed_sec: self.idle_trimmed_sec,
                outcome,
                subjective_feel: None,
                quality_score,
                deep_sec,
                longest_span_sec,
                context_switches,
                started_at_utc: self.session_started_utc,
                ended_at_utc: now_utc,
                local_date,
                local_hour,
                local_dow,
                source_device_id: None,
                source_platform: Some("windows".to_string()),
                pickup_count: self.pickup_count,
            };

            commit_session_tx(db, &record, &self.segments, &self.activities)?;
            self.refresh_today_cache(db);

            if self.kind == "focus" && total_work >= FINISH_MIN_SEC {
                effects.push(TimerSideEffect::SessionFinished(self.session_finish(db, &record)));
                self.last_finished_session_id = Some(sid);
                self.show_feel_prompt_until_utc = Some(now_utc + FEEL_PROMPT_IDLE_SEC);
            }
        } else {
            let _ = clear_checkpoint(db);
        }

        if self.kind != "focus" {
            self.show_feel_prompt_until_utc = None;
        }

        if self.kind != "focus" && !skipped {
            // Completed break advances round or resets cycle cleanly
            if self.round_index >= self.preset.rounds_before_long {
                self.round_index = 1;
                self.cycle_group_id = None;
                self.session_overrides.clear();
            } else {
                self.round_index += 1;
            }
        } else if self.cycle_group_id.is_none() {
            // Non-cycle (Flow) session finished
            self.session_overrides.clear();
        }

        self.phase = TimerPhase::Idle;
        self.pre_pause_phase = None;
        self.kind = "focus".to_string();
        self.planned_sec = None;
        self.accumulated_active_sec = 0;
        self.accumulated_overtime_sec = 0;
        self.accumulated_paused_sec = 0;
        self.pause_count = 0;
        self.segments.clear();
        self.activities.clear();
        self.pickup_count = None;
        self.current_activity = None;
        effects.push(TimerSideEffect::PhaseChanged(TimerPhase::Idle));
        Ok(effects)
    }

    fn session_finish(&self, db: &Database, record: &SessionRecord) -> SessionFinish {
        let focus_sec = record.active_sec + record.overtime_sec;
        let longest_other = get_longest_focus_sec(db, &record.local_date, &record.id).unwrap_or(0);
        let rounds_total = self.preset.rounds_before_long;
        let cycle_done = record.mode == "pomodoro"
            && self.round_index >= rounds_total
            && record.outcome != "abandoned";
        SessionFinish {
            focus_sec,
            deep_sec: record.deep_sec.clamp(0, focus_sec),
            longest_today: longest_other > 0 && focus_sec >= longest_other + LONGEST_MARGIN_SEC,
            mode: record.mode.clone(),
            round_index: self.round_index,
            rounds_total,
            cycle_focus_sec: record
                .cycle_group_id
                .as_deref()
                .filter(|_| cycle_done)
                .and_then(|id| get_cycle_focus_sec(db, id).ok()),
        }
    }

    /// Commits the current session or break (if long enough) and resets the Pomodoro cycle
    /// back to Round 1 in Idle. Used by the explicit Stop button so users can end a cycle early.
    pub fn stop_and_end_cycle(
        &mut self,
        db: &Database,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> Result<Vec<TimerSideEffect>, String> {
        let fx = self.stop_and_commit(db, now_unbiased_ms, now_utc, false)?;
        self.round_index = 1;
        self.cycle_group_id = None;
        self.session_overrides.clear();
        self.break_complete = false;
        Ok(fx)
    }

    pub fn dismiss_break_complete(&mut self) -> Vec<TimerSideEffect> {
        if !self.break_complete {
            return Vec::new();
        }
        self.break_complete = false;
        vec![TimerSideEffect::PhaseChanged(self.phase)]
    }

    pub fn discard_session(
        &mut self,
        db: &Database,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> Vec<TimerSideEffect> {
        if self.phase == TimerPhase::Idle || self.session_id.is_none() {
            return Vec::new();
        }
        let original_phase = self.phase;
        let original_pre_pause = self.pre_pause_phase;
        let original_away_start = self.away_start_utc;
        let original_away_sec = self.away_total_sec(now_utc);
        let original_idle_trim = self.idle_pending_trim_sec;

        self.flush_run_to_accumulated(now_unbiased_ms);
        self.close_current_activity(now_unbiased_ms, now_utc);
        if self.phase == TimerPhase::Paused {
            if let Some(p_start) = self.pause_start_utc.take() {
                self.accumulated_paused_sec += (now_utc - p_start).max(0);
            }
        }
        // Undo asks about the away time again, so it isn't settled as paused here
        if original_phase != TimerPhase::AwayPrompt {
            self.close_current_segment(now_utc);
        }

        if let Some(sid) = self.session_id.take() {
            self.last_discarded = Some(DiscardedSession {
                phase: original_phase,
                pre_pause_phase: original_pre_pause,
                session_id: sid,
                kind: self.kind.clone(),
                preset: self.preset.clone(),
                cycle_group_id: self.cycle_group_id.clone(),
                round_index: self.round_index,
                active_task_id: self.active_task_id.clone(),
                active_task_title: self.active_task_title.clone(),
                planned_sec: self.planned_sec,
                accumulated_active_sec: self.accumulated_active_sec,
                accumulated_overtime_sec: self.accumulated_overtime_sec,
                accumulated_paused_sec: self.accumulated_paused_sec,
                pause_count: self.pause_count,
                idle_trimmed_sec: self.idle_trimmed_sec,
                away_start_utc: original_away_start,
                away_sec: original_away_sec,
                idle_pending_trim_sec: original_idle_trim,
                session_started_utc: self.session_started_utc,
                segments: std::mem::take(&mut self.segments),
                activities: std::mem::take(&mut self.activities),
                session_overrides: std::mem::take(&mut self.session_overrides),
                pickup_count: self.pickup_count.take(),
            });
        }

        let _ = clear_checkpoint(db);

        self.phase = TimerPhase::Idle;
        self.pre_pause_phase = None;
        self.kind = "focus".to_string();
        self.planned_sec = None;
        self.accumulated_active_sec = 0;
        self.accumulated_overtime_sec = 0;
        self.accumulated_paused_sec = 0;
        self.pause_count = 0;
        self.idle_trimmed_sec = 0;
        self.pause_start_utc = None;
        self.away_start_utc = None;
        self.idle_pending_trim_sec = 0;
        self.current_activity = None;
        self.show_feel_prompt_until_utc = None;
        self.last_finished_session_id = None;
        self.break_complete = false;

        vec![TimerSideEffect::PhaseChanged(TimerPhase::Idle)]
    }

    pub fn restore_discarded_session(
        &mut self,
        db: &Database,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> Vec<TimerSideEffect> {
        if self.phase != TimerPhase::Idle {
            return Vec::new();
        }
        let Some(d) = self.last_discarded.take() else {
            return Vec::new();
        };

        self.session_id = Some(d.session_id);
        self.kind = d.kind;
        self.preset = d.preset;
        self.cycle_group_id = d.cycle_group_id;
        self.round_index = d.round_index;
        self.active_task_id = d.active_task_id;
        self.active_task_title = d.active_task_title;
        self.planned_sec = d.planned_sec;
        self.accumulated_active_sec = d.accumulated_active_sec;
        self.accumulated_overtime_sec = d.accumulated_overtime_sec;
        self.accumulated_paused_sec = d.accumulated_paused_sec;
        self.pause_count = d.pause_count;
        self.idle_trimmed_sec = d.idle_trimmed_sec;
        self.session_started_utc = d.session_started_utc;
        self.segments = d.segments;
        self.activities = d.activities;
        self.session_overrides = d.session_overrides;
        self.pickup_count = d.pickup_count;
        self.current_activity = None;
        self.last_checkpoint_utc = now_utc;
        self.break_complete = false;

        match d.phase {
            TimerPhase::AwayPrompt => {
                self.phase = TimerPhase::AwayPrompt;
                self.pre_pause_phase = d.pre_pause_phase;
                self.away_start_utc = d.away_start_utc;
                self.idle_pending_trim_sec = d.idle_pending_trim_sec;
                let paused_at = now_utc - (d.away_sec - d.idle_pending_trim_sec).max(0);
                self.pause_start_utc = Some(paused_at);
                self.current_segment_start_utc = paused_at;
                self.current_segment_type = "paused".to_string();
                self.current_segment_task_id = None;
            }
            TimerPhase::Paused => {
                self.phase = TimerPhase::Paused;
                self.pre_pause_phase = d.pre_pause_phase;
                self.pause_start_utc = Some(now_utc);
                self.away_start_utc = None;
                self.idle_pending_trim_sec = 0;
                self.current_segment_start_utc = now_utc;
                self.current_segment_type = "paused".to_string();
                self.current_segment_task_id = None;
            }
            running => {
                self.phase = running;
                self.pre_pause_phase = None;
                self.pause_start_utc = None;
                self.away_start_utc = None;
                self.idle_pending_trim_sec = 0;
                self.run_start_unbiased_ms = now_unbiased_ms;
                self.run_start_utc = now_utc;
                self.current_segment_start_utc = now_utc;
                self.current_segment_type = if running == TimerPhase::OvertimeFocus {
                    "overtime".to_string()
                } else {
                    "active".to_string()
                };
                self.current_segment_task_id = if self.kind == "focus" {
                    self.active_task_id.clone()
                } else {
                    None
                };
            }
        }

        self.persist_checkpoint(db, now_unbiased_ms);
        vec![TimerSideEffect::PhaseChanged(self.phase)]
    }

    pub fn tick(
        &mut self,
        db: &Database,
        now_unbiased_ms: u64,
        now_utc: i64,
        idle_ms: u64,
    ) -> Result<Vec<TimerSideEffect>, String> {
        let mut effects = Vec::new();
        self.idle_sec = (idle_ms / 1000) as i64;

        if let Some(until) = self.show_feel_prompt_until_utc {
            if self.phase == TimerPhase::Idle && now_utc > until {
                self.show_feel_prompt_until_utc = None;
            }
        }

        // Update date rollover for today's total focus time
        let today = Local::now().format("%Y-%m-%d").to_string();
        if today != self.today_date_cached {
            self.refresh_today_cache(db);
        }

        let phone_led = self.phone_led(now_utc);
        if phone_led {
            self.close_current_activity(now_unbiased_ms, now_utc);
        }

        // The computer may have been idle since before this stretch of focus began
        let run_sec = self.focus_runs().last().map_or(0, |(start, _)| (now_utc - start).max(0));
        let idle = self.idle_sec.min(run_sec);
        if self.settings.idle_threshold_sec > 0
            && !phone_led
            && idle >= self.settings.idle_threshold_sec
            && matches!(self.phase, TimerPhase::RunningFocus | TimerPhase::OvertimeFocus)
        {
            self.idle_pending_trim_sec = idle;
            self.pause(db, now_unbiased_ms, now_utc);
            self.phase = TimerPhase::AwayPrompt;
            effects.push(TimerSideEffect::PhaseChanged(self.phase));
            return Ok(effects);
        }

        match self.phase {
            TimerPhase::RunningFocus => {
                if let Some(planned) = self.planned_sec {
                    let current_active = self.current_active_sec(now_unbiased_ms);
                    if current_active >= planned {
                        self.accumulated_active_sec = planned;
                        self.run_start_unbiased_ms = now_unbiased_ms;
                        self.run_start_utc = now_utc;
                        self.close_current_segment(now_utc);

                        effects.push(TimerSideEffect::Chime("focus_done".to_string()));
                        effects.push(TimerSideEffect::Notify(
                            "Focus round complete".to_string(),
                            if self.preset.allow_overtime && self.settings.gentle_overtime {
                                "Overtime is counting. Start a break when you're ready.".to_string()
                            } else {
                                "Time for a break.".to_string()
                            },
                        ));

                        if self.preset.allow_overtime && self.settings.gentle_overtime {
                            self.phase = TimerPhase::OvertimeFocus;
                            self.current_segment_start_utc = now_utc;
                            self.current_segment_type = "overtime".to_string();
                            self.current_segment_task_id = self.active_task_id.clone();
                            effects.push(TimerSideEffect::PhaseChanged(self.phase));
                        } else {
                            let is_long = self.preset.mode == "pomodoro"
                                && self.round_index >= self.preset.rounds_before_long;
                            let mut brk = self.transition_overtime_to_break(db, now_unbiased_ms, now_utc)?;
                            effects.append(&mut brk);
                            let _ = is_long;
                        }
                    }
                }
            }
            TimerPhase::RunningBreak => {
                if let Some(planned) = self.planned_sec {
                    let current_active = self.current_active_sec(now_unbiased_ms);
                    if current_active >= planned {
                        self.accumulated_active_sec = planned;
                        self.run_start_unbiased_ms = now_unbiased_ms;
                        let mut stop_fx =
                            self.stop_and_commit(db, now_unbiased_ms, now_utc, false)?;
                        self.break_complete = true;
                        effects.append(&mut stop_fx);
                        effects.push(TimerSideEffect::Chime("break_done".to_string()));
                        effects.push(TimerSideEffect::Notify(
                            "Break complete".to_string(),
                            "Ready for your next focus round.".to_string(),
                        ));
                    }
                }
            }
            _ => {}
        }

        // 10s periodic crash checkpoint
        if self.phase != TimerPhase::Idle && now_utc - self.last_checkpoint_utc >= 10 {
            self.last_checkpoint_utc = now_utc;
            self.persist_checkpoint(db, now_unbiased_ms);
        }

        Ok(effects)
    }

    pub fn on_foreground_change(
        &mut self,
        app_exe: &str,
        window_title: &str,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> bool {
        self.on_foreground_change_with_url(app_exe, window_title, None, now_unbiased_ms, now_utc)
    }

    pub fn on_foreground_change_with_url(
        &mut self,
        app_exe: &str,
        window_title: &str,
        url_host: Option<&str>,
        now_unbiased_ms: u64,
        now_utc: i64,
    ) -> bool {
        if !self.settings.app_tracking_enabled || self.phone_led(now_utc) {
            return false;
        }
        if !matches!(
            self.phase,
            TimerPhase::RunningFocus | TimerPhase::OvertimeFocus
        ) {
            return false;
        }
        let exe_lower = app_exe.trim().to_lowercase();
        // Ignore Locus itself so clicking the HUD/popover never pollutes activity logs
        if exe_lower == "locus.exe" {
            return false;
        }

        let (app_name, mut classification, matched_hint) =
            classify_window_with_url(&self.rules, &exe_lower, window_title, url_host);
        if let Some(overridden) = self
            .session_overrides
            .get(&(exe_lower.clone(), app_name.clone()))
        {
            classification = overridden.clone();
        }
        let title_hint = if self.settings.privacy_mode {
            None
        } else {
            matched_hint
        };

        if let Some(ref curr) = self.current_activity {
            if curr.app_exe == exe_lower
                && curr.app_name == app_name
                && curr.classification == classification
            {
                return false;
            }
        }

        self.close_current_activity(now_unbiased_ms, now_utc);
        self.current_activity = Some(LiveActivity {
            app_exe: exe_lower,
            app_name,
            title_hint,
            classification,
            started_at_utc: now_utc,
            started_unbiased_ms: now_unbiased_ms,
        });
        true
    }

    pub fn live_activity_events(&self, now_unbiased_ms: u64) -> Vec<ActivityEventRecord> {
        let mut out = self.activities.clone();
        if let Some(ref curr) = self.current_activity {
            let dur = ((now_unbiased_ms.saturating_sub(curr.started_unbiased_ms)) / 1000) as i64;
            if dur > 0 {
                out.push(ActivityEventRecord {
                    id: None,
                    session_id: self.session_id.clone().unwrap_or_default(),
                    app_exe: curr.app_exe.clone(),
                    app_name: curr.app_name.clone(),
                    title_hint: curr.title_hint.clone(),
                    classification: curr.classification.clone(),
                    started_at_utc: curr.started_at_utc,
                    duration_sec: dur,
                    source_platform: Some("windows".to_string()),
                });
            }
        }
        out
    }

    pub fn snapshot(&self, now_unbiased_ms: u64, now_utc: i64) -> TimerSnapshot {
        let active_sec = self.current_active_sec(now_unbiased_ms);
        let overtime_sec = self.current_overtime_sec(now_unbiased_ms);
        let elapsed_sec = if self.phase == TimerPhase::OvertimeFocus {
            overtime_sec
        } else {
            active_sec
        };

        let remaining_sec = match self.phase {
            TimerPhase::Idle => self.preset.focus_sec.gt(&0).then_some(self.preset.focus_sec),
            TimerPhase::OvertimeFocus => Some(0),
            _ => self.planned_sec.map(|p| (p - active_sec).max(0)),
        };

        let paused_sec = if self.phase == TimerPhase::Paused || self.phase == TimerPhase::AwayPrompt
        {
            let extra = self
                .pause_start_utc
                .map(|p| (now_utc - p).max(0))
                .unwrap_or(0);
            self.accumulated_paused_sec + extra
        } else {
            self.accumulated_paused_sec
        };

        let break_at_local = match (self.phase, remaining_sec) {
            (TimerPhase::RunningFocus, Some(rem)) => {
                let target = Local::now() + Duration::seconds(rem);
                Some(target.format("%H:%M").to_string())
            }
            (TimerPhase::Idle, Some(focus_len)) if self.preset.mode == "pomodoro" => {
                let target = Local::now() + Duration::seconds(focus_len);
                Some(target.format("%H:%M").to_string())
            }
            _ => None,
        };

        let live_today_add = if self.kind == "focus" && self.phase != TimerPhase::Idle {
            active_sec + overtime_sec
        } else {
            0
        };

        let show_feel_prompt =
            self.show_feel_prompt_until_utc.is_some() && self.last_finished_session_id.is_some();

        TimerSnapshot {
            phase: self.phase,
            pre_pause_phase: self.pre_pause_phase,
            kind: self.kind.clone(),
            mode: self.preset.mode.clone(),
            preset_id: self.preset.id.clone(),
            preset_name: self.preset.name.clone(),
            cycle_group_id: self.cycle_group_id.clone(),
            round_index: self.round_index,
            rounds_before_long: self.preset.rounds_before_long,
            active_task_id: self.active_task_id.clone(),
            active_task_title: self.active_task_title.clone(),
            planned_sec: self.planned_sec,
            elapsed_sec,
            remaining_sec,
            overtime_sec,
            paused_sec,
            pause_count: self.pause_count,
            break_at_local,
            away_sec: self.away_total_sec(now_utc),
            idle_sec: self.idle_sec,
            fullscreen_dimmed: self.fullscreen_dimmed,
            fullscreen_hidden: self.fullscreen_hidden,
            today_focus_sec: self.today_focus_sec_cached + live_today_add,
            last_finished_session_id: self.last_finished_session_id.clone(),
            show_feel_prompt,
            current_app_name: self.current_activity.as_ref().map(|a| a.app_name.clone()),
            current_app_classification: self
                .current_activity
                .as_ref()
                .map(|a| a.classification.clone()),
            break_complete: self.phase == TimerPhase::Idle && self.break_complete,
        }
    }

    /// Every stretch of focus in the session as (start, end), without its pauses. The one still
    /// going has no end.
    pub fn focus_runs(&self) -> Vec<(i64, Option<i64>)> {
        if self.session_id.is_none() || self.kind != "focus" {
            return Vec::new();
        }
        let closed = self
            .segments
            .iter()
            .filter(|s| s.segment_type == "active" || s.segment_type == "overtime")
            .map(|s| (s.started_at_utc, Some(s.ended_at_utc)));
        let open = matches!(self.phase, TimerPhase::RunningFocus | TimerPhase::OvertimeFocus)
            .then_some((self.current_segment_start_utc, None));

        let mut runs: Vec<(i64, Option<i64>)> = Vec::new();
        for (start, end) in closed.chain(open) {
            match runs.last_mut() {
                // Changing task or going into overtime starts a new segment without a pause
                Some(last) if last.1.is_some_and(|prev_end| start <= prev_end) => last.1 = end,
                _ => runs.push((start, end)),
            }
        }
        runs
    }

    fn current_active_sec(&self, now_unbiased_ms: u64) -> i64 {
        match self.phase {
            TimerPhase::RunningFocus | TimerPhase::RunningBreak => {
                let delta = ((now_unbiased_ms.saturating_sub(self.run_start_unbiased_ms)) / 1000)
                    as i64;
                self.accumulated_active_sec + delta
            }
            _ => self.accumulated_active_sec,
        }
    }

    fn current_overtime_sec(&self, now_unbiased_ms: u64) -> i64 {
        if self.phase == TimerPhase::OvertimeFocus {
            let delta =
                ((now_unbiased_ms.saturating_sub(self.run_start_unbiased_ms)) / 1000) as i64;
            self.accumulated_overtime_sec + delta
        } else {
            self.accumulated_overtime_sec
        }
    }

    fn flush_run_to_accumulated(&mut self, now_unbiased_ms: u64) {
        let delta = ((now_unbiased_ms.saturating_sub(self.run_start_unbiased_ms)) / 1000) as i64;
        match self.phase {
            TimerPhase::RunningFocus | TimerPhase::RunningBreak => {
                self.accumulated_active_sec += delta;
            }
            TimerPhase::OvertimeFocus => {
                self.accumulated_overtime_sec += delta;
            }
            _ => {}
        }
        self.run_start_unbiased_ms = now_unbiased_ms;
    }

    fn close_current_segment(&mut self, now_utc: i64) {
        let dur = (now_utc - self.current_segment_start_utc).max(0);
        if dur > 0 {
            self.segments.push(SessionSegmentRecord {
                id: None,
                session_id: self.session_id.clone().unwrap_or_default(),
                task_id: if self.current_segment_type == "paused" || self.kind != "focus" {
                    None
                } else {
                    self.current_segment_task_id.clone()
                },
                segment_type: self.current_segment_type.clone(),
                started_at_utc: self.current_segment_start_utc,
                ended_at_utc: now_utc,
                duration_sec: dur,
            });
        }
        self.current_segment_start_utc = now_utc;
    }

    fn close_current_activity(&mut self, now_unbiased_ms: u64, now_utc: i64) {
        if let Some(curr) = self.current_activity.take() {
            let dur = ((now_unbiased_ms.saturating_sub(curr.started_unbiased_ms)) / 1000) as i64;
            if dur >= 1 {
                self.activities.push(ActivityEventRecord {
                    id: None,
                    session_id: self.session_id.clone().unwrap_or_default(),
                    app_exe: curr.app_exe,
                    app_name: curr.app_name,
                    title_hint: curr.title_hint,
                    classification: curr.classification,
                    started_at_utc: curr.started_at_utc,
                    duration_sec: dur,
                    source_platform: Some("windows".to_string()),
                });
            }
            let _ = now_utc;
        }
    }

    fn persist_checkpoint(&self, db: &Database, now_unbiased_ms: u64) {
        let Some(ref sid) = self.session_id else {
            return;
        };
        let cp = CheckpointData {
            session_id: sid.clone(),
            kind: self.kind.clone(),
            preset: self.preset.clone(),
            cycle_group_id: self.cycle_group_id.clone(),
            round_index: self.round_index,
            active_task_id: self.active_task_id.clone(),
            active_task_title: self.active_task_title.clone(),
            planned_sec: self.planned_sec,
            accumulated_active_sec: self.current_active_sec(now_unbiased_ms),
            accumulated_overtime_sec: self.current_overtime_sec(now_unbiased_ms),
            accumulated_paused_sec: self.accumulated_paused_sec,
            pause_count: self.pause_count,
            idle_trimmed_sec: self.idle_trimmed_sec,
            session_started_utc: self.session_started_utc,
            segments: self.segments.clone(),
            activities: self.live_activity_events(now_unbiased_ms),
            was_overtime: self.phase == TimerPhase::OvertimeFocus
                || self.pre_pause_phase == Some(TimerPhase::OvertimeFocus),
            session_overrides: self
                .session_overrides
                .iter()
                .map(|((exe, name), cls)| (exe.clone(), name.clone(), cls.clone()))
                .collect(),
            pickup_count: self.pickup_count,
        };
        if let Ok(json) = serde_json::to_string(&cp) {
            let _ = save_checkpoint(db, &json);
        }
    }

    /// Takes the phone's running total for this session. Reports can repeat or arrive out of order,
    /// so the highest one stands.
    pub fn ingest_remote_pickups(
        &mut self,
        db: &Database,
        session_id: &str,
        count: i64,
        now_unbiased_ms: u64,
    ) -> bool {
        if self.kind != "focus" || self.session_id.as_deref() != Some(session_id) || count < 0 {
            return false;
        }
        if self.pickup_count.is_some_and(|stored| stored >= count) {
            return false;
        }
        self.pickup_count = Some(count);
        self.persist_checkpoint(db, now_unbiased_ms);
        true
    }

    pub fn ingest_remote_phone_activity(
        &mut self,
        db: &Database,
        app_exe: &str,
        app_name: &str,
        started_at_utc: i64,
        duration_sec: i64,
        now_unbiased_ms: u64,
    ) -> bool {
        if !self.settings.app_tracking_enabled {
            return false;
        }
        let is_active_focus = matches!(
            self.phase,
            TimerPhase::RunningFocus | TimerPhase::OvertimeFocus
        ) || (self.phase == TimerPhase::Paused && self.kind == "focus");
        if !is_active_focus {
            return false;
        }
        if duration_sec < PHONE_DISTRACTION_MIN_SEC {
            return false;
        }

        let trimmed_name = app_name.trim();
        let display_name = if trimmed_name.ends_with(" (Phone)") {
            trimmed_name.to_string()
        } else {
            format!("{trimmed_name} (Phone)")
        };

        if let Some(existing) = self.activities.iter_mut().rev().find(|a| {
            a.app_exe.eq_ignore_ascii_case(app_exe)
                && a.source_platform.as_deref() == Some("android")
                && (a.started_at_utc - started_at_utc).abs() <= 2
        }) {
            existing.app_name = display_name;
            existing.duration_sec = existing.duration_sec.max(duration_sec);
        } else {
            self.activities.push(ActivityEventRecord {
                id: None,
                session_id: self.session_id.clone().unwrap_or_default(),
                app_exe: app_exe.to_string(),
                app_name: display_name,
                title_hint: None,
                classification: "distracting".to_string(),
                started_at_utc,
                duration_sec,
                source_platform: Some("android".to_string()),
            });
        }

        self.persist_checkpoint(db, now_unbiased_ms);
        true
    }
}
