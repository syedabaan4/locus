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
  type ApplyDeltaResult,
  type Classification,
  type DailyAnalytics,
  type MonthlyAnalytics,
  type MonthlyDayPoint,
  type PairedDeviceInfo,
  type PatternAnalytics,
  type PatternInsight,
  type Preset,
  type ReminderMode,
  type SessionKind,
  type SessionSegmentRecord,
  type SessionSummaryRow,
  type SyncDeltaBatch,
  type SyncEntityType,
  type SyncPlatform,
  type SyncPresetRow,
  type SyncSessionBundle,
  type SyncSessionRow,
  type SyncSettingEntry,
  type SyncTaskRow,
  type SyncTombstone,
  type TaskItem,
  type TaskStatus,
  type ThemeMode,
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

export const SHARED_SETTING_KEYS = [
  "gentle_overtime",
  "auto_sort_by_deadline",
  "hold_reminders_during_focus",
  "default_reminder_mode",
  "default_reminder_count",
  "default_reminder_spacing_sec",
  "default_remind_at_due",
  "default_reminder_offsets_sec",
  "phone_distraction_guard",
] as const;

const SHARED_SETTING_KEY_SET = new Set<string>(SHARED_SETTING_KEYS);

function clearTombstoneTx(
  db: ReturnType<typeof getDb>,
  entityType: SyncEntityType,
  entityId: string,
): void {
  db.runSync("DELETE FROM sync_tombstones WHERE entity_type = ? AND entity_id = ?", [
    entityType,
    entityId,
  ]);
}

function recordTombstoneTx(
  db: ReturnType<typeof getDb>,
  entityType: SyncEntityType,
  entityId: string,
  deletedAtUtc: number,
  deviceId: string,
): void {
  db.runSync(
    `INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at_utc, device_id)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       deleted_at_utc = excluded.deleted_at_utc,
       device_id = excluded.device_id
     WHERE excluded.deleted_at_utc > sync_tombstones.deleted_at_utc`,
    [entityType, entityId, deletedAtUtc, deviceId],
  );
}

// --- Settings ---

export function normalizeTheme(value: unknown): ThemeMode {
  return value === "light" || value === "system" ? value : "dark";
}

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
  read("theme", "theme");
  read("auto_check_updates", "autoCheckUpdates");
  next.theme = normalizeTheme(next.theme);
  return next;
}

export function saveSettings(s: AppSettings): AppSettings {
  const db = getDb();
  const theme = normalizeTheme(s.theme);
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
    ["theme", theme],
    ["auto_check_updates", s.autoCheckUpdates],
  ];
  const nowUtc = Math.floor(Date.now() / 1000);
  db.withTransactionSync(() => {
    const existingRows = db.getAllSync<{ key: string; value: string }>(
      "SELECT key, value FROM settings",
    );
    const existingMap = new Map(existingRows.map((r) => [r.key, r.value]));

    for (const [k, v] of pairs) {
      const encoded = JSON.stringify(v);
      const prev = existingMap.get(k);
      db.runSync(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [k, encoded],
      );
      if (SHARED_SETTING_KEY_SET.has(k) && prev !== encoded) {
        db.runSync(
          `INSERT INTO sync_setting_timestamps (key, updated_at_utc)
           VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET
             updated_at_utc = MAX(excluded.updated_at_utc, sync_setting_timestamps.updated_at_utc + 1)`,
          [k, nowUtc],
        );
      }
    }
  });
  return { ...s, theme };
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

// Sync keeps the row with the later `updated_at_utc` and ignores a tie, and times are whole seconds.
// So every local edit writes `MAX(now, updated_at_utc + 1)`, or a second edit within the same second
// would never reach the computer. A delete is likewise never timed before the last edit.
export function savePreset(preset: Preset): Preset {
  const db = getDb();
  const id = preset.id || `preset_${generateId().slice(0, 8)}`;
  const roundsBeforeLong = Math.max(2, Math.min(12, Math.round(preset.roundsBeforeLong)));
  const nowUtc = Math.floor(Date.now() / 1000);
  db.withTransactionSync(() => {
    if (preset.isDefault) {
      db.runSync("UPDATE presets SET is_default = 0, updated_at_utc = MAX(?, updated_at_utc + 1) WHERE is_default = 1 AND id != ?", [
        nowUtc,
        id,
      ]);
    }
    db.runSync(
      `INSERT INTO presets (id, name, mode, focus_sec, short_break_sec, long_break_sec, rounds_before_long, allow_overtime, is_default, sort_order, updated_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         mode = excluded.mode,
         focus_sec = excluded.focus_sec,
         short_break_sec = excluded.short_break_sec,
         long_break_sec = excluded.long_break_sec,
         rounds_before_long = excluded.rounds_before_long,
         allow_overtime = excluded.allow_overtime,
         is_default = excluded.is_default,
         sort_order = excluded.sort_order,
         updated_at_utc = MAX(excluded.updated_at_utc, presets.updated_at_utc + 1)`,
      [
        id,
        preset.name.trim() || "Custom",
        preset.mode,
        preset.focusSec,
        preset.shortBreakSec,
        preset.longBreakSec,
        roundsBeforeLong,
        preset.allowOvertime ? 1 : 0,
        preset.isDefault ? 1 : 0,
        preset.sortOrder,
        nowUtc,
      ],
    );
    clearTombstoneTx(db, "preset", id);
  });
  return { ...preset, id, roundsBeforeLong };
}

