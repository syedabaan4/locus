export type TimerPhase =
  | "idle"
  | "runningFocus"
  | "overtimeFocus"
  | "runningBreak"
  | "paused";

export type SessionKind = "focus" | "short_break" | "long_break";
export type TimerMode = "pomodoro" | "free";
export type TaskStatus = "today" | "backlog" | "done" | "archived";
export type ReminderMode = "none" | "spaced" | "custom";
export type Classification = "focused" | "neutral" | "distracting";
export type ThemeMode = "system" | "dark" | "light";

export interface Preset {
  id: string;
  name: string;
  mode: TimerMode;
  focusSec: number;
  shortBreakSec: number;
  longBreakSec: number;
  roundsBeforeLong: number;
  allowOvertime: boolean;
  isDefault: boolean;
  sortOrder: number;
}

export interface TaskItem {
  id: string;
  title: string;
  notes: string | null;
  tag: string | null;
  estimatedSec: number | null;
  status: TaskStatus;
  sortOrder: number;
  createdAtUtc: number;
  completedAtUtc: number | null;
  actualSec: number;
  dueAtUtc: number | null;
  reminderMode: ReminderMode;
  reminderCount: number;
  reminderSpacingSec: number;
  remindAtDue: boolean;
  reminderOffsetsSec: number[];
}

export interface AppRule {
  id: number;
  appExe: string;
  titlePattern: string | null;
  displayLabel: string | null;
  classification: Classification;
  priority: number;
}

export interface AppSettings {
  appTrackingEnabled: boolean;
  privacyMode: boolean;
  gentleOvertime: boolean;
  soundEnabled: boolean;
  soundVolume: number;
  defaultReminderMode: ReminderMode;
  defaultReminderCount: number;
  defaultReminderSpacingSec: number;
  defaultRemindAtDue: boolean;
  defaultReminderOffsetsSec: number[];
  autoSortByDeadline: boolean;
  holdRemindersDuringFocus: boolean;
  theme: ThemeMode;
  autoCheckUpdates: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  appTrackingEnabled: true,
  privacyMode: true,
  gentleOvertime: true,
  soundEnabled: true,
  soundVolume: 0.65,
  defaultReminderMode: "custom",
  defaultReminderCount: 2,
  defaultReminderSpacingSec: 1800,
  defaultRemindAtDue: true,
  defaultReminderOffsetsSec: [3600, 900],
  autoSortByDeadline: false,
  holdRemindersDuringFocus: true,
  theme: "dark",
  autoCheckUpdates: true,
};

export interface SessionSegmentRecord {
  id?: number | null;
  sessionId?: string;
  taskId: string | null;
  segmentType: "active" | "paused" | "idle" | "overtime";
  startedAtUtc: number;
  endedAtUtc: number;
  durationSec: number;
}

export interface ActivityEventRecord {
  id?: number | null;
  sessionId?: string;
  appExe: string;
  appName: string;
  titleHint?: string | null;
  classification: Classification;
  startedAtUtc: number;
  durationSec: number;
  sourcePlatform?: "windows" | "android" | null;
}

export interface AppBreakdownItem {
  appExe: string;
  appName: string;
  classification: Classification;
  durationSec: number;
  percentage: number;
  iconDataUri: string | null;
  sessionOverride: boolean;
  defaultClassification: Classification;
}

export interface ActivitySummary {
  totalTrackedSec: number;
  focusedSec: number;
  neutralSec: number;
  distractingSec: number;
  focusedPct: number;
  apps: AppBreakdownItem[];
}

/** What the phone was used for during the current focus session. Pauses and breaks don't count. */
export interface PhoneUse {
  sessionId: string;
  pickups: number;
  /** Time in other apps. Locus and the launcher don't count. */
  phoneSec: number;
  distractedSec: number;
  /** When the phone was last used during focus, or null if it hasn't been touched. */
  lastUsedUtc: number | null;
  /** Longest first. */
  apps: { appExe: string; appName: string; classification: Classification; durationSec: number }[];
}

export interface SessionSummaryRow {
  id: string;
  kind: SessionKind;
  mode: TimerMode;
  taskTitle: string | null;
  activeSec: number;
  overtimeSec: number;
  qualityScore: number | null;
  deepSec: number;
  outcome: string;
  startedAtUtc: number;
  endedAtUtc: number;
  localDate: string;
  sourcePlatform?: "windows" | "android" | null;
  /** Times the phone was picked up during focus. Null when nothing measured it. */
  pickupCount?: number | null;
}

export interface DailyAnalytics {
  date: string;
  totalFocusSec: number;
  deepSec: number;
  breakSec: number;
  sessionsCompleted: number;
  avgQuality: number | null;
  distractedSec: number;
  sessions: SessionSummaryRow[];
  activity: ActivitySummary;
}

export interface WeeklyDayPoint {
  date: string;
  dayLabel: string;
  focusSec: number;
  deepSec: number;
  fragmentedSec: number;
  avgQuality: number | null;
}

export interface WeeklyAnalytics {
  weekStart: string;
  weekEnd: string;
  totalFocusSec: number;
  totalDeepSec: number;
  avgQuality: number | null;
  days: WeeklyDayPoint[];
}

export interface MonthlyDayPoint {
  date: string;
  dayNum: number;
  focusSec: number;
  deepSec: number;
}

export interface MonthlyAnalytics {
  yearMonth: string;
  totalFocusSec: number;
  totalDeepSec: number;
  activeDays: number;
  avgQuality: number | null;
  days: MonthlyDayPoint[];
}

