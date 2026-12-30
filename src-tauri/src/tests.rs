use crate::db::queries::{
    classify_window, classify_window_with_url, create_task, delete_session, get_presets,
    list_app_rules, load_checkpoint, upsert_app_rule,
};
use crate::db::Database;
use crate::engine::analytics::{
    compute_session_stats, get_daily_analytics, get_monthly_analytics, get_weekly_analytics,
    DEEP_SPAN_MIN_SEC,
};
use crate::engine::insights::{compute_kaplan_meier, get_pattern_analytics};
use crate::engine::timer::{TimerEngine, TimerSideEffect};
use crate::models::{ActivityEventRecord, SessionSegmentRecord, TimerPhase};
use chrono::{Duration, Local};

/// A start time whose whole session stays on one day, so tests that check a day's totals also pass
/// just after midnight.
fn noon_yesterday() -> i64 {
    let day = Local::now().date_naive() - chrono::Duration::days(1);
    day.and_hms_opt(12, 0, 0).unwrap().and_local_timezone(Local).unwrap().timestamp()
}

#[test]
fn app_rule_classification_matches_browser_titles_before_browser_fallback() {
    let db = Database::open_in_memory().unwrap();
    let rules = list_app_rules(&db).unwrap();

    let (name_gh, cls_gh, _) =
        classify_window(&rules, "chrome.exe", "Pull Request #42 · GitHub - Google Chrome");
    assert_eq!(cls_gh, "focused");
    assert_eq!(name_gh, "Dev Tools");

    let (name_yt, cls_yt, _) =
        classify_window(&rules, "msedge.exe", "Lo-fi Beats - YouTube - Microsoft Edge");
    assert_eq!(cls_yt, "distracting");
    assert_eq!(name_yt, "Video / Stream");

    let (name_code, cls_code, _) = classify_window(&rules, "code.exe", "lib.rs - Visual Studio Code");
    assert_eq!(cls_code, "focused");
    assert_eq!(name_code, "VS Code");
}

#[test]
fn new_tasks_go_on_top_of_their_list() {
    let db = Database::open_in_memory().unwrap();
    for title in ["First", "Second", "Third"] {
        create_task(&db, title, None, None).unwrap();
    }
    use crate::db::queries::{list_tasks, reorder_tasks};
    create_task(&db, "Parked", None, Some("backlog".into())).unwrap();
    let titles = |status| -> Vec<String> { list_tasks(&db, Some(status)).unwrap().into_iter().map(|t| t.title).collect() };
    assert_eq!(titles("today"), ["Third", "Second", "First"]);

    // Still on top after the list was put in an order by hand
    let mut ids: Vec<String> = list_tasks(&db, Some("today")).unwrap().into_iter().map(|t| t.id).collect();
    ids.reverse();
    reorder_tasks(&db, &ids).unwrap();
    create_task(&db, "Fourth", None, None).unwrap();
    assert_eq!(titles("today"), ["Fourth", "First", "Second", "Third"]);
}

#[test]
fn timer_gentle_overtime_and_task_switching_commits_segments_and_rollups() {
    let db = Database::open_in_memory().unwrap();
    let t1 = create_task(&db, "Build backend", Some("core".into()), None).unwrap();
    let t2 = create_task(&db, "Write tests", Some("qa".into()), None).unwrap();

    let mut engine = TimerEngine::new(&db).unwrap();
    let presets = get_presets(&db).unwrap();
    let pomo = presets.iter().find(|p| p.id == "preset_25_5").unwrap().clone();
    engine.preset = pomo;

    let t0_utc = noon_yesterday();
    let fx = engine
        .start_focus(&db, None, Some(t1.id.clone()), 1_000, t0_utc)
        .unwrap();
    assert!(fx.contains(&TimerSideEffect::PhaseChanged(TimerPhase::RunningFocus)));

    // Switch tasks at +600s
    engine
        .set_active_task(&db, Some(t2.id.clone()), t0_utc + 600)
        .unwrap();

    // Simulate foreground activity
    engine.on_foreground_change("code.exe", "timer.rs - VS Code", 1_000, t0_utc);
    engine.on_foreground_change("code.exe", "timer.rs - VS Code", 1_501_000, t0_utc + 1500);

    // Tick at exact 1500s mark -> enters Gentle Overtime
    let tick_fx = engine.tick(&db, 1_501_000, t0_utc + 1500, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::OvertimeFocus);
    assert!(tick_fx.contains(&TimerSideEffect::Chime("focus_done".to_string())));

    // Run 300s of overtime, then transition to break
    let brk_fx = engine
        .transition_overtime_to_break(&db, 1_801_000, t0_utc + 1800)
        .unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningBreak);
    assert!(brk_fx.contains(&TimerSideEffect::PhaseChanged(TimerPhase::RunningBreak)));

    let today = crate::db::queries::local_date_parts(t0_utc).0;
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.total_focus_sec, 1800);
    assert_eq!(daily.extended_count, 1);
    assert_eq!(daily.completed_count, 1);
    assert_eq!(daily.task_allocations.len(), 2);
}

#[test]
fn timer_unbiased_clock_ignores_sleep_and_prompts_when_away_long() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0_utc = noon_yesterday();

    engine.start_focus(&db, None, None, 10_000, t0_utc).unwrap();

    // 120s active before sleep
    engine.on_power_suspend_or_lock(&db, 130_000, t0_utc + 120);
    assert_eq!(engine.phase, TimerPhase::Paused);

    // 600s wall-clock elapsed during sleep, unbiased clock stays at 130_000!
    engine.on_power_resume_or_unlock(&db, 130_000, t0_utc + 720);
    assert_eq!(engine.phase, TimerPhase::AwayPrompt);

    let snap = engine.snapshot(130_000, t0_utc + 720);
    assert_eq!(snap.away_sec, 600);

    // User picks "keep_pre_lock": commits exact 120s pre-lock focus without inflating by 600s sleep
    engine
        .resolve_away(&db, "keep_pre_lock", 130_000, t0_utc + 720)
        .unwrap();
    assert_eq!(engine.phase, TimerPhase::Idle);

    let today = crate::db::queries::local_date_parts(t0_utc).0;
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.total_focus_sec, 120);
}

#[test]
fn focus_quality_and_deep_span_calculations_work_with_and_without_tracking() {
    let segs = vec![SessionSegmentRecord {
        id: None,
        session_id: "s1".into(),
        task_id: None,
        segment_type: "active".into(),
        started_at_utc: 0,
        ended_at_utc: 1500,
        duration_sec: 1500,
    }];
    let acts = vec![
        ActivityEventRecord {
            id: None,
            session_id: "s1".into(),
            app_exe: "code.exe".into(),
            app_name: "VS Code".into(),
            title_hint: None,
            classification: "focused".into(),
            started_at_utc: 0,
            duration_sec: 1300,
            source_platform: None,
        },
        ActivityEventRecord {
            id: None,
            session_id: "s1".into(),
            app_exe: "youtube".into(),
            app_name: "YouTube".into(),
            title_hint: None,
            classification: "distracting".into(),
            started_at_utc: 1300,
            duration_sec: 200,
            source_platform: None,
        },
    ];

    let tracked = compute_session_stats(Some(1500), 1500, 0, 0, "completed", &segs, &acts);
    assert!(tracked.breakdown.used_app_tracking);
    assert_eq!(tracked.longest_span_sec, 1300);
    assert_eq!(tracked.deep_sec, 1300);
    assert_eq!(tracked.context_switches, 1);
    assert!(tracked.breakdown.score > 80.0 && tracked.breakdown.score < 98.0);

    // Without app tracking (tracking disabled)
    let untracked =
        compute_session_stats(Some(1500), 1500, 0, 0, "completed", &segs, &[]);
    assert!(!untracked.breakdown.used_app_tracking);
    assert_eq!(untracked.deep_sec, 1500);
    assert_eq!(untracked.breakdown.score, 96.0);
    assert!(DEEP_SPAN_MIN_SEC == 1200);
}

#[test]
fn kaplan_meier_and_pattern_analytics_gate_properly_and_compute_metrics() {
    let samples = vec![
        (15, true),
        (25, false),
        (25, false),
        (30, true),
        (45, false),
        (50, false),
    ];
    let curve = compute_kaplan_meier(&samples);
    assert!(!curve.is_empty());
    let p15 = curve.iter().find(|p| p.minute == 15).unwrap();
    assert!((p15.survival_prob - (5.0 / 6.0)).abs() < 0.01);

    // Empty / sparse database -> calibrating insight card instead of fake claims
    let db = Database::open_in_memory().unwrap();
    let patterns = get_pattern_analytics(&db).unwrap();
    assert_eq!(patterns.total_focus_sessions, 0);
    assert_eq!(patterns.insights.len(), 1);
    assert_eq!(patterns.insights[0].confidence, "calibrating");

    // Weekly and Monthly queries on empty DB succeed cleanly
    let today = Local::now().date_naive();
    let week_start = (today - Duration::days(6)).format("%Y-%m-%d").to_string();
    let ym = today.format("%Y-%m").to_string();
    let weekly = get_weekly_analytics(&db, &week_start).unwrap();
    assert_eq!(weekly.days.len(), 7);
    let monthly = get_monthly_analytics(&db, &ym).unwrap();
    assert!(!monthly.days.is_empty());
}

#[test]
fn idle_guard_prompts_and_trims_idle_time_without_losing_prior_focus() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.idle_threshold_sec = 300;
    let t0_utc = noon_yesterday();

    engine.start_focus(&db, None, None, 1_000, t0_utc).unwrap();

    // Simulate 900s elapsed, of which the last 300s had no user input
    let fx = engine.tick(&db, 901_000, t0_utc + 900, 300_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::AwayPrompt);
    assert!(fx.contains(&TimerSideEffect::PhaseChanged(TimerPhase::AwayPrompt)));

    // User opts to save pre-away work (trims the 300s idle span -> commits 600s)
    engine
        .resolve_away(&db, "keep_pre_lock", 901_000, t0_utc + 900)
        .unwrap();
    assert_eq!(engine.phase, TimerPhase::Idle);

    let today = crate::db::queries::local_date_parts(t0_utc).0;
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.total_focus_sec, 600);
}

#[test]
fn discard_and_restore_active_session_does_not_persist_or_pollute_rollups() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0_utc = noon_yesterday();

    engine.start_focus(&db, None, None, 1_000, t0_utc).unwrap();
    engine.on_foreground_change("code.exe", "main.rs - VS Code", 1_000, t0_utc);
    assert!(load_checkpoint(&db).unwrap().is_some());

    // Discard after 5 minutes of focus -> idle, no checkpoint, nothing committed
    let fx = engine.discard_session(&db, 301_000, t0_utc + 300);
    assert_eq!(engine.phase, TimerPhase::Idle);
    assert!(fx.contains(&TimerSideEffect::PhaseChanged(TimerPhase::Idle)));
    assert!(load_checkpoint(&db).unwrap().is_none());

    let today = crate::db::queries::local_date_parts(t0_utc).0;
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.total_focus_sec, 0);
    assert!(daily.ribbon.is_empty());

    // Undo discard -> restores session and checkpoint with accumulated 300s intact
    let restore_fx = engine.restore_discarded_session(&db, 305_000, t0_utc + 304);
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    assert!(restore_fx.contains(&TimerSideEffect::PhaseChanged(TimerPhase::RunningFocus)));
    assert!(load_checkpoint(&db).unwrap().is_some());
    assert_eq!(engine.accumulated_active_sec, 300);

    // Committing after restore records the full session
    engine
        .stop_and_commit(&db, 365_000, t0_utc + 364, false)
        .unwrap();
    let daily_after = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily_after.total_focus_sec, 360);
    assert_eq!(daily_after.ribbon.len(), 1);
}

#[test]
fn delete_recorded_session_cascades_and_recomputes_rollups() {
    let db = Database::open_in_memory().unwrap();
    let t1 = create_task(&db, "Write docs", None, None).unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0_utc = noon_yesterday();

    engine
        .start_focus(&db, None, Some(t1.id.clone()), 1_000, t0_utc)
        .unwrap();
    engine.on_foreground_change("code.exe", "docs.md - VS Code", 1_000, t0_utc);
    engine
        .stop_and_commit(&db, 601_000, t0_utc + 600, false)
        .unwrap();

    let today = crate::db::queries::local_date_parts(t0_utc).0;
    let before = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(before.total_focus_sec, 600);
    assert_eq!(before.ribbon.len(), 1);
    let sid = before.ribbon[0].session_id.clone();

    let deleted_date = delete_session(&db, &sid).unwrap();
    assert_eq!(deleted_date.as_deref(), Some(today.as_str()));

    engine.refresh_today_cache(&db);
    assert_eq!(engine.today_focus_sec_cached, 0);

    let after = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(after.total_focus_sec, 0);
    assert!(after.ribbon.is_empty());
    assert!(after.task_allocations.is_empty());
    assert_eq!(after.app_breakdown.total_tracked_sec, 0);
}