export function deletePreset(id: string): void {
  if (BUILTIN_PRESET_IDS.has(id)) {
    throw new Error("Built-in cadences cannot be deleted.");
  }
  const db = getDb();
  const row = db.getFirstSync<{ is_default: number }>(
    "SELECT is_default FROM presets WHERE id = ?",
    [id],
  );
  if (row && row.is_default === 1) {
    throw new Error("Default cadence cannot be deleted.");
  }
  const nowUtc = Math.floor(Date.now() / 1000);
  const deviceId = getOrCreateDeviceId();
  db.withTransactionSync(() => {
    const last = db.getFirstSync<{ updated_at_utc: number }>(
      "SELECT updated_at_utc FROM presets WHERE id = ?",
      [id],
    );
    if (last) {
      db.runSync("DELETE FROM presets WHERE id = ?", [id]);
      recordTombstoneTx(db, "preset", id, Math.max(nowUtc, last.updated_at_utc), deviceId);
    }
  });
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

  db.withTransactionSync(() => {
    db.runSync(
      `INSERT INTO tasks (id, title, status, sort_order, created_at_utc, updated_at_utc) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, title.trim(), status, sortOrder, nowUtc, nowUtc],
    );
    clearTombstoneTx(db, "task", id);
  });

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
    let touched = false;
    if (patch.title !== undefined) {
      db.runSync("UPDATE tasks SET title = ?, updated_at_utc = MAX(?, updated_at_utc + 1) WHERE id = ?", [
        patch.title.trim(),
        nowUtc,
        id,
      ]);
      touched = true;
    }
    if (patch.notes !== undefined) {
      db.runSync("UPDATE tasks SET notes = ?, updated_at_utc = MAX(?, updated_at_utc + 1) WHERE id = ?", [
        patch.notes,
        nowUtc,
        id,
      ]);
      touched = true;
    }
    if (patch.status !== undefined) {
      const completedAt = patch.status === "done" ? nowUtc : null;
      db.runSync("UPDATE tasks SET status = ?, completed_at_utc = ?, updated_at_utc = MAX(?, updated_at_utc + 1) WHERE id = ?", [
        patch.status,
        completedAt,
        nowUtc,
        id,
      ]);
      touched = true;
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
    if (touched) {
      clearTombstoneTx(db, "task", id);
    }
  });
}

function cleanCustomReminderOffsets(offsets: number[]): number[] {
  return Array.from(
    new Set(
      offsets
        .map((v) => Math.floor(v))
        .filter((v) => Number.isFinite(v) && v >= 60 && v <= 2_592_000),
    ),
  )
    .sort((a, b) => b - a)
    .slice(0, 10);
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
  db.runSync("DELETE FROM task_reminders WHERE task_id = ?", [taskId]);
  if (dueAtUtc == null || mode === "none") return;
  const clampedCount = Math.max(0, Math.min(10, Math.floor(count)));
  const clampedSpacing = Math.max(60, Math.min(604_800, Math.floor(spacingSec)));
  const cleanedOffsets = cleanCustomReminderOffsets(customOffsets);
  const offsets = computeReminderOffsetsSec(
    mode,
    clampedCount,
    clampedSpacing,
    remindAtDue,
    cleanedOffsets,
  );
  for (const off of offsets) {
    const fireAt = dueAtUtc - off;
    if (fireAt > nowUtc - 30) {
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
  const effectiveMode: ReminderMode = dueAtUtc == null ? "none" : reminderMode;
  const clampedCount = Math.max(0, Math.min(10, Math.floor(reminderCount)));
  const clampedSpacing = Math.max(60, Math.min(604_800, Math.floor(reminderSpacingSec)));
  const cleanedOffsets = cleanCustomReminderOffsets(reminderOffsetsSec);

  db.withTransactionSync(() => {
    db.runSync(
      `UPDATE tasks
       SET due_at_utc = ?, reminder_mode = ?, reminder_count = ?, reminder_spacing_sec = ?, remind_at_due = ?, reminder_offsets_json = ?, updated_at_utc = MAX(?, updated_at_utc + 1)
       WHERE id = ?`,
      [
        dueAtUtc,
        effectiveMode,
        clampedCount,
        clampedSpacing,
        remindAtDue ? 1 : 0,
        JSON.stringify(cleanedOffsets),
        nowUtc,
        id,
      ],
    );
    clearTombstoneTx(db, "task", id);
    const row = db.getFirstSync<{ status: TaskStatus }>("SELECT status FROM tasks WHERE id = ?", [
      id,
    ]);
    if (row?.status === "done" || row?.status === "archived") {
      db.runSync("DELETE FROM task_reminders WHERE task_id = ?", [id]);
      return;
    }
    rebuildRemindersTx(
      db,
      id,
      dueAtUtc,
      effectiveMode,
      clampedCount,
      clampedSpacing,
      remindAtDue,
      cleanedOffsets,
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
  const db = getDb();
  const nowUtc = Math.floor(Date.now() / 1000);
  const deviceId = getOrCreateDeviceId();
  db.withTransactionSync(() => {
    const last = db.getFirstSync<{ updated_at_utc: number }>(
      "SELECT updated_at_utc FROM tasks WHERE id = ?",
      [id],
    );
    if (last) {
      db.runSync("DELETE FROM tasks WHERE id = ?", [id]);
      recordTombstoneTx(db, "task", id, Math.max(nowUtc, last.updated_at_utc), deviceId);
    }
  });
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
): {
  taskId: string;
  taskTitle: string;
  dueAtUtc: number;
  isAtDue: boolean;
  isOverdueCatchup: boolean;
  remainingSec: number;
}[] {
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
    isOverdueCatchup: boolean;
    remainingSec: number;
  }[] = [];

  const byTask = new Map<string, typeof rows>();
  for (const r of rows) {
    if (inFocus && holdEarly && r.offset_sec > 0) continue;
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
      const remaining = latest.due_at_utc - nowUtc;
      fired.push({
        taskId: latest.task_id,
        taskTitle: latest.title,
        dueAtUtc: latest.due_at_utc,
        isAtDue: latest.offset_sec <= 0 || remaining <= 60,
        isOverdueCatchup: remaining < -60,
        remainingSec: Math.max(0, remaining),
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
  const pattern = rule.titlePattern && rule.titlePattern.trim().length > 0 ? rule.titlePattern : null;
  if (pattern) {
    try {
      new RegExp(pattern);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid title regex "${pattern}": ${msg}`);
    }
  }
  if (rule.id > 0) {
    db.runSync(
      "UPDATE app_rules SET app_exe = ?, title_pattern = ?, display_label = ?, classification = ?, priority = ? WHERE id = ?",
      [exe, pattern, rule.displayLabel, rule.classification, rule.priority, rule.id],
    );
    return { ...rule, appExe: exe, titlePattern: pattern };
  }
  const res = db.runSync(
    "INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority) VALUES (?, ?, ?, ?, ?)",
    [exe, pattern, rule.displayLabel, rule.classification, rule.priority],
  );
  return { ...rule, id: res.lastInsertRowId, appExe: exe, titlePattern: pattern };
}

export function setDefaultAppClassification(
  appExe: string,
  displayLabel: string | null,
  classification: Classification,
): void {
  const db = getDb();
  const exe = appExe.trim().toLowerCase();
  const trimmedLabel = displayLabel?.trim() || null;

  db.withTransactionSync(() => {
    const labelRule = trimmedLabel
      ? db.getFirstSync<{ id: number }>(
          `SELECT id FROM app_rules
           WHERE (app_exe = ? OR app_exe = '*') AND display_label = ?
           ORDER BY CASE WHEN app_exe = ? THEN 0 ELSE 1 END, priority DESC, id ASC
           LIMIT 1`,
          [exe, trimmedLabel, exe],
        )
      : null;

    if (labelRule) {
      db.runSync("UPDATE app_rules SET classification = ? WHERE id = ?", [
        classification,
        labelRule.id,
      ]);
      return;
    }

    const existing = db.getFirstSync<{ id: number }>(
      "SELECT id FROM app_rules WHERE app_exe = ? AND title_pattern IS NULL LIMIT 1",
      [exe],
    );
    if (existing) {
      db.runSync(
        "UPDATE app_rules SET classification = ?, display_label = COALESCE(?, display_label) WHERE id = ?",
        [classification, trimmedLabel, existing.id],
      );
    } else {
      db.runSync(
        "INSERT INTO app_rules (app_exe, title_pattern, display_label, classification, priority) VALUES (?, NULL, ?, ?, 60)",
        [exe, trimmedLabel, classification],
      );
    }
  });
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
  isGame = false,
): { appName: string; classification: Classification } {
  const lower = pkg.trim().toLowerCase();
  const pretty =
    fallbackLabel?.trim() ||
    lower
      .split(".")
      .pop()
      ?.replace(/^./, (c) => c.toUpperCase()) ||
    lower;

  const sorted = [...rules].sort((a, b) => b.priority - a.priority || a.id - b.id);

  // 1) Exact native non-browser rule (priority > 10)
  const nativeMatch = sorted.find(
    (r) => r.appExe === lower && !r.titlePattern && r.priority > 10,
  );
  if (nativeMatch) {
    return {
      appName: nativeMatch.displayLabel || pretty,
      classification: nativeMatch.classification,
    };
  }

  // 2) Exact package rule without title pattern (explicit rule overrides game heuristic)
  const exactMatch = sorted.find((r) => r.appExe === lower && !r.titlePattern);
  if (exactMatch) {
    return {
      appName: exactMatch.displayLabel || pretty,
      classification: exactMatch.classification,
    };
  }

  // 3) Android game category defaults to distracting unless overridden by an exact rule above
  if (isGame) {
    return { appName: pretty, classification: "distracting" };
  }

  // 4) Fallback wildcard rule without title pattern
  const wildcardMatch = sorted.find((r) => r.appExe === "*" && !r.titlePattern);
  if (wildcardMatch) {
    return {
      appName: wildcardMatch.displayLabel || pretty,
      classification: wildcardMatch.classification,
    };
  }

  // 5) Pretty fallback label (neutral)
  return { appName: pretty, classification: "neutral" };
}

// --- Checkpoint CRUD ---

export function saveCheckpoint(stateJson: string): void {
  const nowUtc = Math.floor(Date.now() / 1000);
  getDb().runSync(
    `INSERT INTO active_checkpoint (id, state_json, updated_at_utc)
     VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json, updated_at_utc = excluded.updated_at_utc`,
    [stateJson, nowUtc],
  );
}

export function loadCheckpoint(): { stateJson: string; updatedAtUtc: number } | null {
  const row = getDb().getFirstSync<{ state_json: string; updated_at_utc: number }>(
    "SELECT state_json, updated_at_utc FROM active_checkpoint WHERE id = 1",
  );
  if (!row) return null;
  return { stateJson: row.state_json, updatedAtUtc: row.updated_at_utc };
}

