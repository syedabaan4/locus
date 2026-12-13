import {
  computeReminderOffsetsSec,
  generateId,
  localDateStr,
  shiftDateStr,
} from "../format";
import {
  DEFAULT_SETTINGS,
  type ActivityEventRecord,
  type ActivitySummary,
  type AppBreakdownItem,
  type AppRule,
  type AppSettings,
  type Classification,
  type DailyAnalytics,
  type MonthlyAnalytics,
  type MonthlyDayPoint,
  type PatternAnalytics,
  type PatternInsight,
  type Preset,
  type ReminderMode,
  type SessionKind,
  type SessionSummaryRow,
  type TaskItem,
  type TaskStatus,
  type TimerMode,
  type WeeklyAnalytics,
  type WeeklyDayPoint,
} from "../types";
import { getDb } from "./schema";

export const BUILTIN_PRESET_IDS = new Set([
  "preset_free",
  "preset_25_5",
  "preset_50_10",
  "preset_90_20",
]);

// --- Settings ---

export function fetchSettings(): AppSettings {
  const db = getDb();
  const rows = db.getAllSync<{ key: string; value: string }>("SELECT key, value FROM settings");
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const next: AppSettings = { ...DEFAULT_SETTINGS };
  const read = <K extends keyof AppSettings>(key: string, field: K) => {
    const raw = map.get(key);
    if (raw == null) return;
    try {
      next[field] = JSON.parse(raw) as AppSettings[K];
    } catch {
      // ignore malformed value
    }
  };
  read("app_tracking_enabled", "appTrackingEnabled");
  read("privacy_mode", "privacyMode");
  read("gentle_overtime", "gentleOvertime");
  read("sound_enabled", "soundEnabled");
  read("sound_volume", "soundVolume");
  read("default_reminder_mode", "defaultReminderMode");
  read("default_reminder_count", "defaultReminderCount");
  read("default_reminder_spacing_sec", "defaultReminderSpacingSec");
  read("default_remind_at_due", "defaultRemindAtDue");
  read("default_reminder_offsets_sec", "defaultReminderOffsetsSec");
  read("auto_sort_by_deadline", "autoSortByDeadline");
  read("hold_reminders_during_focus", "holdRemindersDuringFocus");
  return next;
}

export function saveSettings(s: AppSettings): AppSettings {
  const db = getDb();
  const pairs: [string, unknown][] = [
    ["app_tracking_enabled", s.appTrackingEnabled],
    ["privacy_mode", s.privacyMode],
    ["gentle_overtime", s.gentleOvertime],
    ["sound_enabled", s.soundEnabled],
    ["sound_volume", s.soundVolume],
    ["default_reminder_mode", s.defaultReminderMode],
    ["default_reminder_count", s.defaultReminderCount],
    ["default_reminder_spacing_sec", s.defaultReminderSpacingSec],
    ["default_remind_at_due", s.defaultRemindAtDue],
    ["default_reminder_offsets_sec", s.defaultReminderOffsetsSec],
    ["auto_sort_by_deadline", s.autoSortByDeadline],
    ["hold_reminders_during_focus", s.holdRemindersDuringFocus],
  ];
  db.withTransactionSync(() => {
    for (const [k, v] of pairs) {
      db.runSync(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [k, JSON.stringify(v)],
      );
    }
  });
  return s;
}

// --- Presets ---

export function listPresets(): Preset[] {
  const db = getDb();
  const rows = db.getAllSync<{
    id: string;
    name: string;
    mode: TimerMode;
    focus_sec: number;
    short_break_sec: number;
    long_break_sec: number;
    rounds_before_long: number;
    allow_overtime: number;
    is_default: number;
    sort_order: number;
  }>("SELECT * FROM presets ORDER BY sort_order ASC, id ASC");
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    mode: r.mode,
    focusSec: r.focus_sec,
    shortBreakSec: r.short_break_sec,
    longBreakSec: r.long_break_sec,
    roundsBeforeLong: r.rounds_before_long,
    allowOvertime: r.allow_overtime !== 0,
    isDefault: r.is_default !== 0,
    sortOrder: r.sort_order,
  }));
}

export function savePreset(preset: Preset): Preset {
  const db = getDb();
  const id = preset.id || `preset_${generateId().slice(0, 8)}`;
  db.withTransactionSync(() => {
    if (preset.isDefault) {
      db.runSync("UPDATE presets SET is_default = 0");
    }
    db.runSync(
      `INSERT INTO presets (id, name, mode, focus_sec, short_break_sec, long_break_sec, rounds_before_long, allow_overtime, is_default, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         mode = excluded.mode,
         focus_sec = excluded.focus_sec,
         short_break_sec = excluded.short_break_sec,
         long_break_sec = excluded.long_break_sec,
         rounds_before_long = excluded.rounds_before_long,
         allow_overtime = excluded.allow_overtime,
         is_default = excluded.is_default,
         sort_order = excluded.sort_order`,
      [
        id,
        preset.name.trim() || "Custom",
        preset.mode,
        preset.focusSec,
        preset.shortBreakSec,
        preset.longBreakSec,
        preset.roundsBeforeLong,
        preset.allowOvertime ? 1 : 0,
        preset.isDefault ? 1 : 0,
        preset.sortOrder,
      ],
    );
  });
  return { ...preset, id };
}