#[test]
fn set_rounds_adjusts_cycle_with_min_two_and_preserves_preset_defaults() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();

    // Default 25m preset starts at 4 rounds
    assert_eq!(engine.preset.id, "preset_25_5");
    assert_eq!(engine.preset.rounds_before_long, 4);

    // Increase to 6, then clamp at max 12
    engine.set_rounds(&db, 6, 1_000).unwrap();
    assert_eq!(engine.preset.rounds_before_long, 6);
    engine.set_rounds(&db, 99, 1_000).unwrap();
    assert_eq!(engine.preset.rounds_before_long, 12);

    // Decreasing below 2 always clamps to minimum 2
    engine.round_index = 4;
    engine.set_rounds(&db, 1, 1_000).unwrap();
    assert_eq!(engine.preset.rounds_before_long, 2);
    assert_eq!(engine.round_index, 2);

    // Switching presets restores each preset's default (2 for 90m, 4 for 50m & 25m)
    engine.select_preset(&db, "preset_90_20").unwrap();
    assert_eq!(engine.preset.rounds_before_long, 2);
    engine.select_preset(&db, "preset_50_10").unwrap();
    assert_eq!(engine.preset.rounds_before_long, 4);
    engine.select_preset(&db, "preset_25_5").unwrap();
    assert_eq!(engine.preset.rounds_before_long, 4);
}

#[test]
fn delete_preset_blocks_builtin_and_removes_custom() {
    let db = Database::open_in_memory().unwrap();

    // All seeded default/built-in cadences must reject deletion
    for builtin in ["preset_free", "preset_25_5", "preset_50_10", "preset_90_20"] {
        assert!(
            crate::db::queries::delete_preset(&db, builtin).is_err(),
            "Expected built-in preset {builtin} to be protected"
        );
    }

    // Creating and deleting a custom cadence should succeed
    let custom = crate::db::queries::upsert_preset(
        &db,
        crate::models::Preset {
            id: String::new(),
            name: "40 / 8".to_string(),
            mode: "pomodoro".to_string(),
            focus_sec: 2400,
            short_break_sec: 480,
            long_break_sec: 960,
            rounds_before_long: 3,
            allow_overtime: true,
            is_default: false,
            sort_order: 4,
        },
    )
    .unwrap();
    assert_eq!(crate::db::queries::get_presets(&db).unwrap().len(), 5);

    crate::db::queries::delete_preset(&db, &custom.id).unwrap();
    let remaining = crate::db::queries::get_presets(&db).unwrap();
    assert_eq!(remaining.len(), 4);
    assert!(remaining.iter().all(|p| p.id != custom.id));
}

#[test]
fn task_reminders_spaced_custom_coalescing_focus_hold_and_completion() {
    use crate::db::queries::{
        compute_reminder_offsets, poll_due_reminders, set_task_deadline, snooze_task_reminder,
        update_task,
    };

    // 1. Offset computation: spaced and custom
    let spaced = compute_reminder_offsets("spaced", 3, 1800, true, &[]);
    assert_eq!(spaced, vec![5400, 3600, 1800, 0]);
    let custom = compute_reminder_offsets("custom", 0, 1800, true, &[900, 86400, 3600, 900]);
    assert_eq!(custom, vec![86400, 3600, 900, 0]);

    let db = Database::open_in_memory().unwrap();
    let task = create_task(&db, "Ship release notes", None, None).unwrap();

    // 2. Spaced reminders: 2x every 30m + at deadline, due in 2h -> fires at t0+60m, t0+90m, t0+120m
    let t0 = 1_800_000_000;
    let due = t0 + 7200;
    let updated = set_task_deadline(&db, &task.id, Some(due), "spaced", 2, 1800, true, &[], t0)
        .unwrap();
    assert_eq!(updated.due_at_utc, Some(due));
    assert_eq!(updated.reminder_mode, "spaced");
    assert_eq!(updated.reminder_offsets_sec, vec![3600, 1800, 0]);

    // Before first reminder -> nothing fires
    assert!(poll_due_reminders(&db, t0 + 3500, false, false)
        .unwrap()
        .is_empty());

    // During focus with hold_early=true -> early reminder is held
    assert!(poll_due_reminders(&db, t0 + 3600, true, true)
        .unwrap()
        .is_empty());

    // After focus ends (or sleep past two early reminders) -> coalesces into ONE event
    let fired = poll_due_reminders(&db, t0 + 5400, false, true).unwrap();
    assert_eq!(fired.len(), 1);
    assert_eq!(fired[0].task_id, task.id);
    assert!(!fired[0].is_at_due);
    assert_eq!(fired[0].remaining_sec, 1800);

    // Polling again immediately does not double-fire
    assert!(poll_due_reminders(&db, t0 + 5405, false, false)
        .unwrap()
        .is_empty());

    // Final "at deadline" alert fires EVEN during focus with hold_early=true
    let final_fired = poll_due_reminders(&db, due, true, true).unwrap();
    assert_eq!(final_fired.len(), 1);
    assert!(final_fired[0].is_at_due);

    // 3. Snooze adds a follow-up reminder
    snooze_task_reminder(&db, &task.id, 900, due).unwrap();
    assert!(poll_due_reminders(&db, due + 800, false, false)
        .unwrap()
        .is_empty());
    let snoozed = poll_due_reminders(&db, due + 900, false, false).unwrap();
    assert_eq!(snoozed.len(), 1);

    // 4. Completing cancels remaining reminders; un-completing restores future ones
    let future_due = t0 + 20_000;
    set_task_deadline(
        &db,
        &task.id,
        Some(future_due),
        "custom",
        0,
        1800,
        true,
        &[3600, 900],
        t0,
    )
    .unwrap();
    update_task(&db, &task.id, None, None, None, Some("done".to_string())).unwrap();
    assert!(poll_due_reminders(&db, future_due, false, false)
        .unwrap()
        .is_empty());

    // Restore from done before due time -> future reminders fire again
    let now_real = chrono::Utc::now().timestamp();
    let real_due = now_real + 7200;
    update_task(&db, &task.id, None, None, None, Some("today".to_string())).unwrap();
    set_task_deadline(&db, &task.id, Some(real_due), "spaced", 1, 1800, true, &[], now_real)
        .unwrap();
    update_task(&db, &task.id, None, None, None, Some("done".to_string())).unwrap();
    update_task(&db, &task.id, None, None, None, Some("today".to_string())).unwrap();
    let restored = poll_due_reminders(&db, real_due - 1800, false, false).unwrap();
    assert_eq!(restored.len(), 1);
}

#[test]
fn session_app_override_isolates_from_previous_and_future_sessions() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0_utc = noon_yesterday();

    // Session 1: YouTube ("Video / Stream") is distracting by default
    engine.start_focus(&db, None, None, 1_000, t0_utc).unwrap();
    engine.on_foreground_change("chrome.exe", "Funny Cats - YouTube - Google Chrome", 1_000, t0_utc);
    engine
        .stop_and_commit(&db, 301_000, t0_utc + 300, false)
        .unwrap();
    engine.clear_session_overrides();

    // Session 2: User overrides ("chrome.exe", "Video / Stream") -> "focused" for this session only
    engine
        .start_focus(&db, None, None, 400_000, t0_utc + 400)
        .unwrap();
    engine.on_foreground_change(
        "chrome.exe",
        "MIT 6.824 Lecture 1 - YouTube - Google Chrome",
        400_000,
        t0_utc + 400,
    );
    assert_eq!(
        engine.current_activity.as_ref().map(|a| a.classification.as_str()),
        Some("distracting")
    );

    engine.apply_session_override(&db, "chrome.exe", "Video / Stream", "focused", 500_000);
    assert_eq!(
        engine.current_activity.as_ref().map(|a| a.classification.as_str()),
        Some("focused")
    );

    // Other browser categories on chrome.exe remain unaffected (e.g. GitHub -> Dev Tools focused, Reddit -> Social distracting)
    engine.on_foreground_change(
        "chrome.exe",
        "r/rust - Reddit - Google Chrome",
        600_000,
        t0_utc + 600,
    );
    assert_eq!(
        engine.current_activity.as_ref().map(|a| a.classification.as_str()),
        Some("distracting")
    );

    // Returning to YouTube in the same session still uses the focused override
    engine.on_foreground_change(
        "chrome.exe",
        "MIT 6.824 Lecture 2 - YouTube - Google Chrome",
        700_000,
        t0_utc + 700,
    );
    assert_eq!(
        engine.current_activity.as_ref().map(|a| a.classification.as_str()),
        Some("focused")
    );

    engine
        .stop_and_commit(&db, 900_000, t0_utc + 900, false)
        .unwrap();
    engine.clear_session_overrides();

    // Today's breakdown must preserve BOTH Session 1's distracting YouTube AND Session 2's focused YouTube
    let today = crate::db::queries::local_date_parts(t0_utc).0;
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    let yt_distracting = daily
        .app_breakdown
        .apps
        .iter()
        .find(|a| a.app_name == "Video / Stream" && a.classification == "distracting");
    let yt_focused = daily
        .app_breakdown
        .apps
        .iter()
        .find(|a| a.app_name == "Video / Stream" && a.classification == "focused");
    assert_eq!(yt_distracting.map(|a| a.duration_sec), Some(300));
    assert_eq!(yt_focused.map(|a| a.duration_sec), Some(400));

    // Session 3: Back to global default ("distracting") automatically
    engine
        .start_focus(&db, None, None, 1_000_000, t0_utc + 1000)
        .unwrap();
    engine.on_foreground_change(
        "chrome.exe",
        "Random Stream - YouTube - Google Chrome",
        1_000_000,
        t0_utc + 1000,
    );
    assert_eq!(
        engine.current_activity.as_ref().map(|a| a.classification.as_str()),
        Some("distracting")
    );
}

#[test]
fn social_media_and_x_detection_works_across_titles_and_browser_urls() {
    let db = Database::open_in_memory().unwrap();
    let rules = list_app_rules(&db).unwrap();

    // X.com on Brave (and other browsers / PWAs) — title-only AND with URL host
    for title in [
        "Home / X - Brave",
        "(3) Notifications / X - Brave",
        "Elon Musk (@elonmusk) / X - Brave",
        "Someone on X: \"Check this out...\" - Brave",
        "X. It’s what’s happening / X - Brave",
        "Explore / X — Mozilla Firefox",
        "Home / X",
    ] {
        let (name, cls, _) = classify_window(&rules, "brave.exe", title);
        assert_eq!(cls, "distracting", "expected distracting for title: {title}");
        assert_eq!(name, "Social Feed", "expected Social Feed for title: {title}");
    }

    // X.com detected via URL host even before page title loads or when localized
    let (name_x_url, cls_x_url, _) =
        classify_window_with_url(&rules, "brave.exe", "Loading... - Brave", Some("x.com"));
    assert_eq!(cls_x_url, "distracting");
    assert_eq!(name_x_url, "Social Feed");

    // Other social media via title AND URL host (including titles that omit the brand name)
    let social_cases: &[(&str, Option<&str>, &str)] = &[
        ("Reddit - Dive into anything - Brave", None, "Social Feed"),
        ("r/rust - Brave", None, "Social Feed"),
        ("Some post : r/programming - Brave", None, "Social Feed"),
        ("programming - Brave", Some("old.reddit.com"), "Social Feed"),
        ("Instagram - Brave", None, "Social Feed"),
        ("Inbox • Chats - Brave", Some("www.instagram.com"), "Social Feed"),
        ("(2) Facebook - Brave", None, "Social Feed"),
        ("Messenger - Brave", None, "Social Feed"),
        ("Chats - Brave", Some("www.messenger.com"), "Social Feed"),
        ("Threads - Brave", None, "Social Feed"),
        ("user (@user) • Threads - Brave", None, "Social Feed"),
        ("Home - Brave", Some("www.threads.net"), "Social Feed"),
        ("Home - Brave", Some("www.threads.com"), "Social Feed"),
        ("Home — Bluesky - Brave", None, "Social Feed"),
        ("Home - Brave", Some("bsky.app"), "Social Feed"),
        ("Feed | LinkedIn - Brave", None, "Social Feed"),
        ("Snapchat - Brave", None, "Social Feed"),
        ("Pinterest - Brave", None, "Social Feed"),
        ("Tumblr - Brave", None, "Social Feed"),
        ("Mastodon - Brave", None, "Social Feed"),
        ("TikTok - Make Your Day - Brave", None, "Video / Stream"),
        ("xQc | Kick - Brave", None, "Video / Stream"),
        ("Disney+ | Stream Movies - Brave", None, "Video / Stream"),
        ("Discord | #general | Server - Brave", Some("discord.com"), "Discord"),
    ];
    for (title, host, expected_name) in social_cases {
        let (name, cls, _) = classify_window_with_url(&rules, "brave.exe", title, *host);
        assert_eq!(
            cls, "distracting",
            "expected distracting for title={title:?} host={host:?}"
        );
        assert_eq!(
            name, *expected_name,
            "expected {expected_name} for title={title:?} host={host:?}"
        );
    }

    // Native Discord keeps its "Discord" label
    let (disc_name, disc_cls, _) = classify_window(&rules, "discord.exe", "#general - Discord");
    assert_eq!(disc_name, "Discord");
    assert_eq!(disc_cls, "distracting");

    // No false positives on unrelated titles containing x / threads / kick
    for (exe, title, host, expected_cls) in [
        ("code.exe", "index.tsx - locus - Visual Studio Code", None, "focused"),
        ("code.exe", "threads.rs - locus - Visual Studio Code", None, "focused"),
        ("brave.exe", "Mac OS X - Wikipedia - Brave", Some("en.wikipedia.org"), "neutral"),
        ("brave.exe", "SpaceX - Brave", Some("www.spacex.com"), "neutral"),
        ("brave.exe", "DirectX 12 - Brave", Some("learn.microsoft.com"), "neutral"),
        ("brave.exe", "Worker threads | Node.js - Brave", Some("nodejs.org"), "neutral"),
        (
            "brave.exe",
            "Fix twitter oauth bug · Issue #9 · GitHub - Brave",
            Some("github.com"),
            "focused",
        ),
        (
            "brave.exe",
            "kickstart.nvim · GitHub - Brave",
            Some("github.com"),
            "focused",
        ),
    ] {
        let (_, cls, _) = classify_window_with_url(&rules, exe, title, host);
        assert_eq!(
            cls, expected_cls,
            "unexpected classification for exe={exe} title={title:?} host={host:?}"
        );
    }

    // App-specific custom rule overrides wildcard default even when URL matches wildcard
    upsert_app_rule(
        &db,
        crate::models::AppRule {
            id: 0,
            app_exe: "brave.exe".into(),
            title_pattern: Some(r"MIT 6\.824".into()),
            display_label: Some("MIT Lectures".into()),
            classification: "focused".into(),
            priority: 85,
        },
    )
    .unwrap();
    let updated_rules = list_app_rules(&db).unwrap();
    let (mit_name, mit_cls, _) = classify_window_with_url(
        &updated_rules,
        "brave.exe",
        "MIT 6.824 Lecture 1 - YouTube - Brave",
        Some("www.youtube.com"),
    );
    assert_eq!(mit_name, "MIT Lectures");
    assert_eq!(mit_cls, "focused");
}

