/**
 * Browser preview backend.
 *
 * Loaded only by `vite dev` when the page is opened outside Tauri, so every
 * window (pill.html, popover.html, dashboard.html) can be designed and checked
 * in a normal browser with realistic sample data. Never bundled in production.
 *
 * Query params: ?state=idle|focus|break|overtime|paused|away|flow  ?empty=1
 *
 * In the console, `window.__locus` changes state on a live page:
 *   __locus.phase("break")              switch to a scenario
 *   __locus.timer({ remainingSec: 3 })  patch the timer snapshot
 *   __locus.settings({ idlePillStyle: "orb" })
 *   __locus.hover(true)                 what Rust's pill hit-test emits
 *   __locus.popover(true)               popover shown / hidden (pass true as 2nd arg for instant)
 *   __locus.get()                       current timer snapshot
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type {
  AppRule,
  AppSettings,
  DailyAnalytics,
  MonthlyAnalytics,
  PairedDeviceInfo,
  PairingSessionInfo,
  PatternAnalytics,
  Preset,
  SyncStatus,
  TaskItem,
  SessionFinish,
  TimerSnapshot,
  TodayActivitySummary,
  WeeklyAnalytics,
} from "@/lib/types";

const params = new URLSearchParams(window.location.search);
const scenario = params.get("state") ?? "focus";
const empty = params.get("empty") === "1";
const label = window.location.pathname.replace(/^\//, "").replace(/\.html$/, "") || "dashboard";

const now = Math.floor(Date.now() / 1000);
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const BUILTIN_PRESET_IDS = new Set([
  "preset_free",
  "preset_25_5",
  "preset_50_10",
  "preset_90_20",
]);

let presets: Preset[] = [
  { id: "preset_free", name: "Flow", mode: "free", focusSec: 0, shortBreakSec: 300, longBreakSec: 900, roundsBeforeLong: 4, allowOvertime: false, isDefault: false, sortOrder: 0 },
  { id: "preset_25_5", name: "25 min focus, 5 break", mode: "pomodoro", focusSec: 1500, shortBreakSec: 300, longBreakSec: 900, roundsBeforeLong: 4, allowOvertime: true, isDefault: true, sortOrder: 1 },
  { id: "preset_50_10", name: "50 min focus, 10 break", mode: "pomodoro", focusSec: 3000, shortBreakSec: 600, longBreakSec: 1200, roundsBeforeLong: 4, allowOvertime: true, isDefault: false, sortOrder: 2 },
  { id: "preset_90_20", name: "90 min focus, 20 break", mode: "pomodoro", focusSec: 5400, shortBreakSec: 1200, longBreakSec: 1800, roundsBeforeLong: 2, allowOvertime: true, isDefault: false, sortOrder: 3 },
];

let tasks: TaskItem[] = empty
  ? []
  : [
      { id: "t1", title: "Write architecture spec for sync engine", notes: null, tag: "Spec", trackedSec: 4380, status: "today", sortOrder: 0, createdAtUtc: now, completedAtUtc: null, dueAtUtc: now + 2700, reminderMode: "spaced", reminderCount: 2, reminderSpacingSec: 1800, remindAtDue: true, reminderOffsetsSec: [3600, 1800, 0] },
      { id: "t2", title: "Review onboarding PR", notes: null, tag: "Review", trackedSec: 900, status: "today", sortOrder: 1, createdAtUtc: now, completedAtUtc: null, dueAtUtc: now + 14400, reminderMode: "custom", reminderCount: 0, reminderSpacingSec: 1800, remindAtDue: true, reminderOffsetsSec: [3600, 900, 0] },
      { id: "t3", title: "Draft Q1 roadmap narrative", notes: null, tag: null, trackedSec: 0, status: "today", sortOrder: 2, createdAtUtc: now, completedAtUtc: null, dueAtUtc: null, reminderMode: "none", reminderCount: 0, reminderSpacingSec: 1800, remindAtDue: true, reminderOffsetsSec: [] },
      { id: "t4", title: "Benchmark SQLite WAL settings", notes: null, tag: "Perf", trackedSec: 0, status: "backlog", sortOrder: 3, createdAtUtc: now, completedAtUtc: null, dueAtUtc: now + 86400, reminderMode: "spaced", reminderCount: 2, reminderSpacingSec: 3600, remindAtDue: true, reminderOffsetsSec: [7200, 3600, 0] },
      { id: "t5", title: "Refactor timer engine state machine", notes: null, tag: "Eng", trackedSec: 6120, status: "done", sortOrder: 4, createdAtUtc: now, completedAtUtc: now, dueAtUtc: null, reminderMode: "none", reminderCount: 0, reminderSpacingSec: 1800, remindAtDue: true, reminderOffsetsSec: [] },
      { id: "t6", title: "Pay the electricity bill", notes: null, tag: null, trackedSec: 0, status: "done", sortOrder: 5, createdAtUtc: now, completedAtUtc: now - 86400, dueAtUtc: null, reminderMode: "none", reminderCount: 0, reminderSpacingSec: 1800, remindAtDue: true, reminderOffsetsSec: [] },
      { id: "t7", title: "Fix the tray icon on light themes", notes: null, tag: null, trackedSec: 2100, status: "done", sortOrder: 6, createdAtUtc: now, completedAtUtc: now - 86400, dueAtUtc: null, reminderMode: "none", reminderCount: 0, reminderSpacingSec: 1800, remindAtDue: true, reminderOffsetsSec: [] },
      { id: "t8", title: "Read chapter 4 for the study group", notes: null, tag: null, trackedSec: 2880, status: "done", sortOrder: 7, createdAtUtc: now, completedAtUtc: now - 3 * 86400, dueAtUtc: null, reminderMode: "none", reminderCount: 0, reminderSpacingSec: 1800, remindAtDue: true, reminderOffsetsSec: [] },
      { id: "t9", title: "Plan the winter workshop", notes: null, tag: null, trackedSec: 1200, status: "done", sortOrder: 8, createdAtUtc: now, completedAtUtc: now - 12 * 86400, dueAtUtc: null, reminderMode: "none", reminderCount: 0, reminderSpacingSec: 1800, remindAtDue: true, reminderOffsetsSec: [] },
    ];

let settings: AppSettings = {
  appTrackingEnabled: true,
  privacyMode: false,
  gentleOvertime: true,
  idleThresholdSec: 300,
  fullscreenBehavior: "dim",
  soundEnabled: true,
  soundVolume: 0.65,
  pillOffsetX: 0,
  globalHotkeyStartPause: "Ctrl+Alt+S",
  globalHotkeyTogglePopover: "Ctrl+Alt+L",
  autostartEnabled: true,
  pillScale: 1.0,
  idlePillStyle: "notch",
  notchScale: 1.0,
  notchWhileActive: false,
  defaultReminderMode: "custom",
  defaultReminderCount: 2,
  defaultReminderSpacingSec: 1800,
  defaultRemindAtDue: true,
  defaultReminderOffsetsSec: [3600, 900],
  holdRemindersDuringFocus: false,
  autoSortByDeadline: false,
  pillDeadlineIndicator: true,
  autoCheckUpdates: true,
  theme: (() => {
    const t = params.get("theme");
    return t === "light" || t === "system" ? t : "dark";
  })(),
};

// The browser can't resize its window, so the panel just grows inside the page.
let popoverHeight = 528;
let popoverScale = 1;
const POPOVER_MAX_HEIGHT = 760;
const PAGE_DPR = window.devicePixelRatio;
const popoverSize = (height = popoverHeight) => {
  const maxHeight = Math.max(528, Math.floor((POPOVER_MAX_HEIGHT + 64) / popoverScale) - 64);
  return { height: Math.min(Math.max(height, 528), maxHeight), preferredHeight: popoverHeight, maxHeight, scale: popoverScale, minScale: 0.75, maxScale: 1.39 };
};

let rules: AppRule[] = [
  { id: 1, appExe: "code.exe", titlePattern: null, displayLabel: "VS Code", classification: "focused", priority: 60 },
  { id: 2, appExe: "figma.exe", titlePattern: null, displayLabel: "Figma", classification: "focused", priority: 60 },
  { id: 3, appExe: "chrome.exe", titlePattern: "YouTube|Reddit|X$", displayLabel: null, classification: "distracting", priority: 85 },
  { id: 4, appExe: "slack.exe", titlePattern: null, displayLabel: "Slack", classification: "neutral", priority: 60 },
  { id: 5, appExe: "discord.exe", titlePattern: null, displayLabel: "Discord", classification: "distracting", priority: 60 },
  { id: 6, appExe: "windowsterminal.exe", titlePattern: null, displayLabel: "Terminal", classification: "focused", priority: 60 },
];

const sessionActivity: TodayActivitySummary = empty
  ? { totalTrackedSec: 0, focusedSec: 0, neutralSec: 0, distractingSec: 0, focusedPct: 0, apps: [] }
  : {
      totalTrackedSec: 840,
      focusedSec: 600,
      neutralSec: 0,
      distractingSec: 240,
      focusedPct: 71.4,
      apps: [
        { appExe: "code.exe", appName: "VS Code", classification: "focused", durationSec: 600, percentage: 71.4, iconDataUri: null, sessionOverride: false, defaultClassification: "focused" },
        { appExe: "chrome.exe", appName: "Video / Stream", classification: "distracting", durationSec: 240, percentage: 28.6, iconDataUri: null, sessionOverride: false, defaultClassification: "distracting" },
      ],
    };

function recomputeSummary(summary: TodayActivitySummary) {
  let focused = 0;
  let neutral = 0;
  let distracting = 0;
  for (const a of summary.apps) {
    if (a.classification === "focused") focused += a.durationSec;
    else if (a.classification === "distracting") distracting += a.durationSec;
    else neutral += a.durationSec;
  }
  const total = focused + neutral + distracting;
  summary.totalTrackedSec = total;
  summary.focusedSec = focused;
  summary.neutralSec = neutral;
  summary.distractingSec = distracting;
  summary.focusedPct = total > 0 ? ((focused + neutral) / total) * 100 : 100;
}

const activity: TodayActivitySummary = empty
  ? { totalTrackedSec: 0, focusedSec: 0, neutralSec: 0, distractingSec: 0, focusedPct: 0, apps: [] }
  : {
      totalTrackedSec: 11640,
      focusedSec: 9240,
      neutralSec: 1500,
      distractingSec: 900,
      focusedPct: 79.4,
      apps: [
        { appExe: "code.exe", appName: "VS Code", classification: "focused", durationSec: 6120, percentage: 52.6, iconDataUri: null },
        { appExe: "figma.exe", appName: "Figma", classification: "focused", durationSec: 1980, percentage: 17, iconDataUri: null },
        { appExe: "slack.exe", appName: "Slack", classification: "neutral", durationSec: 1500, percentage: 12.9, iconDataUri: null },
        { appExe: "windowsterminal.exe", appName: "Terminal", classification: "focused", durationSec: 1140, percentage: 9.8, iconDataUri: null },
        { appExe: "chrome.exe", appName: "YouTube", classification: "distracting", durationSec: 900, percentage: 7.7, iconDataUri: null },
      ],
    };

function baseSnapshot(name: string = scenario): TimerSnapshot {
  const preset = presets.find((p) => p.isDefault) ?? presets[0];
  const s: TimerSnapshot = {
    phase: "idle",
    prePausePhase: null,
    kind: "focus",
    mode: "pomodoro",
    presetId: preset.id,
    presetName: preset.name,
    cycleGroupId: null,
    roundIndex: empty ? 1 : 2,
    roundsBeforeLong: 4,
    activeTaskId: empty ? null : "t1",
    activeTaskTitle: empty ? null : "Write architecture spec for sync engine",
    plannedSec: 1500,
    elapsedSec: 0,
    remainingSec: 1500,
    overtimeSec: 0,
    pausedSec: 0,
    pauseCount: 0,
    breakAtLocal: null,
    awaySec: 0,
    idleSec: 0,
    fullscreenDimmed: false,
    fullscreenHidden: false,
    todayFocusSec: empty ? 0 : 9240,
    lastFinishedSessionId: null,
    showFeelPrompt: false,
    currentAppName: "VS Code",
    currentAppClassification: "focused",
    breakComplete: false,
  };
  const breakAt = new Date(Date.now() + 11 * 60 * 1000);
  const hhmm = `${String(breakAt.getHours()).padStart(2, "0")}:${String(breakAt.getMinutes()).padStart(2, "0")}`;
  switch (name) {
    case "focus":
      return { ...s, phase: "runningFocus", elapsedSec: 840, remainingSec: 660, breakAtLocal: hhmm };
    case "paused":
      return { ...s, phase: "paused", prePausePhase: "runningFocus", elapsedSec: 840, remainingSec: 660 };
    case "overtime":
      return { ...s, phase: "overtimeFocus", elapsedSec: 1500, remainingSec: 0, overtimeSec: 192 };
    case "break":
      return { ...s, phase: "runningBreak", kind: "short_break", plannedSec: 300, elapsedSec: 74, remainingSec: 226, showFeelPrompt: true, lastFinishedSessionId: "s-last" };
    case "breakComplete":
      return { ...s, phase: "idle", kind: "focus", roundIndex: 2, breakComplete: true };
    case "away":
      return { ...s, phase: "awayPrompt", elapsedSec: 840, remainingSec: 660, awaySec: 1260 };
    case "flow":
      return { ...s, phase: "runningFocus", mode: "free", presetId: "preset_free", presetName: "Flow", plannedSec: null, elapsedSec: 840, remainingSec: null };
    default:
      return s;
  }
}

const SAMPLE_QR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges"><rect width="29" height="29" fill="#ffffff"/><path fill="#111111" d="M2 2h7v1H2zm1 1h1v1H3zm4 0h1v1H7zm-4 1h3v3H3zm4 0h1v1H7zm-4 3h1v1H3zm4 0h1v1H7zM2 8h7v1H2zm18-6h7v1h-7zm1 1h1v1h-1zm4 0h1v1h-1zm-4 1h3v3h-3zm4 0h1v1h-1zm-4 3h1v1h-1zm4 0h1v1h-1zM20 8h7v1h-7zM11 2h2v1h-2zm3 1h2v2h-2zm-2 2h1v2h-1zm3 1h3v1h-3zm-4 2h2v1h-2zm4 1h2v2h-2zm-5 2h2v1h-2zm3 0h3v1h-3zm4 0h2v2h-2zM2 11h2v2H2zm3 1h3v1H5zm4 0h2v2H9zm4 1h2v2h-2zm3 0h2v1h-2zm3 1h3v2h-3zm4-2h3v2h-3zm-18 3h3v1H5zm5 0h2v3h-2zm4 1h2v2h-2zm4 0h2v1h-2zm4 1h3v2h-3zM2 20h7v1H2zm1 1h1v1H3zm4 0h1v1H7zm-4 1h3v3H3zm4 0h1v1H7zm-4 3h1v1H3zm4 0h1v1H7zM2 26h7v1H2zm9-6h2v2h-2zm3 1h3v1h-3zm4-1h2v3h-2zm4 1h4v1h-4zm-9 2h2v3h-2zm4 1h2v2h-2zm3 0h3v2h-3zm-9 2h3v1h-3zm6 0h2v1h-2z"/></svg>`;

const syncMode = params.get("sync");
const samplePairedDevice: PairedDeviceInfo = {
  deviceId: "android-mock-1",
  name: "Pixel 8",
  platform: "android",
  lastHost: "192.168.1.88",
  lastPort: 49211,
  lastSyncedAtUtc: now - 120,
  createdAtUtc: now - 86400 * 3,
};

let syncStatus: SyncStatus = {
  deviceId: "desktop-mock-1",
  deviceName: "Workstation",
  phoneDistractionGuard: true,
  serverRunning: syncMode === "paired",
  port: 49210,
  pairedDevice: syncMode === "paired" ? samplePairedDevice : null,
  connected: syncMode === "paired",
  syncing: false,
  lastSyncedAtUtc: syncMode === "paired" ? now - 120 : null,
  lastError: null,
  pairing: null,
};

let lastUnpairedDevice: PairedDeviceInfo | null = null;

function makePairingSession(): PairingSessionInfo {
  return {
    qrSvg: SAMPLE_QR_SVG,
    ips: ["192.168.1.42"],
    port: 49210,
    pairCode: "482915",
    expiresAtUtc: Math.floor(Date.now() / 1000) + 300,
  };
}

function pushSyncStatus() {
  void emit("locus:sync-status", syncStatus);
}

let snapshot = baseSnapshot();
let discardedSnapshot: TimerSnapshot | null = null;
const deletedSessionIds = new Set<string>();

function push() {
  void emit("locus:timer-state", snapshot);
}

setInterval(() => {
  if (snapshot.phase === "runningFocus" && snapshot.remainingSec === null) {
    snapshot = { ...snapshot, elapsedSec: snapshot.elapsedSec + 1, todayFocusSec: snapshot.todayFocusSec + 1 };
    push();
  } else if (snapshot.phase === "runningFocus" || snapshot.phase === "runningBreak") {
    const remaining = (snapshot.remainingSec ?? 0) - 1;
    snapshot = {
      ...snapshot,
      elapsedSec: snapshot.elapsedSec + 1,
      remainingSec: Math.max(0, remaining),
      todayFocusSec: snapshot.kind === "focus" ? snapshot.todayFocusSec + 1 : snapshot.todayFocusSec,
    };
    if (remaining <= 0 && snapshot.phase === "runningFocus") {
      snapshot = { ...snapshot, phase: "overtimeFocus", overtimeSec: 0 };
    } else if (remaining <= 0 && snapshot.phase === "runningBreak") {
      const nextRound = snapshot.roundIndex >= snapshot.roundsBeforeLong ? 1 : snapshot.roundIndex + 1;
      snapshot = { ...snapshot, phase: "idle", kind: "focus", roundIndex: nextRound, elapsedSec: 0, remainingSec: 1500, breakComplete: true };
    }
    push();
  } else if (snapshot.phase === "overtimeFocus") {
    snapshot = { ...snapshot, overtimeSec: snapshot.overtimeSec + 1 };
    push();
  }
}, 1000);

function daily(date: string): DailyAnalytics {
  if (empty) {
    return {
      date, totalFocusSec: 0, deepSec: 0, fragmentedSec: 0, breakSec: 0, completedCount: 0, extendedCount: 0, abandonedCount: 0,
      avgQuality: null, qualityBreakdown: null, weekdayBaselineFocusSec: null, weekdayBaselineQuality: null, weekdaySampleDays: 0,
      ribbon: [], taskAllocations: [], appBreakdown: activity,
    };
  }
  const block = (id: string, kind: string, start: number, len: number, outcome = "completed", overtime = 0, title: string | null = null, q: number | null = 82, ticks: number[] = [], sourcePlatform: "windows" | "android" | null = null, pickupCount: number | null = null) => ({
    sessionId: id, kind, outcome, startMinute: start, endMinute: start + len + Math.round(overtime / 60), activeSec: len * 60, overtimeSec: overtime,
    qualityScore: kind === "focus" ? q : null, taskTitle: title, segments: [], distractionTicks: ticks, sourcePlatform, pickupCount,
  });
  const allRibbon = [
    block("a", "focus", 545, 25, "completed", 0, "Write architecture spec", 88, [], null, 0),
    block("b", "short_break", 570, 5),
    block("c", "focus", 575, 25, "completed", 420, "Write architecture spec", 91),
    block("d", "short_break", 607, 5),
    block("e", "focus", 612, 25, "completed", 0, "Review onboarding PR", 74, [626], null, 4),
    block("f", "long_break", 637, 15),
    block("g", "focus", 700, 25, "abandoned", 0, null, 52, [708, 715], null, 1),
    block("h", "focus", 810, 50, "completed", 600, "Write architecture spec", 86),
    block("i", "short_break", 870, 10),
    block("j", "focus", 880, 50, "completed", 0, "Refactor timer engine", 83, [902]),
    block("k", "focus", 960, 25, "completed", 0, "Draft Q1 roadmap", 79, [], "android", 2),
  ];
  const ribbon = allRibbon.filter((b) => !deletedSessionIds.has(b.sessionId));
  const focusBlocks = ribbon.filter((b) => b.kind === "focus");
  const totalFocusSec = focusBlocks.reduce((s, b) => s + b.activeSec + b.overtimeSec, 0);
  const breakSec = ribbon.filter((b) => b.kind !== "focus").reduce((s, b) => s + b.activeSec, 0);
  const deepSec = Math.round(totalFocusSec * 0.745);
  const scored = focusBlocks.filter((b) => b.qualityScore != null);
  const avgQuality = scored.length > 0 ? Math.round((scored.reduce((s, b) => s + (b.qualityScore ?? 0), 0) / scored.length) * 10) / 10 : null;
  return {
    date,
    totalFocusSec,
    deepSec,
    fragmentedSec: Math.max(0, totalFocusSec - deepSec),
    breakSec,
    completedCount: focusBlocks.filter((b) => b.outcome === "completed" || b.outcome === "extended").length,
    extendedCount: focusBlocks.filter((b) => b.overtimeSec > 0).length,
    abandonedCount: focusBlocks.filter((b) => b.outcome === "abandoned").length,
    avgQuality,
    qualityBreakdown: focusBlocks.length > 0 ? { score: avgQuality ?? 82, completionScore: 90, purityScore: 79, continuityScore: 84, switchingScore: 72, usedAppTracking: true, summaryLine: "Strong completion and continuity; two mid-session switches to YouTube cost a few points." } : null,
    weekdayBaselineFocusSec: 12600,
    weekdayBaselineQuality: 76,
    weekdaySampleDays: 6,
    ribbon,
    taskAllocations: focusBlocks.length > 0 ? [
      { taskId: "t1", title: "Write architecture spec for sync engine", durationSec: 6600, percentage: 43.8 },
      { taskId: "t5", title: "Refactor timer engine state machine", durationSec: 3000, percentage: 19.9 },
      { taskId: "t2", title: "Review onboarding PR", durationSec: 1500, percentage: 10 },
      { taskId: "t3", title: "Draft Q1 roadmap narrative", durationSec: 1500, percentage: 10 },
      { taskId: null, title: "Unassigned", durationSec: 2460, percentage: 16.3 },
    ] : [],
    appBreakdown: focusBlocks.length > 0 ? activity : { totalTrackedSec: 0, focusedSec: 0, neutralSec: 0, distractingSec: 0, focusedPct: 0, apps: [] },
  };
}

function weekly(weekStart: string): WeeklyAnalytics {
  const [y, m, d] = weekStart.split("-").map(Number);
  const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const deep = [168, 204, 132, 246, 186, 54, 0];
  const frag = [52, 38, 71, 44, 60, 22, 0];
  const q = [78, 84, 69, 88, 81, 72, null];
  const days = labels.map((dayLabel, i) => ({
    date: iso(new Date(y, m - 1, d + i)),
    dayLabel,
    deepSec: empty ? 0 : deep[i] * 60,
    fragmentedSec: empty ? 0 : frag[i] * 60,
    breakSec: 1800,
    avgQuality: empty ? null : q[i],
    completedCount: 5,
    extendedCount: 1,
    abandonedCount: 0,
  }));
  const total = days.reduce((s, x) => s + x.deepSec + x.fragmentedSec, 0);
  return {
    weekStart,
    weekEnd: iso(new Date(y, m - 1, d + 6)),
    totalFocusSec: total,
    totalDeepSec: days.reduce((s, x) => s + x.deepSec, 0),
    totalFragmentedSec: days.reduce((s, x) => s + x.fragmentedSec, 0),
    avgQuality: empty ? null : 78.7,
    days,
    breakImpact: { afterBreakAvgQuality: 83, afterBreakCount: 14, skippedBreakAvgQuality: 71, skippedBreakCount: 5, deltaPoints: 12 },
  };
}

function monthly(yearMonth: string): MonthlyAnalytics {
  const [y, m] = yearMonth.split("-").map(Number);
  const count = new Date(y, m, 0).getDate();
  let rolling = 0;
  const days = Array.from({ length: count }, (_, i) => {
    const dt = new Date(y, m - 1, i + 1);
    const weekend = dt.getDay() === 0 || dt.getDay() === 6;
    const seed = Math.sin((i + 1) * 12.9898 + m) * 43758.5453;
    const r = seed - Math.floor(seed);
    const future = dt.getTime() > Date.now();
    const focus = empty || future ? 0 : Math.round((weekend ? r * 90 : 120 + r * 200) * 60);
    rolling = rolling === 0 ? focus : rolling * 0.75 + focus * 0.25;
    return {
      date: iso(dt),
      focusSec: focus,
      deepSec: Math.round(focus * (0.62 + r * 0.2)),
      avgQuality: focus > 0 ? Math.round(64 + r * 28) : null,
      rolling7dFocusSec: future ? 0 : Math.round(rolling),
      rolling7dQuality: future || empty ? null : Math.round(72 + Math.sin(i / 4) * 6),
      distractedSharePct: r * 15,
    };
  });
  return {
    yearMonth,
    totalFocusSec: days.reduce((s, x) => s + x.focusSec, 0),
    totalDeepSec: days.reduce((s, x) => s + x.deepSec, 0),
    activeDays: days.filter((x) => x.focusSec > 0).length,
    avgQuality: empty ? null : 77.4,
    days,
    tagShares: empty
      ? []
      : [
          { label: "Spec", durationSec: 64800, percentage: 38 },
          { label: "Eng", durationSec: 46800, percentage: 27.5 },
          { label: "Review", durationSec: 25200, percentage: 14.8 },
          { label: "Perf", durationSec: 14400, percentage: 8.5 },
          { label: "Untagged", durationSec: 19080, percentage: 11.2 },
        ],
  };
}

function patterns(): PatternAnalytics {
  if (empty) {
    return {
      totalFocusSessions: 0, minSessionsRequired: 10, medianSessionSec: 0, avgSessionSec: 0, p75SessionSec: 0, peakWindowLabel: null,
      slumpWindowLabel: null, recommendedFocusMin: null, recommendedBreakMin: null, naturalCliffMin: null, earlyStartAvgDeepSec: null,
      lateStartAvgDeepSec: null, circadianMatrix: [], survivalCurve: [], dayFingerprints: [], distractionTriggers: [], insights: [],
    };
  }
  const circadianMatrix = [];
  for (let dow = 0; dow < 7; dow++) {
    for (let hour = 0; hour < 24; hour++) {
      const work = hour >= 8 && hour <= 20 && dow < 5;
      const peak = Math.exp(-((hour - 10) ** 2) / 6) * 30 + Math.exp(-((hour - 15) ** 2) / 4) * 14;
      const n = work ? Math.round(1 + peak / 6) : hour >= 10 && hour <= 17 && dow >= 5 ? (hour % 3 === 0 ? 1 : 0) : 0;
      circadianMatrix.push({ dow, hour, sessionCount: n, totalFocusSec: n * 1500, avgQuality: n > 0 ? Math.round(58 + peak) : null, completionRate: 0.8 });
    }
  }
  return {
    totalFocusSessions: 86,
    minSessionsRequired: 10,
    medianSessionSec: 1620,
    avgSessionSec: 1840,
    p75SessionSec: 2700,
    peakWindowLabel: "09:00–11:00",
    slumpWindowLabel: "13:00–14:00",
    recommendedFocusMin: 40,
    recommendedBreakMin: 8,
    naturalCliffMin: 42,
    earlyStartAvgDeepSec: 15600,
    lateStartAvgDeepSec: 9900,
    circadianMatrix,
    survivalCurve: Array.from({ length: 19 }, (_, i) => {
      const minute = i * 5;
      const p = minute < 42 ? 1 - minute * 0.006 : Math.max(0.08, 0.75 - (minute - 42) * 0.014);
      return { minute, survivalProb: p, atRiskCount: Math.round(86 * p) };
    }),
    dayFingerprints: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((dayName, dow) => ({
      dow, dayName, avgDeepSec: [178, 196, 141, 214, 162, 58, 22][dow] * 60, avgQuality: 78, sessionCount: 12,
    })),
    distractionTriggers: [
      { appName: "YouTube", appExe: "chrome.exe", triggerCount: 14, peakHour: 15 },
      { appName: "Discord", appExe: "discord.exe", triggerCount: 9, peakHour: 21 },
      { appName: "Slack", appExe: "slack.exe", triggerCount: 6, peakHour: 11 },
    ],
    insights: [
      { id: "i1", category: "timing", title: "Your best focus happens before lunch", body: "Sessions started between 09:00 and 11:00 score 14 points higher on quality than your afternoon sessions.", metricBadge: "+14 pts", sampleSize: 38, confidence: "high" },
      { id: "i2", category: "cadence", title: "Try 40-minute blocks", body: "Your unbroken focus typically holds until around minute 42. A 40 / 8 cadence would end sessions before the drop-off.", metricBadge: "42m cliff", sampleSize: 86, confidence: "medium" },
      { id: "i3", category: "breaks", title: "Breaks pay for themselves", body: "Sessions that follow a real break average 12 quality points more than sessions where you skipped it.", metricBadge: "+12 pts", sampleSize: 19, confidence: "medium" },
      { id: "i4", category: "distraction", title: "YouTube creeps in mid-afternoon", body: "Most of your abandoned sessions this month started a switch to YouTube around 15:00.", metricBadge: "14 switches", sampleSize: 7, confidence: "calibrating" },
      { id: "i5", category: "feel", title: "Mornings feel better", body: "You felt locked in for 64% of sessions before noon, and 28% after.", metricBadge: "64%", sampleSize: 41, confidence: "high" },
      { id: "i6", category: "feel", title: "What scattered looks like", body: "Sessions that felt scattered had 14 app switches every 30 minutes. Locked in ones had 4.", metricBadge: "14 switches", sampleSize: 22, confidence: "medium" },
    ],
  };
}

/** What the engine sends when a focus session of 5 minutes or more ends. */
function emitFinish(patch: Partial<SessionFinish> = {}) {
  const focusSec = snapshot.elapsedSec + snapshot.overtimeSec;
  if (snapshot.kind !== "focus" || snapshot.phase === "idle" || focusSec < 300) return;
  const cycleDone = snapshot.mode === "pomodoro" && snapshot.roundIndex >= snapshot.roundsBeforeLong;
  const finish: SessionFinish = {
    focusSec,
    deepSec: Math.round(focusSec * 0.8),
    longestToday: false,
    mode: snapshot.mode,
    roundIndex: snapshot.roundIndex,
    roundsTotal: snapshot.roundsBeforeLong,
    cycleFocusSec: cycleDone ? focusSec * snapshot.roundsBeforeLong : null,
    ...patch,
  };
  void emit("locus:session-finished", finish);
}

