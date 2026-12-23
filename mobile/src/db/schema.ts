import * as SQLite from "expo-sqlite";

let dbInstance: SQLite.SQLiteDatabase | null = null;

export function getDb(): SQLite.SQLiteDatabase {
  if (!dbInstance) {
    dbInstance = SQLite.openDatabaseSync("locus.db");
    initializeSchema(dbInstance);
  }
  return dbInstance;
}

const BUILTIN_PRESETS = [
  ["preset_free", "Flow", "free", 0, 0, 0, 4, 0, 0, 0],
  ["preset_25_5", "Classic 25 / 5", "pomodoro", 1500, 300, 900, 4, 1, 1, 1],
  ["preset_50_10", "Deep 50 / 10", "pomodoro", 3000, 600, 1200, 3, 1, 0, 2],
  ["preset_90_20", "Ultradian 90 / 20", "pomodoro", 5400, 1200, 1800, 2, 1, 0, 3],
] as const;

const ANDROID_DEFAULT_RULES: [string, string, string, number][] = [
  // Distracting
  ["com.instagram.android", "Instagram", "distracting", 55],
  ["com.zhiliaoapp.musically", "TikTok", "distracting", 55],
  ["com.ss.android.ugc.trill", "TikTok", "distracting", 55],
  ["com.google.android.youtube", "YouTube", "distracting", 55],
  ["com.twitter.android", "X", "distracting", 55],
  ["com.reddit.frontpage", "Reddit", "distracting", 55],
  ["com.snapchat.android", "Snapchat", "distracting", 55],
  ["com.facebook.katana", "Facebook", "distracting", 55],
  ["com.netflix.mediaclient", "Netflix", "distracting", 55],
  ["tv.twitch.android.app", "Twitch", "distracting", 55],
  ["com.pinterest", "Pinterest", "distracting", 55],
  ["com.discord", "Discord", "distracting", 50],
  ["com.whatsapp", "WhatsApp", "distracting", 50],
  ["org.telegram.messenger", "Telegram", "distracting", 50],
  // Focused
  ["md.obsidian", "Obsidian", "focused", 55],
  ["notion.id", "Notion", "focused", 55],
  ["com.google.android.apps.docs", "Google Drive", "focused", 55],
  ["com.google.android.apps.docs.editors.docs", "Google Docs", "focused", 55],
  ["com.google.android.apps.docs.editors.sheets", "Google Sheets", "focused", 55],
  ["com.microsoft.office.onenote", "OneNote", "focused", 55],
  ["com.amazon.kindle", "Kindle", "focused", 55],
  ["com.ichi2.anki", "Anki", "focused", 55],
  ["com.termux", "Termux", "focused", 55],
  ["com.github.android", "GitHub", "focused", 55],
  ["com.slack", "Slack", "focused", 50],
  // Neutral
  ["com.android.chrome", "Chrome", "neutral", 45],
  ["org.mozilla.firefox", "Firefox", "neutral", 45],
  ["com.brave.browser", "Brave", "neutral", 45],
  ["com.google.android.gm", "Gmail", "neutral", 45],
  ["com.google.android.calendar", "Calendar", "neutral", 45],
  ["com.spotify.music", "Spotify", "neutral", 45],
  ["com.google.android.apps.youtube.music", "YouTube Music", "neutral", 45],
  ["com.android.settings", "Settings", "neutral", 45],
];

const ANDROID_V4_RULES: [string, string, string, number][] = [
  // Distracting social & streaming
  ["com.instagram.barcelona", "Threads", "distracting", 55],
  ["xyz.blueskyweb.app", "Bluesky", "distracting", 55],
  ["com.linkedin.android", "LinkedIn", "distracting", 55],
  ["com.disney.disneyplus", "Disney+", "distracting", 55],
  ["com.hulu.plus", "Hulu", "distracting", 55],
  ["com.amazon.avod.thirdpartyclient", "Prime Video", "distracting", 55],
  ["com.crunchyroll.crunchyroid", "Crunchyroll", "distracting", 55],
  ["com.facebook.orca", "Messenger", "distracting", 55],
  ["com.kick.mobile", "Kick", "distracting", 55],
  ["com.tumblr", "Tumblr", "distracting", 55],
  ["com.quora.android", "Quora", "distracting", 55],
  ["com.hbo.hbonow", "Max", "distracting", 55],
  // Neutral browser fallbacks
  ["com.microsoft.emmx", "Edge", "neutral", 10],
  ["com.opera.browser", "Opera", "neutral", 10],
  ["com.vivaldi.browser", "Vivaldi", "neutral", 10],
  ["com.duckduckgo.mobile.android", "DuckDuckGo", "neutral", 10],
  ["com.sec.android.app.sbrowser", "Samsung Internet", "neutral", 10],
  ["com.kiwibrowser.browser", "Kiwi Browser", "neutral", 10],
];

const ANDROID_V5_AI_RULES: [string, string, string, number][] = [
  ["com.openai.chatgpt", "ChatGPT", "focused", 55],
  ["com.anthropic.claude", "Claude", "focused", 55],
  ["com.google.android.apps.bard", "Gemini", "focused", 55],
  ["ai.perplexity.app.android", "Perplexity", "focused", 55],
  ["com.deepseek.chat", "DeepSeek", "focused", 55],
  ["ai.x.grok", "Grok", "focused", 55],
  ["com.microsoft.copilot", "Copilot", "focused", 55],
  ["ai.mistral.chat", "Le Chat", "focused", 55],
  ["com.poe.android", "Poe", "focused", 55],
  ["com.google.android.apps.labs.language.tailwind", "NotebookLM", "focused", 55],
  ["com.moonshot.kimichat", "Kimi", "focused", 55],
];