#[test]
fn timer_tracks_in_browser_tab_switches_from_focused_to_x_com() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0_utc = noon_yesterday();

    engine.start_focus(&db, None, None, 1_000, t0_utc).unwrap();

    // Start in Brave on GitHub
    let c1 = engine.on_foreground_change_with_url(
        "brave.exe",
        "Pull Request #10 · GitHub - Brave",
        Some("github.com"),
        1_000,
        t0_utc,
    );
    assert!(c1);
    assert_eq!(
        engine.current_activity.as_ref().map(|a| (a.app_name.as_str(), a.classification.as_str())),
        Some(("Dev Tools", "focused"))
    );

    // Switch tab inside Brave (same exe!) to X.com
    let c2 = engine.on_foreground_change_with_url(
        "brave.exe",
        "Home / X - Brave",
        Some("x.com"),
        121_000,
        t0_utc + 120,
    );
    assert!(c2);
    assert_eq!(
        engine.current_activity.as_ref().map(|a| (a.app_name.as_str(), a.classification.as_str())),
        Some(("Social Feed", "distracting"))
    );

    // Repeating same tab does not churn activity
    let c3 = engine.on_foreground_change_with_url(
        "brave.exe",
        "(1) Home / X - Brave",
        Some("x.com"),
        151_000,
        t0_utc + 150,
    );
    assert!(!c3);

    engine.stop_and_commit(&db, 241_000, t0_utc + 240, false).unwrap();
    let today = crate::db::queries::local_date_parts(t0_utc).0;
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.app_breakdown.focused_sec, 120);
    assert_eq!(daily.app_breakdown.distracting_sec, 120);
}

#[cfg(target_os = "windows")]
#[test]
fn popover_zoom_keeps_the_reference_screen_share() {
    use crate::platform::windows::overlay::popover_zoom_for;

    // 27" 1080p at 100%, the reference: unchanged.
    assert_eq!(popover_zoom_for(1032.0), 1.0);
    // Bigger screens never enlarge it.
    assert_eq!(popover_zoom_for(1392.0), 1.0);
    // 1080p at 125% (816 usable) and at 150% (672 usable).
    assert_eq!(popover_zoom_for(816.0), 0.79);
    assert_eq!(popover_zoom_for(672.0), 0.65);
    // Tiny or bogus work areas stay readable.
    assert_eq!(popover_zoom_for(400.0), 0.6);
    assert_eq!(popover_zoom_for(0.0), 1.0);
    assert_eq!(popover_zoom_for(f64::NAN), 1.0);
}

#[cfg(target_os = "windows")]
#[test]
fn popover_scale_range_stays_readable_and_on_screen() {
    use crate::platform::windows::overlay::popover_zoom_range;

    // Plenty of room: the full 75-160% range.
    assert_eq!(popover_zoom_range(1.0, 2.0), (0.75, 1.6));
    // The largest is what fits, rounded down so it never spills over.
    assert_eq!(popover_zoom_range(1.0, 1.459), (0.75, 1.45));
    // A small screen is already near the readable minimum.
    assert_eq!(popover_zoom_range(0.65, 1.03), (0.6, 1.03));
    // No room at all still leaves the screen's own zoom.
    assert_eq!(popover_zoom_range(0.6, 0.4), (0.6, 0.6));
}

#[test]
fn popover_scale_and_height_are_saved_separately() {
    use crate::db::queries::{
        get_popover_height, get_popover_scale, save_popover_height, save_popover_scale,
    };

    let db = Database::open_in_memory().unwrap();
    assert_eq!(get_popover_scale(&db), None);
    save_popover_height(&db, 640).unwrap();
    save_popover_scale(&db, 1.25).unwrap();
    save_popover_scale(&db, 1.1).unwrap();
    assert_eq!(get_popover_scale(&db), Some(1.1));
    assert_eq!(get_popover_height(&db), Some(640));
}

#[cfg(target_os = "windows")]
#[test]
fn popover_panel_never_drags_shorter_than_default_or_past_the_screen() {
    use crate::platform::windows::overlay::{popover_max_panel_height, POPOVER_PANEL_MIN_HEIGHT};

    // The window adds 64 px around the panel.
    assert_eq!(popover_max_panel_height(970.0), 906);
    assert_eq!(popover_max_panel_height(970.9), 906);
    // A screen too short for even the default keeps the default.
    assert_eq!(popover_max_panel_height(500.0), POPOVER_PANEL_MIN_HEIGHT);
    assert_eq!(popover_max_panel_height(f64::NAN), POPOVER_PANEL_MIN_HEIGHT);
}

#[cfg(target_os = "windows")]
#[test]
fn browser_url_bar_host_extraction_handles_real_urls_and_rejects_noise() {
    use crate::platform::windows::browser_url::{extract_host_from_url_bar, is_browser_exe};
    use crate::platform::windows::watcher::normalize_exe_name;

    assert!(is_browser_exe("helium.exe"));
    assert!(is_browser_exe("brave.exe"));
    assert_eq!(
        normalize_exe_name(
            "chrome.exe",
            r"C:\Users\Alice\AppData\Local\imput\Helium\Application\chrome.exe"
        ),
        "helium.exe"
    );
    assert_eq!(
        normalize_exe_name(
            "chrome.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe"
        ),
        "chrome.exe"
    );

    let db = Database::open_in_memory().unwrap();
    let rules = list_app_rules(&db).unwrap();
    let (h_name, h_cls, _) =
        classify_window_with_url(&rules, "helium.exe", "New Tab - Helium", None);
    assert_eq!(h_name, "Helium");
    assert_eq!(h_cls, "neutral");
    let (hx_name, hx_cls, _) =
        classify_window_with_url(&rules, "helium.exe", "Home / X - Helium", Some("x.com"));
    assert_eq!(hx_name, "Social Feed");
    assert_eq!(hx_cls, "distracting");

    assert_eq!(extract_host_from_url_bar("x.com/home"), Some("x.com".into()));
    assert_eq!(
        extract_host_from_url_bar("https://X.COM/elonmusk/status/123?s=20"),
        Some("x.com".into())
    );
    assert_eq!(
        extract_host_from_url_bar("https://www.reddit.com/r/rust/"),
        Some("www.reddit.com".into())
    );
    assert_eq!(
        extract_host_from_url_bar("http://localhost:1420/dashboard.html"),
        Some("localhost".into())
    );
    assert_eq!(
        extract_host_from_url_bar("127.0.0.1:8080/api"),
        Some("127.0.0.1".into())
    );
    assert_eq!(extract_host_from_url_bar("brave://settings"), None);
    assert_eq!(extract_host_from_url_bar("chrome://extensions"), None);
    assert_eq!(extract_host_from_url_bar("about:blank"), None);
    assert_eq!(extract_host_from_url_bar("file:///C:/Users/test"), None);
    assert_eq!(extract_host_from_url_bar("how to center a div"), None);
    assert_eq!(extract_host_from_url_bar(""), None);
    assert_eq!(extract_host_from_url_bar("x"), None);
}

#[test]
fn migration_v4_upgrades_default_social_rules_without_clobbering_custom_rules() {
    use rusqlite::Connection;

    let conn = Connection::open_in_memory().unwrap();
    // Simulate a v3 database with the legacy v1 Social Feed rule + a user-customized Video rule
    conn.execute_batch(
        "
        CREATE TABLE presets (id TEXT PRIMARY KEY);
        CREATE TABLE tasks (id TEXT PRIMARY KEY, created_at_utc INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, ended_at_utc INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE activity_events (id INTEGER PRIMARY KEY);
        CREATE TABLE app_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            app_exe TEXT NOT NULL,
            title_pattern TEXT,
            display_label TEXT,
            classification TEXT NOT NULL,
            priority INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority)
        VALUES
            ('*', '(?i)(twitter|x\\.com|reddit|instagram|facebook|threads)', 'Social Feed', 'distracting', 95),
            ('*', '(?i)custom-video-only', 'Video / Stream', 'neutral', 95);
        PRAGMA user_version = 3;
        ",
    )
    .unwrap();

    crate::db::migrations::run_migrations(&conn).unwrap();

    let version: i64 = conn
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 7);

    let social_pat: String = conn
        .query_row(
            "SELECT title_pattern FROM app_rules WHERE display_label = 'Social Feed'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(social_pat, crate::db::migrations::SOCIAL_FEED_PATTERN_V4);

    // User-customized Video / Stream rule must remain untouched
    let video_pat: String = conn
        .query_row(
            "SELECT title_pattern FROM app_rules WHERE display_label = 'Video / Stream'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(video_pat, "(?i)custom-video-only");
}

#[test]
fn rounds_advance_across_completed_breaks_when_starting_next_focus_with_same_preset() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.gentle_overtime = false;
    // Set custom 3-round cycle on default 25/5 preset
    engine.set_rounds(&db, 3, 1_000).unwrap();

    let t0_utc = chrono::Utc::now().timestamp() - 10_000;
    let mut t_ms: u64 = 1_000;
    let mut t_utc: i64 = t0_utc;

    // Round 1: start with explicit preset_id (matches Popover/Pill startFocus calls)
    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    assert_eq!(engine.round_index, 1);
    let cycle_id = engine.cycle_group_id.clone();
    assert!(cycle_id.is_some());

    // Complete Round 1 (1500s) -> transitions to short break
    t_ms += 1_500_000;
    t_utc += 1_500;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningBreak);
    assert_eq!(engine.kind, "short_break");
    assert_eq!(engine.round_index, 1);

    // Complete Short Break (300s) -> returns to Idle at Round 2
    t_ms += 300_000;
    t_utc += 300;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::Idle);
    assert_eq!(engine.round_index, 2);
    assert_eq!(engine.cycle_group_id, cycle_id);

    // Start Round 2 passing the same preset_id (Popover/Pill behavior): must NOT reset to Round 1!
    t_ms += 10_000;
    t_utc += 10;
    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    assert_eq!(engine.round_index, 2);
    assert_eq!(engine.preset.rounds_before_long, 3);
    assert_eq!(engine.cycle_group_id, cycle_id);

    // Complete Round 2 + Short Break -> Round 3
    t_ms += 1_500_000;
    t_utc += 1_500;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.kind, "short_break");

    t_ms += 300_000;
    t_utc += 300;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::Idle);
    assert_eq!(engine.round_index, 3);

    // Start Round 3 with same preset_id -> stays Round 3
    t_ms += 10_000;
    t_utc += 10;
    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    assert_eq!(engine.round_index, 3);

    // Complete Round 3 -> transitions to LONG break
    t_ms += 1_500_000;
    t_utc += 1_500;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningBreak);
    assert_eq!(engine.kind, "long_break");

    // Complete Long Break (900s) -> cycle finishes and resets cleanly to Round 1
    t_ms += 900_000;
    t_utc += 900;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::Idle);
    assert_eq!(engine.round_index, 1);
    assert!(engine.cycle_group_id.is_none());

    // Switching to a DIFFERENT preset while Idle mid-cycle still resets to Round 1
    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    t_ms += 1_500_000;
    t_utc += 1_500;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    t_ms += 300_000;
    t_utc += 300;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.round_index, 2);

    engine.select_preset(&db, "preset_50_10").unwrap();
    assert_eq!(engine.preset.id, "preset_50_10");
    assert_eq!(engine.round_index, 1);
    assert!(engine.cycle_group_id.is_none());
}