mockWindows(label, "pill", "popover", "dashboard");

mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "get_timer_state":
        return snapshot;
      case "start_focus": {
        const preset = presets.find((p) => p.id === (a.presetId ?? snapshot.presetId)) ?? presets[0];
        const task = tasks.find((t) => t.id === a.taskId);
        snapshot = {
          ...snapshot,
          phase: "runningFocus",
          kind: "focus",
          mode: preset.mode,
          plannedSec: preset.mode === "free" ? null : preset.focusSec,
          elapsedSec: 0,
          remainingSec: preset.mode === "free" ? null : preset.focusSec,
          overtimeSec: 0,
          activeTaskId: task?.id ?? snapshot.activeTaskId,
          activeTaskTitle: task?.title ?? snapshot.activeTaskTitle,
          showFeelPrompt: false,
          breakComplete: false,
        };
        push();
        return snapshot;
      }
      case "toggle_pause":
        snapshot =
          snapshot.phase === "paused"
            ? { ...snapshot, phase: snapshot.prePausePhase ?? "runningFocus", prePausePhase: null }
            : { ...snapshot, phase: "paused", prePausePhase: snapshot.phase };
        push();
        return snapshot;
      case "pause_timer":
      case "resume_timer":
        return snapshot;
      case "stop_timer": {
        discardedSnapshot = null;
        emitFinish();
        const preset = presets.find((p) => p.id === snapshot.presetId) ?? presets[0];
        snapshot = {
          ...snapshot,
          phase: "idle",
          kind: "focus",
          cycleGroupId: null,
          roundIndex: 1,
          plannedSec: preset.mode === "free" ? null : preset.focusSec,
          elapsedSec: 0,
          remainingSec: preset.mode === "free" ? null : preset.focusSec,
          overtimeSec: 0,
          showFeelPrompt: snapshot.kind === "focus",
          lastFinishedSessionId: snapshot.kind === "focus" ? "s-last" : snapshot.lastFinishedSessionId,
          breakComplete: false,
        };
        push();
        void emit("locus:sessions-changed", null);
        return snapshot;
      }
      case "discard_session":
        if (snapshot.phase !== "idle") {
          discardedSnapshot = { ...snapshot };
          const preset = presets.find((p) => p.id === snapshot.presetId) ?? presets[0];
          snapshot = {
            ...snapshot,
            phase: "idle",
            prePausePhase: null,
            kind: "focus",
            plannedSec: preset.mode === "free" ? null : preset.focusSec,
            elapsedSec: 0,
            remainingSec: preset.mode === "free" ? null : preset.focusSec,
            overtimeSec: 0,
            awaySec: 0,
            showFeelPrompt: false,
            lastFinishedSessionId: null,
          };
          push();
          void emit("locus:activity-changed", null);
        }
        return snapshot;
      case "restore_discarded_session":
        if (snapshot.phase === "idle" && discardedSnapshot) {
          snapshot = discardedSnapshot;
          discardedSnapshot = null;
          push();
          void emit("locus:activity-changed", null);
        }
        return snapshot;
      case "start_break_now":
        discardedSnapshot = null;
        emitFinish();
        snapshot = { ...snapshot, phase: "runningBreak", kind: "short_break", plannedSec: 300, elapsedSec: 0, remainingSec: 300, overtimeSec: 0, showFeelPrompt: true, lastFinishedSessionId: "s-last" };
        push();
        void emit("locus:sessions-changed", null);
        return snapshot;
      case "skip_break":
        discardedSnapshot = null;
        snapshot = { ...snapshot, phase: "idle", kind: "focus", plannedSec: 1500, elapsedSec: 0, remainingSec: 1500, roundIndex: snapshot.roundIndex + 1, breakComplete: false };
        push();
        void emit("locus:sessions-changed", null);
        return snapshot;
      case "dismiss_break_complete":
        snapshot = { ...snapshot, breakComplete: false };
        push();
        return snapshot;
      case "resolve_away":
        if (a.action === "discard") {
          discardedSnapshot = { ...snapshot };
          const preset = presets.find((p) => p.id === snapshot.presetId) ?? presets[0];
          snapshot = {
            ...snapshot,
            phase: "idle",
            prePausePhase: null,
            kind: "focus",
            plannedSec: preset.mode === "free" ? null : preset.focusSec,
            elapsedSec: 0,
            remainingSec: preset.mode === "free" ? null : preset.focusSec,
            overtimeSec: 0,
            awaySec: 0,
            showFeelPrompt: false,
            lastFinishedSessionId: null,
          };
        } else {
          const counted = a.action === "count_offline" ? snapshot.awaySec : 0;
          const elapsedSec = snapshot.elapsedSec + counted;
          const over = snapshot.plannedSec === null ? 0 : elapsedSec - snapshot.plannedSec;
          snapshot = over > 0
            ? { ...snapshot, phase: "overtimeFocus", elapsedSec: over, remainingSec: 0, overtimeSec: over, awaySec: 0 }
            : { ...snapshot, phase: "runningFocus", elapsedSec, remainingSec: snapshot.plannedSec === null ? null : -over, awaySec: 0 };
        }
        push();
        void emit("locus:sessions-changed", null);
        return snapshot;
      case "select_preset": {
        if (a.presetId === snapshot.presetId) return snapshot;
        const preset = presets.find((p) => p.id === a.presetId) ?? presets[0];
        snapshot = {
          ...snapshot,
          presetId: preset.id,
          presetName: preset.name,
          mode: preset.mode,
          roundsBeforeLong: preset.roundsBeforeLong,
          roundIndex: snapshot.phase === "idle" ? 1 : Math.min(snapshot.roundIndex, preset.roundsBeforeLong),
          plannedSec: preset.mode === "free" ? null : preset.focusSec,
          remainingSec: preset.mode === "free" ? null : snapshot.phase === "idle" ? preset.focusSec : snapshot.remainingSec,
        };
        push();
        return snapshot;
      }
      case "set_rounds": {
        const nextRounds = Math.min(12, Math.max(2, Math.round(Number(a.rounds) || 2)));
        snapshot = {
          ...snapshot,
          roundsBeforeLong: nextRounds,
          roundIndex: Math.min(snapshot.roundIndex, nextRounds),
        };
        push();
        return snapshot;
      }
      case "set_active_task": {
        const task = tasks.find((t) => t.id === a.taskId);
        snapshot = { ...snapshot, activeTaskId: task?.id ?? null, activeTaskTitle: task?.title ?? null };
        push();
        return snapshot;
      }
      case "submit_subjective_feel":
        snapshot = { ...snapshot, showFeelPrompt: false };
        return null;
      case "list_presets":
        return presets;
      case "save_preset": {
        const p = { ...(a.preset as Preset), id: `p-${Date.now()}` };
        presets = [...presets, p];
        return p;
      }
      case "remove_preset": {
        const id = String(a.id);
        if (BUILTIN_PRESET_IDS.has(id)) {
          throw new Error("Built-in cadences cannot be deleted");
        }
        presets = presets.filter((p) => p.id !== id);
        if (snapshot.presetId === id) {
          const fallback = presets.find((p) => p.isDefault) ?? presets[0];
          if (fallback) {
            snapshot = {
              ...snapshot,
              presetId: fallback.id,
              presetName: fallback.name,
              mode: fallback.mode,
              roundsBeforeLong: fallback.roundsBeforeLong,
              plannedSec: fallback.mode === "free" ? null : fallback.focusSec,
              remainingSec: fallback.mode === "free" ? null : snapshot.phase === "idle" ? fallback.focusSec : snapshot.remainingSec,
            };
            push();
          }
        }
        return null;
      }
      case "get_tasks":
        return a.status ? tasks.filter((t) => t.status === a.status) : tasks;
      case "add_task": {
        const title = String(a.title).trim();
        const t: TaskItem = {
          id: `t-${Date.now()}`,
          title,
          notes: null,
          tag: null,
          trackedSec: 0,
          status: (a.status as TaskItem["status"]) ?? "today",
          sortOrder: Math.min(0, ...tasks.map((x) => x.sortOrder)) - 1,
          createdAtUtc: Math.floor(Date.now() / 1000),
          completedAtUtc: null,
          dueAtUtc: null,
          reminderMode: "none",
          reminderCount: 0,
          reminderSpacingSec: 1800,
          remindAtDue: true,
          reminderOffsetsSec: [],
        };
        tasks = [t, ...tasks];
        void emit("locus:tasks-changed", null);
        return t;
      }
      case "edit_task":
        tasks = tasks.map((t) => {
          if (t.id !== a.id) return t;
          const next = { ...t, ...(a as Partial<TaskItem>) };
          return { ...next, completedAtUtc: next.status === "done" ? (t.completedAtUtc ?? Math.floor(Date.now() / 1000)) : null };
        });
        if (a.id === snapshot.activeTaskId) {
          snapshot = { ...snapshot, activeTaskTitle: tasks.find((t) => t.id === a.id)?.title ?? null };
          push();
        }
        void emit("locus:tasks-changed", null);
        return tasks.find((t) => t.id === a.id);
      case "set_task_deadline": {
        const dueAtUtc = (a.dueAtUtc as number | null) ?? null;
        const reminderMode = dueAtUtc ? ((a.reminderMode as TaskItem["reminderMode"]) ?? "none") : "none";
        const reminderCount = Number(a.reminderCount ?? 0);
        const reminderSpacingSec = Number(a.reminderSpacingSec ?? 1800);
        const remindAtDue = Boolean(a.remindAtDue ?? true);
        const reminderOffsetsSec = Array.isArray(a.reminderOffsetsSec) ? (a.reminderOffsetsSec as number[]) : [];
        tasks = tasks.map((t) =>
          t.id === a.id
            ? {
                ...t,
                dueAtUtc,
                reminderMode,
                reminderCount,
                reminderSpacingSec,
                remindAtDue,
                reminderOffsetsSec,
              }
            : t,
        );
        void emit("locus:tasks-changed", null);
        return tasks.find((t) => t.id === a.id);
      }
      case "snooze_task_reminder":
        return null;
      case "reorder_task_list": {
        const ids = a.orderedIds as string[];
        tasks = tasks.map((t) => (ids.includes(t.id) ? { ...t, sortOrder: ids.indexOf(t.id) } : t)).sort((x, y) => x.sortOrder - y.sortOrder);
        return null;
      }
      case "remove_task":
        tasks = tasks.filter((t) => t.id !== a.id);
        return null;
      case "get_today_activity":
        return activity;
      case "get_session_activity":
        return snapshot.phase === "idle"
          ? { totalTrackedSec: 0, focusedSec: 0, neutralSec: 0, distractingSec: 0, focusedPct: 100, apps: [] }
          : sessionActivity;
      case "get_daily_view":
        return daily(String(a.date));
      case "get_weekly_view":
        return weekly(String(a.weekStart));
      case "get_monthly_view":
        return monthly(String(a.yearMonth));
      case "get_patterns_view":
        return patterns();
      case "remove_session":
        deletedSessionIds.add(String(a.sessionId));
        void emit("locus:tasks-changed", null);
        void emit("locus:activity-changed", null);
        void emit("locus:sessions-changed", null);
        return null;
      case "fetch_settings":
        return settings;
      case "update_settings":
        settings = a.settings as AppSettings;
        void emit("locus:settings-changed", settings);
        return settings;
      case "get_app_rules":
        return rules;
      case "save_app_rule": {
        const r = { ...(a.rule as AppRule), id: Date.now() };
        rules = [...rules, r];
        return r;
      }
      case "reclassify_app": {
        const scope = String(a.scope ?? "always");
        const label = a.displayLabel ? String(a.displayLabel) : null;
        const cls = a.classification as "focused" | "neutral" | "distracting";
        const match = (x: { appExe: string; appName: string }) =>
          x.appExe === a.appExe && (!label || x.appName === label);
        if (scope === "session") {
          for (const app of sessionActivity.apps) {
            if (match(app)) {
              app.classification = cls;
              app.sessionOverride = true;
            }
          }
          recomputeSummary(sessionActivity);
        } else if (scope === "reset") {
          for (const app of sessionActivity.apps) {
            if (match(app)) {
              app.classification = app.defaultClassification ?? "neutral";
              app.sessionOverride = false;
            }
          }
          recomputeSummary(sessionActivity);
        } else {
          for (const app of sessionActivity.apps) {
            if (match(app)) {
              app.classification = cls;
              app.defaultClassification = cls;
              app.sessionOverride = false;
            }
          }
          recomputeSummary(sessionActivity);
          for (const app of activity.apps) {
            if (match(app)) {
              app.classification = cls;
              app.defaultClassification = cls;
            }
          }
          recomputeSummary(activity);
        }
        void emit("locus:activity-changed", null);
        return null;
      }
      case "remove_app_rule":
        rules = rules.filter((r) => r.id !== a.id);
        return null;
      case "export_data":
        return `C:\\Users\\you\\Downloads\\locus-export.${a.format}`;
      case "save_week_picture":
        return `C:\\Users\\you\\Downloads\\Locus week ${a.weekStart}.png`;
      case "open_capture":
        void emit("locus:capture-open", { viaShortcut: false });
        return null;
      case "close_capture":
        return null;
      case "show_pill_menu": // a native menu; nothing to show in the browser
        return null;
      case "set_pill_offset":
        return a.offsetX;
      case "get_popover_size":
        return popoverSize();
      case "set_popover_height": {
        const size = popoverSize(a.height as number);
        if (a.persist) popoverHeight = size.height;
        return size;
      }
      case "begin_popover_scale":
        return null;
      case "set_popover_scale":
        popoverScale = Math.min(Math.max(a.scale as number, 0.75), 1.39);
        // Stands in for the webview zoom, which also changes devicePixelRatio.
        document.documentElement.style.zoom = String(popoverScale);
        Object.defineProperty(window, "devicePixelRatio", { value: PAGE_DPR * popoverScale, configurable: true });
        window.dispatchEvent(new Event("resize"));
        return popoverSize();
      case "get_dashboard_tab":
        return params.get("tab") ?? "daily";
      case "get_app_version":
        return "0.6.0";
      case "get_cached_update":
        return null;
      case "check_for_update":
        return {
          currentVersion: "0.6.0",
          available: false,
          version: null,
          notes: null,
          pubDate: null,
        };
      case "install_update":
        return null;
      case "get_sync_status":
        return syncStatus;
      case "start_pairing": {
        const pairing = makePairingSession();
        syncStatus = {
          ...syncStatus,
          serverRunning: true,
          lastError: null,
          pairing,
        };
        pushSyncStatus();
        return pairing;
      }
      case "cancel_pairing":
        syncStatus = {
          ...syncStatus,
          serverRunning: Boolean(syncStatus.pairedDevice),
          pairing: null,
        };
        pushSyncStatus();
        return null;
      case "unpair_device": {
        const removed = syncStatus.pairedDevice;
        lastUnpairedDevice = removed;
        syncStatus = {
          ...syncStatus,
          pairedDevice: null,
          connected: false,
          syncing: false,
          serverRunning: false,
        };
        pushSyncStatus();
        return removed;
      }
      case "restore_unpaired_device": {
        const dev = (a.device as PairedDeviceInfo | undefined) ?? lastUnpairedDevice;
        if (dev) {
          lastUnpairedDevice = null;
          syncStatus = {
            ...syncStatus,
            pairedDevice: dev,
            connected: true,
            serverRunning: true,
            lastSyncedAtUtc: dev.lastSyncedAtUtc,
          };
          pushSyncStatus();
        }
        return null;
      }
      case "trigger_sync_now": {
        if (!syncStatus.pairedDevice) return null;
        syncStatus = { ...syncStatus, syncing: true, lastError: null };
        pushSyncStatus();
        setTimeout(() => {
          const ts = Math.floor(Date.now() / 1000);
          syncStatus = {
            ...syncStatus,
            syncing: false,
            connected: true,
            lastSyncedAtUtc: ts,
            pairedDevice: syncStatus.pairedDevice
              ? { ...syncStatus.pairedDevice, lastSyncedAtUtc: ts }
              : null,
          };
          pushSyncStatus();
        }, 500);
        return null;
      }
      case "set_sync_device_name": {
        const nextName = String(a.name ?? "").trim() || "Desktop";
        syncStatus = { ...syncStatus, deviceName: nextName };
        pushSyncStatus();
        return syncStatus;
      }
      case "set_phone_distraction_guard":
        syncStatus = { ...syncStatus, phoneDistractionGuard: Boolean(a.enabled) };
        pushSyncStatus();
        return syncStatus;
      case "plugin:window|is_visible":
        return true;
      default:
        return null;
    }
  },
  { shouldMockEvents: true },
);

(window as unknown as { __locus: unknown }).__locus = {
  phase(name: string) {
    snapshot = baseSnapshot(name);
    push();
  },
  get() {
    return snapshot;
  },
  timer(patch: Partial<TimerSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    push();
  },
  settings(patch: Partial<AppSettings>) {
    settings = { ...settings, ...patch };
    void emit("locus:settings-changed", settings);
  },
  /** Ends the current focus session with a break, showing the finish with these numbers. */
  finish(patch: Partial<SessionFinish> = {}) {
    emitFinish(patch);
    snapshot = { ...baseSnapshot("break"), roundIndex: snapshot.roundIndex, mode: snapshot.mode, elapsedSec: 0, remainingSec: 300 };
    push();
  },
  /** What Ctrl+Alt+N sends. */
  capture() {
    void emit("locus:capture-open", { viaShortcut: true });
  },
  hover(hovered: boolean) {
    void emit("locus:pill-hover", hovered);
  },
  popover(open: boolean, instant = false) {
    void emit("locus:popover-visibility", { open, instant });
  },
};

console.info(`[locus] browser preview backend active (window "${label}", scenario "${scenario}")`);