export function deletePreset(id: string): void {
  if (BUILTIN_PRESET_IDS.has(id)) {
    throw new Error("Built-in cadences cannot be deleted.");
  }
  getDb().runSync("DELETE FROM presets WHERE id = ?", [id]);
}

// --- Tasks & Deadlines ---

export function listTasks(): TaskItem[] {
  const db = getDb();
  const rows = db.getAllSync<{
    id: string;
    title: string;
    notes: string | null;
    tag: string | null;
    estimated_sec: number | null;
    status: TaskStatus;
    sort_order: number;
    created_at_utc: number;
    completed_at_utc: number | null;
    due_at_utc: number | null;
    reminder_mode: ReminderMode;
    reminder_count: number;
    reminder_spacing_sec: number;
    remind_at_due: number;
    reminder_offsets_json: string;
    actual_sec: number;
  }>(`
    SELECT t.*,
           COALESCE((SELECT SUM(duration_sec) FROM session_segments s WHERE s.task_id = t.id AND s.segment_type IN ('active', 'overtime')), 0) AS actual_sec
    FROM tasks t
    WHERE t.status != 'archived'
    ORDER BY t.sort_order ASC, t.created_at_utc DESC
  `);

  return rows.map((r) => {
    let offsets: number[] = [];
    try {
      const parsed = JSON.parse(r.reminder_offsets_json);
      if (Array.isArray(parsed)) offsets = parsed.filter((x) => typeof x === "number");
    } catch {
      offsets = [];
    }
    return {
      id: r.id,
      title: r.title,
      notes: r.notes,
      tag: r.tag,
      estimatedSec: r.estimated_sec,
      status: r.status,
      sortOrder: r.sort_order,
      createdAtUtc: r.created_at_utc,
      completedAtUtc: r.completed_at_utc,
      actualSec: r.actual_sec,
      dueAtUtc: r.due_at_utc,
      reminderMode: r.reminder_mode ?? "none",
      reminderCount: r.reminder_count ?? 0,
      reminderSpacingSec: r.reminder_spacing_sec ?? 1800,
      remindAtDue: r.remind_at_due !== 0,
      reminderOffsetsSec: offsets,
    };
  });
}

export function createTask(
  title: string,
  status: TaskStatus = "today",
  deadline?: {
    dueAtUtc: number | null;
    reminderMode: ReminderMode;
    reminderCount: number;
    reminderSpacingSec: number;
    remindAtDue: boolean;
    reminderOffsetsSec: number[];
  } | null,
): TaskItem {
  const db = getDb();
  const id = generateId();
  const nowUtc = Math.floor(Date.now() / 1000);
  const minRow = db.getFirstSync<{ m: number | null }>("SELECT MIN(sort_order) as m FROM tasks");
  const sortOrder = (minRow?.m ?? 0) - 1;

  db.runSync(
    `INSERT INTO tasks (id, title, status, sort_order, created_at_utc) VALUES (?, ?, ?, ?, ?)`,
    [id, title.trim(), status, sortOrder, nowUtc],
  );

  if (deadline && deadline.dueAtUtc != null) {
    setTaskDeadline(
      id,
      deadline.dueAtUtc,
      deadline.reminderMode,
      deadline.reminderCount,
      deadline.reminderSpacingSec,
      deadline.remindAtDue,
      deadline.reminderOffsetsSec,
    );
  }
  return listTasks().find((t) => t.id === id)!;
}