#[test]
fn theme_setting_defaults_to_dark_and_persists_valid_modes() {
    use crate::db::queries::{get_settings, save_settings};

    let db = Database::open_in_memory().unwrap();
    let mut settings = get_settings(&db).unwrap();
    assert_eq!(settings.theme, "dark");

    settings.theme = "light".to_string();
    save_settings(&db, &settings).unwrap();
    assert_eq!(get_settings(&db).unwrap().theme, "light");

    settings.theme = "system".to_string();
    save_settings(&db, &settings).unwrap();
    assert_eq!(get_settings(&db).unwrap().theme, "system");

    settings.theme = "invalid".to_string();
    save_settings(&db, &settings).unwrap();
    assert_eq!(get_settings(&db).unwrap().theme, "dark");
}

#[test]
fn ai_workspace_detection_covers_gemini_and_major_ai_tools_without_false_positives() {
    let db = Database::open_in_memory().unwrap();
    let rules = list_app_rules(&db).unwrap();

    for (title, host) in [
        ("Google Gemini - Brave", Some("gemini.google.com")),
        ("Google Gemini - Brave", None),
        ("Google AI Studio - Brave", Some("aistudio.google.com")),
        ("NotebookLM - Brave", Some("notebooklm.google.com")),
        ("Perplexity - Brave", Some("www.perplexity.ai")),
        ("DeepSeek - Brave", Some("chat.deepseek.com")),
        ("Grok - Brave", Some("grok.com")),
        ("Microsoft Copilot - Brave", Some("copilot.microsoft.com")),
        ("Le Chat — Mistral AI - Brave", Some("chat.mistral.ai")),
        ("Poe - Fast, Helpful AI Chat - Brave", Some("poe.com")),
        ("T3 Chat - Brave", Some("t3.chat")),
        ("Qwen - Brave", Some("chat.qwen.ai")),
        ("Kimi - Brave", Some("www.kimi.com")),
        ("OpenRouter - Brave", Some("openrouter.ai")),
        ("Hugging Face - Brave", Some("huggingface.co")),
        ("v0 by Vercel - Brave", Some("v0.dev")),
        ("Lovable - Brave", Some("lovable.dev")),
        ("bolt.new - Brave", Some("bolt.new")),
    ] {
        let (name, cls, _) = classify_window_with_url(&rules, "brave.exe", title, host);
        assert_eq!(
            cls, "focused",
            "expected focused for AI site title={title:?} host={host:?}"
        );
        assert_eq!(
            name, "AI Workspace",
            "expected AI Workspace for title={title:?} host={host:?}"
        );
    }

    // Native AI desktop apps
    let (cg_name, cg_cls, _) = classify_window(&rules, "chatgpt.exe", "ChatGPT");
    assert_eq!(cg_name, "ChatGPT");
    assert_eq!(cg_cls, "focused");

    // No false positives on Path of Exile or lowercase "grok" in articles
    for (title, host) in [
        ("Path of Exile - PoE Wiki - Brave", Some("www.poewiki.net")),
        ("How to grok Rust lifetimes - Brave", Some("example.com")),
    ] {
        let (_, cls, _) = classify_window_with_url(&rules, "brave.exe", title, host);
        assert_eq!(cls, "neutral", "unexpected AI match for title={title:?}");
    }
}

#[test]
fn stop_and_end_cycle_resets_rounds_during_break_and_focus() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.gentle_overtime = false;

    let mut t_ms: u64 = 1_000;
    let mut t_utc: i64 = chrono::Utc::now().timestamp() - 4_000;

    // Complete Round 1 -> enters Short Break
    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    t_ms += 1_500_000;
    t_utc += 1_500;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningBreak);
    assert_eq!(engine.round_index, 1);
    assert!(engine.cycle_group_id.is_some());

    // Press Stop during Short Break (after 60s) -> ends cycle and resets to Round 1
    t_ms += 60_000;
    t_utc += 60;
    engine.stop_and_end_cycle(&db, t_ms, t_utc).unwrap();
    assert_eq!(engine.phase, TimerPhase::Idle);
    assert_eq!(engine.round_index, 1);
    assert!(engine.cycle_group_id.is_none());

    // Reach Round 2 focus, then press Stop mid-focus -> also saves and resets to Round 1
    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    t_ms += 1_500_000;
    t_utc += 1_500;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    t_ms += 300_000;
    t_utc += 300;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.round_index, 2);

    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    assert_eq!(engine.round_index, 2);
    t_ms += 120_000;
    t_utc += 120;
    engine.stop_and_end_cycle(&db, t_ms, t_utc).unwrap();
    assert_eq!(engine.phase, TimerPhase::Idle);
    assert_eq!(engine.round_index, 1);
    assert!(engine.cycle_group_id.is_none());
}

#[test]
fn break_complete_flag_sets_on_natural_break_end_and_clears_on_dismiss_or_start() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.gentle_overtime = false;

    let mut t_ms: u64 = 1_000;
    let mut t_utc: i64 = chrono::Utc::now().timestamp() - 4_000;

    // Complete Round 1 -> Short Break
    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    assert!(!engine.snapshot(t_ms, t_utc).break_complete);

    t_ms += 1_500_000;
    t_utc += 1_500;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningBreak);
    assert!(!engine.snapshot(t_ms, t_utc).break_complete);

    // Break finishes naturally -> break_complete is true while Idle at Round 2
    t_ms += 300_000;
    t_utc += 300;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    let snap = engine.snapshot(t_ms, t_utc);
    assert_eq!(snap.phase, TimerPhase::Idle);
    assert_eq!(snap.round_index, 2);
    assert!(snap.break_complete);

    // Dismissing clears break_complete without losing Round 2
    let fx = engine.dismiss_break_complete();
    assert!(fx.contains(&TimerSideEffect::PhaseChanged(TimerPhase::Idle)));
    let after_dismiss = engine.snapshot(t_ms, t_utc);
    assert!(!after_dismiss.break_complete);
    assert_eq!(after_dismiss.round_index, 2);

    // Starting Round 2 -> Break finishes again -> starting Round 3 clears break_complete automatically
    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    t_ms += 1_500_000;
    t_utc += 1_500;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    t_ms += 300_000;
    t_utc += 300;
    engine.tick(&db, t_ms, t_utc, 0).unwrap();
    assert!(engine.snapshot(t_ms, t_utc).break_complete);

    engine
        .start_focus(&db, Some("preset_25_5".into()), None, t_ms, t_utc)
        .unwrap();
    assert!(!engine.snapshot(t_ms, t_utc).break_complete);
    assert_eq!(engine.round_index, 3);
}