const ANDROID_V7_YOUTUBE_RULES: [string, string, string, number][] = [
  ["app.revanced.android.youtube", "YouTube", "distracting", 55],
  ["app.rvx.android.youtube", "YouTube", "distracting", 55],
  ["org.schabi.newpipe", "NewPipe", "distracting", 55],
  ["com.google.android.apps.youtube.kids", "YouTube Kids", "distracting", 55],
];

function seedRulesIfMissing(db: SQLite.SQLiteDatabase, rules: [string, string, string, number][]) {
  for (const [pkg, label, cls, prio] of rules) {
    const exists = db.getFirstSync<{ c: number }>(
      "SELECT COUNT(*) as c FROM app_rules WHERE app_exe = ? AND title_pattern IS NULL",
      [pkg],
    );
    if (!exists || exists.c === 0) {
      db.runSync(
        "INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority) VALUES (?, NULL, ?, ?, ?)",
        [pkg, label, cls, prio],
      );
    }
  }
}

function initializeSchema(db: SQLite.SQLiteDatabase) {
  db.execSync(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
  `);

  const row = db.getFirstSync<{ user_version: number }>("PRAGMA user_version;");
  const ver = row?.user_version ?? 0;

  if (ver < 3) {
    db.execSync(`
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
        completed_at_utc INTEGER,
        due_at_utc INTEGER,
        reminder_mode TEXT NOT NULL DEFAULT 'none',
        reminder_count INTEGER NOT NULL DEFAULT 0,
        reminder_spacing_sec INTEGER NOT NULL DEFAULT 1800,
        remind_at_due INTEGER NOT NULL DEFAULT 1,
        reminder_offsets_json TEXT NOT NULL DEFAULT '[]'
      );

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

      CREATE TABLE IF NOT EXISTS app_icons (
        app_exe TEXT PRIMARY KEY,
        data_uri TEXT NOT NULL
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
      CREATE INDEX IF NOT EXISTS idx_segments_task ON session_segments(task_id);
      CREATE INDEX IF NOT EXISTS idx_activity_session ON activity_events(session_id);
    `);

    for (const p of BUILTIN_PRESETS) {
      db.runSync(
        `INSERT OR IGNORE INTO presets
          (id, name, mode, focus_sec, short_break_sec, long_break_sec, rounds_before_long, allow_overtime, is_default, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...p],
      );
    }

    for (const [pkg, label, cls, prio] of ANDROID_DEFAULT_RULES) {
      const exists = db.getFirstSync<{ c: number }>(
        "SELECT COUNT(*) as c FROM app_rules WHERE app_exe = ? AND title_pattern IS NULL",
        [pkg],
      );
      if (!exists || exists.c === 0) {
        db.runSync(
          "INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority) VALUES (?, NULL, ?, ?, ?)",
          [pkg, label, cls, prio],
        );
      }
    }

    db.execSync("PRAGMA user_version = 3;");
  }

  if (ver < 4) {
    db.execSync(`
      CREATE TABLE IF NOT EXISTS active_checkpoint (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        state_json TEXT NOT NULL,
        updated_at_utc INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_dow_hour ON sessions(local_dow, local_hour) WHERE kind = 'focus';
      CREATE INDEX IF NOT EXISTS idx_segments_session ON session_segments(session_id);
    `);

    seedRulesIfMissing(db, ANDROID_V4_RULES);
    db.execSync("PRAGMA user_version = 4;");
  }

  if (ver < 5) {
    seedRulesIfMissing(db, ANDROID_V5_AI_RULES);
    db.execSync("PRAGMA user_version = 5;");
  }

  if (ver < 6) {
    db.withTransactionSync(() => {
      db.execSync(`
        ALTER TABLE presets ADD COLUMN updated_at_utc INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE tasks ADD COLUMN updated_at_utc INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE sessions ADD COLUMN updated_at_utc INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE sessions ADD COLUMN source_device_id TEXT;
        ALTER TABLE sessions ADD COLUMN source_platform TEXT;
        ALTER TABLE activity_events ADD COLUMN source_platform TEXT;

        UPDATE presets
        SET updated_at_utc = strftime('%s', 'now')
        WHERE updated_at_utc = 0
          AND (
            id NOT IN ('preset_free', 'preset_25_5', 'preset_50_10', 'preset_90_20')
            OR (is_default = 1 AND id != 'preset_25_5')
          );

        UPDATE tasks
        SET updated_at_utc = MAX(created_at_utc, COALESCE(completed_at_utc, 0))
        WHERE updated_at_utc = 0;

        UPDATE sessions
        SET updated_at_utc = ended_at_utc
        WHERE updated_at_utc = 0;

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

        PRAGMA user_version = 6;
      `);
    });
  }

  if (ver < 7) {
    db.withTransactionSync(() => {
      seedRulesIfMissing(db, ANDROID_V7_YOUTUBE_RULES);
      db.execSync("PRAGMA user_version = 7;");
    });
  }

  if (ver < 8) {
    db.withTransactionSync(() => {
      db.execSync(`
        ALTER TABLE sessions ADD COLUMN pickup_count INTEGER;
        PRAGMA user_version = 8;
      `);
    });
  }
}