export function updateTask(
  id: string,
  patch: { title?: string; status?: TaskStatus; notes?: string | null },
): void {
  const db = getDb();
  const nowUtc = Math.floor(Date.now() / 1000);
  db.withTransactionSync(() => {
    if (patch.title !== undefined) {
      db.runSync("UPDATE tasks SET title = ? WHERE id = ?", [patch.title.trim(), id]);
    }
    if (patch.notes !== undefined) {
      db.runSync("UPDATE tasks SET notes = ? WHERE id = ?", [patch.notes, id]);
    }
    if (patch.status !== undefined) {
      const completedAt = patch.status === "done" ? nowUtc : null;
      db.runSync("UPDATE tasks SET status = ?, completed_at_utc = ? WHERE id = ?", [
        patch.status,
        completedAt,
        id,
      ]);
      if (patch.status === "done") {
        db.runSync("DELETE FROM task_reminders WHERE task_id = ? AND fired_at_utc IS NULL", [id]);
      } else {
        // Restore pending reminders if task was un-completed
        const row = db.getFirstSync<{
          due_at_utc: number | null;
          reminder_mode: ReminderMode;
          reminder_count: number;
          reminder_spacing_sec: number;
          remind_at_due: number;
          reminder_offsets_json: string;
        }>("SELECT due_at_utc, reminder_mode, reminder_count, reminder_spacing_sec, remind_at_due, reminder_offsets_json FROM tasks WHERE id = ?", [id]);
        if (row?.due_at_utc) {
          let custom: number[] = [];
          try {
            custom = JSON.parse(row.reminder_offsets_json);
          } catch {
            custom = [];
          }
          rebuildRemindersTx(
            db,
            id,
            row.due_at_utc,
            row.reminder_mode,
            row.reminder_count,
            row.reminder_spacing_sec,
            row.remind_at_due !== 0,
            custom,
            nowUtc,
          );
        }
      }
    }
  });
}

function rebuildRemindersTx(
  db: ReturnType<typeof getDb>,
  taskId: string,
  dueAtUtc: number | null,
  mode: ReminderMode,
  count: number,
  spacingSec: number,
  remindAtDue: boolean,
  customOffsets: number[],
  nowUtc: number,
) {
  db.runSync("DELETE FROM task_reminders WHERE task_id = ? AND fired_at_utc IS NULL", [taskId]);
  if (dueAtUtc == null || mode === "none") return;
  const offsets = computeReminderOffsetsSec(mode, count, spacingSec, remindAtDue, customOffsets);
  for (const off of offsets) {
    const fireAt = dueAtUtc - off;
    if (fireAt >= nowUtc - 30) {
      db.runSync(
        "INSERT INTO task_reminders (task_id, fire_at_utc, offset_sec) VALUES (?, ?, ?)",
        [taskId, fireAt, off],
      );
    }
  }
}

export function setTaskDeadline(
  id: string,
  dueAtUtc: number | null,
  reminderMode: ReminderMode,
  reminderCount: number,
  reminderSpacingSec: number,
  remindAtDue: boolean,
  reminderOffsetsSec: number[],
): void {
  const db = getDb();
  const nowUtc = Math.floor(Date.now() / 1000);
  db.withTransactionSync(() => {
    db.runSync(
      `UPDATE tasks
       SET due_at_utc = ?, reminder_mode = ?, reminder_count = ?, reminder_spacing_sec = ?, remind_at_due = ?, reminder_offsets_json = ?
       WHERE id = ?`,
      [
        dueAtUtc,
        dueAtUtc == null ? "none" : reminderMode,
        Math.max(0, Math.min(10, reminderCount)),
        Math.max(60, reminderSpacingSec),
        remindAtDue ? 1 : 0,
        JSON.stringify(reminderOffsetsSec),
        id,
      ],
    );
    rebuildRemindersTx(
      db,
      id,
      dueAtUtc,
      reminderMode,
      reminderCount,
      reminderSpacingSec,
      remindAtDue,
      reminderOffsetsSec,
      nowUtc,
    );
  });
}

export function snoozeTaskReminder(taskId: string, snoozeSec: number): void {
  const db = getDb();
  const nowUtc = Math.floor(Date.now() / 1000);
  db.runSync("INSERT INTO task_reminders (task_id, fire_at_utc, offset_sec) VALUES (?, ?, 0)", [
    taskId,
    nowUtc + Math.max(60, snoozeSec),
  ]);
}

export function deleteTask(id: string): void {
  getDb().runSync("DELETE FROM tasks WHERE id = ?", [id]);
}

export interface UpcomingReminder {
  id: number;
  taskId: string;
  taskTitle: string;
  fireAtUtc: number;
  dueAtUtc: number;
  offsetSec: number;
}

export function listUpcomingPendingReminders(nowUtc: number): UpcomingReminder[] {
  const db = getDb();
  return db.getAllSync<UpcomingReminder>(
    `SELECT r.id, r.task_id as taskId, t.title as taskTitle, r.fire_at_utc as fireAtUtc,
            COALESCE(t.due_at_utc, r.fire_at_utc) as dueAtUtc, r.offset_sec as offsetSec
     FROM task_reminders r
     JOIN tasks t ON t.id = r.task_id
     WHERE r.fired_at_utc IS NULL
       AND t.status IN ('today', 'backlog')
       AND r.fire_at_utc >= ?
     ORDER BY r.fire_at_utc ASC
     LIMIT 40`,
    [nowUtc - 30],
  );
}