#[test]
fn migrate_v6_adds_sync_schema_and_is_idempotent() {
    let db = Database::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let version: i64 = conn
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        assert_eq!(version, 7);

        // Idempotency check
        crate::db::migrations::run_migrations(conn)?;
        let version_after: i64 = conn
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        assert_eq!(version_after, 7);

        for tbl in [
            "sync_meta",
            "paired_devices",
            "sync_tombstones",
            "sync_setting_timestamps",
        ] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [tbl],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            assert_eq!(exists, 1, "Expected table {tbl} to exist");
        }

        for (tbl, col) in [
            ("presets", "updated_at_utc"),
            ("tasks", "updated_at_utc"),
            ("sessions", "updated_at_utc"),
            ("sessions", "source_device_id"),
            ("sessions", "source_platform"),
            ("activity_events", "source_platform"),
        ] {
            let mut stmt = conn
                .prepare(&format!("PRAGMA table_info({tbl});"))
                .map_err(|e| e.to_string())?;
            let cols: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            assert!(
                cols.iter().any(|c| c == col),
                "Expected column {tbl}.{col} to exist"
            );
        }

        let preset_updated: i64 = conn
            .query_row(
                "SELECT updated_at_utc FROM presets WHERE id = 'preset_25_5'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        assert!(preset_updated > 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn sync_crypto_encrypt_decrypt_hmac_and_pairing_wrap_roundtrip() {
    use crate::sync::crypto::{
        decrypt_frame, encrypt_frame, generate_pair_code, generate_random_hex,
        generate_shared_key_b64, hmac_sha256_hex, render_qr_svg, unwrap_key_with_code,
        verify_hmac_hex, wrap_key_with_code,
    };
    use crate::sync::protocol::{auth_verify_proof_message, qr_pair_proof_message};

    let key = generate_shared_key_b64();
    let other_key = generate_shared_key_b64();
    let payload = r#"{"n":1,"msg":{"type":"ping","tsMs":1700000000000}}"#;

    let (iv, ct) = encrypt_frame(&key, payload).unwrap();
    let decrypted = decrypt_frame(&key, &iv, &ct).unwrap();
    assert_eq!(decrypted, payload);

    assert!(decrypt_frame(&other_key, &iv, &ct).is_err());
    assert!(decrypt_frame(&key, "AAAA", &ct).is_err());
    let mut tampered_ct = ct.clone();
    tampered_ct.replace_range(0..1, if tampered_ct.starts_with('A') { "B" } else { "A" });
    assert!(decrypt_frame(&key, &iv, &tampered_ct).is_err());

    let qr_msg = qr_pair_proof_message("tok_abc", "dev_phone_1");
    let qr_sig = hmac_sha256_hex(&key, &qr_msg).unwrap();
    assert!(verify_hmac_hex(&key, &qr_msg, &qr_sig).unwrap());
    assert!(!verify_hmac_hex(&key, "pair:tok_wrong:dev_phone_1", &qr_sig).unwrap());
    assert!(!verify_hmac_hex(&other_key, &qr_msg, &qr_sig).unwrap());

    let auth_msg = auth_verify_proof_message("cnonce", "snonce", "dev_phone_1");
    let auth_sig = hmac_sha256_hex(&key, &auth_msg).unwrap();
    assert!(verify_hmac_hex(&key, &auth_msg, &auth_sig).unwrap());
    assert!(!verify_hmac_hex(&key, &auth_msg, "0000").unwrap());

    let code = generate_pair_code();
    assert_eq!(code.len(), 6);
    let wrong_code = if code == "123456" { "654321" } else { "123456" };
    let client_nonce = generate_random_hex(16);
    let (wrap_iv, wrapped) = wrap_key_with_code(&code, &client_nonce, &key).unwrap();
    let unwrapped = unwrap_key_with_code(&code, &client_nonce, &wrap_iv, &wrapped).unwrap();
    assert_eq!(unwrapped, key);
    assert!(unwrap_key_with_code(wrong_code, &client_nonce, &wrap_iv, &wrapped).is_err());

    let svg = render_qr_svg(r#"{"v":1,"id":"dev_1"}"#).unwrap();
    assert!(svg.contains("<svg"));
    assert!(svg.contains("#09090b"));
}

#[test]
fn sync_delta_merge_lww_tombstones_undo_and_shared_settings() {
    use crate::db::queries::{
        apply_delta_batch, collect_delta_since, get_presets, get_settings, get_task_by_id,
    };
    use crate::models::{SyncDeltaBatch, SyncSettingEntry, SyncTaskRow, SyncTombstone};

    let db = Database::open_in_memory().unwrap();
    let local_task = create_task(&db, "Local original", None, None).unwrap();
    let now = chrono::Utc::now().timestamp();

    // 1. Older remote task must NOT overwrite newer local task
    let stale_remote = SyncDeltaBatch {
        server_now_utc: now,
        tasks: vec![SyncTaskRow {
            id: local_task.id.clone(),
            title: "Stale remote title".to_string(),
            notes: None,
            tag: None,
            status: "today".to_string(),
            sort_order: 0,
            created_at_utc: local_task.created_at_utc,
            completed_at_utc: None,
            due_at_utc: None,
            reminder_mode: "none".to_string(),
            reminder_count: 0,
            reminder_spacing_sec: 1800,
            remind_at_due: true,
            reminder_offsets_sec: vec![],
            updated_at_utc: local_task.created_at_utc - 50,
        }],
        presets: vec![],
        sessions: vec![],
        shared_settings: vec![],
        tombstones: vec![],
    };
    let res1 = apply_delta_batch(&db, &stale_remote, now).unwrap();
    assert!(!res1.tasks_changed);
    assert_eq!(
        get_task_by_id(&db, &local_task.id).unwrap().unwrap().title,
        "Local original"
    );

    // 2. Newer remote task updates local task, plus inserts a new remote task
    let newer_remote = SyncDeltaBatch {
        server_now_utc: now + 100,
        tasks: vec![
            SyncTaskRow {
                id: local_task.id.clone(),
                title: "Updated from phone".to_string(),
                notes: Some("Synced note".to_string()),
                tag: Some("mobile".to_string()),
                status: "today".to_string(),
                sort_order: 0,
                created_at_utc: local_task.created_at_utc,
                completed_at_utc: None,
                due_at_utc: None,
                reminder_mode: "none".to_string(),
                reminder_count: 0,
                reminder_spacing_sec: 1800,
                remind_at_due: true,
                reminder_offsets_sec: vec![],
                updated_at_utc: now + 100,
            },
            SyncTaskRow {
                id: "task_remote_1".to_string(),
                title: "Phone task".to_string(),
                notes: None,
                tag: None,
                status: "today".to_string(),
                sort_order: 1,
                created_at_utc: now,
                completed_at_utc: None,
                due_at_utc: None,
                reminder_mode: "none".to_string(),
                reminder_count: 0,
                reminder_spacing_sec: 1800,
                remind_at_due: true,
                reminder_offsets_sec: vec![],
                updated_at_utc: now + 50,
            },
        ],
        presets: vec![],
        sessions: vec![],
        shared_settings: vec![
            SyncSettingEntry {
                key: "gentle_overtime".to_string(),
                value: "false".to_string(),
                updated_at_utc: now + 100,
            },
            SyncSettingEntry {
                key: "theme".to_string(),
                value: "\"light\"".to_string(),
                updated_at_utc: now + 500,
            },
        ],
        tombstones: vec![],
    };
    let res2 = apply_delta_batch(&db, &newer_remote, now + 100).unwrap();
    assert!(res2.tasks_changed);
    assert!(res2.settings_changed);
    assert_eq!(
        get_task_by_id(&db, &local_task.id).unwrap().unwrap().title,
        "Updated from phone"
    );
    assert!(get_task_by_id(&db, "task_remote_1").unwrap().is_some());

    let settings = get_settings(&db).unwrap();
    assert!(!settings.gentle_overtime);
    assert_eq!(settings.theme, "dark"); // non-shared setting ignored

    // 3. Tombstone deletes task_remote_1 and ignores builtin preset tombstone
    let delete_batch = SyncDeltaBatch {
        server_now_utc: now + 150,
        tasks: vec![],
        presets: vec![],
        sessions: vec![],
        shared_settings: vec![],
        tombstones: vec![
            SyncTombstone {
                entity_type: "task".to_string(),
                entity_id: "task_remote_1".to_string(),
                deleted_at_utc: now + 120,
                device_id: "phone_1".to_string(),
            },
            SyncTombstone {
                entity_type: "preset".to_string(),
                entity_id: "preset_25_5".to_string(),
                deleted_at_utc: now + 120,
                device_id: "phone_1".to_string(),
            },
        ],
    };
    let res3 = apply_delta_batch(&db, &delete_batch, now + 150).unwrap();
    assert!(res3.tasks_changed);
    assert!(get_task_by_id(&db, "task_remote_1").unwrap().is_none());
    assert!(get_presets(&db).unwrap().iter().any(|p| p.id == "preset_25_5"));

    // 4. Stale re-insert at updated_at_utc <= deleted_at_utc stays deleted; newer undo resurrects!
    let stale_reinsert = SyncDeltaBatch {
        server_now_utc: now + 160,
        tasks: vec![SyncTaskRow {
            id: "task_remote_1".to_string(),
            title: "Phone task".to_string(),
            notes: None,
            tag: None,
            status: "today".to_string(),
            sort_order: 1,
            created_at_utc: now,
            completed_at_utc: None,
            due_at_utc: None,
            reminder_mode: "none".to_string(),
            reminder_count: 0,
            reminder_spacing_sec: 1800,
            remind_at_due: true,
            reminder_offsets_sec: vec![],
            updated_at_utc: now + 110,
        }],
        presets: vec![],
        sessions: vec![],
        shared_settings: vec![],
        tombstones: vec![],
    };
    let res4 = apply_delta_batch(&db, &stale_reinsert, now + 160).unwrap();
    assert!(!res4.tasks_changed);
    assert!(get_task_by_id(&db, "task_remote_1").unwrap().is_none());

    let undo_resurrect = SyncDeltaBatch {
        server_now_utc: now + 200,
        tasks: vec![SyncTaskRow {
            id: "task_remote_1".to_string(),
            title: "Restored phone task".to_string(),
            notes: None,
            tag: None,
            status: "today".to_string(),
            sort_order: 1,
            created_at_utc: now,
            completed_at_utc: None,
            due_at_utc: None,
            reminder_mode: "none".to_string(),
            reminder_count: 0,
            reminder_spacing_sec: 1800,
            remind_at_due: true,
            reminder_offsets_sec: vec![],
            updated_at_utc: now + 200,
        }],
        presets: vec![],
        sessions: vec![],
        shared_settings: vec![],
        tombstones: vec![],
    };
    let res5 = apply_delta_batch(&db, &undo_resurrect, now + 200).unwrap();
    assert!(res5.tasks_changed);
    assert_eq!(
        get_task_by_id(&db, "task_remote_1").unwrap().unwrap().title,
        "Restored phone task"
    );

    let full_delta = collect_delta_since(&db, 0).unwrap();
    assert!(full_delta.tasks.iter().any(|t| t.id == local_task.id));
    assert!(full_delta.tasks.iter().any(|t| t.id == "task_remote_1"));
}

#[test]
fn daily_rollup_overlap_safe_union_prevents_double_counting() {
    use crate::db::queries::{apply_delta_batch, commit_session_tx, get_today_focus_sec, local_date_parts};
    use crate::models::{SessionRecord, SyncDeltaBatch, SyncSessionBundle};

    let db = Database::open_in_memory().unwrap();
    let t0 = chrono::Utc::now().timestamp() - 3600;
    let (local_date, local_hour, local_dow) = local_date_parts(t0);

    // PC session: [t0, t0 + 1500] (1500s)
    let pc_session = SessionRecord {
        id: "ses_pc_overlap".to_string(),
        kind: "focus".to_string(),
        mode: "pomodoro".to_string(),
        preset_id: Some("preset_25_5".to_string()),
        cycle_group_id: None,
        round_index: Some(1),
        planned_sec: Some(1500),
        active_sec: 1500,
        overtime_sec: 0,
        paused_sec: 0,
        pause_count: 0,
        idle_trimmed_sec: 0,
        outcome: "completed".to_string(),
        subjective_feel: None,
        quality_score: Some(92.0),
        deep_sec: 1500,
        longest_span_sec: 1500,
        context_switches: 0,
        started_at_utc: t0,
        ended_at_utc: t0 + 1500,
        local_date: local_date.clone(),
        local_hour,
        local_dow,
        source_device_id: Some("dev_pc".to_string()),
        source_platform: Some("windows".to_string()),
        pickup_count: None,
    };
    let pc_segments = vec![SessionSegmentRecord {
        id: None,
        session_id: pc_session.id.clone(),
        task_id: None,
        segment_type: "active".to_string(),
        started_at_utc: t0,
        ended_at_utc: t0 + 1500,
        duration_sec: 1500,
    }];
    commit_session_tx(&db, &pc_session, &pc_segments, &[]).unwrap();
    assert_eq!(get_today_focus_sec(&db, &local_date).unwrap(), 1500);

    // Overlapping Phone session: [t0 + 600, t0 + 2100] (1500s, overlaps 900s with PC)
    let phone_session = SessionRecord {
        id: "ses_phone_overlap".to_string(),
        kind: "focus".to_string(),
        mode: "pomodoro".to_string(),
        preset_id: Some("preset_25_5".to_string()),
        cycle_group_id: None,
        round_index: Some(1),
        planned_sec: Some(1500),
        active_sec: 1500,
        overtime_sec: 0,
        paused_sec: 0,
        pause_count: 0,
        idle_trimmed_sec: 0,
        outcome: "completed".to_string(),
        subjective_feel: None,
        quality_score: Some(90.0),
        deep_sec: 1500,
        longest_span_sec: 1500,
        context_switches: 0,
        started_at_utc: t0 + 600,
        ended_at_utc: t0 + 2100,
        local_date: local_date.clone(),
        local_hour,
        local_dow,
        source_device_id: Some("dev_phone".to_string()),
        source_platform: Some("android".to_string()),
        pickup_count: None,
    };
    let phone_segments = vec![SessionSegmentRecord {
        id: None,
        session_id: phone_session.id.clone(),
        task_id: None,
        segment_type: "active".to_string(),
        started_at_utc: t0 + 600,
        ended_at_utc: t0 + 2100,
        duration_sec: 1500,
    }];

    let batch = SyncDeltaBatch {
        server_now_utc: t0 + 2200,
        tasks: vec![],
        presets: vec![],
        sessions: vec![SyncSessionBundle {
            session: phone_session,
            updated_at_utc: t0 + 2100,
            segments: phone_segments,
            activities: vec![],
        }],
        shared_settings: vec![],
        tombstones: vec![],
    };
    let applied = apply_delta_batch(&db, &batch, t0 + 2200).unwrap();
    assert!(applied.sessions_changed);

    // Union of [t0, t0+1500] and [t0+600, t0+2100] is 2100s (not 3000s)
    assert_eq!(get_today_focus_sec(&db, &local_date).unwrap(), 2100);
}

#[test]
fn ingest_remote_phone_activity_adds_distracting_phone_event() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.app_tracking_enabled = true;
    let t0 = chrono::Utc::now().timestamp() - 300;

    // Idle -> ignored
    assert!(!engine.ingest_remote_phone_activity(
        &db,
        "com.instagram.android",
        "Instagram",
        t0,
        30,
        1_000,
    ));

    engine.start_focus(&db, None, None, 1_000, t0).unwrap();

    // Below 3s threshold (PHONE_DISTRACTION_MIN_SEC) -> ignored
    assert!(!engine.ingest_remote_phone_activity(
        &db,
        "com.instagram.android",
        "Instagram",
        t0 + 10,
        2,
        3_000,
    ));
    assert!(engine.activities.is_empty());

    // 3s event meets threshold and is accepted immediately
    assert!(engine.ingest_remote_phone_activity(
        &db,
        "com.instagram.android",
        "Instagram",
        t0 + 15,
        3,
        18_000,
    ));
    assert_eq!(engine.activities.len(), 1);
    assert_eq!(engine.activities[0].app_name, "Instagram (Phone)");
    assert_eq!(engine.activities[0].duration_sec, 3);
    engine.activities.clear();

    // Valid event >= 3s -> appended with "(Phone)" suffix and android platform
    assert!(engine.ingest_remote_phone_activity(
        &db,
        "com.instagram.android",
        "Instagram",
        t0 + 30,
        45,
        75_000,
    ));
    assert_eq!(engine.activities.len(), 1);
    assert_eq!(engine.activities[0].app_name, "Instagram (Phone)");
    assert_eq!(engine.activities[0].classification, "distracting");
    assert_eq!(engine.activities[0].duration_sec, 45);
    assert_eq!(
        engine.activities[0].source_platform.as_deref(),
        Some("android")
    );

    // Updating same timestamp + exe updates existing record rather than duplicating
    assert!(engine.ingest_remote_phone_activity(
        &db,
        "com.instagram.android",
        "Instagram",
        t0 + 30,
        90,
        120_000,
    ));
    assert_eq!(engine.activities.len(), 1);
    assert_eq!(engine.activities[0].duration_sec, 90);

    // Already suffixed name does not double-append "(Phone)"
    assert!(engine.ingest_remote_phone_activity(
        &db,
        "com.google.android.youtube",
        "YouTube (Phone)",
        t0 + 150,
        25,
        175_000,
    ));
    assert_eq!(engine.activities.len(), 2);
    assert_eq!(engine.activities[1].app_name, "YouTube (Phone)");

    // Paused focus still accepts late-flushed phone distractions
    engine.pause(&db, 200_000, t0 + 199);
    assert!(engine.ingest_remote_phone_activity(
        &db,
        "com.google.android.youtube",
        "YouTube",
        t0 + 150,
        35,
        200_000,
    ));
    assert_eq!(engine.activities[1].duration_sec, 35);

    // Tracking disabled -> ignored even when running
    engine.resume(&db, 210_000, t0 + 209);
    engine.settings.app_tracking_enabled = false;
    assert!(!engine.ingest_remote_phone_activity(
        &db,
        "com.zhiliaoapp.musically",
        "TikTok",
        t0 + 220,
        20,
        220_000,
    ));

    // Break phase -> ignored
    engine.settings.app_tracking_enabled = true;
    engine.start_break(&db, false, 230_000, t0 + 229).unwrap();
    assert!(!engine.ingest_remote_phone_activity(
        &db,
        "com.zhiliaoapp.musically",
        "TikTok",
        t0 + 240,
        20,
        240_000,
    ));
}

