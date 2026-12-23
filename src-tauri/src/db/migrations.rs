use rusqlite::{params, Connection};

const LATEST_VERSION: i64 = 7;

const OLD_AI_WORKSPACE_PATTERN_V1: &str = r"(?i)\b(claude|chatgpt|anthropic|openai)\b";
const OLD_SOCIAL_FEED_PATTERN_V1: &str = r"(?i)(twitter|x\.com|reddit|instagram|facebook|threads)";
const OLD_VIDEO_STREAM_PATTERN_V1: &str = r"(?i)\b(youtube|netflix|twitch|tiktok)\b";

pub const AI_WORKSPACE_PATTERN_V5: &str = r"(?i)\b(claude|chatgpt|anthropic|openai|gemini|aistudio\.google|google ai studio|notebooklm|perplexity|deepseek|grok\.com|copilot|mistral|poe\.com|t3\.chat|t3 chat|qwen|kimi\.(?:com|ai)|openrouter|huggingface|hugging face|v0\.(?:dev|app)|lovable\.dev|bolt\.new)\b|(?-i:(?:^|\s)Grok(?:\s*[-—–|]|$)|(?:^|\s)Poe(?:\s*[-—–|]|$)|(?:^|\s)Kimi(?:\s*[-—–|]|$))";
pub const SOCIAL_FEED_PATTERN_V4: &str = r"(?i)\b(twitter|x\.com|reddit|redd\.it|instagram|facebook|fb\.com|messenger\.com|threads\.(?:net|com)|bluesky|bsky\.app|linkedin|snapchat|pinterest|tumblr|mastodon|9gag|4chan|imgur|quora|weibo|vk\.com)\b|(?-i:\s/\sX(?:\s*[-—–|]|$)|\bon\s+X:|\bX Pro(?:\s*[-—–|]|$)|^X\.\s+It['’]s what['’]s happening|(?:^|[•|—–-]\s*|\(\d+\)\s*)Threads(?:\s*[-—–|•]|$)|(?:^|\(\d+\)\s*)Messenger(?:\s*[-—–|]|$))|(?:^|[\s:•|—–])r/[A-Za-z0-9_]{2,}\b";
pub const VIDEO_STREAM_PATTERN_V4: &str = r"(?i)\b(youtube|youtu\.be|netflix|twitch|tiktok|kick\.com|disneyplus|hulu|primevideo|prime video|crunchyroll|hbomax|rumble\.com|bilibili|dailymotion)\b|\bdisney\+|(?-i:\|\s*Kick(?:\s*[-—–|]|$))";
pub const DISCORD_WEB_PATTERN_V4: &str = r"(?i)\bdiscord\.com\b|\bdiscord\s*\|";

pub fn run_migrations(conn: &Connection) -> Result<(), String> {
    let current_version: i64 = conn
        .query_row("PRAGMA user_version;", [], |row| row.get(0))
        .map_err(|e| format!("Failed reading schema version: {e}"))?;

    if current_version < 1 {
        migrate_v1(conn)?;
        seed_defaults(conn)?;
        conn.execute("PRAGMA user_version = 1;", [])
            .map_err(|e| format!("Failed updating user_version: {e}"))?;
    }

    if current_version < 2 {
        migrate_v2(conn)?;
        conn.execute("PRAGMA user_version = 2;", [])
            .map_err(|e| format!("Failed updating user_version: {e}"))?;
    }

    if current_version < 3 {
        migrate_v3(conn)?;
        conn.execute("PRAGMA user_version = 3;", [])
            .map_err(|e| format!("Failed updating user_version: {e}"))?;
    }

    if current_version < 4 {
        migrate_v4(conn)?;
        conn.execute("PRAGMA user_version = 4;", [])
            .map_err(|e| format!("Failed updating user_version: {e}"))?;
    }

    if current_version < 5 {
        migrate_v5(conn)?;
        conn.execute("PRAGMA user_version = 5;", [])
            .map_err(|e| format!("Failed updating user_version: {e}"))?;
    }

    if current_version < 6 {
        migrate_v6(conn)?;
        conn.execute("PRAGMA user_version = 6;", [])
            .map_err(|e| format!("Failed updating user_version: {e}"))?;
    }

    if current_version < 7 {
        migrate_v7(conn)?;
    }

    Ok(())
}

