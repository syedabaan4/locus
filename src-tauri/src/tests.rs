use crate::db::queries::{
    classify_window, classify_window_with_url, create_task, delete_session, get_presets,
    list_app_rules, load_checkpoint, set_session_subjective_feel, upsert_app_rule,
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
fn timer_gentle_overtime_and_task_switching_commits_segments_and_rollups() {
    let db = Database::open_in_memory().unwrap();
    let t1 = create_task(&db, "Build backend", Some("core".into()), None, None).unwrap();
    let t2 = create_task(&db, "Write tests", Some("qa".into()), None, None).unwrap();

    let mut engine = TimerEngine::new(&db).unwrap();
    let presets = get_presets(&db).unwrap();
    let pomo = presets.iter().find(|p| p.id == "preset_25_5").unwrap().clone();
    engine.preset = pomo;

    let t0_utc = chrono::Utc::now().timestamp() - 2000;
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

    let today = Local::now().format("%Y-%m-%d").to_string();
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
    let t0_utc = chrono::Utc::now().timestamp() - 1000;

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

    let today = Local::now().format("%Y-%m-%d").to_string();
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
        },
    ];

    let tracked = compute_session_stats(Some(1500), 1500, 0, 0, "completed", None, &segs, &acts);
    assert!(tracked.breakdown.used_app_tracking);
    assert_eq!(tracked.longest_span_sec, 1300);
    assert_eq!(tracked.deep_sec, 1300);
    assert_eq!(tracked.context_switches, 1);
    assert!(tracked.breakdown.score > 80.0 && tracked.breakdown.score < 98.0);

    // Without app tracking (tracking disabled)
    let untracked =
        compute_session_stats(Some(1500), 1500, 0, 0, "completed", Some(3), &segs, &[]);
    assert!(!untracked.breakdown.used_app_tracking);
    assert_eq!(untracked.deep_sec, 1500);
    assert_eq!(untracked.breakdown.score, 100.0);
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
    let _ = set_session_subjective_feel;
}

#[test]
fn idle_guard_prompts_and_trims_idle_time_without_losing_prior_focus() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    engine.settings.idle_threshold_sec = 300;
    let t0_utc = chrono::Utc::now().timestamp() - 1200;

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

    let today = Local::now().format("%Y-%m-%d").to_string();
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.total_focus_sec, 600);
}

#[test]
fn discard_and_restore_active_session_does_not_persist_or_pollute_rollups() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0_utc = chrono::Utc::now().timestamp() - 900;

    engine.start_focus(&db, None, None, 1_000, t0_utc).unwrap();
    engine.on_foreground_change("code.exe", "main.rs - VS Code", 1_000, t0_utc);
    assert!(load_checkpoint(&db).unwrap().is_some());

    // Discard after 5 minutes of focus -> idle, no checkpoint, nothing committed
    let fx = engine.discard_session(&db, 301_000, t0_utc + 300);
    assert_eq!(engine.phase, TimerPhase::Idle);
    assert!(fx.contains(&TimerSideEffect::PhaseChanged(TimerPhase::Idle)));
    assert!(load_checkpoint(&db).unwrap().is_none());

    let today = Local::now().format("%Y-%m-%d").to_string();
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
    let t1 = create_task(&db, "Write docs", None, None, None).unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0_utc = chrono::Utc::now().timestamp() - 1200;

    engine
        .start_focus(&db, None, Some(t1.id.clone()), 1_000, t0_utc)
        .unwrap();
    engine.on_foreground_change("code.exe", "docs.md - VS Code", 1_000, t0_utc);
    engine
        .stop_and_commit(&db, 601_000, t0_utc + 600, false)
        .unwrap();

    let today = Local::now().format("%Y-%m-%d").to_string();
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
    let task = create_task(&db, "Ship release notes", None, None, None).unwrap();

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
    update_task(&db, &task.id, None, None, None, None, Some("done".to_string())).unwrap();
    assert!(poll_due_reminders(&db, future_due, false, false)
        .unwrap()
        .is_empty());

    // Restore from done before due time -> future reminders fire again
    let now_real = chrono::Utc::now().timestamp();
    let real_due = now_real + 7200;
    update_task(&db, &task.id, None, None, None, None, Some("today".to_string())).unwrap();
    set_task_deadline(&db, &task.id, Some(real_due), "spaced", 1, 1800, true, &[], now_real)
        .unwrap();
    update_task(&db, &task.id, None, None, None, None, Some("done".to_string())).unwrap();
    update_task(&db, &task.id, None, None, None, None, Some("today".to_string())).unwrap();
    let restored = poll_due_reminders(&db, real_due - 1800, false, false).unwrap();
    assert_eq!(restored.len(), 1);
}

#[test]
fn session_app_override_isolates_from_previous_and_future_sessions() {
    let db = Database::open_in_memory().unwrap();
    let mut engine = TimerEngine::new(&db).unwrap();
    let t0_utc = chrono::Utc::now().timestamp() - 3600;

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
    let today = Local::now().format("%Y-%m-%d").to_string();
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
    let t0_utc = chrono::Utc::now().timestamp() - 600;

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
    let today = Local::now().format("%Y-%m-%d").to_string();
    let daily = get_daily_analytics(&db, &today, &[], &|_| None).unwrap();
    assert_eq!(daily.app_breakdown.focused_sec, 120);
    assert_eq!(daily.app_breakdown.distracting_sec, 120);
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
    assert_eq!(version, 5);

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