#[test]
fn live_activity_message_roundtrip_and_phone_guard_updates_in_place() {
    use crate::sync::protocol::{EncryptedInner, SyncMessage};

    let t0 = chrono::Utc::now().timestamp() - 200;
    let msg = SyncMessage::LiveActivity {
        session_id: "ses_live_1".to_string(),
        activities: vec![ActivityEventRecord {
            id: None,
            session_id: "ses_live_1".to_string(),
            app_exe: "com.google.android.youtube".to_string(),
            app_name: "YouTube".to_string(),
            title_hint: None,
            classification: "distracting".to_string(),
            started_at_utc: t0 + 10,
            duration_sec: 32,
            source_platform: Some("android".to_string()),
        }],
        current_app_name: Some("YouTube".to_string()),
        current_app_classification: Some("distracting".to_string()),
    };
    let encoded = serde_json::to_string(&EncryptedInner { n: 3, msg }).unwrap();
    let decoded: EncryptedInner = serde_json::from_str(&encoded).unwrap();
    match decoded.msg {
        SyncMessage::LiveActivity {
            session_id,
            activities,
            current_app_name,
            current_app_classification,
        } => {
            assert_eq!(session_id, "ses_live_1");
            assert_eq!(activities.len(), 1);
            assert_eq!(activities[0].app_exe, "com.google.android.youtube");
            assert_eq!(activities[0].duration_sec, 32);
            assert_eq!(current_app_name.as_deref(), Some("YouTube"));
            assert_eq!(current_app_classification.as_deref(), Some("distracting"));
        }
        other => panic!("Expected LiveActivity, got {other:?}"),
    }

    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.app_tracking_enabled = true;
    engine.start_focus(&db, None, None, 1_000, t0).unwrap();

    assert!(engine.ingest_remote_phone_activity(
        &db,
        "com.google.android.youtube",
        "YouTube",
        t0 + 20,
        15,
        16_000,
    ));
    // Re-report with 1s start drift and higher cumulative duration -> updates in place
    assert!(engine.ingest_remote_phone_activity(
        &db,
        "com.google.android.youtube",
        "YouTube",
        t0 + 21,
        42,
        43_000,
    ));
    assert_eq!(engine.activities.len(), 1);
    assert_eq!(engine.activities[0].app_name, "YouTube (Phone)");
    assert_eq!(engine.activities[0].duration_sec, 42);

    // Pausing focus still accepts final update cleanly
    engine.pause(&db, 60_000, t0 + 59);
    assert!(engine.ingest_remote_phone_activity(
        &db,
        "com.google.android.youtube",
        "YouTube",
        t0 + 20,
        60,
        60_000,
    ));
    assert_eq!(engine.activities.len(), 1);
    assert_eq!(engine.activities[0].duration_sec, 60);
}

#[test]
fn delta_sync_clock_skew_overlap_collects_recent_session_and_activities() {
    use crate::db::queries::{
        apply_delta_batch, collect_delta_since, commit_session_tx, get_activity_summary_for_date,
        local_date_parts,
    };
    use crate::models::SessionRecord;

    let src_db = Database::open_in_memory().unwrap();
    let dst_db = Database::open_in_memory().unwrap();
    let now_utc = chrono::Utc::now().timestamp();
    let t0 = now_utc - 600;
    let (local_date, local_hour, local_dow) = local_date_parts(t0);

    let session = SessionRecord {
        id: "ses_skew_1".to_string(),
        kind: "focus".to_string(),
        mode: "pomodoro".to_string(),
        preset_id: Some("preset_25_5".to_string()),
        cycle_group_id: None,
        round_index: Some(1),
        planned_sec: Some(1500),
        active_sec: 600,
        overtime_sec: 0,
        paused_sec: 0,
        pause_count: 0,
        idle_trimmed_sec: 0,
        outcome: "completed".to_string(),
        subjective_feel: None,
        quality_score: Some(85.0),
        deep_sec: 0,
        longest_span_sec: 480,
        context_switches: 1,
        started_at_utc: t0,
        ended_at_utc: now_utc,
        local_date: local_date.clone(),
        local_hour,
        local_dow,
        source_device_id: Some("dev_pc_1".to_string()),
        source_platform: Some("windows".to_string()),
        pickup_count: None,
    };
    let segments = vec![SessionSegmentRecord {
        id: None,
        session_id: session.id.clone(),
        task_id: None,
        segment_type: "active".to_string(),
        started_at_utc: t0,
        ended_at_utc: now_utc,
        duration_sec: 600,
    }];
    let activities = vec![ActivityEventRecord {
        id: None,
        session_id: session.id.clone(),
        app_exe: "code.exe".to_string(),
        app_name: "VS Code".to_string(),
        title_hint: Some("server.rs".to_string()),
        classification: "focused".to_string(),
        started_at_utc: t0,
        duration_sec: 600,
        source_platform: Some("windows".to_string()),
    }];

    commit_session_tx(&src_db, &session, &segments, &activities).unwrap();

    // Simulate peer clock 30s ahead of local clock: 120s overlap still captures session & activity
    let delta = collect_delta_since(&src_db, now_utc + 30).unwrap();
    assert_eq!(delta.sessions.len(), 1);
    assert_eq!(delta.sessions[0].session.id, "ses_skew_1");
    assert_eq!(delta.sessions[0].activities.len(), 1);
    assert_eq!(delta.sessions[0].activities[0].app_exe, "code.exe");

    let res1 = apply_delta_batch(&dst_db, &delta, now_utc).unwrap();
    assert!(res1.sessions_changed);
    let summary = get_activity_summary_for_date(&dst_db, &local_date, &[], &|_| None).unwrap();
    assert_eq!(summary.total_tracked_sec, 600);
    assert_eq!(summary.apps.len(), 1);
    assert_eq!(summary.apps[0].app_name, "VS Code");

    // Re-applying same overlapping batch must be idempotent
    let res2 = apply_delta_batch(&dst_db, &delta, now_utc + 5).unwrap();
    assert!(!res2.sessions_changed);
}

#[test]
fn phone_foreground_message_and_distraction_override_roundtrip() {
    use crate::sync::protocol::{EncryptedInner, SyncMessage};
    use crate::sync::SyncManager;

    let msg_active = SyncMessage::PhoneForeground {
        session_id: "ses_pc_1".to_string(),
        app_exe: Some("com.supercell.clashroyale".to_string()),
        app_name: Some("Clash Royale".to_string()),
        classification: Some("distracting".to_string()),
        pickup_count: Some(4),
    };
    let encoded = serde_json::to_string(&EncryptedInner {
        n: 11,
        msg: msg_active,
    })
    .unwrap();
    let decoded: EncryptedInner = serde_json::from_str(&encoded).unwrap();
    match decoded.msg {
        SyncMessage::PhoneForeground {
            session_id,
            app_exe,
            app_name,
            classification,
            pickup_count,
        } => {
            assert_eq!(session_id, "ses_pc_1");
            assert_eq!(app_exe.as_deref(), Some("com.supercell.clashroyale"));
            assert_eq!(app_name.as_deref(), Some("Clash Royale"));
            assert_eq!(classification.as_deref(), Some("distracting"));
            assert_eq!(pickup_count, Some(4));
        }
        other => panic!("Expected PhoneForeground, got {other:?}"),
    }

    let msg_clear = SyncMessage::PhoneForeground {
        session_id: "ses_pc_1".to_string(),
        app_exe: None,
        app_name: None,
        classification: None,
        pickup_count: None,
    };
    let encoded_clear = serde_json::to_string(&EncryptedInner {
        n: 12,
        msg: msg_clear,
    })
    .unwrap();
    let decoded_clear: EncryptedInner = serde_json::from_str(&encoded_clear).unwrap();
    match decoded_clear.msg {
        SyncMessage::PhoneForeground {
            session_id,
            app_exe,
            app_name,
            classification,
            pickup_count,
        } => {
            assert_eq!(session_id, "ses_pc_1");
            assert!(app_exe.is_none());
            assert!(app_name.is_none());
            assert!(classification.is_none());
            assert!(pickup_count.is_none());
        }
        other => panic!("Expected PhoneForeground clear, got {other:?}"),
    }

    let db = Database::open_in_memory().unwrap();
    let sync = SyncManager::new(db);
    assert_eq!(sync.active_phone_distraction(Some("ses_pc_1"), 100_000), None);

    sync.set_test_phone_foreground("ses_pc_1", "Clash Royale", "distracting", 100_000);
    assert_eq!(
        sync.active_phone_distraction(Some("ses_pc_1"), 105_000)
            .as_deref(),
        Some("Clash Royale (Phone)")
    );
    assert_eq!(sync.active_phone_distraction(Some("other_ses"), 105_000), None);
    assert_eq!(sync.active_phone_distraction(None, 105_000), None);
    // Still valid at 15s boundary, expires past 15s
    assert_eq!(
        sync.active_phone_distraction(Some("ses_pc_1"), 115_000)
            .as_deref(),
        Some("Clash Royale (Phone)")
    );
    assert_eq!(sync.active_phone_distraction(Some("ses_pc_1"), 115_001), None);
}

#[test]
fn phone_distraction_guard_syncs_via_shared_settings_delta() {
    use crate::db::queries::{
        apply_delta_batch, collect_delta_since, get_phone_distraction_guard,
        set_phone_distraction_guard,
    };

    let src_db = Database::open_in_memory().unwrap();
    let dst_db = Database::open_in_memory().unwrap();

    assert!(get_phone_distraction_guard(&src_db).unwrap());
    assert!(get_phone_distraction_guard(&dst_db).unwrap());

    // Toggle off on source -> syncs off to destination via shared settings delta
    set_phone_distraction_guard(&src_db, false).unwrap();
    let d1 = collect_delta_since(&src_db, 0).unwrap();
    assert!(
        d1.shared_settings
            .iter()
            .any(|s| s.key == "phone_distraction_guard" && s.value == "false")
    );
    let r1 = apply_delta_batch(&dst_db, &d1, chrono::Utc::now().timestamp()).unwrap();
    assert!(r1.settings_changed);
    assert!(!get_phone_distraction_guard(&dst_db).unwrap());

    // Immediate toggle back on in the same second -> strictly advancing LWW timestamp wins
    set_phone_distraction_guard(&src_db, true).unwrap();
    let d2 = collect_delta_since(&src_db, 0).unwrap();
    let r2 = apply_delta_batch(&dst_db, &d2, chrono::Utc::now().timestamp()).unwrap();
    assert!(r2.settings_changed);
    assert!(get_phone_distraction_guard(&dst_db).unwrap());
}

#[test]
fn remote_start_focus_command_deserializes_with_preset_task_and_rounds() {
    use crate::sync::protocol::{EncryptedInner, SyncMessage};

    let db = Database::open_in_memory().unwrap();
    let task = create_task(&db, "Remote start task", None, None).unwrap();
    let raw_json = format!(
        r#"{{
            "n": 42,
            "msg": {{
                "type": "timer_command",
                "command": "start_focus",
                "presetId": "preset_50_10",
                "taskId": "{}",
                "rounds": 6,
                "awayAction": null
            }}
        }}"#,
        task.id
    );

    let frame: EncryptedInner = serde_json::from_str(&raw_json).unwrap();
    let (command, preset_id, task_id, rounds, away_action) = match frame.msg {
        SyncMessage::TimerCommand {
            command,
            preset_id,
            task_id,
            rounds,
            away_action,
            ..
        } => (command, preset_id, task_id, rounds, away_action),
        other => panic!("Expected TimerCommand, got {other:?}"),
    };
    assert_eq!(command, "start_focus");
    assert_eq!(preset_id.as_deref(), Some("preset_50_10"));
    assert_eq!(task_id.as_deref(), Some(task.id.as_str()));
    assert_eq!(rounds, Some(6));
    assert!(away_action.is_none());

    let mut engine = TimerEngine::new(&db).unwrap();
    let t0 = chrono::Utc::now().timestamp();
    engine
        .start_focus(&db, preset_id, task_id, 1_000, t0)
        .unwrap();
    if let Some(r) = rounds {
        engine.set_rounds(&db, r, 1_000).unwrap();
    }
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    assert_eq!(engine.preset.id, "preset_50_10");
    assert_eq!(engine.active_task_id.as_deref(), Some(task.id.as_str()));
    assert_eq!(engine.preset.rounds_before_long, 6);
}