/// The column and the version change together, so an interrupted upgrade can't leave a column that
/// makes the next start fail.
fn migrate_v7(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(&format!(
        "
        BEGIN IMMEDIATE;
        ALTER TABLE sessions ADD COLUMN pickup_count INTEGER;
        PRAGMA user_version = {LATEST_VERSION};
        COMMIT;
        "
    ))
    .map_err(|e| {
        let _ = conn.execute_batch("ROLLBACK;");
        format!("Failed running v7 migration: {e}")
    })
}

fn migrate_v6(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        ALTER TABLE presets ADD COLUMN updated_at_utc INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE tasks ADD COLUMN updated_at_utc INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE sessions ADD COLUMN updated_at_utc INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE sessions ADD COLUMN source_device_id TEXT;
        ALTER TABLE sessions ADD COLUMN source_platform TEXT;
        ALTER TABLE activity_events ADD COLUMN source_platform TEXT;

        UPDATE presets SET updated_at_utc = strftime('%s', 'now') WHERE updated_at_utc = 0;
        UPDATE tasks SET updated_at_utc = CASE WHEN created_at_utc > 0 THEN created_at_utc ELSE strftime('%s', 'now') END WHERE updated_at_utc = 0;
        UPDATE sessions SET updated_at_utc = CASE WHEN ended_at_utc > 0 THEN ended_at_utc ELSE strftime('%s', 'now') END WHERE updated_at_utc = 0;

        CREATE TABLE IF NOT EXISTS sync_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS paired_devices (
            device_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            platform TEXT NOT NULL CHECK (platform IN ('windows', 'android')),
            shared_key_b64 TEXT NOT NULL,
            last_host TEXT,
            last_port INTEGER,
            last_synced_at_utc INTEGER NOT NULL DEFAULT 0,
            created_at_utc INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sync_tombstones (
            entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'preset', 'session')),
            entity_id TEXT NOT NULL,
            deleted_at_utc INTEGER NOT NULL,
            device_id TEXT NOT NULL,
            PRIMARY KEY (entity_type, entity_id)
        );

        CREATE TABLE IF NOT EXISTS sync_setting_timestamps (
            key TEXT PRIMARY KEY,
            updated_at_utc INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks(updated_at_utc);
        CREATE INDEX IF NOT EXISTS idx_presets_updated ON presets(updated_at_utc);
        CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at_utc);
        CREATE INDEX IF NOT EXISTS idx_tombstones_deleted ON sync_tombstones(deleted_at_utc);
        ",
    )
    .map_err(|e| format!("Failed running v6 migration: {e}"))?;
    Ok(())
}

fn migrate_v5(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "
        UPDATE app_rules
        SET title_pattern = ?1
        WHERE app_exe = '*'
          AND display_label = 'AI Workspace'
          AND title_pattern = ?2
        ",
        params![AI_WORKSPACE_PATTERN_V5, OLD_AI_WORKSPACE_PATTERN_V1],
    )
    .map_err(|e| format!("Failed updating AI Workspace rule in v5 migration: {e}"))?;

    for (exe, label) in [
        ("chatgpt.exe", "ChatGPT"),
        ("windsurf.exe", "Windsurf"),
        ("lm studio.exe", "LM Studio"),
        ("lmstudio.exe", "LM Studio"),
        ("t3code.exe", "T3 Code"),
        ("t3 code.exe", "T3 Code"),
        ("antigravity.exe", "Antigravity"),
        ("codex.exe", "Codex"),
    ] {
        conn.execute(
            "
            INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority)
            SELECT ?1, NULL, ?2, 'focused', 50
            WHERE NOT EXISTS (
                SELECT 1 FROM app_rules WHERE app_exe = ?1 AND title_pattern IS NULL
            )
            ",
            params![exe, label],
        )
        .map_err(|e| format!("Failed adding AI app rule {exe} in v5 migration: {e}"))?;
    }

    Ok(())
}

