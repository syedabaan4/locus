use crate::db::queries::{
    delete_session, get_activity_summary_for_date, summarize_live_activity,
};
use crate::engine::analytics::{
    get_daily_analytics, get_monthly_analytics, get_weekly_analytics,
};
use crate::engine::insights::get_pattern_analytics;
use crate::models::{
    DailyAnalytics, MonthlyAnalytics, PatternAnalytics, TodayActivitySummary, WeeklyAnalytics,
};
use crate::state::AppState;
use chrono::Local;
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, State};

#[cfg(target_os = "windows")]
use crate::platform::windows::icons::lookup_cached_icon_uri;

fn icon_for_exe(state: &AppState, exe: &str) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        lookup_cached_icon_uri(exe, &state.db.icon_cache_dir())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (state, exe);
        None
    }
}

fn enrich_activity_summary(
    summary: &mut TodayActivitySummary,
    overrides: &HashMap<(String, String), String>,
    default_lookup: impl Fn(&str, &str) -> String,
) {
    for app in &mut summary.apps {
        let exe_lower = app.app_exe.to_lowercase();
        app.default_classification = Some(default_lookup(&exe_lower, &app.app_name));
        if let Some(cls) = overrides.get(&(exe_lower, app.app_name.clone())) {
            if cls == &app.classification {
                app.session_override = true;
            }
        }
    }
}

#[tauri::command]
pub fn get_today_activity(state: State<'_, AppState>) -> Result<TodayActivitySummary, String> {
    let today = Local::now().format("%Y-%m-%d").to_string();
    let (live, overrides) = {
        let now_u = state.now_unbiased_ms();
        let guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        (
            guard.live_activity_events(now_u),
            guard.session_overrides.clone(),
        )
    };
    let mut summary =
        get_activity_summary_for_date(&state.db, &today, &live, &|exe| icon_for_exe(&state, exe))?;
    if let Ok(guard) = state.timer.lock() {
        enrich_activity_summary(&mut summary, &overrides, |exe, name| {
            guard.default_classification_for_app(exe, name)
        });
    }
    Ok(summary)
}

#[tauri::command]
pub fn get_session_activity(state: State<'_, AppState>) -> Result<TodayActivitySummary, String> {
    let (live, overrides) = {
        let now_u = state.now_unbiased_ms();
        let guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        (
            guard.live_activity_events(now_u),
            guard.session_overrides.clone(),
        )
    };
    let mut summary = summarize_live_activity(&live, &|exe| icon_for_exe(&state, exe));
    if let Ok(guard) = state.timer.lock() {
        enrich_activity_summary(&mut summary, &overrides, |exe, name| {
            guard.default_classification_for_app(exe, name)
        });
    }
    Ok(summary)
}

#[tauri::command]
pub fn get_daily_view(
    state: State<'_, AppState>,
    date: String,
) -> Result<DailyAnalytics, String> {
    let live = {
        let now_u = state.now_unbiased_ms();
        let guard = state.timer.lock().map_err(|_| "Mutex poisoned".to_string())?;
        guard.live_activity_events(now_u)
    };
    get_daily_analytics(&state.db, &date, &live, &|exe| icon_for_exe(&state, exe))
}

#[tauri::command]
pub fn get_weekly_view(
    state: State<'_, AppState>,
    week_start: String,
) -> Result<WeeklyAnalytics, String> {
    get_weekly_analytics(&state.db, &week_start)
}

#[tauri::command]
pub fn get_monthly_view(
    state: State<'_, AppState>,
    year_month: String,
) -> Result<MonthlyAnalytics, String> {
    get_monthly_analytics(&state.db, &year_month)
}

#[tauri::command]
pub fn get_patterns_view(state: State<'_, AppState>) -> Result<PatternAnalytics, String> {
    get_pattern_analytics(&state.db)
}

#[tauri::command]
pub fn remove_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    delete_session(&state.db, &session_id)?;
    if let Ok(mut guard) = state.timer.lock() {
        guard.refresh_today_cache(&state.db);
        if guard.last_finished_session_id.as_deref() == Some(session_id.as_str()) {
            guard.last_finished_session_id = None;
            guard.show_feel_prompt_until_utc = None;
        }
    }
    state.emit_snapshot(&app);
    state.sync.notify_local_data_changed();
    let _ = app.emit("locus:tasks-changed", ());
    let _ = app.emit("locus:activity-changed", ());
    let _ = app.emit("locus:sessions-changed", ());
    Ok(())
}