#[test]
fn phone_led_session_ignores_an_idle_computer_until_someone_uses_it() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.idle_threshold_sec = 300;
    engine.settings.app_tracking_enabled = true;
    let t0 = chrono::Utc::now().timestamp() - 3600;

    // The computer has been idle for 20 minutes when the phone starts a session on it.
    engine.phone_control_utc = Some(t0);
    engine.start_focus(&db, None, None, 1_000, t0).unwrap();
    engine.tick(&db, 2_000, t0 + 1, 1_201_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    assert!(!engine.on_foreground_change("game.exe", "Left open", 2_000, t0 + 1));
    assert!(engine.on_lock(&db, 2_000, t0 + 1).is_empty(), "the screen locked by itself");
    engine.tick(&db, 601_000, t0 + 600, 1_800_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    assert!(engine.activities.is_empty());

    // Back at the computer: tracking, idling and locking work as usual again.
    engine.tick(&db, 611_000, t0 + 610, 0).unwrap();
    assert!(engine.on_foreground_change("code.exe", "Work", 611_000, t0 + 610));
    engine.tick(&db, 921_000, t0 + 920, 310_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::AwayPrompt);

    // Resuming from the phone doesn't bring the Away prompt straight back.
    engine.phone_control_utc = Some(t0 + 930);
    engine.resolve_away(&db, "resume", 931_000, t0 + 930).unwrap();
    engine.tick(&db, 932_000, t0 + 931, 321_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
}

#[test]
fn phone_cycle_continues_here_with_its_round() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0 = chrono::Utc::now().timestamp();

    engine
        .continue_phone_cycle(&db, Some("preset_50_10"), "phone_cycle".into(), 3)
        .unwrap();
    engine
        .start_focus(&db, Some("preset_50_10".into()), None, 1_000, t0)
        .unwrap();
    assert_eq!(engine.cycle_group_id.as_deref(), Some("phone_cycle"));
    assert_eq!(engine.round_index, 3);

    // Never changes a session that is already running.
    engine
        .continue_phone_cycle(&db, Some("preset_25_5"), "other".into(), 1)
        .unwrap();
    assert_eq!(engine.preset.id, "preset_50_10");
    assert_eq!(engine.round_index, 3);

    // Older phones send neither field.
    let old = r#"{"type":"timer_command","command":"pause","presetId":null,"taskId":null,"rounds":null,"awayAction":null}"#;
    assert!(serde_json::from_str::<crate::sync::protocol::SyncMessage>(old).is_ok());
}

#[test]
fn sync_housekeeping_expires_phone_fg_pairing_and_stuck_sync_flags() {
    let db = Database::open_in_memory().unwrap();
    let mgr = crate::sync::SyncManager::new(db);

    let base_ms = chrono::Utc::now().timestamp_millis();
    let base_sec = base_ms / 1000;
    mgr.set_test_phone_foreground("sess_1", "SocialApp", "distracting", base_ms);
    mgr.set_test_pairing_expiry("123456", base_sec + 10);
    mgr.set_test_syncing_since(true, true, base_ms);

    mgr.check_sync_housekeeping_tick(base_ms + 5_000);
    assert!(mgr
        .active_phone_distraction(Some("sess_1"), base_ms + 5_000)
        .is_some());
    let mid_status = mgr.get_status().unwrap();
    assert!(mid_status.pairing.is_some());
    assert!(mid_status.syncing);

    mgr.check_sync_housekeeping_tick(base_ms + 20_000);
    assert!(mgr
        .active_phone_distraction(Some("sess_1"), base_ms + 20_000)
        .is_none());
    let end_status = mgr.get_status().unwrap();
    assert!(end_status.pairing.is_none());
    assert!(!end_status.syncing);
}

#[test]
fn session_finish_sums_up_focus_but_not_breaks_short_sessions_or_restarts() {
    fn finishes(fx: &[TimerSideEffect]) -> Vec<crate::models::SessionFinish> {
        fx.iter()
            .filter_map(|f| match f {
                TimerSideEffect::SessionFinished(s) => Some(s.clone()),
                _ => None,
            })
            .collect()
    }

    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.gentle_overtime = true;
    // Midday, so the sessions below all fall on one local date.
    let noon = Local::now().date_naive().and_hms_opt(12, 0, 0).unwrap();
    let mut utc = noon.and_local_timezone(Local).unwrap().timestamp();
    let mut ms: u64 = 1_000;

    // Runs a round for `sec` seconds, then takes the break.
    let mut round = |engine: &mut TimerEngine, sec: i64| {
        let start_fx = engine
            .start_focus(&db, Some("preset_25_5".into()), None, ms, utc)
            .unwrap();
        assert!(finishes(&start_fx).is_empty());
        // The tick at the planned end is what starts overtime.
        let planned = sec.min(1500);
        engine.tick(&db, ms + planned as u64 * 1000, utc + planned, 0).unwrap();
        ms += sec as u64 * 1000;
        utc += sec;
        let fx = engine.transition_overtime_to_break(&db, ms, utc).unwrap();
        // Long enough for the long break after the last round too.
        ms += 900_000;
        utc += 900;
        let break_fx = engine.tick(&db, ms, utc, 0).unwrap();
        assert_eq!(engine.phase, TimerPhase::Idle);
        assert!(finishes(&break_fx).is_empty(), "a break has no finish");
        finishes(&fx)
    };

    engine.set_rounds(&db, 3, 1_000).unwrap();

    let first = round(&mut engine, 1500).remove(0);
    assert_eq!((first.focus_sec, first.round_index, first.rounds_total), (1500, 1, 3));
    assert!(!first.longest_today, "nothing to compare the first session with");
    assert_eq!(first.cycle_focus_sec, None);

    // A few seconds longer isn't worth pointing out.
    let second = round(&mut engine, 1510).remove(0);
    assert_eq!(second.round_index, 2);
    assert!(!second.longest_today);

    // The third session is clearly the longest and completes the cycle.
    let third = round(&mut engine, 1800).remove(0);
    assert!(third.longest_today);
    assert_eq!(third.round_index, 3);
    assert_eq!(third.cycle_focus_sec, Some(third.focus_sec + first.focus_sec + second.focus_sec));

    // Under five minutes: saved, but no finish.
    assert!(round(&mut engine, 200).is_empty());

    // Starting another session straight from a running one skips it too.
    engine.start_focus(&db, None, None, 100_000_000, utc).unwrap();
    let fx = engine
        .start_focus(&db, None, None, 100_600_000, utc + 600)
        .unwrap();
    assert!(finishes(&fx).is_empty());
}

#[test]
fn migration_v7_adds_pickup_count_to_existing_sessions() {
    use crate::db::migrations::run_migrations;

    // A v6 database with a session in it
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    run_migrations(&conn).unwrap();
    conn.execute_batch(
        "
        ALTER TABLE sessions DROP COLUMN pickup_count;
        INSERT INTO sessions (id, kind, mode, active_sec, outcome, quality_score, deep_sec,
            started_at_utc, ended_at_utc, local_date, local_hour, local_dow, updated_at_utc)
        VALUES ('ses_old', 'focus', 'free', 1500, 'completed', 88.0, 1400, 1000, 2500,
            '2026-12-01', 9, 1, 2500);
        PRAGMA user_version = 6;
        ",
    )
    .unwrap();

    run_migrations(&conn).unwrap();
    // Starting again on the new version changes nothing
    run_migrations(&conn).unwrap();

    let version: i64 = conn
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 7);
    let row: (i64, f64, i64, i64, Option<i64>) = conn
        .query_row(
            "SELECT active_sec, quality_score, deep_sec, updated_at_utc, pickup_count FROM sessions WHERE id = 'ses_old'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap();
    assert_eq!(row, (1500, 88.0, 1400, 2500, None));
}

#[test]
fn phone_pickups_keep_the_highest_report_and_save_with_the_session() {
    use crate::db::queries::{collect_delta_since, local_date_parts};
    use crate::engine::analytics::get_daily_analytics;

    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0 = chrono::Utc::now().timestamp() - 700;
    engine.start_focus(&db, None, None, 1_000, t0).unwrap();
    let sid = engine.session_id.clone().unwrap();

    assert!(engine.ingest_remote_pickups(&db, &sid, 0, 2_000));
    assert!(engine.ingest_remote_pickups(&db, &sid, 3, 3_000));
    // Repeated and late reports don't add up or lower it
    assert!(!engine.ingest_remote_pickups(&db, &sid, 3, 4_000));
    assert!(!engine.ingest_remote_pickups(&db, &sid, 1, 5_000));
    assert!(!engine.ingest_remote_pickups(&db, "ses_other", 9, 5_000));
    assert!(!engine.ingest_remote_pickups(&db, &sid, -2, 5_000));
    assert_eq!(engine.pickup_count, Some(3));

    // Survives a restart, a pause and a discard that's undone
    let mut engine = TimerEngine::new(&db).unwrap();
    assert_eq!(engine.pickup_count, Some(3));
    assert!(engine.ingest_remote_pickups(&db, &sid, 4, 6_000));
    engine.discard_session(&db, 7_000, t0 + 6);
    assert_eq!(engine.pickup_count, None);
    engine.restore_discarded_session(&db, 8_000, t0 + 7);
    assert_eq!(engine.pickup_count, Some(4));

    engine.resume(&db, 9_000, t0 + 8);
    engine.stop_and_commit(&db, 609_000, t0 + 608, false).unwrap();

    let delta = collect_delta_since(&db, 0).unwrap();
    let saved = delta.sessions.iter().find(|b| b.session.id == sid).unwrap();
    assert_eq!(saved.session.pickup_count, Some(4));
    let day = get_daily_analytics(&db, &local_date_parts(t0).0, &[], &|_| None).unwrap();
    assert_eq!(day.ribbon[0].pickup_count, Some(4));

    // The next session starts without a count
    engine.start_focus(&db, None, None, 610_000, t0 + 609).unwrap();
    assert_eq!(engine.pickup_count, None);
}

#[test]
fn synced_session_without_pickups_keeps_the_stored_count() {
    use crate::db::queries::{apply_delta_batch, collect_delta_since};
    use crate::models::SyncDeltaBatch;

    let db = Database::open_in_memory().unwrap();
    let apply = |pickups: Option<i64>, updated_at: i64| {
        let mut session = serde_json::json!({
            "id": "ses_phone", "kind": "focus", "mode": "free", "presetId": null,
            "cycleGroupId": null, "roundIndex": null, "plannedSec": null, "activeSec": 1500,
            "overtimeSec": 0, "pausedSec": 0, "pauseCount": 0, "idleTrimmedSec": 0,
            "outcome": "completed", "subjectiveFeel": null, "qualityScore": 80.0, "deepSec": 0,
            "longestSpanSec": 0, "contextSwitches": 0, "startedAtUtc": 1000, "endedAtUtc": 2500,
            "localDate": "2026-12-01", "localHour": 9, "localDow": 1,
            "sourceDeviceId": "phone", "sourcePlatform": "android",
        });
        // An older phone leaves the field out altogether
        if let Some(n) = pickups {
            session["pickupCount"] = serde_json::json!(n);
        }
        let batch: SyncDeltaBatch = serde_json::from_value(serde_json::json!({
            "serverNowUtc": updated_at, "tasks": [], "presets": [], "sharedSettings": [],
            "tombstones": [],
            "sessions": [{ "session": session, "updatedAtUtc": updated_at, "segments": [], "activities": [] }],
        }))
        .unwrap();
        assert!(apply_delta_batch(&db, &batch, updated_at).unwrap().sessions_changed);
        collect_delta_since(&db, 0).unwrap().sessions[0].session.pickup_count
    };

    assert_eq!(apply(None, 2500), None);
    assert_eq!(apply(Some(4), 2600), Some(4));
    assert_eq!(apply(None, 2700), Some(4));
    assert_eq!(apply(Some(2), 2800), Some(4));
    assert_eq!(apply(Some(5), 2900), Some(5));
}

#[test]
fn sync_ignores_unknown_fields_but_not_unknown_messages() {
    use crate::models::SyncTaskRow;
    use crate::sync::protocol::EncryptedInner;

    // Why pickups travel as a field on phone_foreground: a new message type would make a desktop
    // that doesn't know it drop the connection.
    let known = r#"{"n":1,"msg":{"type":"phone_foreground","sessionId":"s","somethingNew":4}}"#;
    assert!(serde_json::from_str::<EncryptedInner>(known).is_ok());
    let unknown = r#"{"n":2,"msg":{"type":"something_new","sessionId":"s"}}"#;
    assert!(serde_json::from_str::<EncryptedInner>(unknown).is_err());

    // Phones that haven't been updated still send the task estimates that were removed
    let task = r#"{"id":"t","title":"Old phone","notes":null,"tag":null,"estimatedSec":1500,"status":"today","sortOrder":0,"createdAtUtc":1,"completedAtUtc":null,"dueAtUtc":null,"reminderMode":"none","reminderCount":0,"reminderSpacingSec":1800,"remindAtDue":true,"reminderOffsetsSec":[],"updatedAtUtc":1}"#;
    assert!(serde_json::from_str::<SyncTaskRow>(task).is_ok());
}

#[test]
fn sync_carries_edits_and_deletes_made_within_the_same_second() {
    use crate::db::queries::{
        apply_delta_batch, collect_delta_since, delete_task, get_task_by_id, update_task,
    };

    let a = Database::open_in_memory().unwrap();
    let b = Database::open_in_memory().unwrap();
    let now = chrono::Utc::now().timestamp();
    let send = || apply_delta_batch(&b, &collect_delta_since(&a, 0).unwrap(), now).unwrap();
    let task = create_task(&a, "Plan the week", None, None).unwrap();
    send();

    // "+ Today", Undo, "+ Today": each change arrives, however fast they follow each other
    for status in ["today", "backlog", "today"] {
        update_task(&a, &task.id, None, None, None, Some(status.to_string())).unwrap();
        send();
        assert_eq!(get_task_by_id(&b, &task.id).unwrap().unwrap().status, status);
    }

    delete_task(&a, &task.id).unwrap();
    send();
    assert!(get_task_by_id(&b, &task.id).unwrap().is_none());
}

#[test]
fn focus_runs_cover_the_whole_session_after_pauses_and_a_restart() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    assert!(engine.focus_runs().is_empty());
    let task = create_task(&db, "Switched to", None, None).unwrap();
    let t0 = noon_yesterday();

    engine.start_focus(&db, None, None, 0, t0).unwrap();
    // Changing task splits the segment, not the focus
    engine.set_active_task(&db, Some(task.id), t0 + 60).unwrap();
    assert_eq!(engine.focus_runs(), vec![(t0, None)]);

    engine.pause(&db, 100_000, t0 + 100);
    assert_eq!(engine.focus_runs(), vec![(t0, Some(t0 + 100))]);
    engine.resume(&db, 200_000, t0 + 200);
    engine.pause(&db, 300_000, t0 + 300);

    let mut engine = TimerEngine::new(&db).unwrap();
    engine.resume(&db, 400_000, t0 + 400);
    assert_eq!(
        engine.focus_runs(),
        vec![(t0, Some(t0 + 100)), (t0 + 200, Some(t0 + 300)), (t0 + 400, None)]
    );
}