fn migrate_v4(conn: &Connection) -> Result<(), String> {
    // Upgrade unmodified v1 default Social Feed & Video / Stream regexes to cover X.com titles
    // ("Home / X - Brave"), subreddit titles ("r/rust"), and broader social / streaming sites.
    conn.execute(
        "
        UPDATE app_rules
        SET title_pattern = ?1
        WHERE app_exe = '*'
          AND display_label = 'Social Feed'
          AND title_pattern = ?2
        ",
        params![SOCIAL_FEED_PATTERN_V4, OLD_SOCIAL_FEED_PATTERN_V1],
    )
    .map_err(|e| format!("Failed updating Social Feed rule in v4 migration: {e}"))?;

    conn.execute(
        "
        UPDATE app_rules
        SET title_pattern = ?1
        WHERE app_exe = '*'
          AND display_label = 'Video / Stream'
          AND title_pattern = ?2
        ",
        params![VIDEO_STREAM_PATTERN_V4, OLD_VIDEO_STREAM_PATTERN_V1],
    )
    .map_err(|e| format!("Failed updating Video / Stream rule in v4 migration: {e}"))?;

    conn.execute(
        "
        INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority)
        SELECT '*', ?1, 'Discord', 'distracting', 95
        WHERE NOT EXISTS (
            SELECT 1 FROM app_rules WHERE app_exe = '*' AND display_label = 'Discord'
        )
        ",
        params![DISCORD_WEB_PATTERN_V4],
    )
    .map_err(|e| format!("Failed adding Discord web rule in v4 migration: {e}"))?;

    for (exe, label) in [
        ("helium.exe", "Helium"),
        ("opera.exe", "Opera"),
        ("vivaldi.exe", "Vivaldi"),
        ("zen.exe", "Zen"),
    ] {
        conn.execute(
            "
            INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority)
            SELECT ?1, NULL, ?2, 'neutral', 10
            WHERE NOT EXISTS (
                SELECT 1 FROM app_rules WHERE app_exe = ?1 AND title_pattern IS NULL
            )
            ",
            params![exe, label],
        )
        .map_err(|e| format!("Failed adding browser fallback rule {exe} in v4 migration: {e}"))?;
    }

    Ok(())
}

fn migrate_v3(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        ALTER TABLE tasks ADD COLUMN due_at_utc INTEGER;
        ALTER TABLE tasks ADD COLUMN reminder_mode TEXT NOT NULL DEFAULT 'none';
        ALTER TABLE tasks ADD COLUMN reminder_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE tasks ADD COLUMN reminder_spacing_sec INTEGER NOT NULL DEFAULT 1800;
        ALTER TABLE tasks ADD COLUMN remind_at_due INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE tasks ADD COLUMN reminder_offsets_json TEXT NOT NULL DEFAULT '[]';

        CREATE TABLE IF NOT EXISTS task_reminders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            fire_at_utc INTEGER NOT NULL,
            offset_sec INTEGER NOT NULL DEFAULT 0,
            fired_at_utc INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_task_reminders_pending
            ON task_reminders(fire_at_utc)
            WHERE fired_at_utc IS NULL;
        ",
    )
    .map_err(|e| format!("Failed running v3 migration: {e}"))?;
    Ok(())
}

fn migrate_v2(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "UPDATE presets SET name = 'Flow' WHERE id = 'preset_free' AND name = 'Free Focus'",
        [],
    )
    .map_err(|e| format!("Failed running v2 migration: {e}"))?;
    Ok(())
}