export interface PatternInsight {
  id: string;
  title: string;
  body: string;
  metric: string;
}

export interface PatternAnalytics {
  totalFocusSessions: number;
  minSessionsRequired: number;
  medianSessionSec: number;
  peakHourLabel: string | null;
  topDistractions: { appName: string; appExe: string; count: number; totalSec: number }[];
  insights: PatternInsight[];
}

export interface AndroidPermissionsStatus {
  usageAccess: boolean;
  notifications: boolean;
  exactAlarms: boolean;
  batteryExempt: boolean;
}

export interface DeadlineDraft {
  dueAtUtc: number | null;
  reminderMode: ReminderMode;
  reminderCount: number;
  reminderSpacingSec: number;
  remindAtDue: boolean;
  reminderOffsetsSec: number[];
}

// --- LAN Sync Types ---

export type SyncPlatform = "windows" | "android";
export type SyncTimerPhase = TimerPhase | "awayPrompt";

export type CompanionState =
  | {
      kind: "none";
      /** When Start was pressed, while waiting for the computer to answer. */
      startingDesktopAtMs: number | null;
    }
  | {
      kind: "mirroring";
      ownerName: string;
      ownerPlatform: SyncPlatform;
      link: "connected" | "grace" | "lost";
      disconnectedSinceMs: number | null;
      awaySec: number | null;
      lastRemotePhase: SyncTimerPhase | null;
    };

export interface PairedDeviceInfo {
  deviceId: string;
  name: string;
  platform: SyncPlatform;
  sharedKeyB64: string;
  lastHost: string | null;
  lastPort: number | null;
  lastSyncedAtUtc: number;
  createdAtUtc: number;
}

export interface SyncStatus {
  paired: boolean;
  pairedDevice: PairedDeviceInfo | null;
  connected: boolean;
  syncing: boolean;
  lastSyncedAtUtc: number | null;
  lastError: string | null;
  onWifi: boolean;
  deviceId: string;
  deviceName: string;
}

export interface LiveTimerSyncState {
  ownerDeviceId: string;
  ownerName: string;
  ownerPlatform: SyncPlatform;
  revision: number;
  actionAtMs: number;
  sessionId: string | null;
  phase: SyncTimerPhase;
  prePausePhase: SyncTimerPhase | null;
  kind: SessionKind;
  mode: TimerMode;
  presetId: string;
  presetName: string;
  cycleGroupId: string | null;
  roundIndex: number;
  roundsBeforeLong: number;
  activeTaskId: string | null;
  activeTaskTitle: string | null;
  plannedSec: number | null;
  accumulatedActiveSec: number;
  accumulatedOvertimeSec: number;
  accumulatedPausedSec: number;
  pauseCount: number;
  runStartUtcMs: number | null;
  pauseStartUtcMs: number | null;
  sessionStartedUtc: number | null;
  awaySec: number;
  breakComplete: boolean;
  hostIdleSec: number;
  detached: boolean;
}

export interface SyncTaskRow {
  id: string;
  title: string;
  notes: string | null;
  tag: string | null;
  estimatedSec: number | null;
  status: TaskStatus;
  sortOrder: number;
  createdAtUtc: number;
  completedAtUtc: number | null;
  dueAtUtc: number | null;
  reminderMode: ReminderMode;
  reminderCount: number;
  reminderSpacingSec: number;
  remindAtDue: boolean;
  reminderOffsetsSec: number[];
  updatedAtUtc: number;
}

export interface SyncPresetRow {
  preset: Preset;
  updatedAtUtc: number;
}

export interface SyncSessionRow {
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
  idleTrimmedSec: number;
  outcome: string;
  subjectiveFeel: number | null;
  qualityScore: number | null;
  deepSec: number;
  longestSpanSec: number;
  contextSwitches: number;
  startedAtUtc: number;
  endedAtUtc: number;
  localDate: string;
  localHour: number;
  localDow: number;
  sourceDeviceId: string | null;
  sourcePlatform: SyncPlatform | null;
  /** Missing from an app that doesn't know it yet. */
  pickupCount?: number | null;
}

export interface SyncSessionBundle {
  session: SyncSessionRow;
  updatedAtUtc: number;
  segments: SessionSegmentRecord[];
  activities: ActivityEventRecord[];
}

export interface SyncSettingEntry {
  key: string;
  value: string;
  updatedAtUtc: number;
}

export type SyncEntityType = "task" | "preset" | "session";

export interface SyncTombstone {
  entityType: SyncEntityType;
  entityId: string;
  deletedAtUtc: number;
  deviceId: string;
}

export interface SyncDeltaBatch {
  serverNowUtc: number;
  tasks: SyncTaskRow[];
  presets: SyncPresetRow[];
  sessions: SyncSessionBundle[];
  sharedSettings: SyncSettingEntry[];
  tombstones: SyncTombstone[];
}

export interface ApplyDeltaResult {
  tasksChanged: boolean;
  presetsChanged: boolean;
  sessionsChanged: boolean;
  settingsChanged: boolean;
  tasksApplied: number;
  presetsApplied: number;
  sessionsApplied: number;
  settingsApplied: number;
  tombstonesApplied: number;
  changed: boolean;
}

/** A focus session of at least 5 minutes that just ended. */
export interface SessionFinish {
  focusSec: number;
  deepSec: number;
  longestToday: boolean;
  roundsTotal: number;
  /** Focus across the whole cycle, when this session completed its last round. */
  cycleFocusSec: number | null;
}
