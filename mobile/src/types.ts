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
}

export const DEFAULT_SETTINGS: AppSettings = {
  appTrackingEnabled: true,
  privacyMode: true,
  gentleOvertime: true,
  soundEnabled: true,
  soundVolume: 0.65,
  defaultReminderMode: "spaced",
  defaultReminderCount: 2,
  defaultReminderSpacingSec: 1800,
  defaultRemindAtDue: true,
  defaultReminderOffsetsSec: [3600, 900],
  autoSortByDeadline: false,
  holdRemindersDuringFocus: true,
  theme: "dark",
};

export interface SessionSegmentRecord {
  taskId: string | null;
  segmentType: "active" | "paused" | "idle" | "overtime";
  startedAtUtc: number;
  endedAtUtc: number;
  durationSec: number;
}

export interface ActivityEventRecord {
  appExe: string;
  appName: string;
  classification: Classification;
  startedAtUtc: number;
  durationSec: number;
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
}

export interface DeadlineDraft {
  dueAtUtc: number | null;
  reminderMode: ReminderMode;
  reminderCount: number;
  reminderSpacingSec: number;
  remindAtDue: boolean;
  reminderOffsetsSec: number[];
}