fn migrate_v1(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS presets (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            mode TEXT NOT NULL CHECK (mode IN ('pomodoro', 'free')),
            focus_sec INTEGER NOT NULL,
            short_break_sec INTEGER NOT NULL,
            long_break_sec INTEGER NOT NULL,
            rounds_before_long INTEGER NOT NULL DEFAULT 4,
            allow_overtime INTEGER NOT NULL DEFAULT 1,
            is_default INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            notes TEXT,
            tag TEXT,
            estimated_sec INTEGER,
            status TEXT NOT NULL CHECK (status IN ('today', 'backlog', 'done', 'archived')),
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at_utc INTEGER NOT NULL,
            completed_at_utc INTEGER
        );

        CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL CHECK (kind IN ('focus', 'short_break', 'long_break')),
            mode TEXT NOT NULL CHECK (mode IN ('pomodoro', 'free')),
            preset_id TEXT REFERENCES presets(id) ON DELETE SET NULL,
            cycle_group_id TEXT,
            round_index INTEGER,
            planned_sec INTEGER,
            active_sec INTEGER NOT NULL,
            overtime_sec INTEGER NOT NULL DEFAULT 0,
            paused_sec INTEGER NOT NULL DEFAULT 0,
            pause_count INTEGER NOT NULL DEFAULT 0,
            idle_trimmed_sec INTEGER NOT NULL DEFAULT 0,
            outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'extended', 'abandoned', 'skipped')),
            subjective_feel INTEGER CHECK (subjective_feel IN (1, 2, 3)),
            quality_score REAL,
            deep_sec INTEGER NOT NULL DEFAULT 0,
            longest_span_sec INTEGER NOT NULL DEFAULT 0,
            context_switches INTEGER NOT NULL DEFAULT 0,
            started_at_utc INTEGER NOT NULL,
            ended_at_utc INTEGER NOT NULL,
            local_date TEXT NOT NULL,
            local_hour INTEGER NOT NULL,
            local_dow INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS session_segments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
            segment_type TEXT NOT NULL CHECK (segment_type IN ('active', 'paused', 'idle', 'overtime')),
            started_at_utc INTEGER NOT NULL,
            ended_at_utc INTEGER NOT NULL,
            duration_sec INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS activity_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            app_exe TEXT NOT NULL,
            app_name TEXT NOT NULL,
            title_hint TEXT,
            classification TEXT NOT NULL CHECK (classification IN ('focused', 'neutral', 'distracting')),
            started_at_utc INTEGER NOT NULL,
            duration_sec INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            app_exe TEXT NOT NULL,
            title_pattern TEXT,
            display_label TEXT,
            classification TEXT NOT NULL CHECK (classification IN ('focused', 'neutral', 'distracting')),
            priority INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS active_checkpoint (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            state_json TEXT NOT NULL,
            updated_at_utc INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS daily_rollups (
            local_date TEXT PRIMARY KEY,
            focus_sec INTEGER NOT NULL DEFAULT 0,
            deep_sec INTEGER NOT NULL DEFAULT 0,
            break_sec INTEGER NOT NULL DEFAULT 0,
            sessions_completed INTEGER NOT NULL DEFAULT 0,
            sessions_abandoned INTEGER NOT NULL DEFAULT 0,
            avg_quality REAL,
            first_session_minute_of_day INTEGER,
            distracted_sec INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(local_date, kind);
        CREATE INDEX IF NOT EXISTS idx_sessions_dow_hour ON sessions(local_dow, local_hour) WHERE kind = 'focus';
        CREATE INDEX IF NOT EXISTS idx_segments_task ON session_segments(task_id);
        CREATE INDEX IF NOT EXISTS idx_segments_session ON session_segments(session_id);
        CREATE INDEX IF NOT EXISTS idx_activity_session ON activity_events(session_id);
        ",
    )
    .map_err(|e| format!("Failed running v1 migration: {e}"))?;
    Ok(())
}

