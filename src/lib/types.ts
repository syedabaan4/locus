export interface Preset {
  id: string;
  name: string;
  mode: "pomodoro" | "free";
  focusSec: number;
  shortBreakSec: number;
  longBreakSec: number;
  roundsBeforeLong: number;
  allowOvertime: boolean;
  isDefault: boolean;
  sortOrder: number;
}

export type ReminderMode = "none" | "spaced" | "custom";
export type ThemeMode = "system" | "dark" | "light";

export interface TaskItem {
  id: string;
  title: string;
  notes: string | null;
  tag: string | null;
  estimatedSec: number | null;
  trackedSec: number;
  status: "today" | "backlog" | "done" | "archived";
  sortOrder: number;
  createdAtUtc: number;
  completedAtUtc: number | null;
  dueAtUtc: number | null;
  reminderMode: ReminderMode;
  reminderCount: number;
  reminderSpacingSec: number;
  remindAtDue: boolean;
  reminderOffsetsSec: number[];
}

export interface FiredReminderEvent {
  taskId: string;
  taskTitle: string;
  dueAtUtc: number;
  isAtDue: boolean;
  isOverdueCatchup: boolean;
  remainingSec: number;
}

export interface AppSettings {
  appTrackingEnabled: boolean;
  privacyMode: boolean;
  gentleOvertime: boolean;
  idleThresholdSec: number;
  fullscreenBehavior: "hide" | "dim" | "off";
  soundEnabled: boolean;
  soundVolume: number;
  pillOffsetX: number;
  globalHotkeyStartPause: string;
  globalHotkeyTogglePopover: string;
  autostartEnabled: boolean;
  pillScale: number;
  idlePillStyle: "notch" | "orb";
  notchScale: number;
  notchWhileActive: boolean;
  defaultReminderMode: ReminderMode;
  defaultReminderCount: number;
  defaultReminderSpacingSec: number;
  defaultRemindAtDue: boolean;
  defaultReminderOffsetsSec: number[];
  holdRemindersDuringFocus: boolean;
  autoSortByDeadline: boolean;
  pillDeadlineIndicator: boolean;
  autoCheckUpdates: boolean;
  theme: ThemeMode;
}

export interface UpdateInfo {
  currentVersion: string;
  available: boolean;
  version: string | null;
  notes: string | null;
  pubDate: string | null;
}

export interface UpdateProgressEvent {
  stage: "downloading" | "installing" | "restarting";
  downloadedBytes: number;
  totalBytes: number | null;
}

export interface AppRule {
  id: number;
  appExe: string;
  titlePattern: string | null;
  displayLabel: string | null;
  classification: "focused" | "neutral" | "distracting";
  priority: number;
}

export interface TodayAppBreakdown {
  appExe: string;
  appName: string;
  classification: "focused" | "neutral" | "distracting";
  durationSec: number;
  percentage: number;
  iconDataUri: string | null;
  sessionOverride?: boolean;
  defaultClassification?: "focused" | "neutral" | "distracting" | null;
}

export interface TodayActivitySummary {
  totalTrackedSec: number;
  focusedSec: number;
  neutralSec: number;
  distractingSec: number;
  focusedPct: number;
  apps: TodayAppBreakdown[];
}

export type TimerPhase =
  | "idle"
  | "runningFocus"
  | "overtimeFocus"
  | "runningBreak"
  | "paused"
  | "awayPrompt";

/**
 * The popover panel's size on the current screen, and how far it can be resized there. Heights are
 * CSS px; scales are relative to the size the screen gives the popover by default.
 */
export interface PopoverSize {
  height: number;
  /** The height the user asked for, which may not fit at this scale. */
  preferredHeight: number;
  maxHeight: number;
  scale: number;
  minScale: number;
  maxScale: number;
}

export interface TimerSnapshot {
  phase: TimerPhase;
  prePausePhase: TimerPhase | null;
  kind: "focus" | "short_break" | "long_break";
  mode: "pomodoro" | "free";
  presetId: string;
  presetName: string;
  cycleGroupId: string | null;
  roundIndex: number;
  roundsBeforeLong: number;
  activeTaskId: string | null;
  activeTaskTitle: string | null;
  plannedSec: number | null;
  elapsedSec: number;
  remainingSec: number | null;
  overtimeSec: number;
  pausedSec: number;
  pauseCount: number;
  breakAtLocal: string | null;
  awaySec: number;
  idleSec: number;
  fullscreenDimmed: boolean;
  fullscreenHidden: boolean;
  todayFocusSec: number;
  lastFinishedSessionId: string | null;
  showFeelPrompt: boolean;
  currentAppName: string | null;
  currentAppClassification: string | null;
  breakComplete: boolean;
}

/** Sent once when a focus session of at least 5 minutes ends. */
export interface SessionFinish {
  focusSec: number;
  deepSec: number;
  longestToday: boolean;
  mode: "pomodoro" | "free";
  roundIndex: number;
  roundsTotal: number;
  /** Focus across the whole cycle, when this session completed its last round. */
  cycleFocusSec: number | null;
}

export interface PairedDeviceInfo {
  deviceId: string;
  name: string;
  platform: string;
  lastHost: string | null;
  lastPort: number | null;
  lastSyncedAtUtc: number;
  createdAtUtc: number;
}