export function clearCheckpoint(): void {
  getDb().runSync("DELETE FROM active_checkpoint WHERE id = 1");
}

// --- Sessions & Rollups ---

const DEEP_SPAN_MIN_SEC = 1200;

function computeSessionStats(params: {
  plannedSec: number | null;
  activeSec: number;
  overtimeSec: number;
  pauseCount: number;
  outcome: "completed" | "extended" | "abandoned" | "skipped";
  segments: SessionSegmentRecord[];
  activities: ActivityEventRecord[];
}): {
  deepSec: number;
  longestSpanSec: number;
  contextSwitches: number;
  qualityScore: number;
} {
  const totalWork = Math.max(0, params.activeSec + params.overtimeSec);
  const usedAppTracking = params.activities.length > 0;

  let deepSec = 0;
  let longestSpanSec = 0;
  let contextSwitches = 0;
  let purityScore = 100;

  if (usedAppTracking) {
    const sorted = [...params.activities].sort((a, b) => a.startedAtUtc - b.startedAtUtc);
    const spans: number[] = [];
    let currentSpan = 0;
    let lastEnd: number | null = null;
    let prevExe: string | null = null;
    let switches = 0;
    let focusedOrNeutral = 0;
    let totalAct = 0;

    for (const act of sorted) {
      if (act.durationSec <= 0) continue;
      totalAct += act.durationSec;

      if (act.durationSec >= 2) {
        if (prevExe != null && prevExe !== act.appExe) {
          switches += 1;
        }
        prevExe = act.appExe;
      }

      if (lastEnd != null && act.startedAtUtc - lastEnd > 60 && currentSpan > 0) {
        spans.push(currentSpan);
        currentSpan = 0;
      }

      if (act.classification === "distracting") {
        if (currentSpan > 0) {
          spans.push(currentSpan);
          currentSpan = 0;
        }
      } else {
        focusedOrNeutral += act.durationSec;
        currentSpan += act.durationSec;
      }
      lastEnd = act.startedAtUtc + act.durationSec;
    }
    if (currentSpan > 0) spans.push(currentSpan);

    deepSec = spans.filter((sp) => sp >= DEEP_SPAN_MIN_SEC).reduce((a, b) => a + b, 0);
    longestSpanSec = spans.reduce((m, sp) => Math.max(m, sp), 0);
    contextSwitches = switches;
    purityScore = totalAct > 0 ? (focusedOrNeutral / totalAct) * 100 : 100;
  } else {
    const spans: number[] = [];
    let currentSpan = 0;
    for (const seg of params.segments) {
      if (seg.segmentType === "active" || seg.segmentType === "overtime") {
        currentSpan += Math.max(0, seg.durationSec);
      } else if (currentSpan > 0) {
        spans.push(currentSpan);
        currentSpan = 0;
      }
    }
    if (currentSpan > 0) spans.push(currentSpan);
    if (spans.length === 0 && totalWork > 0) {
      spans.push(totalWork);
    }
    deepSec = spans.filter((sp) => sp >= DEEP_SPAN_MIN_SEC).reduce((a, b) => a + b, 0);
    longestSpanSec = spans.reduce((m, sp) => Math.max(m, sp), 0);
  }

  let completionScore: number;
  if (params.outcome === "completed" || params.outcome === "extended") {
    completionScore = 100;
  } else if (params.plannedSec != null && params.plannedSec > 0) {
    completionScore = Math.min(1, Math.max(0, totalWork / params.plannedSec)) * 85;
  } else {
    completionScore = Math.min(1, Math.max(0.2, totalWork / 1500)) * 100;
  }

  const spanRatio =
    totalWork > 0 ? Math.min(1, Math.max(0, longestSpanSec / totalWork)) * 100 : 0;
  const continuityScore = Math.max(
    0,
    Math.min(100, spanRatio - Math.min(20, params.pauseCount * 4)),
  );

  const switchesPer30m = contextSwitches / (Math.max(60, totalWork) / 1800);
  const switchingScore =
    switchesPer30m <= 8
      ? 100
      : Math.max(0, Math.min(100, 100 - (switchesPer30m - 8) * 3.5));

  const score = usedAppTracking
    ? 0.25 * completionScore +
      0.35 * purityScore +
      0.25 * continuityScore +
      0.15 * switchingScore
    : 0.45 * completionScore + 0.35 * continuityScore + 0.20 * 80;

  const qualityScore = Math.round(Math.max(0, Math.min(100, score)) * 10) / 10;
  return { deepSec, longestSpanSec, contextSwitches, qualityScore };
}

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
  segments?: SessionSegmentRecord[];
  sourceDeviceId?: string | null;
  sourcePlatform?: SyncPlatform | null;
  pickupCount?: number | null;
}): { deepSec: number; localDate: string } {
  const db = getDb();
  const dt = new Date(params.startedAtUtc * 1000);
  const localDate = localDateStr(dt);
  const localHour = dt.getHours();
  const localDow = (dt.getDay() + 6) % 7;
  const nowUtc = Math.floor(Date.now() / 1000);
  const sourceDeviceId =
    params.sourceDeviceId !== undefined ? params.sourceDeviceId : getOrCreateDeviceId();
  const sourcePlatform: SyncPlatform | null =
    params.sourcePlatform !== undefined ? params.sourcePlatform : "android";

  const totalWork = Math.max(0, params.activeSec + params.overtimeSec);
  const segmentsToInsert: SessionSegmentRecord[] =
    params.segments && params.segments.length > 0
      ? params.segments.filter((seg) => seg.durationSec > 0)
      : [
          ...(params.activeSec > 0
            ? [
                {
                  taskId: params.kind === "focus" ? params.taskId : null,
                  segmentType: "active" as const,
                  startedAtUtc: params.startedAtUtc,
                  endedAtUtc: Math.min(params.endedAtUtc, params.startedAtUtc + params.activeSec),
                  durationSec: params.activeSec,
                },
              ]
            : []),
          ...(params.overtimeSec > 0
            ? [
                {
                  taskId: params.kind === "focus" ? params.taskId : null,
                  segmentType: "overtime" as const,
                  startedAtUtc: Math.min(
                    params.endedAtUtc,
                    params.startedAtUtc + params.activeSec,
                  ),
                  endedAtUtc: params.endedAtUtc,
                  durationSec: params.overtimeSec,
                },
              ]
            : []),
        ];

  let deepSec = 0;
  let longestSpanSec = 0;
  let contextSwitches = 0;
  let qualityScore: number | null = null;

  if (params.kind === "focus" && totalWork > 0) {
    const stats = computeSessionStats({
      plannedSec: params.plannedSec,
      activeSec: params.activeSec,
      overtimeSec: params.overtimeSec,
      pauseCount: params.pauseCount,
      outcome: params.outcome,
      segments: segmentsToInsert,
      activities: params.activities,
    });
    deepSec = stats.deepSec;
    longestSpanSec = stats.longestSpanSec;
    contextSwitches = stats.contextSwitches;
    qualityScore = stats.qualityScore;
  }

  db.withTransactionSync(() => {
    const safePresetId =
      params.presetId &&
      db.getFirstSync<{ id: string }>("SELECT id FROM presets WHERE id = ?", [params.presetId])
        ? params.presetId
        : null;

    db.runSync(
      `INSERT INTO sessions (
        id, kind, mode, preset_id, cycle_group_id, round_index, planned_sec,
        active_sec, overtime_sec, paused_sec, pause_count, idle_trimmed_sec,
        outcome, subjective_feel, quality_score, deep_sec, longest_span_sec,
        context_switches, started_at_utc, ended_at_utc, local_date, local_hour, local_dow,
        updated_at_utc, source_device_id, source_platform, pickup_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        params.id,
        params.kind,
        params.mode,
        safePresetId,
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
        nowUtc,
        sourceDeviceId,
        sourcePlatform,
        params.pickupCount ?? null,
      ],
    );

    const validTaskCache = new Map<string, boolean>();
    const hasTask = (taskId: string | null): string | null => {
      if (!taskId) return null;
      let ok = validTaskCache.get(taskId);
      if (ok === undefined) {
        ok = db.getFirstSync<{ id: string }>("SELECT id FROM tasks WHERE id = ?", [taskId]) != null;
        validTaskCache.set(taskId, ok);
      }
      return ok ? taskId : null;
    };

    for (const seg of segmentsToInsert) {
      db.runSync(
        `INSERT INTO session_segments (session_id, task_id, segment_type, started_at_utc, ended_at_utc, duration_sec)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          params.id,
          hasTask(seg.taskId),
          seg.segmentType,
          seg.startedAtUtc,
          seg.endedAtUtc,
          seg.durationSec,
        ],
      );
    }

    for (const act of params.activities) {
      if (act.durationSec <= 0) continue;
      db.runSync(
        `INSERT INTO activity_events (session_id, app_exe, app_name, title_hint, classification, started_at_utc, duration_sec, source_platform)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          params.id,
          act.appExe,
          act.appName,
          act.titleHint ?? null,
          act.classification,
          act.startedAtUtc,
          act.durationSec,
          act.sourcePlatform ?? sourcePlatform,
        ],
      );
    }

    clearTombstoneTx(db, "session", params.id);
    db.runSync("DELETE FROM active_checkpoint WHERE id = 1");
    recomputeDailyRollupTx(db, localDate);
  });
  return { deepSec, localDate };
}

export function setSessionSubjectiveFeel(sessionId: string, feel: 1 | 2 | 3): void {
  const nowUtc = Math.floor(Date.now() / 1000);
  getDb().runSync("UPDATE sessions SET subjective_feel = ?, updated_at_utc = MAX(?, updated_at_utc + 1) WHERE id = ?", [
    feel,
    nowUtc,
    sessionId,
  ]);
}

export function deleteSession(sessionId: string): void {
  const db = getDb();
  const nowUtc = Math.floor(Date.now() / 1000);
  const deviceId = getOrCreateDeviceId();
  const row = db.getFirstSync<{ local_date: string }>(
    "SELECT local_date FROM sessions WHERE id = ?",
    [sessionId],
  );
  db.withTransactionSync(() => {
    const last = db.getFirstSync<{ updated_at_utc: number }>(
      "SELECT updated_at_utc FROM sessions WHERE id = ?",
      [sessionId],
    );
    if (last) {
      db.runSync("DELETE FROM sessions WHERE id = ?", [sessionId]);
      recordTombstoneTx(db, "session", sessionId, Math.max(nowUtc, last.updated_at_utc), deviceId);
    }
    if (row) recomputeDailyRollupTx(db, row.local_date);
  });
}

interface TimeInterval {
  start: number;
  end: number;
}

function unionIntervalSec(intervals: TimeInterval[]): number {
  if (intervals.length === 0) return 0;
  const sorted = intervals
    .filter((iv) => iv.end > iv.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  if (sorted.length === 0) return 0;

  let total = 0;
  let curStart = sorted[0].start;
  let curEnd = sorted[0].end;
  for (let i = 1; i < sorted.length; i++) {
    const iv = sorted[i];
    if (iv.start <= curEnd) {
      if (iv.end > curEnd) curEnd = iv.end;
    } else {
      total += curEnd - curStart;
      curStart = iv.start;
      curEnd = iv.end;
    }
  }
  total += curEnd - curStart;
  return total;
}

function recomputeDailyRollupTx(db: ReturnType<typeof getDb>, localDate: string): void {
  const countRow = db.getFirstSync<{ c: number }>(
    "SELECT COUNT(*) as c FROM sessions WHERE local_date = ?",
    [localDate],
  );
  if (!countRow || countRow.c === 0) {
    db.runSync("DELETE FROM daily_rollups WHERE local_date = ?", [localDate]);
    return;
  }

  const agg = db.getFirstSync<{
    break_sec: number;
    sessions_completed: number;
    sessions_abandoned: number;
    avg_quality: number | null;
    min_start_utc: number | null;
  }>(
    `SELECT
       COALESCE(SUM(CASE WHEN kind != 'focus' THEN active_sec ELSE 0 END), 0) AS break_sec,
       COALESCE(SUM(CASE WHEN kind = 'focus' AND outcome IN ('completed', 'extended') THEN 1 ELSE 0 END), 0) AS sessions_completed,
       COALESCE(SUM(CASE WHEN kind = 'focus' AND outcome = 'abandoned' THEN 1 ELSE 0 END), 0) AS sessions_abandoned,
       AVG(CASE WHEN kind = 'focus' THEN quality_score ELSE NULL END) AS avg_quality,
       MIN(CASE WHEN kind = 'focus' THEN started_at_utc ELSE NULL END) AS min_start_utc
     FROM sessions WHERE local_date = ?`,
    [localDate],
  );

  const focusSessions = db.getAllSync<{
    id: string;
    active_sec: number;
    overtime_sec: number;
    deep_sec: number;
    started_at_utc: number;
  }>(
    `SELECT id, active_sec, overtime_sec, deep_sec, started_at_utc
     FROM sessions
     WHERE local_date = ? AND kind = 'focus'
     ORDER BY started_at_utc ASC`,
    [localDate],
  );

  const segRows = db.getAllSync<{
    session_id: string;
    started_at_utc: number;
    ended_at_utc: number;
  }>(
    `SELECT seg.session_id, seg.started_at_utc, seg.ended_at_utc
     FROM session_segments seg
     JOIN sessions s ON s.id = seg.session_id
     WHERE s.local_date = ? AND s.kind = 'focus' AND seg.segment_type IN ('active', 'overtime')
     ORDER BY seg.started_at_utc ASC`,
    [localDate],
  );

  const segsBySession = new Map<string, TimeInterval[]>();
  for (const seg of segRows) {
    if (seg.ended_at_utc <= seg.started_at_utc) continue;
    const list = segsBySession.get(seg.session_id) ?? [];
    list.push({ start: seg.started_at_utc, end: seg.ended_at_utc });
    segsBySession.set(seg.session_id, list);
  }

  interface FocusSpanEntry {
    activeSec: number;
    deepSec: number;
    intervals: TimeInterval[];
    spanStart: number;
    spanEnd: number;
  }

  const entries: FocusSpanEntry[] = focusSessions.map((s) => {
    const workTotal = Math.max(0, s.active_sec + s.overtime_sec);
    const segIvs = segsBySession.get(s.id);
    const intervals: TimeInterval[] =
      segIvs && segIvs.length > 0
        ? segIvs
        : workTotal > 0
          ? [{ start: s.started_at_utc, end: s.started_at_utc + workTotal }]
          : [];
    const spanStart =
      intervals.length > 0
        ? intervals.reduce((m, iv) => Math.min(m, iv.start), intervals[0].start)
        : s.started_at_utc;
    const spanEnd =
      intervals.length > 0
        ? intervals.reduce((m, iv) => Math.max(m, iv.end), intervals[0].end)
        : s.started_at_utc + workTotal;
    return {
      activeSec: workTotal,
      deepSec: Math.max(0, s.deep_sec),
      intervals,
      spanStart,
      spanEnd,
    };
  });

  entries.sort((a, b) => a.spanStart - b.spanStart || a.spanEnd - b.spanEnd);

  let focusSec = 0;
  let deepSec = 0;
  let cluster: FocusSpanEntry[] = [];
  let clusterMaxEnd = 0;

  const flushCluster = (items: FocusSpanEntry[]) => {
    if (items.length === 0) return;
    if (items.length === 1) {
      const only = items[0];
      focusSec += only.activeSec;
      deepSec += Math.min(only.activeSec, only.deepSec);
      return;
    }
    const clusterFocus = unionIntervalSec(items.flatMap((it) => it.intervals));
    const deepIntervals = items
      .filter((it) => it.deepSec > 0)
      .flatMap((it) => it.intervals);
    const deepUnion = unionIntervalSec(deepIntervals);
    const rawDeepSum = items.reduce((acc, it) => acc + it.deepSec, 0);
    focusSec += clusterFocus;
    deepSec += Math.min(clusterFocus, deepUnion, rawDeepSum);
  };

  for (const entry of entries) {
    if (cluster.length === 0) {
      cluster = [entry];
      clusterMaxEnd = entry.spanEnd;
    } else if (entry.spanStart < clusterMaxEnd) {
      cluster.push(entry);
      if (entry.spanEnd > clusterMaxEnd) clusterMaxEnd = entry.spanEnd;
    } else {
      flushCluster(cluster);
      cluster = [entry];
      clusterMaxEnd = entry.spanEnd;
    }
  }
  flushCluster(cluster);

  const dist = db.getFirstSync<{ d: number }>(
    `SELECT COALESCE(SUM(a.duration_sec), 0) AS d
     FROM activity_events a
     JOIN sessions s ON s.id = a.session_id
     WHERE s.local_date = ? AND s.kind = 'focus' AND a.classification = 'distracting'`,
    [localDate],
  );

  let firstMinute: number | null = null;
  if (agg?.min_start_utc != null) {
    const dt = new Date(agg.min_start_utc * 1000);
    firstMinute = dt.getHours() * 60 + dt.getMinutes();
  }

  db.runSync(
    `INSERT INTO daily_rollups (local_date, focus_sec, deep_sec, break_sec, sessions_completed, sessions_abandoned, avg_quality, first_session_minute_of_day, distracted_sec)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(local_date) DO UPDATE SET
       focus_sec = excluded.focus_sec,
       deep_sec = excluded.deep_sec,
       break_sec = excluded.break_sec,
       sessions_completed = excluded.sessions_completed,
       sessions_abandoned = excluded.sessions_abandoned,
       avg_quality = excluded.avg_quality,
       first_session_minute_of_day = excluded.first_session_minute_of_day,
       distracted_sec = excluded.distracted_sec`,
    [
      localDate,
      focusSec,
      deepSec,
      agg?.break_sec ?? 0,
      agg?.sessions_completed ?? 0,
      agg?.sessions_abandoned ?? 0,
      agg?.avg_quality ?? null,
      firstMinute,
      dist?.d ?? 0,
    ],
  );
}

/** The longest focus session of a day, leaving one out. */
export function getLongestFocusSec(localDate: string, exceptId: string): number {
  const row = getDb().getFirstSync<{ sec: number }>(
    `SELECT COALESCE(MAX(active_sec + overtime_sec), 0) AS sec FROM sessions
     WHERE kind = 'focus' AND local_date = ? AND id <> ?`,
    [localDate, exceptId],
  );
  return row?.sec ?? 0;
}

export function getCycleFocusSec(cycleGroupId: string): number {
  const row = getDb().getFirstSync<{ sec: number }>(
    `SELECT COALESCE(SUM(active_sec + overtime_sec), 0) AS sec FROM sessions
     WHERE kind = 'focus' AND cycle_group_id = ?`,
    [cycleGroupId],
  );
  return row?.sec ?? 0;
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
    totalTrackedSec > 0 ? ((focusedSec + neutralSec) / totalTrackedSec) * 100 : 0;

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
    source_platform: SyncPlatform | null;
    pickup_count: number | null;
  }>(
    `SELECT s.id, s.kind, s.mode,
            (SELECT t.title FROM session_segments seg JOIN tasks t ON t.id = seg.task_id WHERE seg.session_id = s.id LIMIT 1) AS task_title,
            s.active_sec, s.overtime_sec, s.quality_score, s.deep_sec, s.outcome,
            s.started_at_utc, s.ended_at_utc, s.local_date, s.source_platform, s.pickup_count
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
    sourcePlatform: r.source_platform ?? null,
    pickupCount: r.pickup_count,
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

// --- LAN Sync Metadata, Paired Devices & Delta Merge ---

export function getOrCreateDeviceId(): string {
  const db = getDb();
  const row = db.getFirstSync<{ value: string }>(
    "SELECT value FROM sync_meta WHERE key = 'device_id'",
  );
  if (row && row.value.trim().length > 0) {
    return row.value.trim();
  }
  const id = `dev_${generateId()}`;
  db.runSync(
    "INSERT INTO sync_meta (key, value) VALUES ('device_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [id],
  );
  return id;
}

export function getSyncDeviceName(): string {
  const row = getDb().getFirstSync<{ value: string }>(
    "SELECT value FROM sync_meta WHERE key = 'device_name'",
  );
  return row && row.value.trim().length > 0 ? row.value.trim() : "Android";
}

export function setSyncDeviceName(name: string): string {
  const clean = name.trim() || "Android";
  getDb().runSync(
    "INSERT INTO sync_meta (key, value) VALUES ('device_name', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [clean],
  );
  return clean;
}

/** Whether to keep the computer's connection open in the background. This phone only, so not synced. */
export function getStayConnected(): boolean {
  const row = getDb().getFirstSync<{ value: string }>("SELECT value FROM sync_meta WHERE key = 'stay_connected'");
  return row?.value !== "0";
}

export function setStayConnected(enabled: boolean): void {
  getDb().runSync(
    "INSERT INTO sync_meta (key, value) VALUES ('stay_connected', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [enabled ? "1" : "0"],
  );
}

export function getPhoneDistractionGuard(): boolean {
  const fromSetting = getDb().getFirstSync<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'phone_distraction_guard'",
  );
  if (fromSetting) {
    const v = fromSetting.value.trim().toLowerCase();
    return v !== "false" && v !== "0";
  }
  const row = getDb().getFirstSync<{ value: string }>(
    "SELECT value FROM sync_meta WHERE key = 'phone_distraction_guard'",
  );
  if (!row) return true;
  const v = row.value.trim().toLowerCase();
  return v !== "0" && v !== "false";
}

export function setPhoneDistractionGuard(enabled: boolean): void {
  const db = getDb();
  const nowUtc = Math.floor(Date.now() / 1000);
  db.withTransactionSync(() => {
    const prev = db.getFirstSync<{ updated_at_utc: number }>(
      "SELECT updated_at_utc FROM sync_setting_timestamps WHERE key = 'phone_distraction_guard'",
    );
    const ts = Math.max(nowUtc, (prev?.updated_at_utc ?? 0) + 1);
    db.runSync(
      "INSERT INTO settings (key, value) VALUES ('phone_distraction_guard', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [enabled ? "true" : "false"],
    );
    db.runSync(
      "INSERT INTO sync_setting_timestamps (key, updated_at_utc) VALUES ('phone_distraction_guard', ?) ON CONFLICT(key) DO UPDATE SET updated_at_utc = excluded.updated_at_utc",
      [ts],
    );
    db.runSync(
      "INSERT INTO sync_meta (key, value) VALUES ('phone_distraction_guard', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [enabled ? "1" : "0"],
    );
  });
}

interface PairedDeviceRow {
  device_id: string;
  name: string;
  platform: SyncPlatform;
  shared_key_b64: string;
  last_host: string | null;
  last_port: number | null;
  last_synced_at_utc: number;
  created_at_utc: number;
}

function mapPairedDevice(r: PairedDeviceRow): PairedDeviceInfo {
  return {
    deviceId: r.device_id,
    name: r.name,
    platform: r.platform,
    sharedKeyB64: r.shared_key_b64,
    lastHost: r.last_host,
    lastPort: r.last_port,
    lastSyncedAtUtc: r.last_synced_at_utc,
    createdAtUtc: r.created_at_utc,
  };
}

export function listPairedDevices(): PairedDeviceInfo[] {
  const rows = getDb().getAllSync<PairedDeviceRow>(
    "SELECT * FROM paired_devices ORDER BY last_synced_at_utc DESC, created_at_utc DESC",
  );
  return rows.map(mapPairedDevice);
}

export function getPrimaryPairedDevice(): PairedDeviceInfo | null {
  const row = getDb().getFirstSync<PairedDeviceRow>(
    "SELECT * FROM paired_devices ORDER BY last_synced_at_utc DESC, created_at_utc DESC LIMIT 1",
  );
  return row ? mapPairedDevice(row) : null;
}

export function upsertPairedDevice(device: PairedDeviceInfo): void {
  getDb().runSync(
    `INSERT INTO paired_devices (
       device_id, name, platform, shared_key_b64, last_host, last_port, last_synced_at_utc, created_at_utc
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(device_id) DO UPDATE SET
       name = excluded.name,
       platform = excluded.platform,
       shared_key_b64 = excluded.shared_key_b64,
       last_host = COALESCE(excluded.last_host, paired_devices.last_host),
       last_port = COALESCE(excluded.last_port, paired_devices.last_port),
       last_synced_at_utc = MAX(paired_devices.last_synced_at_utc, excluded.last_synced_at_utc)`,
    [
      device.deviceId,
      device.name,
      device.platform,
      device.sharedKeyB64,
      device.lastHost,
      device.lastPort,
      device.lastSyncedAtUtc,
      device.createdAtUtc,
    ],
  );
}

export function updatePairedDeviceSync(
  deviceId: string,
  host: string | null,
  port: number | null,
  syncedAtUtc: number,
): void {
  getDb().runSync(
    `UPDATE paired_devices
     SET last_host = COALESCE(?, last_host),
         last_port = COALESCE(?, last_port),
         last_synced_at_utc = ?
     WHERE device_id = ?`,
    [host, port, syncedAtUtc, deviceId],
  );
}

export function deletePairedDevice(deviceId: string): PairedDeviceInfo | null {
  const db = getDb();
  const row = db.getFirstSync<PairedDeviceRow>(
    "SELECT * FROM paired_devices WHERE device_id = ?",
    [deviceId],
  );
  if (!row) return null;
  db.runSync("DELETE FROM paired_devices WHERE device_id = ?", [deviceId]);
  return mapPairedDevice(row);
}

export function collectDeltaSince(sinceUtc: number): SyncDeltaBatch {
  const db = getDb();
  const serverNowUtc = Math.floor(Date.now() / 1000);
  const cutoff = sinceUtc <= 0 ? 1 : Math.max(1, sinceUtc - 120);

  const taskRows = db.getAllSync<{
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
    updated_at_utc: number;
  }>("SELECT * FROM tasks WHERE updated_at_utc >= ? ORDER BY updated_at_utc ASC", [cutoff]);

  const tasks: SyncTaskRow[] = taskRows.map((r) => {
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
      dueAtUtc: r.due_at_utc,
      reminderMode: r.reminder_mode ?? "none",
      reminderCount: r.reminder_count ?? 0,
      reminderSpacingSec: r.reminder_spacing_sec ?? 1800,
      remindAtDue: r.remind_at_due !== 0,
      reminderOffsetsSec: offsets,
      updatedAtUtc: r.updated_at_utc,
    };
  });

  const presetRows = db.getAllSync<{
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
    updated_at_utc: number;
  }>("SELECT * FROM presets WHERE updated_at_utc >= ? ORDER BY sort_order ASC, id ASC", [cutoff]);

  const presets: SyncPresetRow[] = presetRows.map((r) => ({
    preset: {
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
    },
    updatedAtUtc: r.updated_at_utc,
  }));

  const sessionRows = db.getAllSync<{
    id: string;
    kind: SessionKind;
    mode: TimerMode;
    preset_id: string | null;
    cycle_group_id: string | null;
    round_index: number | null;
    planned_sec: number | null;
    active_sec: number;
    overtime_sec: number;
    paused_sec: number;
    pause_count: number;
    idle_trimmed_sec: number;
    outcome: string;
    subjective_feel: number | null;
    quality_score: number | null;
    deep_sec: number;
    longest_span_sec: number;
    context_switches: number;
    started_at_utc: number;
    ended_at_utc: number;
    local_date: string;
    local_hour: number;
    local_dow: number;
    updated_at_utc: number;
    source_device_id: string | null;
    source_platform: SyncPlatform | null;
    pickup_count: number | null;
  }>("SELECT * FROM sessions WHERE updated_at_utc >= ? ORDER BY started_at_utc ASC", [cutoff]);

  const sessions: SyncSessionBundle[] = sessionRows.map((r) => {
    const segRows = db.getAllSync<{
      id: number;
      session_id: string;
      task_id: string | null;
      segment_type: "active" | "paused" | "idle" | "overtime";
      started_at_utc: number;
      ended_at_utc: number;
      duration_sec: number;
    }>(
      "SELECT id, session_id, task_id, segment_type, started_at_utc, ended_at_utc, duration_sec FROM session_segments WHERE session_id = ? ORDER BY started_at_utc ASC",
      [r.id],
    );

    const actRows = db.getAllSync<{
      id: number;
      session_id: string;
      app_exe: string;
      app_name: string;
      title_hint: string | null;
      classification: Classification;
      started_at_utc: number;
      duration_sec: number;
      source_platform: SyncPlatform | null;
    }>(
      "SELECT id, session_id, app_exe, app_name, title_hint, classification, started_at_utc, duration_sec, source_platform FROM activity_events WHERE session_id = ? ORDER BY started_at_utc ASC",
      [r.id],
    );

    const session: SyncSessionRow = {
      id: r.id,
      kind: r.kind,
      mode: r.mode,
      presetId: r.preset_id,
      cycleGroupId: r.cycle_group_id,
      roundIndex: r.round_index,
      plannedSec: r.planned_sec,
      activeSec: r.active_sec,
      overtimeSec: r.overtime_sec,
      pausedSec: r.paused_sec,
      pauseCount: r.pause_count,
      idleTrimmedSec: r.idle_trimmed_sec,
      outcome: r.outcome,
      subjectiveFeel: r.subjective_feel,
      qualityScore: r.quality_score,
      deepSec: r.deep_sec,
      longestSpanSec: r.longest_span_sec,
      contextSwitches: r.context_switches,
      startedAtUtc: r.started_at_utc,
      endedAtUtc: r.ended_at_utc,
      localDate: r.local_date,
      localHour: r.local_hour,
      localDow: r.local_dow,
      sourceDeviceId: r.source_device_id,
      sourcePlatform: r.source_platform,
      pickupCount: r.pickup_count,
    };

    return {
      session,
      updatedAtUtc: r.updated_at_utc,
      segments: segRows.map((seg) => ({
        id: seg.id,
        sessionId: seg.session_id,
        taskId: seg.task_id,
        segmentType: seg.segment_type,
        startedAtUtc: seg.started_at_utc,
        endedAtUtc: seg.ended_at_utc,
        durationSec: seg.duration_sec,
      })),
      activities: actRows.map((act) => ({
        id: act.id,
        sessionId: act.session_id,
        appExe: act.app_exe,
        appName: act.app_name,
        titleHint: act.title_hint,
        classification: act.classification,
        startedAtUtc: act.started_at_utc,
        durationSec: act.duration_sec,
        sourcePlatform: act.source_platform,
      })),
    };
  });

  const settingRows = db.getAllSync<{
    key: string;
    value: string;
    updated_at_utc: number;
  }>(
    `SELECT st.key, s.value, st.updated_at_utc
     FROM sync_setting_timestamps st
     JOIN settings s ON s.key = st.key
     WHERE st.updated_at_utc >= ?`,
    [cutoff],
  );
  const sharedSettings: SyncSettingEntry[] = settingRows
    .filter((r) => SHARED_SETTING_KEY_SET.has(r.key))
    .map((r) => ({
      key: r.key,
      value: r.value,
      updatedAtUtc: r.updated_at_utc,
    }));

  const tombRows = db.getAllSync<{
    entity_type: SyncEntityType;
    entity_id: string;
    deleted_at_utc: number;
    device_id: string;
  }>(
    "SELECT entity_type, entity_id, deleted_at_utc, device_id FROM sync_tombstones WHERE deleted_at_utc >= ? ORDER BY deleted_at_utc ASC",
    [cutoff],
  );
  const tombstones: SyncTombstone[] = tombRows.map((r) => ({
    entityType: r.entity_type,
    entityId: r.entity_id,
    deletedAtUtc: r.deleted_at_utc,
    deviceId: r.device_id,
  }));

  return { serverNowUtc, tasks, presets, sessions, sharedSettings, tombstones };
}

export function applyDeltaBatch(batch: SyncDeltaBatch, nowUtc: number): ApplyDeltaResult {
  const db = getDb();
  let tasksApplied = 0;
  let presetsApplied = 0;
  let sessionsApplied = 0;
  let settingsApplied = 0;
  let tombstonesApplied = 0;
  let tasksDeleted = false;
  let presetsDeleted = false;
  let sessionsDeleted = false;
  const affectedDates = new Set<string>();

  db.withTransactionSync(() => {
    // 1. Apply tombstones
    for (const tomb of batch.tombstones ?? []) {
      if (tomb.entityType === "preset" && BUILTIN_PRESET_IDS.has(tomb.entityId)) {
        continue;
      }
      recordTombstoneTx(
        db,
        tomb.entityType,
        tomb.entityId,
        tomb.deletedAtUtc,
        tomb.deviceId || "remote",
      );

      if (tomb.entityType === "task") {
        const local = db.getFirstSync<{ updated_at_utc: number }>(
          "SELECT updated_at_utc FROM tasks WHERE id = ?",
          [tomb.entityId],
        );
        if (local && local.updated_at_utc <= tomb.deletedAtUtc) {
          db.runSync("DELETE FROM tasks WHERE id = ?", [tomb.entityId]);
          tombstonesApplied++;
          tasksDeleted = true;
        } else if (local && local.updated_at_utc > tomb.deletedAtUtc) {
          clearTombstoneTx(db, "task", tomb.entityId);
        }
      } else if (tomb.entityType === "preset") {
        const local = db.getFirstSync<{ updated_at_utc: number; is_default: number }>(
          "SELECT updated_at_utc, is_default FROM presets WHERE id = ?",
          [tomb.entityId],
        );
        if (local && local.updated_at_utc <= tomb.deletedAtUtc) {
          db.runSync("DELETE FROM presets WHERE id = ?", [tomb.entityId]);
          tombstonesApplied++;
          presetsDeleted = true;
          if (local.is_default === 1) {
            db.runSync("UPDATE presets SET is_default = 1 WHERE id = 'preset_25_5'");
          }
        } else if (local && local.updated_at_utc > tomb.deletedAtUtc) {
          clearTombstoneTx(db, "preset", tomb.entityId);
        }
      } else if (tomb.entityType === "session") {
        const local = db.getFirstSync<{ updated_at_utc: number; local_date: string }>(
          "SELECT updated_at_utc, local_date FROM sessions WHERE id = ?",
          [tomb.entityId],
        );
        if (local && local.updated_at_utc <= tomb.deletedAtUtc) {
          db.runSync("DELETE FROM sessions WHERE id = ?", [tomb.entityId]);
          affectedDates.add(local.local_date);
          tombstonesApplied++;
          sessionsDeleted = true;
        } else if (local && local.updated_at_utc > tomb.deletedAtUtc) {
          clearTombstoneTx(db, "session", tomb.entityId);
        }
      }
    }

    // 2. Apply presets (LWW vs local row and tombstones)
    for (const row of batch.presets ?? []) {
      const p = row.preset;
      const tomb = db.getFirstSync<{ deleted_at_utc: number }>(
        "SELECT deleted_at_utc FROM sync_tombstones WHERE entity_type = 'preset' AND entity_id = ?",
        [p.id],
      );
      if (tomb && tomb.deleted_at_utc >= row.updatedAtUtc) {
        continue;
      }
      const local = db.getFirstSync<{ updated_at_utc: number }>(
        "SELECT updated_at_utc FROM presets WHERE id = ?",
        [p.id],
      );
      if (local && local.updated_at_utc >= row.updatedAtUtc) {
        continue;
      }
      if (tomb) clearTombstoneTx(db, "preset", p.id);

      let effectiveIsDefault = false;
      if (p.isDefault) {
        const newerLocalDefault = db.getFirstSync<{ id: string }>(
          "SELECT id FROM presets WHERE is_default = 1 AND id != ? AND updated_at_utc > ? LIMIT 1",
          [p.id, row.updatedAtUtc],
        );
        if (!newerLocalDefault) {
          db.runSync("UPDATE presets SET is_default = 0 WHERE id != ?", [p.id]);
          effectiveIsDefault = true;
        }
      }

      const roundsBeforeLong = Math.max(2, Math.min(12, Math.round(p.roundsBeforeLong)));
      db.runSync(
        `INSERT INTO presets (
           id, name, mode, focus_sec, short_break_sec, long_break_sec,
           rounds_before_long, allow_overtime, is_default, sort_order, updated_at_utc
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           mode = excluded.mode,
           focus_sec = excluded.focus_sec,
           short_break_sec = excluded.short_break_sec,
           long_break_sec = excluded.long_break_sec,
           rounds_before_long = excluded.rounds_before_long,
           allow_overtime = excluded.allow_overtime,
           is_default = excluded.is_default,
           sort_order = excluded.sort_order,
           updated_at_utc = excluded.updated_at_utc`,
        [
          p.id,
          p.name.trim() || "Custom",
          p.mode,
          p.focusSec,
          p.shortBreakSec,
          p.longBreakSec,
          roundsBeforeLong,
          p.allowOvertime ? 1 : 0,
          effectiveIsDefault ? 1 : 0,
          p.sortOrder,
          row.updatedAtUtc,
        ],
      );
      presetsApplied++;
    }

    // 3. Apply tasks (LWW vs local row and tombstones) + rebuild reminders
    for (const t of batch.tasks ?? []) {
      const tomb = db.getFirstSync<{ deleted_at_utc: number }>(
        "SELECT deleted_at_utc FROM sync_tombstones WHERE entity_type = 'task' AND entity_id = ?",
        [t.id],
      );
      if (tomb && tomb.deleted_at_utc >= t.updatedAtUtc) {
        continue;
      }
      const local = db.getFirstSync<{ updated_at_utc: number }>(
        "SELECT updated_at_utc FROM tasks WHERE id = ?",
        [t.id],
      );
      if (local && local.updated_at_utc >= t.updatedAtUtc) {
        continue;
      }
      if (tomb) clearTombstoneTx(db, "task", t.id);

      const effectiveMode: ReminderMode = t.dueAtUtc == null ? "none" : (t.reminderMode ?? "none");
      const clampedCount = Math.max(0, Math.min(10, Math.floor(t.reminderCount ?? 0)));
      const clampedSpacing = Math.max(60, Math.min(604_800, Math.floor(t.reminderSpacingSec ?? 1800)));
      const cleanedOffsets = cleanCustomReminderOffsets(
        Array.isArray(t.reminderOffsetsSec) ? t.reminderOffsetsSec : [],
      );

      db.runSync(
        `INSERT INTO tasks (
           id, title, notes, tag, estimated_sec, status, sort_order,
           created_at_utc, completed_at_utc, due_at_utc,
           reminder_mode, reminder_count, reminder_spacing_sec, remind_at_due, reminder_offsets_json,
           updated_at_utc
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           notes = excluded.notes,
           tag = excluded.tag,
           estimated_sec = excluded.estimated_sec,
           status = excluded.status,
           sort_order = excluded.sort_order,
           created_at_utc = excluded.created_at_utc,
           completed_at_utc = excluded.completed_at_utc,
           due_at_utc = excluded.due_at_utc,
           reminder_mode = excluded.reminder_mode,
           reminder_count = excluded.reminder_count,
           reminder_spacing_sec = excluded.reminder_spacing_sec,
           remind_at_due = excluded.remind_at_due,
           reminder_offsets_json = excluded.reminder_offsets_json,
           updated_at_utc = excluded.updated_at_utc`,
        [
          t.id,
          t.title,
          t.notes,
          t.tag,
          t.estimatedSec,
          t.status,
          t.sortOrder,
          t.createdAtUtc,
          t.completedAtUtc,
          t.dueAtUtc,
          effectiveMode,
          clampedCount,
          clampedSpacing,
          t.remindAtDue ? 1 : 0,
          JSON.stringify(cleanedOffsets),
          t.updatedAtUtc,
        ],
      );

      if (t.status === "done" || t.status === "archived" || t.dueAtUtc == null) {
        db.runSync("DELETE FROM task_reminders WHERE task_id = ?", [t.id]);
      } else {
        rebuildRemindersTx(
          db,
          t.id,
          t.dueAtUtc,
          effectiveMode,
          clampedCount,
          clampedSpacing,
          t.remindAtDue,
          cleanedOffsets,
          nowUtc,
        );
      }
      tasksApplied++;
    }

    // 4. Apply sessions (LWW vs local row and tombstones) + safe FK nulling
    const validPresets = new Map<string, boolean>();
    const hasPreset = (presetId: string | null): string | null => {
      if (!presetId) return null;
      let ok = validPresets.get(presetId);
      if (ok === undefined) {
        ok =
          db.getFirstSync<{ id: string }>("SELECT id FROM presets WHERE id = ?", [presetId]) !=
          null;
        validPresets.set(presetId, ok);
      }
      return ok ? presetId : null;
    };

    const validTasks = new Map<string, boolean>();
    const hasTask = (taskId: string | null): string | null => {
      if (!taskId) return null;
      let ok = validTasks.get(taskId);
      if (ok === undefined) {
        ok = db.getFirstSync<{ id: string }>("SELECT id FROM tasks WHERE id = ?", [taskId]) != null;
        validTasks.set(taskId, ok);
      }
      return ok ? taskId : null;
    };

    for (const bundle of batch.sessions ?? []) {
      const s = bundle.session;
      const tomb = db.getFirstSync<{ deleted_at_utc: number }>(
        "SELECT deleted_at_utc FROM sync_tombstones WHERE entity_type = 'session' AND entity_id = ?",
        [s.id],
      );
      if (tomb && tomb.deleted_at_utc >= bundle.updatedAtUtc) {
        continue;
      }
      const local = db.getFirstSync<{ updated_at_utc: number; local_date: string }>(
        "SELECT updated_at_utc, local_date FROM sessions WHERE id = ?",
        [s.id],
      );
      if (local && local.updated_at_utc >= bundle.updatedAtUtc) {
        continue;
      }
      if (tomb) clearTombstoneTx(db, "session", s.id);
      if (local && local.local_date !== s.localDate) {
        affectedDates.add(local.local_date);
      }

      const safePresetId = hasPreset(s.presetId);
      db.runSync(
        `INSERT INTO sessions (
           id, kind, mode, preset_id, cycle_group_id, round_index, planned_sec,
           active_sec, overtime_sec, paused_sec, pause_count, idle_trimmed_sec,
           outcome, subjective_feel, quality_score, deep_sec, longest_span_sec,
           context_switches, started_at_utc, ended_at_utc, local_date, local_hour, local_dow,
           updated_at_utc, source_device_id, source_platform, pickup_count
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           mode = excluded.mode,
           preset_id = excluded.preset_id,
           cycle_group_id = excluded.cycle_group_id,
           round_index = excluded.round_index,
           planned_sec = excluded.planned_sec,
           active_sec = excluded.active_sec,
           overtime_sec = excluded.overtime_sec,
           paused_sec = excluded.paused_sec,
           pause_count = excluded.pause_count,
           idle_trimmed_sec = excluded.idle_trimmed_sec,
           outcome = excluded.outcome,
           subjective_feel = excluded.subjective_feel,
           quality_score = excluded.quality_score,
           deep_sec = excluded.deep_sec,
           longest_span_sec = excluded.longest_span_sec,
           context_switches = excluded.context_switches,
           started_at_utc = excluded.started_at_utc,
           ended_at_utc = excluded.ended_at_utc,
           local_date = excluded.local_date,
           local_hour = excluded.local_hour,
           local_dow = excluded.local_dow,
           updated_at_utc = excluded.updated_at_utc,
           source_device_id = excluded.source_device_id,
           source_platform = excluded.source_platform,
           -- An older app sends no count, which must not erase the stored one
           pickup_count = NULLIF(MAX(COALESCE(excluded.pickup_count, -1), COALESCE(sessions.pickup_count, -1)), -1)`,
        [
          s.id,
          s.kind,
          s.mode,
          safePresetId,
          s.cycleGroupId,
          s.roundIndex,
          s.plannedSec,
          s.activeSec,
          s.overtimeSec,
          s.pausedSec,
          s.pauseCount,
          s.idleTrimmedSec,
          s.outcome,
          s.subjectiveFeel,
          s.qualityScore,
          s.deepSec,
          s.longestSpanSec,
          s.contextSwitches,
          s.startedAtUtc,
          s.endedAtUtc,
          s.localDate,
          s.localHour,
          s.localDow,
          bundle.updatedAtUtc,
          s.sourceDeviceId,
          s.sourcePlatform,
          s.pickupCount ?? null,
        ],
      );

      db.runSync("DELETE FROM session_segments WHERE session_id = ?", [s.id]);
      for (const seg of bundle.segments ?? []) {
        db.runSync(
          `INSERT INTO session_segments (session_id, task_id, segment_type, started_at_utc, ended_at_utc, duration_sec)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            s.id,
            hasTask(seg.taskId),
            seg.segmentType,
            seg.startedAtUtc,
            seg.endedAtUtc,
            seg.durationSec,
          ],
        );
      }

      db.runSync("DELETE FROM activity_events WHERE session_id = ?", [s.id]);
      for (const act of bundle.activities ?? []) {
        if (act.durationSec <= 0) continue;
        db.runSync(
          `INSERT INTO activity_events (session_id, app_exe, app_name, title_hint, classification, started_at_utc, duration_sec, source_platform)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            s.id,
            act.appExe,
            act.appName,
            act.titleHint ?? null,
            act.classification,
            act.startedAtUtc,
            act.durationSec,
            act.sourcePlatform ?? s.sourcePlatform ?? null,
          ],
        );
      }

      affectedDates.add(s.localDate);
      sessionsApplied++;
    }

    // 5. Apply shared settings (LWW)
    for (const entry of batch.sharedSettings ?? []) {
      if (!SHARED_SETTING_KEY_SET.has(entry.key)) continue;
      const local = db.getFirstSync<{ updated_at_utc: number }>(
        "SELECT updated_at_utc FROM sync_setting_timestamps WHERE key = ?",
        [entry.key],
      );
      if (local && local.updated_at_utc >= entry.updatedAtUtc) {
        continue;
      }
      try {
        JSON.parse(entry.value);
      } catch {
        continue;
      }
      db.runSync(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [entry.key, entry.value],
      );
      db.runSync(
        `INSERT INTO sync_setting_timestamps (key, updated_at_utc)
         VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET updated_at_utc = excluded.updated_at_utc`,
        [entry.key, entry.updatedAtUtc],
      );
      if (entry.key === "phone_distraction_guard") {
        const v = entry.value.trim().toLowerCase();
        db.runSync(
          "INSERT INTO sync_meta (key, value) VALUES ('phone_distraction_guard', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          [v !== "false" && v !== "0" ? "1" : "0"],
        );
      }
      settingsApplied++;
    }

    // 6. Recompute daily rollups for all affected dates
    for (const dateStr of affectedDates) {
      recomputeDailyRollupTx(db, dateStr);
    }
  });

  const tasksChanged = tasksApplied > 0 || tasksDeleted;
  const presetsChanged = presetsApplied > 0 || presetsDeleted;
  const sessionsChanged = sessionsApplied > 0 || sessionsDeleted;
  const settingsChanged = settingsApplied > 0;

  return {
    tasksChanged,
    presetsChanged,
    sessionsChanged,
    settingsChanged,
    tasksApplied,
    presetsApplied,
    sessionsApplied,
    settingsApplied,
    tombstonesApplied,
    changed: tasksChanged || presetsChanged || sessionsChanged || settingsChanged,
  };
}

export function applyRemoteReminderAction(
  taskId: string,
  action: "dismiss" | "snooze",
  snoozeUntilUtc?: number | null,
): boolean {
  const db = getDb();
  const task = db.getFirstSync<{ id: string }>("SELECT id FROM tasks WHERE id = ?", [taskId]);
  if (!task) return false;

  const nowUtc = Math.floor(Date.now() / 1000);
  db.withTransactionSync(() => {
    db.runSync(
      "UPDATE task_reminders SET fired_at_utc = ? WHERE task_id = ? AND fired_at_utc IS NULL AND fire_at_utc <= ?",
      [nowUtc, taskId, nowUtc + 120],
    );
    if (action === "snooze") {
      const targetUtc =
        snoozeUntilUtc != null && snoozeUntilUtc > nowUtc
          ? Math.floor(snoozeUntilUtc)
          : nowUtc + 900;
      db.runSync(
        "INSERT INTO task_reminders (task_id, fire_at_utc, offset_sec, fired_at_utc) VALUES (?, ?, 0, NULL)",
        [taskId, targetUtc],
      );
    }
  });
  return true;
}