fn seed_defaults(conn: &Connection) -> Result<(), String> {
    let presets = [
        ("preset_free", "Free Focus", "free", 0, 300, 900, 4, 0, 0, 0),
        (
            "preset_25_5",
            "25 min focus, 5 break",
            "pomodoro",
            1500,
            300,
            900,
            4,
            1,
            1,
            1,
        ),
        (
            "preset_50_10",
            "50 min focus, 10 break",
            "pomodoro",
            3000,
            600,
            1200,
            4,
            1,
            0,
            2,
        ),
        (
            "preset_90_20",
            "90 min focus, 20 break",
            "pomodoro",
            5400,
            1200,
            1800,
            2,
            1,
            0,
            3,
        ),
    ];

    for (id, name, mode, focus_sec, short_break, long_break, rounds, overtime, is_def, sort_order) in
        presets
    {
        conn.execute(
            "
            INSERT OR IGNORE INTO presets (
                id, name, mode, focus_sec, short_break_sec, long_break_sec,
                rounds_before_long, allow_overtime, is_default, sort_order
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ",
            params![
                id,
                name,
                mode,
                focus_sec,
                short_break,
                long_break,
                rounds,
                overtime,
                is_def,
                sort_order
            ],
        )
        .map_err(|e| format!("Failed seeding preset {id}: {e}"))?;
    }

    let settings = [
        ("app_tracking_enabled", "true"),
        ("privacy_mode", "false"),
        ("gentle_overtime", "true"),
        ("idle_threshold_sec", "300"),
        ("fullscreen_behavior", "\"hide\""),
        ("sound_enabled", "true"),
        ("sound_volume", "0.65"),
        ("pill_offset_x", "0"),
        ("global_hotkey_start_pause", "\"Ctrl+Alt+S\""),
        ("global_hotkey_toggle_popover", "\"Ctrl+Alt+L\""),
        ("autostart_enabled", "false"),
    ];

    for (k, v) in settings {
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES (?1, ?2)",
            params![k, v],
        )
        .map_err(|e| format!("Failed seeding setting {k}: {e}"))?;
    }

    let rule_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM app_rules", [], |row| row.get(0))
        .unwrap_or(0);

    if rule_count == 0 {
        let default_rules: &[(&str, Option<&str>, Option<&str>, &str, i64)] = &[
            // Browsers: title-level classification rules (higher priority than fallback)
            ("*", Some(r"(?i)\b(claude|chatgpt|anthropic|openai)\b"), Some("AI Workspace"), "focused", 90),
            ("*", Some(r"(?i)\b(github|gitlab|vercel|linear|jira|localhost|127\.0\.0\.1)\b"), Some("Dev Tools"), "focused", 85),
            ("*", Some(r"(?i)\b(figma|notion|obsidian|google docs|docs\.google|sheets\.google)\b"), Some("Docs & Design"), "focused", 80),
            ("*", Some(r"(?i)\b(youtube|netflix|twitch|tiktok)\b"), Some("Video / Stream"), "distracting", 95),
            ("*", Some(r"(?i)(twitter|x\.com|reddit|instagram|facebook|threads)"), Some("Social Feed"), "distracting", 95),
            // Focused native apps
            ("code.exe", None, Some("VS Code"), "focused", 50),
            ("cursor.exe", None, Some("Cursor"), "focused", 50),
            ("zed.exe", None, Some("Zed"), "focused", 50),
            ("idea64.exe", None, Some("IntelliJ IDEA"), "focused", 50),
            ("rustrover64.exe", None, Some("RustRover"), "focused", 50),
            ("pycharm64.exe", None, Some("PyCharm"), "focused", 50),
            ("webstorm64.exe", None, Some("WebStorm"), "focused", 50),
            ("devenv.exe", None, Some("Visual Studio"), "focused", 50),
            ("windowsterminal.exe", None, Some("Windows Terminal"), "focused", 50),
            ("powershell.exe", None, Some("PowerShell"), "focused", 50),
            ("pwsh.exe", None, Some("PowerShell"), "focused", 50),
            ("obsidian.exe", None, Some("Obsidian"), "focused", 50),
            ("figma.exe", None, Some("Figma"), "focused", 50),
            ("notion.exe", None, Some("Notion"), "focused", 50),
            ("excel.exe", None, Some("Excel"), "focused", 50),
            ("winword.exe", None, Some("Word"), "focused", 50),
            ("claude.exe", None, Some("Claude"), "focused", 50),
            // Neutral communication / OS utilities
            ("slack.exe", None, Some("Slack"), "neutral", 40),
            ("ms-teams.exe", None, Some("Teams"), "neutral", 40),
            ("teams.exe", None, Some("Teams"), "neutral", 40),
            ("olk.exe", None, Some("Outlook"), "neutral", 40),
            ("outlook.exe", None, Some("Outlook"), "neutral", 40),
            ("explorer.exe", None, Some("File Explorer"), "neutral", 40),
            ("chrome.exe", None, Some("Chrome"), "neutral", 10),
            ("msedge.exe", None, Some("Edge"), "neutral", 10),
            ("firefox.exe", None, Some("Firefox"), "neutral", 10),
            ("brave.exe", None, Some("Brave"), "neutral", 10),
            ("arc.exe", None, Some("Arc"), "neutral", 10),
            // Distracting apps
            ("discord.exe", None, Some("Discord"), "distracting", 45),
            ("steam.exe", None, Some("Steam"), "distracting", 55),
            ("spotify.exe", None, Some("Spotify"), "neutral", 35),
        ];

        for (exe, pat, label, class, prio) in default_rules {
            conn.execute(
                "
                INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority)
                VALUES (?1, ?2, ?3, ?4, ?5)
                ",
                params![exe, pat, label, class, prio],
            )
            .map_err(|e| format!("Failed seeding app rule {exe}: {e}"))?;
        }
    }

    Ok(())
}