export interface PairingSessionInfo {
  qrSvg: string;
  ips: string[];
  port: number;
  pairCode: string;
  expiresAtUtc: number;
}

export interface SyncStatus {
  deviceId: string;
  deviceName: string;
  phoneDistractionGuard: boolean;
  serverRunning: boolean;
  port: number | null;
  pairedDevice: PairedDeviceInfo | null;
  connected: boolean;
  syncing: boolean;
  lastSyncedAtUtc: number | null;
  lastError: string | null;
  pairing: PairingSessionInfo | null;
}

export interface QualityBreakdown {
  score: number;
  completionScore: number;
  purityScore: number;
  continuityScore: number;
  switchingScore: number;
  usedAppTracking: boolean;
  summaryLine: string;
}

export interface RibbonSegment {
  segmentType: string;
  startMinute: number;
  endMinute: number;
}

export interface RibbonBlock {
  sessionId: string;
  kind: string;
  outcome: string;
  startMinute: number;
  endMinute: number;
  activeSec: number;
  overtimeSec: number;
  qualityScore: number | null;
  taskTitle: string | null;
  segments: RibbonSegment[];
  distractionTicks: number[];
  sourcePlatform?: "windows" | "android" | null;
  /** Times the phone was picked up during focus. Null when nothing measured it. */
  pickupCount?: number | null;
}

export interface DailyTaskAllocation {
  taskId: string | null;
  title: string;
  durationSec: number;
  percentage: number;
}

export interface DailyAnalytics {
  date: string;
  totalFocusSec: number;
  deepSec: number;
  fragmentedSec: number;
  breakSec: number;
  completedCount: number;
  extendedCount: number;
  abandonedCount: number;
  avgQuality: number | null;
  qualityBreakdown: QualityBreakdown | null;
  weekdayBaselineFocusSec: number | null;
  weekdayBaselineQuality: number | null;
  weekdaySampleDays: number;
  ribbon: RibbonBlock[];
  taskAllocations: DailyTaskAllocation[];
  appBreakdown: TodayActivitySummary;
}

export interface WeeklyDayPoint {
  date: string;
  dayLabel: string;
  deepSec: number;
  fragmentedSec: number;
  breakSec: number;
  avgQuality: number | null;
  completedCount: number;
  extendedCount: number;
  abandonedCount: number;
}

export interface TaskCalibrationPoint {
  taskId: string;
  title: string;
  estimatedSec: number;
  actualSec: number;
  ratio: number;
}

export interface BreakImpactSummary {
  afterBreakAvgQuality: number | null;
  afterBreakCount: number;
  skippedBreakAvgQuality: number | null;
  skippedBreakCount: number;
  deltaPoints: number | null;
}

export interface WeeklyAnalytics {
  weekStart: string;
  weekEnd: string;
  totalFocusSec: number;
  totalDeepSec: number;
  totalFragmentedSec: number;
  avgQuality: number | null;
  days: WeeklyDayPoint[];
  calibration: TaskCalibrationPoint[];
  avgEstimationRatio: number | null;
  breakImpact: BreakImpactSummary;
}

export interface MonthlyDayPoint {
  date: string;
  focusSec: number;
  deepSec: number;
  avgQuality: number | null;
  rolling7dFocusSec: number;
  rolling7dQuality: number | null;
  distractedSharePct: number;
}

export interface MonthlyTagShare {
  label: string;
  durationSec: number;
  percentage: number;
}

export interface MonthlyAnalytics {
  yearMonth: string;
  totalFocusSec: number;
  totalDeepSec: number;
  activeDays: number;
  avgQuality: number | null;
  days: MonthlyDayPoint[];
  tagShares: MonthlyTagShare[];
}

export interface CircadianCell {
  dow: number;
  hour: number;
  sessionCount: number;
  totalFocusSec: number;
  avgQuality: number | null;
  completionRate: number;
}

export interface SurvivalPoint {
  minute: number;
  survivalProb: number;
  atRiskCount: number;
}

export interface DayFingerprint {
  dow: number;
  dayName: string;
  avgDeepSec: number;
  avgQuality: number | null;
  sessionCount: number;
}

export interface DistractionTrigger {
  appName: string;
  appExe: string;
  triggerCount: number;
  peakHour: number | null;
}

export interface InsightCard {
  id: string;
  category: string;
  title: string;
  body: string;
  metricBadge: string;
  sampleSize: number;
  confidence: "high" | "medium" | "calibrating";
}

export interface PatternAnalytics {
  totalFocusSessions: number;
  minSessionsRequired: number;
  medianSessionSec: number;
  avgSessionSec: number;
  p75SessionSec: number;
  peakWindowLabel: string | null;
  slumpWindowLabel: string | null;
  recommendedFocusMin: number | null;
  recommendedBreakMin: number | null;
  naturalCliffMin: number | null;
  earlyStartAvgDeepSec: number | null;
  lateStartAvgDeepSec: number | null;
  circadianMatrix: CircadianCell[];
  survivalCurve: SurvivalPoint[];
  dayFingerprints: DayFingerprint[];
  distractionTriggers: DistractionTrigger[];
  insights: InsightCard[];
}