export function markDueRemindersFired(
  nowUtc: number,
  inFocus: boolean,
  holdEarly: boolean,
): { taskId: string; taskTitle: string; dueAtUtc: number; isAtDue: boolean; remainingSec: number }[] {
  const db = getDb();
  const rows = db.getAllSync<{
    id: number;
    task_id: string;
    title: string;
    fire_at_utc: number;
    due_at_utc: number;
    offset_sec: number;
  }>(
    `SELECT r.id, r.task_id, t.title, r.fire_at_utc, COALESCE(t.due_at_utc, r.fire_at_utc) as due_at_utc, r.offset_sec
     FROM task_reminders r
     JOIN tasks t ON t.id = r.task_id
     WHERE r.fired_at_utc IS NULL
       AND t.status IN ('today', 'backlog')
       AND r.fire_at_utc <= ?
     ORDER BY r.fire_at_utc ASC`,
    [nowUtc],
  );

  const fired: {
    taskId: string;
    taskTitle: string;
    dueAtUtc: number;
    isAtDue: boolean;
    remainingSec: number;
  }[] = [];

  const byTask = new Map<string, typeof rows>();
  for (const r of rows) {
    const isAtDue = r.offset_sec <= 0 || r.due_at_utc <= nowUtc;
    if (inFocus && holdEarly && !isAtDue) continue;
    const arr = byTask.get(r.task_id) ?? [];
    arr.push(r);
    byTask.set(r.task_id, arr);
  }

  if (byTask.size === 0) return fired;

  db.withTransactionSync(() => {
    for (const [, list] of byTask) {
      for (const r of list) {
        db.runSync("UPDATE task_reminders SET fired_at_utc = ? WHERE id = ?", [nowUtc, r.id]);
      }
      const latest = list[list.length - 1];
      fired.push({
        taskId: latest.task_id,
        taskTitle: latest.title,
        dueAtUtc: latest.due_at_utc,
        isAtDue: latest.offset_sec <= 0 || latest.due_at_utc <= nowUtc,
        remainingSec: Math.max(0, latest.due_at_utc - nowUtc),
      });
    }
  });
  return fired;
}

// --- App Rules & Icons ---

export function listAppRules(): AppRule[] {
  const db = getDb();
  const rows = db.getAllSync<{
    id: number;
    app_exe: string;
    title_pattern: string | null;
    display_label: string | null;
    classification: Classification;
    priority: number;
  }>("SELECT * FROM app_rules ORDER BY priority DESC, id ASC");
  return rows.map((r) => ({
    id: r.id,
    appExe: r.app_exe,
    titlePattern: r.title_pattern,
    displayLabel: r.display_label,
    classification: r.classification,
    priority: r.priority,
  }));
}

export function saveAppRule(rule: AppRule): AppRule {
  const db = getDb();
  const exe = rule.appExe.trim().toLowerCase();
  if (rule.id > 0) {
    db.runSync(
      "UPDATE app_rules SET app_exe = ?, title_pattern = ?, display_label = ?, classification = ?, priority = ? WHERE id = ?",
      [exe, rule.titlePattern, rule.displayLabel, rule.classification, rule.priority, rule.id],
    );
    return { ...rule, appExe: exe };
  }
  const res = db.runSync(
    "INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority) VALUES (?, ?, ?, ?, ?)",
    [exe, rule.titlePattern, rule.displayLabel, rule.classification, rule.priority],
  );
  return { ...rule, id: res.lastInsertRowId, appExe: exe };
}

export function setDefaultAppClassification(
  appExe: string,
  displayLabel: string | null,
  classification: Classification,
): void {
  const db = getDb();
  const exe = appExe.trim().toLowerCase();
  const existing = db.getFirstSync<{ id: number }>(
    "SELECT id FROM app_rules WHERE app_exe = ? AND title_pattern IS NULL LIMIT 1",
    [exe],
  );
  if (existing) {
    db.runSync(
      "UPDATE app_rules SET classification = ?, display_label = COALESCE(?, display_label) WHERE id = ?",
      [classification, displayLabel, existing.id],
    );
  } else {
    db.runSync(
      "INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority) VALUES (?, NULL, ?, ?, 60)",
      [exe, displayLabel, classification],
    );
  }
}

export function deleteAppRule(id: number): void {
  getDb().runSync("DELETE FROM app_rules WHERE id = ?", [id]);
}

export function cacheAppIcon(appExe: string, dataUri: string): void {
  getDb().runSync(
    "INSERT INTO app_icons (app_exe, data_uri) VALUES (?, ?) ON CONFLICT(app_exe) DO UPDATE SET data_uri = excluded.data_uri",
    [appExe.toLowerCase(), dataUri],
  );
}

export function getCachedIconMap(): Map<string, string> {
  const rows = getDb().getAllSync<{ app_exe: string; data_uri: string }>(
    "SELECT app_exe, data_uri FROM app_icons",
  );
  return new Map(rows.map((r) => [r.app_exe, r.data_uri]));
}