#[test]
fn feel_prompt_lasts_through_the_break() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0 = noon_yesterday();
    let asks = |e: &TimerEngine, ms: u64, utc: i64| e.snapshot(ms, utc).show_feel_prompt;

    // Under 5 minutes it isn't asked
    engine.start_focus(&db, None, None, 1_000, t0).unwrap();
    engine.stop_and_commit(&db, 241_000, t0 + 240, false).unwrap();
    assert!(!asks(&engine, 241_000, t0 + 240));

    // Through a whole 5-minute break, then gone
    let t1 = t0 + 1_000;
    engine.start_focus(&db, None, None, 1_000_000, t1).unwrap();
    engine.start_break(&db, false, 1_400_000, t1 + 400).unwrap();
    assert!(asks(&engine, 1_400_000, t1 + 400));
    let break_sec = engine.planned_sec.unwrap();
    let almost = break_sec - 1;
    engine.tick(&db, 1_400_000 + almost as u64 * 1000, t1 + 400 + almost, 0).unwrap();
    assert!(asks(&engine, 1_400_000 + almost as u64 * 1000, t1 + 400 + almost));
    engine.tick(&db, 1_400_000 + break_sec as u64 * 1000, t1 + 400 + break_sec, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::Idle);
    assert!(!asks(&engine, 1_400_000 + break_sec as u64 * 1000, t1 + 400 + break_sec));

    // With no break it stays 5 minutes
    let t2 = t1 + 5_000;
    engine.start_focus(&db, None, None, 6_000_000, t2).unwrap();
    engine.stop_and_commit(&db, 6_400_000, t2 + 400, false).unwrap();
    engine.tick(&db, 6_700_000, t2 + 700, 0).unwrap();
    assert!(asks(&engine, 6_700_000, t2 + 700));
    engine.tick(&db, 6_701_000, t2 + 701, 0).unwrap();
    assert!(!asks(&engine, 6_701_000, t2 + 701));

    // The next focus session clears it
    engine.start_focus(&db, None, None, 8_000_000, t2 + 2_000).unwrap();
    engine.stop_and_commit(&db, 8_400_000, t2 + 2_400, false).unwrap();
    assert!(asks(&engine, 8_400_000, t2 + 2_400));
    engine.start_focus(&db, None, None, 8_410_000, t2 + 2_410).unwrap();
    assert!(!asks(&engine, 8_410_000, t2 + 2_410));
}

#[test]
fn feel_cards_need_enough_answers_and_a_clear_difference() {
    let db = Database::open_in_memory().unwrap();
    let add = |id: &str, hour: i64, feel: i64, switches: i64| {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO sessions (id, kind, mode, planned_sec, active_sec, outcome, subjective_feel,
                    quality_score, context_switches, started_at_utc, ended_at_utc, local_date, local_hour,
                    local_dow, updated_at_utc)
                 VALUES (?1, 'focus', 'pomodoro', 1800, 1800, 'completed', ?2, 90, ?3, 1000, 2800,
                    '2026-01-05', ?4, 0, 1000)",
                rusqlite::params![id, feel, switches, hour],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT INTO activity_events (session_id, app_exe, app_name, classification, started_at_utc, duration_sec)
                 VALUES (?1, 'code.exe', 'Code', 'focused', 1000, 1800)",
                [id],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
    };
    let feel_cards = || {
        get_pattern_analytics(&db)
            .unwrap()
            .insights
            .into_iter()
            .filter(|c| c.category == "feel")
            .collect::<Vec<_>>()
    };

    for i in 0..5 {
        add(&format!("am{i}"), 9, if i < 4 { 3 } else { 2 }, 4);
    }
    for i in 0..4 {
        add(&format!("pm{i}"), 15, 1, 14);
    }
    assert!(feel_cards().is_empty(), "nine answers are not enough");

    add("pm4", 16, 3, 4);
    let cards = feel_cards();
    assert_eq!(cards.len(), 2);
    assert_eq!(cards[0].title, "Mornings feel better");
    assert_eq!(cards[0].body, "You felt locked in for 80% of sessions before noon, and 20% after.");
    assert_eq!(cards[0].metric_badge, "80%");
    assert_eq!(
        cards[1].body,
        "Sessions that felt scattered had 14 app switches every 30 minutes. Locked in ones had 4."
    );

    // No card without a clear difference
    db.with_conn(|c| c.execute("UPDATE sessions SET subjective_feel = 2", []).map_err(|e| e.to_string()))
        .unwrap();
    assert!(feel_cards().is_empty());
}

/// 15 minutes of focus on a 25-minute round, then the user walks off for `away_min`.
fn walk_off(db: &Database, away_min: i64) -> (TimerEngine, u64, i64) {
    let mut engine = TimerEngine::new(db).unwrap();
    engine.settings.idle_threshold_sec = 300;
    engine.settings.gentle_overtime = true;
    let t0 = noon_yesterday();
    engine.start_focus(db, Some("preset_25_5".into()), None, 0, t0).unwrap();
    engine.tick(db, 1_200_000, t0 + 1_200, 300_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::AwayPrompt);
    let back = 900 + away_min * 60;
    (engine, back as u64 * 1000, t0 + back)
}

#[test]
fn away_time_keeps_growing_until_answered() {
    let db = Database::open_in_memory().unwrap();
    let (mut engine, ms, now) = walk_off(&db, 40);
    assert_eq!(engine.snapshot(ms, now).away_sec, 2_400);

    // Undoing a discard asks again, with the same time
    engine.discard_session(&db, ms, now);
    engine.restore_discarded_session(&db, ms, now + 3);
    assert_eq!(engine.phase, TimerPhase::AwayPrompt);
    assert_eq!(engine.snapshot(ms, now + 3).away_sec, 2_400);

    engine.resolve_away(&db, "resume", ms, now + 3).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    let snap = engine.snapshot(ms, now + 3);
    assert_eq!((snap.elapsed_sec, snap.away_sec), (900, 0), "only the time before leaving");
}

#[test]
fn counted_away_time_past_the_round_becomes_overtime() {
    // 10 minutes were left and 40 passed: the round is done, with 30 minutes of overtime
    let db = Database::open_in_memory().unwrap();
    let (mut engine, ms, now) = walk_off(&db, 40);
    engine.resolve_away(&db, "count_offline", ms, now).unwrap();
    let fx = engine.tick(&db, ms, now, 0).unwrap();
    assert!(fx.contains(&TimerSideEffect::Chime("focus_done".to_string())));
    assert_eq!(engine.phase, TimerPhase::OvertimeFocus);
    assert_eq!(engine.accumulated_active_sec, 1_500);
    assert_eq!(engine.snapshot(ms, now).overtime_sec, 1_800);
    engine.stop_and_commit(&db, ms, now, false).unwrap();
    let today = crate::db::queries::local_date_parts(now).0;
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.total_focus_sec, 3_300);

    // Without overtime the break starts, and nothing is lost
    let db = Database::open_in_memory().unwrap();
    let (mut engine, ms, now) = walk_off(&db, 40);
    engine.settings.gentle_overtime = false;
    engine.resolve_away(&db, "count_offline", ms, now).unwrap();
    engine.tick(&db, ms, now, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningBreak);
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.total_focus_sec, 3_300);

    // Time that fits just carries on
    let db = Database::open_in_memory().unwrap();
    let (mut engine, ms, now) = walk_off(&db, 6);
    engine.resolve_away(&db, "count_offline", ms, now).unwrap();
    engine.tick(&db, ms, now, 0).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    assert_eq!(engine.snapshot(ms, now).elapsed_sec, 1_260);
}

#[test]
fn leaving_out_away_time_reaches_back_into_the_round() {
    // Left at 22 minutes; the round ended at 25 and the prompt came at 27
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.idle_threshold_sec = 300;
    engine.settings.gentle_overtime = true;
    let t0 = noon_yesterday();
    engine.start_focus(&db, Some("preset_25_5".into()), None, 0, t0).unwrap();
    engine.tick(&db, 1_500_000, t0 + 1_500, 180_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::OvertimeFocus);
    engine.tick(&db, 1_620_000, t0 + 1_620, 300_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::AwayPrompt);
    engine.resolve_away(&db, "resume", 2_000_000, t0 + 2_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    let snap = engine.snapshot(2_000_000, t0 + 2_000);
    assert_eq!((snap.elapsed_sec, snap.remaining_sec, snap.overtime_sec), (1_320, Some(180), 0));
}

#[test]
fn idle_time_from_before_the_session_is_not_away_time() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.idle_threshold_sec = 300;
    let t0 = noon_yesterday();
    engine.start_focus(&db, None, None, 0, t0).unwrap();
    // Already idle for 20 minutes when it started
    engine.tick(&db, 60_000, t0 + 60, 1_260_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::RunningFocus);
    engine.tick(&db, 300_000, t0 + 300, 1_500_000).unwrap();
    assert_eq!(engine.phase, TimerPhase::AwayPrompt);
    assert_eq!(engine.snapshot(300_000, t0 + 300).away_sec, 300);
}

#[test]
fn week_picture_is_checked_and_never_overwrites() {
    use crate::commands::settings::write_week_picture;
    use base64::{engine::general_purpose::STANDARD, Engine};

    let dir = std::env::temp_dir().join(format!("locus-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let first = b"\x89PNG\r\n\x1a\nfirst".to_vec();
    let second = b"\x89PNG\r\n\x1a\nsecond".to_vec();

    let a = write_week_picture(&dir, "2026-12-21", &STANDARD.encode(&first)).unwrap();
    let b = write_week_picture(&dir, "2026-12-21", &STANDARD.encode(&second)).unwrap();
    assert_eq!(a, dir.join("Locus week 2026-12-21.png"));
    assert_eq!(b, dir.join("Locus week 2026-12-21 (2).png"));
    assert_eq!(std::fs::read(&a).unwrap(), first);
    assert_eq!(std::fs::read(&b).unwrap(), second);

    assert!(write_week_picture(&dir, "2026-12-21", &STANDARD.encode(b"GIF89a")).is_err());
    assert!(write_week_picture(&dir, "2026-12-21", "not base64!").is_err());
    assert!(write_week_picture(&dir, "..\\2026-12-21", &STANDARD.encode(&first)).is_err());
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);

    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_task_renamed_on_the_phone_is_renamed_on_the_running_timer() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let task = create_task(&db, "Write", None, None).unwrap();
    let t0 = noon_yesterday();
    engine
        .start_focus(&db, None, Some(task.id.clone()), 0, t0)
        .unwrap();
    assert_eq!(engine.active_task_title.as_deref(), Some("Write"));

    crate::db::queries::update_task(&db, &task.id, Some("Rewrite".to_string()), None, None, None)
        .unwrap();
    engine.refresh_active_task_title(&db);
    assert_eq!(engine.active_task_title.as_deref(), Some("Rewrite"));
    assert_eq!(engine.active_task_id.as_deref(), Some(task.id.as_str()));
    assert_eq!(engine.focus_runs(), vec![(t0, None)]);
}