export function classifyApp(
  rules: AppRule[],
  pkg: string,
  fallbackLabel?: string | null,
): { appName: string; classification: Classification } {
  const lower = pkg.trim().toLowerCase();
  const match = rules.find((r) => r.appExe === lower && !r.titlePattern);
  if (match) {
    return {
      appName: match.displayLabel || fallbackLabel || lower,
      classification: match.classification,
    };
  }
  const pretty =
    fallbackLabel?.trim() ||
    lower
      .split(".")
      .pop()
      ?.replace(/^./, (c) => c.toUpperCase()) ||
    lower;
  return { appName: pretty, classification: "neutral" };
}

// --- Sessions & Rollups ---

export function commitSession(params: {
  id: string;
  kind: SessionKind;
  mode: TimerMode;
  presetId: string | null;
  cycleGroupId: string | null;
  roundIndex: number | null;
  plannedSec: number | null;
  activeSec: number;
  overtimeSec: number;
  pausedSec: number;
  pauseCount: number;
  outcome: "completed" | "extended" | "abandoned" | "skipped";
  startedAtUtc: number;
  endedAtUtc: number;
  taskId: string | null;
  activities: ActivityEventRecord[];
}): void {
  const db = getDb();
  const dt = new Date(params.startedAtUtc * 1000);
  const localDate = localDateStr(dt);
  const localHour = dt.getHours();
  const localDow = (dt.getDay() + 6) % 7;

  const totalWork = params.activeSec + params.overtimeSec;
  let deepSec = 0;
  let longestSpanSec = totalWork;
  let contextSwitches = 0;
  let qualityScore: number | null = null;

  if (params.kind === "focus" && totalWork > 0) {
    const trackedTotal = params.activities.reduce((a, e) => a + e.durationSec, 0);
    const distractedSec = params.activities
      .filter((e) => e.classification === "distracting")
      .reduce((a, e) => a + e.durationSec, 0);
    contextSwitches = params.activities.filter((e) => e.classification === "distracting").length;
    const focusShare = trackedTotal > 0 ? Math.max(0, 1 - distractedSec / trackedTotal) : 1;
    const completionRatio = params.plannedSec ? Math.min(1, totalWork / params.plannedSec) : 1;
    const pausePenalty = Math.min(18, params.pauseCount * 4);
    const switchPenalty = Math.min(25, contextSwitches * 5);
    qualityScore = Math.max(
      15,
      Math.min(100, Math.round(completionRatio * 55 + focusShare * 45 - pausePenalty - switchPenalty)),
    );
    const unbroken = Math.max(0, totalWork - distractedSec);
    deepSec = unbroken >= 1200 ? unbroken : 0;
    longestSpanSec = unbroken;
  }

  db.withTransactionSync(() => {
    db.runSync(
      `INSERT INTO sessions (
        id, kind, mode, preset_id, cycle_group_id, round_index, planned_sec,
        active_sec, overtime_sec, paused_sec, pause_count, idle_trimmed_sec,
        outcome, subjective_feel, quality_score, deep_sec, longest_span_sec,
        context_switches, started_at_utc, ended_at_utc, local_date, local_hour, local_dow
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        params.id,
        params.kind,
        params.mode,
        params.presetId,
        params.cycleGroupId,
        params.roundIndex,
        params.plannedSec,
        params.activeSec,
        params.overtimeSec,
        params.pausedSec,
        params.pauseCount,
        params.outcome,
        qualityScore,
        deepSec,
        longestSpanSec,
        contextSwitches,
        params.startedAtUtc,
        params.endedAtUtc,
        localDate,
        localHour,
        localDow,
      ],
    );

    if (totalWork > 0) {
      db.runSync(
        `INSERT INTO session_segments (session_id, task_id, segment_type, started_at_utc, ended_at_utc, duration_sec)
         VALUES (?, ?, 'active', ?, ?, ?)`,
        [params.id, params.taskId, params.startedAtUtc, params.endedAtUtc, totalWork],
      );
    }

    for (const act of params.activities) {
      if (act.durationSec <= 0) continue;
      db.runSync(
        `INSERT INTO activity_events (session_id, app_exe, app_name, title_hint, classification, started_at_utc, duration_sec)
         VALUES (?, ?, ?, NULL, ?, ?, ?)`,
        [params.id, act.appExe, act.appName, act.classification, act.startedAtUtc, act.durationSec],
      );
    }

    recomputeDailyRollupTx(db, localDate);
  });
}

export function setSessionSubjectiveFeel(sessionId: string, feel: 1 | 2 | 3): void {
  getDb().runSync("UPDATE sessions SET subjective_feel = ? WHERE id = ?", [feel, sessionId]);
}

export function deleteSession(sessionId: string): void {
  const db = getDb();
  const row = db.getFirstSync<{ local_date: string }>(
    "SELECT local_date FROM sessions WHERE id = ?",
    [sessionId],
  );
  db.withTransactionSync(() => {
    db.runSync("DELETE FROM sessions WHERE id = ?", [sessionId]);
    if (row) recomputeDailyRollupTx(db, row.local_date);
  });
}

function recomputeDailyRollupTx(db: ReturnType<typeof getDb>, localDate: string): void {
  const agg = db.getFirstSync<{
    focus_sec: number;
    deep_sec: number;
    break_sec: number;
    sessions_completed: number;
    sessions_abandoned: number;
    avg_quality: number | null;
  }>(
    `SELECT
       COALESCE(SUM(CASE WHEN kind = 'focus' THEN active_sec + overtime_sec ELSE 0 END), 0) AS focus_sec,
       COALESCE(SUM(CASE WHEN kind = 'focus' THEN deep_sec ELSE 0 END), 0) AS deep_sec,
       COALESCE(SUM(CASE WHEN kind != 'focus' THEN active_sec ELSE 0 END), 0) AS break_sec,
       COALESCE(SUM(CASE WHEN kind = 'focus' AND outcome IN ('completed', 'extended') THEN 1 ELSE 0 END), 0) AS sessions_completed,
       COALESCE(SUM(CASE WHEN kind = 'focus' AND outcome = 'abandoned' THEN 1 ELSE 0 END), 0) AS sessions_abandoned,
       AVG(CASE WHEN kind = 'focus' THEN quality_score ELSE NULL END) AS avg_quality
     FROM sessions WHERE local_date = ?`,
    [localDate],
  );
  const dist = db.getFirstSync<{ d: number }>(
    `SELECT COALESCE(SUM(a.duration_sec), 0) AS d
     FROM activity_events a
     JOIN sessions s ON s.id = a.session_id
     WHERE s.local_date = ? AND s.kind = 'focus' AND a.classification = 'distracting'`,
    [localDate],
  );

  if (!agg || (agg.focus_sec === 0 && agg.break_sec === 0)) {
    db.runSync("DELETE FROM daily_rollups WHERE local_date = ?", [localDate]);
    return;
  }

  db.runSync(
    `INSERT INTO daily_rollups (local_date, focus_sec, deep_sec, break_sec, sessions_completed, sessions_abandoned, avg_quality, first_session_minute_of_day, distracted_sec)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
     ON CONFLICT(local_date) DO UPDATE SET
       focus_sec = excluded.focus_sec,
       deep_sec = excluded.deep_sec,
       break_sec = excluded.break_sec,
       sessions_completed = excluded.sessions_completed,
       sessions_abandoned = excluded.sessions_abandoned,
       avg_quality = excluded.avg_quality,
       distracted_sec = excluded.distracted_sec`,
    [
      localDate,
      agg.focus_sec,
      agg.deep_sec,
      agg.break_sec,
      agg.sessions_completed,
      agg.sessions_abandoned,
      agg.avg_quality,
      dist?.d ?? 0,
    ],
  );
}

export function getTodayFocusSec(): number {
  const today = localDateStr();
  const row = getDb().getFirstSync<{ focus_sec: number }>(
    "SELECT focus_sec FROM daily_rollups WHERE local_date = ?",
    [today],
  );
  return row?.focus_sec ?? 0;
}

// --- Activity Summaries ---

export function summarizeActivities(
  events: ActivityEventRecord[],
  rules: AppRule[],
  overrides: Map<string, Classification>,
  iconMap: Map<string, string>,
): ActivitySummary {
  const grouped = new Map<
    string,
    { appExe: string; appName: string; classification: Classification; durationSec: number }
  >();
  let totalTrackedSec = 0;
  let focusedSec = 0;
  let neutralSec = 0;
  let distractingSec = 0;

  for (const ev of events) {
    if (ev.durationSec <= 0) continue;
    totalTrackedSec += ev.durationSec;
    if (ev.classification === "focused") focusedSec += ev.durationSec;
    else if (ev.classification === "distracting") distractingSec += ev.durationSec;
    else neutralSec += ev.durationSec;

    const key = `${ev.appExe}::${ev.appName}::${ev.classification}`;
    const prev = grouped.get(key);
    if (prev) {
      prev.durationSec += ev.durationSec;
    } else {
      grouped.set(key, { ...ev });
    }
  }

  const apps: AppBreakdownItem[] = Array.from(grouped.values())
    .map((g) => {
      const def = classifyApp(rules, g.appExe, g.appName).classification;
      const ovKey = `${g.appExe.toLowerCase()}::${g.appName}`;
      return {
        appExe: g.appExe,
        appName: g.appName,
        classification: g.classification,
        durationSec: g.durationSec,
        percentage: totalTrackedSec > 0 ? (g.durationSec / totalTrackedSec) * 100 : 0,
        iconDataUri: iconMap.get(g.appExe.toLowerCase()) ?? null,
        sessionOverride: overrides.get(ovKey) === g.classification,
        defaultClassification: def,
      };
    })
    .sort((a, b) => b.durationSec - a.durationSec);

  const focusedPct =
    totalTrackedSec > 0 ? ((focusedSec + neutralSec * 0.5) / totalTrackedSec) * 100 : 0;

  return {
    totalTrackedSec,
    focusedSec,
    neutralSec,
    distractingSec,
    focusedPct,
    apps,
  };
}

export function getActivityForDate(
  dateStr: string,
  liveEvents: ActivityEventRecord[],
  rules: AppRule[],
  overrides: Map<string, Classification>,
): ActivitySummary {
  const db = getDb();
  const rows = db.getAllSync<{
    app_exe: string;
    app_name: string;
    classification: Classification;
    dur: number;
  }>(
    `SELECT a.app_exe, a.app_name, a.classification, SUM(a.duration_sec) AS dur
     FROM activity_events a
     JOIN sessions s ON s.id = a.session_id
     WHERE s.local_date = ? AND s.kind = 'focus'
     GROUP BY a.app_exe, a.app_name, a.classification`,
    [dateStr],
  );
  const events: ActivityEventRecord[] = rows.map((r) => ({
    appExe: r.app_exe,
    appName: r.app_name,
    classification: r.classification,
    startedAtUtc: 0,
    durationSec: r.dur,
  }));
  if (dateStr === localDateStr()) {
    events.push(...liveEvents);
  }
  return summarizeActivities(events, rules, overrides, getCachedIconMap());
}

// --- Analytics Views ---

export function getDailyAnalytics(
  dateStr: string,
  liveEvents: ActivityEventRecord[],
  rules: AppRule[],
  overrides: Map<string, Classification>,
): DailyAnalytics {
  const db = getDb();
  const rollup = db.getFirstSync<{
    focus_sec: number;
    deep_sec: number;
    break_sec: number;
    sessions_completed: number;
    avg_quality: number | null;
    distracted_sec: number;
  }>("SELECT * FROM daily_rollups WHERE local_date = ?", [dateStr]);

  const sessionRows = db.getAllSync<{
    id: string;
    kind: SessionKind;
    mode: TimerMode;
    task_title: string | null;
    active_sec: number;
    overtime_sec: number;
    quality_score: number | null;
    deep_sec: number;
    outcome: string;
    started_at_utc: number;
    ended_at_utc: number;
    local_date: string;
  }>(
    `SELECT s.id, s.kind, s.mode,
            (SELECT t.title FROM session_segments seg JOIN tasks t ON t.id = seg.task_id WHERE seg.session_id = s.id LIMIT 1) AS task_title,
            s.active_sec, s.overtime_sec, s.quality_score, s.deep_sec, s.outcome,
            s.started_at_utc, s.ended_at_utc, s.local_date
     FROM sessions s
     WHERE s.local_date = ?
     ORDER BY s.started_at_utc DESC`,
    [dateStr],
  );

  const sessions: SessionSummaryRow[] = sessionRows.map((r) => ({
    id: r.id,
    kind: r.kind,
    mode: r.mode,
    taskTitle: r.task_title,
    activeSec: r.active_sec,
    overtimeSec: r.overtime_sec,
    qualityScore: r.quality_score,
    deepSec: r.deep_sec,
    outcome: r.outcome,
    startedAtUtc: r.started_at_utc,
    endedAtUtc: r.ended_at_utc,
    localDate: r.local_date,
  }));

  return {
    date: dateStr,
    totalFocusSec: rollup?.focus_sec ?? 0,
    deepSec: rollup?.deep_sec ?? 0,
    breakSec: rollup?.break_sec ?? 0,
    sessionsCompleted: rollup?.sessions_completed ?? 0,
    avgQuality: rollup?.avg_quality ?? null,
    distractedSec: rollup?.distracted_sec ?? 0,
    sessions,
    activity: getActivityForDate(dateStr, liveEvents, rules, overrides),
  };
}

export function getWeeklyAnalytics(weekStart: string): WeeklyAnalytics {
  const db = getDb();
  const weekEnd = shiftDateStr(weekStart, 6);
  const rows = db.getAllSync<{
    local_date: string;
    focus_sec: number;
    deep_sec: number;
    avg_quality: number | null;
  }>("SELECT local_date, focus_sec, deep_sec, avg_quality FROM daily_rollups WHERE local_date BETWEEN ? AND ?", [
    weekStart,
    weekEnd,
  ]);
  const map = new Map(rows.map((r) => [r.local_date, r]));
  const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const days: WeeklyDayPoint[] = labels.map((dayLabel, idx) => {
    const date = shiftDateStr(weekStart, idx);
    const r = map.get(date);
    const focusSec = r?.focus_sec ?? 0;
    const deepSec = r?.deep_sec ?? 0;
    return {
      date,
      dayLabel,
      focusSec,
      deepSec,
      fragmentedSec: Math.max(0, focusSec - deepSec),
      avgQuality: r?.avg_quality ?? null,
    };
  });

  const totalFocusSec = days.reduce((a, d) => a + d.focusSec, 0);
  const totalDeepSec = days.reduce((a, d) => a + d.deepSec, 0);
  const qualDays = days.filter((d) => d.avgQuality != null);
  const avgQuality =
    qualDays.length > 0
      ? qualDays.reduce((a, d) => a + (d.avgQuality ?? 0), 0) / qualDays.length
      : null;

  return { weekStart, weekEnd, totalFocusSec, totalDeepSec, avgQuality, days };
}

export function getMonthlyAnalytics(yearMonth: string): MonthlyAnalytics {
  const db = getDb();
  const [y, m] = yearMonth.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const rows = db.getAllSync<{
    local_date: string;
    focus_sec: number;
    deep_sec: number;
    avg_quality: number | null;
  }>("SELECT local_date, focus_sec, deep_sec, avg_quality FROM daily_rollups WHERE local_date LIKE ?", [
    `${yearMonth}-%`,
  ]);
  const map = new Map(rows.map((r) => [r.local_date, r]));
  const days: MonthlyDayPoint[] = [];
  let totalFocusSec = 0;
  let totalDeepSec = 0;
  let activeDays = 0;
  let qualSum = 0;
  let qualCount = 0;

  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${yearMonth}-${String(d).padStart(2, "0")}`;
    const r = map.get(date);
    const focusSec = r?.focus_sec ?? 0;
    const deepSec = r?.deep_sec ?? 0;
    totalFocusSec += focusSec;
    totalDeepSec += deepSec;
    if (focusSec > 0) activeDays++;
    if (r?.avg_quality != null) {
      qualSum += r.avg_quality;
      qualCount++;
    }
    days.push({ date, dayNum: d, focusSec, deepSec });
  }

  return {
    yearMonth,
    totalFocusSec,
    totalDeepSec,
    activeDays,
    avgQuality: qualCount > 0 ? qualSum / qualCount : null,
    days,
  };
}

export function getPatternAnalytics(): PatternAnalytics {
  const db = getDb();
  const focusRows = db.getAllSync<{
    active_sec: number;
    overtime_sec: number;
    local_hour: number;
    quality_score: number | null;
  }>("SELECT active_sec, overtime_sec, local_hour, quality_score FROM sessions WHERE kind = 'focus'");

  const totalFocusSessions = focusRows.length;
  const durations = focusRows.map((r) => r.active_sec + r.overtime_sec).sort((a, b) => a - b);
  const medianSessionSec =
    durations.length > 0 ? durations[Math.floor(durations.length / 2)] : 0;

  const hourStats = new Map<number, { count: number; totalSec: number }>();
  for (const r of focusRows) {
    const prev = hourStats.get(r.local_hour) ?? { count: 0, totalSec: 0 };
    prev.count += 1;
    prev.totalSec += r.active_sec + r.overtime_sec;
    hourStats.set(r.local_hour, prev);
  }
  let peakHour: number | null = null;
  let peakSec = 0;
  for (const [h, st] of hourStats) {
    if (st.totalSec > peakSec) {
      peakSec = st.totalSec;
      peakHour = h;
    }
  }
  const peakHourLabel =
    peakHour != null
      ? `${String(peakHour).padStart(2, "0")}:00–${String((peakHour + 1) % 24).padStart(2, "0")}:00`
      : null;

  const topDistractions = db.getAllSync<{
    appName: string;
    appExe: string;
    count: number;
    totalSec: number;
  }>(
    `SELECT app_name as appName, app_exe as appExe, COUNT(*) as count, SUM(duration_sec) as totalSec
     FROM activity_events
     WHERE classification = 'distracting'
     GROUP BY app_exe, app_name
     ORDER BY totalSec DESC
     LIMIT 5`,
  );

  const insights: PatternInsight[] = [];
  if (totalFocusSessions >= 5 && peakHourLabel) {
    insights.push({
      id: "peak-window",
      title: `Most focus happens around ${peakHourLabel}`,
      body: "Protect this window for your highest-priority task.",
      metric: peakHourLabel,
    });
  }
  if (topDistractions.length > 0) {
    const top = topDistractions[0];
    insights.push({
      id: "top-distraction",
      title: `${top.appName} is your most frequent interruption`,
      body: `Opened ${top.count} times during focus sessions.`,
      metric: `${top.count}x`,
    });
  }

  return {
    totalFocusSessions,
    minSessionsRequired: 5,
    medianSessionSec,
    peakHourLabel,
    topDistractions,
    insights,
  };
}
