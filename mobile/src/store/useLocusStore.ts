import * as Haptics from "expo-haptics";
import { create } from "zustand";
import {
  cacheAppIcon,
  classifyApp,
  clearCheckpoint,
  commitSession,
  createTask as dbCreateTask,
  deleteAppRule as dbDeleteAppRule,
  deletePreset as dbDeletePreset,
  deleteSession as dbDeleteSession,
  deleteTask as dbDeleteTask,
  fetchSettings,
  getActivityForDate,
  getCachedIconMap,
  getTodayFocusSec,
  listAppRules,
  listPresets,
  listTasks,
  listUpcomingPendingReminders,
  loadCheckpoint,
  markDueRemindersFired,
  saveAppRule as dbSaveAppRule,
  saveCheckpoint,
  savePreset as dbSavePreset,
  saveSettings,
  setDefaultAppClassification,
  setSessionSubjectiveFeel,
  setTaskDeadline as dbSetTaskDeadline,
  snoozeTaskReminder as dbSnoozeTaskReminder,
  summarizeActivities,
  updateTask as dbUpdateTask,
} from "../db/queries";
import { formatClock, generateId, localDateStr } from "../format";
import { locusNative, type TimerNotificationPayload } from "../native/locusNative";
import {
  DEFAULT_SETTINGS,
  type ActivityEventRecord,
  type ActivitySummary,
  type AppRule,
  type AppSettings,
  type Classification,
  type DeadlineDraft,
  type Preset,
  type SessionKind,
  type SessionSegmentRecord,
  type TaskItem,
  type TaskStatus,
  type TimerMode,
  type TimerPhase,
} from "../types";
import { useToastStore } from "./useToastStore";

interface LiveActivity {
  appExe: string;
  appName: string;
  classification: Classification;
  startedAtMs: number;
  startedAtUtc: number;
}

interface CheckpointData {
  sessionId: string;
  kind: SessionKind;
  presetId: string;
  cycleGroupId: string | null;
  roundIndex: number;
  roundsBeforeLong: number;
  activeTaskId: string | null;
  plannedSec: number | null;
  accumulatedActiveSec: number;
  accumulatedOvertimeSec: number;
  accumulatedPausedSec: number;
  pauseCount: number;
  sessionStartedUtc: number;
  segments: SessionSegmentRecord[];
  activities: ActivityEventRecord[];
  wasOvertime: boolean;
  sessionOverrides: [string, Classification][];
}

interface DiscardedBackup {
  phase: TimerPhase;
  prePausePhase: TimerPhase | null;
  sessionId: string;
  kind: SessionKind;
  presetId: string;
  cycleGroupId: string | null;
  roundIndex: number;
  activeTaskId: string | null;
  plannedSec: number | null;
  accumulatedActiveSec: number;
  accumulatedOvertimeSec: number;
  accumulatedPausedSec: number;
  pauseCount: number;
  sessionStartedUtc: number;
  segments: SessionSegmentRecord[];
  activities: ActivityEventRecord[];
  sessionOverrides: [string, Classification][];
}

interface LocusState {
  ready: boolean;
  presets: Preset[];
  tasks: TaskItem[];
  rules: AppRule[];
  settings: AppSettings;

  // Timer state
  phase: TimerPhase;
  prePausePhase: TimerPhase | null;
  sessionId: string | null;
  kind: SessionKind;
  presetId: string;
  cycleGroupId: string | null;
  roundIndex: number;
  roundsBeforeLong: number;
  activeTaskId: string | null;
  plannedSec: number | null;
  accumulatedActiveSec: number;
  accumulatedOvertimeSec: number;
  accumulatedPausedSec: number;
  pauseCount: number;
  runStartMs: number;
  pauseStartMs: number | null;
  sessionStartedUtc: number;
  todayFocusSecCached: number;
  lastFinishedSessionId: string | null;
  feelPromptUntilUtc: number | null;
  breakComplete: boolean;

  // Live segment & activity tracking
  segments: SessionSegmentRecord[];
  currentSegmentStartUtc: number;
  currentSegmentType: "active" | "paused" | "overtime";
  currentSegmentTaskId: string | null;
  activities: ActivityEventRecord[];
  currentActivity: LiveActivity | null;
  sessionOverrides: Map<string, Classification>;
  todayActivity: ActivitySummary;
  sessionActivity: ActivitySummary;

  // Displayed tick counters (updated at 1 Hz)
  elapsedSec: number;
  remainingSec: number | null;
  overtimeSec: number;
  sessionsRevision: number;

  // Lifecycle & actions
  init: () => void;
  tick: () => void;
  refreshData: () => void;
  refreshActivity: () => void;
  syncUsageFromOs: () => Promise<ActivityEventRecord[]>;

  // Timer actions
  startFocus: (presetId?: string | null, taskId?: string | null) => void;
  togglePause: () => void;
  pauseTimer: () => void;
  resumeTimer: () => void;
  stopTimer: () => void;
  discardSession: () => void;
  restoreDiscardedSession: () => void;
  startBreakNow: () => void;
  skipBreak: () => void;
  dismissBreakComplete: () => void;
  selectPreset: (presetId: string) => void;
  setRounds: (rounds: number) => void;
  setActiveTask: (taskId: string | null) => void;
  submitFeel: (feel: 1 | 2 | 3) => void;
  saveCustomPreset: (preset: Preset) => void;
  removeCustomPreset: (id: string) => void;

  // Task actions
  addTask: (title: string, status?: TaskStatus, deadline?: DeadlineDraft | null) => void;
  editTask: (id: string, patch: { title?: string; status?: TaskStatus; notes?: string | null }) => void;
  setTaskDeadline: (id: string, draft: DeadlineDraft) => void;
  snoozeReminder: (taskId: string, sec: number) => void;
  removeTask: (id: string) => void;

  // Rules & settings
  updateSettings: (patch: Partial<AppSettings>) => void;
  reclassifyApp: (
    appExe: string,
    appName: string,
    classification: Classification,
    scope: "session" | "always" | "reset",
  ) => void;
  saveRule: (rule: AppRule) => void;
  removeRule: (id: number) => void;
  removeSession: (sessionId: string) => void;
}

let tickerHandle: ReturnType<typeof setInterval> | null = null;
let tickCounter = 0;
let lastNotifKey = "";
let discardedBackup: DiscardedBackup | null = null;
let pendingFeel: { sessionId: string; feel: 1 | 2 | 3 } | null = null;
let notifPermRequested = false;

function stableTaskNotifId(taskId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < taskId.length; i++) {
    hash ^= taskId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 6000 + (Math.abs(hash) % 50000);
}

function syncAlarmsFromDb() {
  const nowUtc = Math.floor(Date.now() / 1000);
  const upcoming = listUpcomingPendingReminders(nowUtc);
  void locusNative.syncDeadlineAlarms(
    upcoming.map((r) => ({
      id: stableTaskNotifId(r.taskId) + (r.id % 100),
      taskId: r.taskId,
      taskTitle: r.taskTitle,
      fireAtMs: r.fireAtUtc * 1000,
      dueAtMs: r.dueAtUtc * 1000,
      isAtDue: r.offsetSec <= 0,
      remainingSec: Math.max(0, r.dueAtUtc - r.fireAtUtc),
    })),
  );
}

function buildLiveActivities(
  activities: ActivityEventRecord[],
  current: LiveActivity | null,
  nowMs: number,
): ActivityEventRecord[] {
  const out = [...activities];
  if (current) {
    const dur = Math.floor(Math.max(0, nowMs - current.startedAtMs) / 1000);
    if (dur > 0) {
      out.push({
        appExe: current.appExe,
        appName: current.appName,
        classification: current.classification,
        startedAtUtc: current.startedAtUtc,
        durationSec: dur,
      });
    }
  }
  return out;
}

function closeSegmentToList(s: LocusState, nowUtc: number): SessionSegmentRecord[] {
  if (!s.sessionId || s.currentSegmentStartUtc <= 0) return [...s.segments];
  const dur = Math.max(0, nowUtc - s.currentSegmentStartUtc);
  if (dur <= 0) return [...s.segments];
  return [
    ...s.segments,
    {
      taskId:
        s.currentSegmentType === "paused" || s.kind !== "focus" ? null : s.currentSegmentTaskId,
      segmentType: s.currentSegmentType,
      startedAtUtc: s.currentSegmentStartUtc,
      endedAtUtc: nowUtc,
      durationSec: dur,
    },
  ];
}

function computeSessionOutcome(
  activeSec: number,
  overtimeSec: number,
  plannedSec: number | null,
  skipped = false,
): "completed" | "extended" | "abandoned" | "skipped" {
  if (skipped) return "skipped";
  if (overtimeSec > 0) return "extended";
  if (plannedSec != null) {
    return activeSec + 2 >= plannedSec ? "completed" : "abandoned";
  }
  return activeSec >= 300 ? "completed" : "abandoned";
}

function computeDisplayCounters(s: LocusState, nowMs: number) {
  const runDelta =
    s.phase === "runningFocus" || s.phase === "runningBreak"
      ? Math.floor(Math.max(0, nowMs - s.runStartMs) / 1000)
      : 0;
  const otDelta =
    s.phase === "overtimeFocus"
      ? Math.floor(Math.max(0, nowMs - s.runStartMs) / 1000)
      : 0;

  const activeSec = s.accumulatedActiveSec + runDelta;
  const overtimeSec = s.accumulatedOvertimeSec + otDelta;
  const preset = s.presets.find((p) => p.id === s.presetId) ?? s.presets[0];

  const elapsedSec = activeSec;
  let remainingSec: number | null = null;
  if (s.phase === "idle") {
    remainingSec = preset && preset.mode === "pomodoro" ? preset.focusSec : null;
  } else if (
    s.phase === "overtimeFocus" ||
    (s.phase === "paused" && s.prePausePhase === "overtimeFocus")
  ) {
    remainingSec = 0;
  } else if (s.plannedSec != null) {
    remainingSec = Math.max(0, s.plannedSec - activeSec);
  }
  return { activeSec, overtimeSec, elapsedSec, remainingSec };
}

function persistCheckpointFromState(s: LocusState, nowMs: number): void {
  if (s.phase === "idle" || !s.sessionId) return;
  const nowUtc = Math.floor(nowMs / 1000);
  const { activeSec, overtimeSec } = computeDisplayCounters(s, nowMs);
  const pausedDelta =
    s.phase === "paused" && s.pauseStartMs
      ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
      : 0;
  const cp: CheckpointData = {
    sessionId: s.sessionId,
    kind: s.kind,
    presetId: s.presetId,
    cycleGroupId: s.cycleGroupId,
    roundIndex: s.roundIndex,
    roundsBeforeLong: s.roundsBeforeLong,
    activeTaskId: s.activeTaskId,
    plannedSec: s.plannedSec,
    accumulatedActiveSec: activeSec,
    accumulatedOvertimeSec: overtimeSec,
    accumulatedPausedSec: s.accumulatedPausedSec + pausedDelta,
    pauseCount: s.pauseCount,
    sessionStartedUtc: s.sessionStartedUtc,
    segments: closeSegmentToList(s, nowUtc),
    activities: buildLiveActivities(s.activities, s.currentActivity, nowMs),
    wasOvertime:
      s.phase === "overtimeFocus" ||
      (s.phase === "paused" && s.prePausePhase === "overtimeFocus"),
    sessionOverrides: Array.from(s.sessionOverrides.entries()),
  };
  try {
    saveCheckpoint(JSON.stringify(cp));
  } catch {
    // ignore checkpoint persistence error
  }
}

async function fetchFinalUsageActivities(
  trackingEnabled: boolean,
  kind: SessionKind,
  startedUtc: number,
  nowMs: number,
  rules: AppRule[],
  overrides: Map<string, Classification>,
  fallback: ActivityEventRecord[],
): Promise<ActivityEventRecord[]> {
  if (!trackingEnabled || kind !== "focus" || startedUtc <= 0) {
    return fallback;
  }
  try {
    const cachedPkgs = Array.from(getCachedIconMap().keys());
    const intervals = await locusNative.queryUsageIntervals(
      startedUtc * 1000,
      nowMs,
      cachedPkgs,
    );
    if (intervals.length === 0) return fallback;
    return intervals.map((item) => {
      const pkg = item.packageName.toLowerCase();
      if (item.iconBase64) {
        cacheAppIcon(pkg, `data:image/png;base64,${item.iconBase64}`);
      }
      const classified = classifyApp(rules, pkg, item.appName);
      const ovKey = `${pkg}::${classified.appName}`;
      return {
        appExe: pkg,
        appName: classified.appName,
        classification: overrides.get(ovKey) ?? classified.classification,
        startedAtUtc: item.startedAtUtc,
        durationSec: item.durationSec,
      };
    });
  } catch {
    return fallback;
  }
}

async function commitSessionAsync(params: {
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
  nowMs: number;
  taskId: string | null;
  segments: SessionSegmentRecord[];
  fallbackActivities: ActivityEventRecord[];
  rules: AppRule[];
  overrides: Map<string, Classification>;
  trackingEnabled: boolean;
  onDone: () => void;
}) {
  const finalActivities = await fetchFinalUsageActivities(
    params.trackingEnabled,
    params.kind,
    params.startedAtUtc,
    params.nowMs,
    params.rules,
    params.overrides,
    params.fallbackActivities,
  );
  commitSession({
    id: params.id,
    kind: params.kind,
    mode: params.mode,
    presetId: params.presetId,
    cycleGroupId: params.cycleGroupId,
    roundIndex: params.roundIndex,
    plannedSec: params.plannedSec,
    activeSec: params.activeSec,
    overtimeSec: params.overtimeSec,
    pausedSec: params.pausedSec,
    pauseCount: params.pauseCount,
    outcome: params.outcome,
    startedAtUtc: params.startedAtUtc,
    endedAtUtc: params.endedAtUtc,
    taskId: params.taskId,
    activities: finalActivities,
    segments: params.segments,
  });
  if (pendingFeel && pendingFeel.sessionId === params.id) {
    setSessionSubjectiveFeel(params.id, pendingFeel.feel);
    pendingFeel = null;
  }
  params.onDone();
}

function pushTimerNotification(s: LocusState, nowMs: number) {
  const { elapsedSec, remainingSec, overtimeSec } = computeDisplayCounters(s, nowMs);
  const preset = s.presets.find((p) => p.id === s.presetId);
  const activeTask = s.tasks.find((t) => t.id === s.activeTaskId);
  const taskSuffix = activeTask ? ` · ${activeTask.title}` : "";

  let payload: TimerNotificationPayload;
  if (s.phase === "idle") {
    payload = {
      active: false,
      title: "Locus",
      subtitle: "",
      chronometerBaseMs: null,
      countDown: true,
      showPause: false,
      showResume: false,
      showStartBreak: false,
      showSkipBreak: false,
      showStop: false,
    };
  } else if (s.phase === "runningFocus") {
    const isFree = preset?.mode === "free";
    payload = {
      active: true,
      title: `Focus${taskSuffix}`,
      subtitle: isFree ? "Flow" : `Round ${s.roundIndex} of ${s.roundsBeforeLong}`,
      chronometerBaseMs: isFree
        ? nowMs - elapsedSec * 1000
        : nowMs + (remainingSec ?? 0) * 1000,
      countDown: !isFree,
      showPause: true,
      showResume: false,
      showStartBreak: false,
      showSkipBreak: false,
      showStop: true,
    };
  } else if (s.phase === "overtimeFocus") {
    payload = {
      active: true,
      title: `Overtime${taskSuffix}`,
      subtitle: "Tap Start break when ready",
      chronometerBaseMs: nowMs - overtimeSec * 1000,
      countDown: false,
      showPause: false,
      showResume: false,
      showStartBreak: true,
      showSkipBreak: false,
      showStop: true,
    };
  } else if (s.phase === "runningBreak") {
    payload = {
      active: true,
      title: s.kind === "long_break" ? "Long break" : "Short break",
      subtitle: `Round ${s.roundIndex} of ${s.roundsBeforeLong}`,
      chronometerBaseMs: nowMs + (remainingSec ?? 0) * 1000,
      countDown: true,
      showPause: false,
      showResume: false,
      showStartBreak: false,
      showSkipBreak: true,
      showStop: true,
    };
  } else {
    const shown =
      s.prePausePhase === "overtimeFocus" ? overtimeSec : (remainingSec ?? elapsedSec);
    payload = {
      active: true,
      title: `${s.kind === "focus" ? "Paused" : "Break paused"} · ${formatClock(shown).text}`,
      subtitle: activeTask?.title ?? "Tap Resume to continue",
      chronometerBaseMs: null,
      countDown: true,
      showPause: false,
      showResume: true,
      showStartBreak: false,
      showSkipBreak: false,
      showStop: true,
    };
  }

  const bucket = payload.chronometerBaseMs != null ? Math.floor(payload.chronometerBaseMs / 3000) : null;
  const key = `${payload.active}|${s.phase}|${payload.title}|${payload.subtitle}|${bucket}|${payload.countDown}`;
  if (key === lastNotifKey) return;
  lastNotifKey = key;
  void locusNative.updateTimerNotification(payload);
}

const EMPTY_ACTIVITY: ActivitySummary = {
  totalTrackedSec: 0,
  focusedSec: 0,
  neutralSec: 0,
  distractingSec: 0,
  focusedPct: 0,
  apps: [],
};

export const useLocusStore = create<LocusState>((set, get) => ({
  ready: false,
  presets: [],
  tasks: [],
  rules: [],
  settings: DEFAULT_SETTINGS,

  phase: "idle",
  prePausePhase: null,
  sessionId: null,
  kind: "focus",
  presetId: "preset_25_5",
  cycleGroupId: null,
  roundIndex: 1,
  roundsBeforeLong: 4,
  activeTaskId: null,
  plannedSec: 1500,
  accumulatedActiveSec: 0,
  accumulatedOvertimeSec: 0,
  accumulatedPausedSec: 0,
  pauseCount: 0,
  runStartMs: 0,
  pauseStartMs: null,
  sessionStartedUtc: 0,
  todayFocusSecCached: 0,
  lastFinishedSessionId: null,
  feelPromptUntilUtc: null,
  breakComplete: false,

  segments: [],
  currentSegmentStartUtc: 0,
  currentSegmentType: "active",
  currentSegmentTaskId: null,
  activities: [],
  currentActivity: null,
  sessionOverrides: new Map(),
  todayActivity: EMPTY_ACTIVITY,
  sessionActivity: EMPTY_ACTIVITY,

  elapsedSec: 0,
  remainingSec: 1500,
  overtimeSec: 0,
  sessionsRevision: 0,

  init: () => {
    if (get().ready) return;
    const presets = listPresets();
    const defPreset = presets.find((p) => p.isDefault) ?? presets[0];
    const tasks = listTasks();
    const rules = listAppRules();
    const settings = fetchSettings();
    const todayFocusSecCached = getTodayFocusSec();

    set({
      ready: true,
      presets,
      tasks,
      rules,
      settings,
      presetId: defPreset?.id ?? "preset_25_5",
      roundsBeforeLong: defPreset?.roundsBeforeLong ?? 4,
      plannedSec: defPreset && defPreset.mode === "pomodoro" ? defPreset.focusSec : null,
      remainingSec: defPreset && defPreset.mode === "pomodoro" ? defPreset.focusSec : null,
      todayFocusSecCached,
    });

    const cp = loadCheckpoint();
    if (cp) {
      const nowMs = Date.now();
      const nowUtc = Math.floor(nowMs / 1000);
      let restored = false;
      if (nowUtc - cp.updatedAtUtc <= 86400) {
        try {
          const parsed = JSON.parse(cp.stateJson) as Partial<CheckpointData>;
          if (
            parsed &&
            typeof parsed.sessionId === "string" &&
            (parsed.kind === "focus" ||
              parsed.kind === "short_break" ||
              parsed.kind === "long_break") &&
            typeof parsed.presetId === "string"
          ) {
            const matchedPreset = presets.find((p) => p.id === parsed.presetId) ?? defPreset;
            const validTaskId =
              parsed.activeTaskId && tasks.some((t) => t.id === parsed.activeTaskId)
                ? parsed.activeTaskId
                : null;
            const prePausePhase: TimerPhase = parsed.wasOvertime
              ? "overtimeFocus"
              : parsed.kind === "focus"
                ? "runningFocus"
                : "runningBreak";
            set({
              phase: "paused",
              prePausePhase,
              sessionId: parsed.sessionId,
              kind: parsed.kind,
              presetId: matchedPreset?.id ?? parsed.presetId,
              cycleGroupId: parsed.cycleGroupId ?? null,
              roundIndex: typeof parsed.roundIndex === "number" ? parsed.roundIndex : 1,
              roundsBeforeLong:
                typeof parsed.roundsBeforeLong === "number"
                  ? Math.max(2, Math.min(12, parsed.roundsBeforeLong))
                  : (matchedPreset?.roundsBeforeLong ?? 4),
              activeTaskId: validTaskId,
              plannedSec: parsed.plannedSec ?? null,
              accumulatedActiveSec: Math.max(0, parsed.accumulatedActiveSec ?? 0),
              accumulatedOvertimeSec: Math.max(0, parsed.accumulatedOvertimeSec ?? 0),
              accumulatedPausedSec: Math.max(0, parsed.accumulatedPausedSec ?? 0),
              pauseCount: Math.max(0, parsed.pauseCount ?? 0),
              pauseStartMs: nowMs,
              runStartMs: nowMs,
              sessionStartedUtc: parsed.sessionStartedUtc ?? nowUtc,
              segments: Array.isArray(parsed.segments) ? parsed.segments : [],
              currentSegmentStartUtc: nowUtc,
              currentSegmentType: "paused",
              currentSegmentTaskId: null,
              activities: Array.isArray(parsed.activities) ? parsed.activities : [],
              currentActivity: null,
              sessionOverrides: new Map(
                Array.isArray(parsed.sessionOverrides) ? parsed.sessionOverrides : [],
              ),
              breakComplete: false,
            });
            const counters = computeDisplayCounters(get(), nowMs);
            set({
              elapsedSec: counters.elapsedSec,
              remainingSec: counters.remainingSec,
              overtimeSec: counters.overtimeSec,
            });
            pushTimerNotification(get(), nowMs);
            restored = true;
          }
        } catch {
          restored = false;
        }
      }
      if (!restored) {
        clearCheckpoint();
      }
    }

    get().refreshActivity();
    syncAlarmsFromDb();

    // Wire native notification buttons (Pause / Resume / Stop / Break / Skip / Snooze)
    locusNative.onNotificationAction((ev) => {
      const st = get();
      if (ev.action === "pause") st.pauseTimer();
      else if (ev.action === "resume") st.resumeTimer();
      else if (ev.action === "stop") st.stopTimer();
      else if (ev.action === "start_break") st.startBreakNow();
      else if (ev.action === "skip_break") st.skipBreak();
      else if (ev.action === "snooze_reminder" && ev.taskId) st.snoozeReminder(ev.taskId, 900);
    });

    if (tickerHandle) clearInterval(tickerHandle);
    tickerHandle = setInterval(() => get().tick(), 1000);
  },

  refreshData: () => {
    const presets = listPresets();
    const tasks = listTasks();
    const rules = listAppRules();
    const settings = fetchSettings();
    const todayFocusSecCached = getTodayFocusSec();
    set((s) => ({
      presets,
      tasks,
      rules,
      settings,
      todayFocusSecCached,
      sessionsRevision: s.sessionsRevision + 1,
    }));
    get().refreshActivity();
  },

  refreshActivity: () => {
    const s = get();
    const iconMap = getCachedIconMap();
    const todayActivity = getActivityForDate(localDateStr(), s.activities, s.rules, s.sessionOverrides);
    const sessionActivity = summarizeActivities(s.activities, s.rules, s.sessionOverrides, iconMap);
    set({ todayActivity, sessionActivity });
  },

  syncUsageFromOs: async () => {
    const s = get();
    if (
      !s.settings.appTrackingEnabled ||
      s.kind !== "focus" ||
      (s.phase !== "runningFocus" && s.phase !== "overtimeFocus") ||
      s.sessionStartedUtc <= 0
    ) {
      return s.activities;
    }
    const startMs = s.sessionStartedUtc * 1000;
    const endMs = Date.now();
    const cachedPkgs = Array.from(getCachedIconMap().keys());
    const intervals = await locusNative.queryUsageIntervals(startMs, endMs, cachedPkgs);

    const cur = get();
    if (cur.sessionId !== s.sessionId) return cur.activities;

    const events: ActivityEventRecord[] = [];
    for (const item of intervals) {
      const pkg = item.packageName.toLowerCase();
      if (item.iconBase64) {
        cacheAppIcon(pkg, `data:image/png;base64,${item.iconBase64}`);
      }
      const classified = classifyApp(cur.rules, pkg, item.appName);
      const ovKey = `${pkg}::${classified.appName}`;
      const finalCls = cur.sessionOverrides.get(ovKey) ?? classified.classification;
      events.push({
        appExe: pkg,
        appName: classified.appName,
        classification: finalCls,
        startedAtUtc: item.startedAtUtc,
        durationSec: item.durationSec,
      });
    }

    set({ activities: events, currentActivity: null });
    get().refreshActivity();
    return events;
  },

  tick: () => {
    const s = get();
    if (!s.ready) return;
    tickCounter++;
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);

    // Expire feel prompt after 12 seconds
    if (s.feelPromptUntilUtc != null && nowUtc > s.feelPromptUntilUtc) {
      set({ feelPromptUntilUtc: null });
    }

    // Active timer transitions
    if (s.phase === "runningFocus" || s.phase === "runningBreak" || s.phase === "overtimeFocus") {
      const { activeSec, overtimeSec, elapsedSec, remainingSec } = computeDisplayCounters(s, nowMs);

      if (s.phase === "runningFocus" && s.plannedSec != null && activeSec >= s.plannedSec) {
        const preset = s.presets.find((p) => p.id === s.presetId);
        if (s.settings.soundEnabled) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
        if (s.settings.gentleOvertime && (preset?.allowOvertime ?? true)) {
          const otSec = Math.max(0, activeSec - s.plannedSec);
          const closedSegs = closeSegmentToList(s, nowUtc);
          set({
            phase: "overtimeFocus",
            accumulatedActiveSec: s.plannedSec,
            accumulatedOvertimeSec: otSec,
            runStartMs: nowMs,
            elapsedSec: s.plannedSec,
            remainingSec: 0,
            overtimeSec: otSec,
            segments: closedSegs,
            currentSegmentStartUtc: nowUtc,
            currentSegmentType: "overtime",
            currentSegmentTaskId: s.activeTaskId,
          });
          if (s.settings.soundEnabled) {
            void locusNative.notifyAlert({
              id: 4050,
              title: "Focus block complete",
              body: "Counting gentle overtime. Tap Start break when ready.",
              vibrate: true,
            });
          }
          pushTimerNotification(get(), nowMs);
          persistCheckpointFromState(get(), nowMs);
        } else {
          if (s.settings.soundEnabled) {
            void locusNative.notifyAlert({
              id: 4050,
              title: "Focus block complete",
              body: "Time for a break.",
              vibrate: true,
            });
          }
          get().startBreakNow();
        }
        return;
      }

      if (s.phase === "runningBreak" && s.plannedSec != null && activeSec >= s.plannedSec) {
        const preset = s.presets.find((p) => p.id === s.presetId);
        const idlePlanned = preset && preset.mode === "pomodoro" ? preset.focusSec : null;
        const closedSegs = closeSegmentToList(s, nowUtc);
        if (s.sessionId) {
          commitSession({
            id: s.sessionId,
            kind: s.kind,
            mode: preset?.mode ?? "pomodoro",
            presetId: s.presetId,
            cycleGroupId: s.cycleGroupId,
            roundIndex: preset?.mode === "pomodoro" ? s.roundIndex : null,
            plannedSec: s.plannedSec,
            activeSec: s.plannedSec,
            overtimeSec: 0,
            pausedSec: s.accumulatedPausedSec,
            pauseCount: s.pauseCount,
            outcome: "completed",
            startedAtUtc: s.sessionStartedUtc,
            endedAtUtc: nowUtc,
            taskId: null,
            activities: [],
            segments: closedSegs,
          });
        } else {
          clearCheckpoint();
        }

        const cycleDone = s.roundIndex >= s.roundsBeforeLong;
        const nextRound = cycleDone ? 1 : s.roundIndex + 1;
        const nextCycleGroupId = cycleDone ? null : s.cycleGroupId;
        const nextOverrides = cycleDone ? new Map<string, Classification>() : s.sessionOverrides;
        discardedBackup = null;

        set({
          phase: "idle",
          prePausePhase: null,
          breakComplete: true,
          kind: "focus",
          sessionId: null,
          roundIndex: nextRound,
          cycleGroupId: nextCycleGroupId,
          sessionOverrides: nextOverrides,
          plannedSec: idlePlanned,
          remainingSec: idlePlanned,
          elapsedSec: 0,
          overtimeSec: 0,
          accumulatedActiveSec: 0,
          accumulatedOvertimeSec: 0,
          accumulatedPausedSec: 0,
          pauseCount: 0,
          pauseStartMs: null,
          segments: [],
          currentSegmentStartUtc: 0,
          currentSegmentType: "active",
          currentSegmentTaskId: null,
          activities: [],
          currentActivity: null,
        });
        pushTimerNotification(get(), nowMs);
        get().refreshData();

        if (s.settings.soundEnabled) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          void locusNative.notifyAlert({
            id: 4051,
            title: "Break complete",
            body:
              nextRound > 1
                ? `Ready for Round ${nextRound} of ${s.roundsBeforeLong}.`
                : "Ready for your next focus round.",
            vibrate: true,
          });
        }
        return;
      }

      set({ elapsedSec, remainingSec, overtimeSec });
      pushTimerNotification(get(), nowMs);

      // Sync full OS UsageStats intervals every 5 seconds while focusing
      if (
        tickCounter % 5 === 0 &&
        s.settings.appTrackingEnabled &&
        (s.phase === "runningFocus" || s.phase === "overtimeFocus")
      ) {
        void get().syncUsageFromOs();
      }
    }

    // Periodic crash checkpoint every 10 ticks while active
    if (tickCounter % 10 === 0 && get().phase !== "idle") {
      persistCheckpointFromState(get(), nowMs);
    }

    // Poll due task reminders every 5 seconds while running
    if (tickCounter % 5 === 1) {
      const inFocus = s.phase === "runningFocus" || s.phase === "overtimeFocus";
      const fired = markDueRemindersFired(nowUtc, inFocus, s.settings.holdRemindersDuringFocus);
      if (fired.length > 0) {
        for (const ev of fired) {
          const title = ev.isOverdueCatchup
            ? `Missed deadline: ${ev.taskTitle}`
            : ev.isAtDue
              ? `Due now: ${ev.taskTitle}`
              : `Upcoming: ${ev.taskTitle}`;
          useToastStore.getState().show(title, {
            durationMs: 7000,
            actionLabel: "Snooze 15m",
            onAction: () => get().snoozeReminder(ev.taskId, 900),
          });
          void locusNative.notifyAlert({
            id: stableTaskNotifId(ev.taskId),
            title: ev.isOverdueCatchup
              ? "Missed deadline"
              : ev.isAtDue
                ? "Task due now"
                : "Upcoming deadline",
            body: ev.taskTitle,
            taskId: ev.taskId,
            vibrate: true,
          });
        }
        syncAlarmsFromDb();
        set({ tasks: listTasks() });
      }
    }
  },

  startFocus: (presetId, taskId) => {
    const s = get();
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);

    // Cleanly settle an existing active session before starting a new one (without resetting cycle)
    let pendingCommit: Parameters<typeof commitSessionAsync>[0] | null = null;
    if (s.phase !== "idle" && s.sessionId) {
      const { activeSec, overtimeSec } = computeDisplayCounters(s, nowMs);
      const totalWork = activeSec + overtimeSec;
      const shouldPersist = s.kind === "focus" ? totalWork >= 15 : activeSec >= 5;
      if (shouldPersist) {
        const curPreset = s.presets.find((p) => p.id === s.presetId);
        const pausedDelta =
          s.phase === "paused" && s.pauseStartMs
            ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
            : 0;
        pendingCommit = {
          id: s.sessionId,
          kind: s.kind,
          mode: curPreset?.mode ?? "pomodoro",
          presetId: s.presetId,
          cycleGroupId: s.cycleGroupId,
          roundIndex: curPreset?.mode === "pomodoro" ? s.roundIndex : null,
          plannedSec: s.plannedSec,
          activeSec,
          overtimeSec,
          pausedSec: s.accumulatedPausedSec + pausedDelta,
          pauseCount: s.pauseCount,
          outcome: computeSessionOutcome(activeSec, overtimeSec, s.plannedSec),
          startedAtUtc: s.sessionStartedUtc,
          endedAtUtc: nowUtc,
          nowMs,
          taskId: s.kind === "focus" ? s.activeTaskId : null,
          segments: closeSegmentToList(s, nowUtc),
          fallbackActivities: buildLiveActivities(s.activities, s.currentActivity, nowMs),
          rules: s.rules,
          overrides: new Map(s.sessionOverrides),
          trackingEnabled: s.settings.appTrackingEnabled,
          onDone: () => {
            if (get().phase !== "idle") {
              persistCheckpointFromState(get(), Date.now());
            }
            get().refreshData();
          },
        };
      }
    }

    const presetChanged = presetId != null && presetId !== s.presetId;
    const targetPreset =
      s.presets.find((p) => p.id === (presetChanged ? presetId : s.presetId)) ?? s.presets[0];
    if (!targetPreset) return;

    if (!notifPermRequested) {
      notifPermRequested = true;
      void locusNative.getPermissions().then((p) => {
        if (!p.notifications) return locusNative.requestNotificationPermission();
        return undefined;
      });
    }

    discardedBackup = null;
    pendingFeel = null;

    let nextRoundIndex = presetChanged ? 1 : s.roundIndex;
    let nextCycleGroupId = presetChanged ? null : s.cycleGroupId;
    const nextRoundsBeforeLong = presetChanged ? targetPreset.roundsBeforeLong : s.roundsBeforeLong;
    const nextTaskId = taskId !== undefined ? taskId : s.activeTaskId;
    const taskChanged = nextTaskId !== s.activeTaskId;
    let nextOverrides =
      presetChanged || taskChanged
        ? new Map<string, Classification>()
        : new Map(s.sessionOverrides);

    if (targetPreset.mode === "pomodoro") {
      if (!nextCycleGroupId) {
        nextCycleGroupId = generateId();
        nextRoundIndex = 1;
        nextOverrides = new Map();
      }
    } else {
      nextCycleGroupId = null;
      nextRoundIndex = 1;
      nextOverrides = new Map();
    }

    const plannedSec = targetPreset.mode === "pomodoro" ? targetPreset.focusSec : null;

    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    set({
      phase: "runningFocus",
      prePausePhase: null,
      sessionId: generateId(),
      kind: "focus",
      presetId: targetPreset.id,
      cycleGroupId: nextCycleGroupId,
      roundIndex: nextRoundIndex,
      roundsBeforeLong: nextRoundsBeforeLong,
      activeTaskId: nextTaskId,
      plannedSec,
      accumulatedActiveSec: 0,
      accumulatedOvertimeSec: 0,
      accumulatedPausedSec: 0,
      pauseCount: 0,
      runStartMs: nowMs,
      pauseStartMs: null,
      sessionStartedUtc: nowUtc,
      segments: [],
      currentSegmentStartUtc: nowUtc,
      currentSegmentType: "active",
      currentSegmentTaskId: nextTaskId,
      activities: [],
      currentActivity: null,
      sessionOverrides: nextOverrides,
      elapsedSec: 0,
      remainingSec: plannedSec,
      overtimeSec: 0,
      feelPromptUntilUtc: null,
      lastFinishedSessionId: null,
      breakComplete: false,
    });
    persistCheckpointFromState(get(), nowMs);
    pushTimerNotification(get(), nowMs);
    get().refreshActivity();

    if (pendingCommit) {
      void commitSessionAsync(pendingCommit);
    }
  },

  pauseTimer: () => {
    const s = get();
    if (s.phase !== "runningFocus" && s.phase !== "overtimeFocus" && s.phase !== "runningBreak") {
      return;
    }
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const { activeSec, overtimeSec, elapsedSec, remainingSec } = computeDisplayCounters(s, nowMs);
    const nextActivities = buildLiveActivities(s.activities, s.currentActivity, nowMs);
    const closedSegs = closeSegmentToList(s, nowUtc);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    set({
      prePausePhase: s.phase,
      phase: "paused",
      accumulatedActiveSec: activeSec,
      accumulatedOvertimeSec: overtimeSec,
      pauseCount: s.pauseCount + 1,
      pauseStartMs: nowMs,
      segments: closedSegs,
      currentSegmentStartUtc: nowUtc,
      currentSegmentType: "paused",
      currentSegmentTaskId: null,
      activities: nextActivities,
      currentActivity: null,
      elapsedSec,
      remainingSec,
      overtimeSec,
    });
    persistCheckpointFromState(get(), nowMs);
    pushTimerNotification(get(), nowMs);
  },

  resumeTimer: () => {
    const s = get();
    if (s.phase !== "paused") return;
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const pausedDelta = s.pauseStartMs
      ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
      : 0;
    const resumePhase = s.prePausePhase ?? "runningFocus";
    const closedSegs = closeSegmentToList(s, nowUtc);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    set({
      phase: resumePhase,
      prePausePhase: null,
      accumulatedPausedSec: s.accumulatedPausedSec + pausedDelta,
      pauseStartMs: null,
      runStartMs: nowMs,
      segments: closedSegs,
      currentSegmentStartUtc: nowUtc,
      currentSegmentType: resumePhase === "overtimeFocus" ? "overtime" : "active",
      currentSegmentTaskId: s.kind === "focus" ? s.activeTaskId : null,
    });
    persistCheckpointFromState(get(), nowMs);
    pushTimerNotification(get(), nowMs);
  },

  togglePause: () => {
    const s = get();
    if (s.phase === "idle") s.startFocus();
    else if (s.phase === "paused") s.resumeTimer();
    else s.pauseTimer();
  },

  stopTimer: () => {
    const s = get();
    if (s.phase === "idle" || !s.sessionId) return;
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const { activeSec, overtimeSec } = computeDisplayCounters(s, nowMs);
    const totalWork = activeSec + overtimeSec;
    const preset = s.presets.find((p) => p.id === s.presetId);
    const snapSessionId = s.sessionId;
    const snapKind = s.kind;
    const snapPresetId = s.presetId;
    const snapCycleGroupId = s.cycleGroupId;
    const snapRoundIndex = s.roundIndex;
    const snapPlannedSec = s.plannedSec;
    const pausedDelta =
      s.phase === "paused" && s.pauseStartMs
        ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
        : 0;
    const snapPausedSec = s.accumulatedPausedSec + pausedDelta;
    const snapPauseCount = s.pauseCount;
    const snapStartedUtc = s.sessionStartedUtc;
    const snapTaskId = s.activeTaskId;
    const snapRules = s.rules;
    const snapOverrides = new Map(s.sessionOverrides);
    const snapTracking = s.settings.appTrackingEnabled;
    const snapSegments = closeSegmentToList(s, nowUtc);
    const fallbackActivities = buildLiveActivities(s.activities, s.currentActivity, nowMs);

    discardedBackup = null;
    const idlePlanned = preset && preset.mode === "pomodoro" ? preset.focusSec : null;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    const shouldPersist = snapKind === "focus" ? totalWork >= 15 : activeSec >= 5;
    const finishedId = snapKind === "focus" && totalWork >= 120 ? snapSessionId : null;

    set({
      phase: "idle",
      prePausePhase: null,
      sessionId: null,
      kind: "focus",
      cycleGroupId: null,
      roundIndex: 1,
      plannedSec: idlePlanned,
      accumulatedActiveSec: 0,
      accumulatedOvertimeSec: 0,
      accumulatedPausedSec: 0,
      pauseCount: 0,
      pauseStartMs: null,
      segments: [],
      currentSegmentStartUtc: 0,
      currentSegmentType: "active",
      currentSegmentTaskId: null,
      activities: [],
      currentActivity: null,
      sessionOverrides: new Map(),
      elapsedSec: 0,
      remainingSec: idlePlanned,
      overtimeSec: 0,
      lastFinishedSessionId: finishedId,
      feelPromptUntilUtc: finishedId ? nowUtc + 10 : null,
      breakComplete: false,
    });
    pushTimerNotification(get(), nowMs);

    if (!shouldPersist) {
      clearCheckpoint();
      get().refreshData();
      return;
    }

    void commitSessionAsync({
      id: snapSessionId,
      kind: snapKind,
      mode: preset?.mode ?? "pomodoro",
      presetId: snapPresetId,
      cycleGroupId: snapCycleGroupId,
      roundIndex: preset?.mode === "pomodoro" ? snapRoundIndex : null,
      plannedSec: snapPlannedSec,
      activeSec,
      overtimeSec,
      pausedSec: snapPausedSec,
      pauseCount: snapPauseCount,
      outcome: computeSessionOutcome(activeSec, overtimeSec, snapPlannedSec),
      startedAtUtc: snapStartedUtc,
      endedAtUtc: nowUtc,
      nowMs,
      taskId: snapKind === "focus" ? snapTaskId : null,
      segments: snapSegments,
      fallbackActivities,
      rules: snapRules,
      overrides: snapOverrides,
      trackingEnabled: snapTracking,
      onDone: () => get().refreshData(),
    });
  },

  discardSession: () => {
    const s = get();
    if (s.phase === "idle" || !s.sessionId) return;
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const { activeSec, overtimeSec } = computeDisplayCounters(s, nowMs);
    const pausedDelta =
      s.phase === "paused" && s.pauseStartMs
        ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
        : 0;
    const label = s.kind === "focus" ? "focus session" : "break";

    discardedBackup = {
      phase: s.phase,
      prePausePhase: s.prePausePhase,
      sessionId: s.sessionId,
      kind: s.kind,
      presetId: s.presetId,
      cycleGroupId: s.cycleGroupId,
      roundIndex: s.roundIndex,
      activeTaskId: s.activeTaskId,
      plannedSec: s.plannedSec,
      accumulatedActiveSec: activeSec,
      accumulatedOvertimeSec: overtimeSec,
      accumulatedPausedSec: s.accumulatedPausedSec + pausedDelta,
      pauseCount: s.pauseCount,
      sessionStartedUtc: s.sessionStartedUtc,
      segments: closeSegmentToList(s, nowUtc),
      activities: buildLiveActivities(s.activities, s.currentActivity, nowMs),
      sessionOverrides: Array.from(s.sessionOverrides.entries()),
    };

    clearCheckpoint();

    const preset = s.presets.find((p) => p.id === s.presetId);
    const idlePlanned = preset && preset.mode === "pomodoro" ? preset.focusSec : null;

    set({
      phase: "idle",
      prePausePhase: null,
      sessionId: null,
      kind: "focus",
      plannedSec: idlePlanned,
      accumulatedActiveSec: 0,
      accumulatedOvertimeSec: 0,
      accumulatedPausedSec: 0,
      pauseCount: 0,
      pauseStartMs: null,
      segments: [],
      currentSegmentStartUtc: 0,
      currentSegmentType: "active",
      currentSegmentTaskId: null,
      activities: [],
      currentActivity: null,
      sessionOverrides: new Map(),
      elapsedSec: 0,
      remainingSec: idlePlanned,
      overtimeSec: 0,
      feelPromptUntilUtc: null,
      lastFinishedSessionId: null,
      breakComplete: false,
    });
    pushTimerNotification(get(), nowMs);
    get().refreshActivity();

    useToastStore.getState().show(`Discarded ${label}`, {
      durationMs: 6000,
      actionLabel: "Undo",
      onAction: () => get().restoreDiscardedSession(),
    });
  },

  restoreDiscardedSession: () => {
    const b = discardedBackup;
    if (!b || get().phase !== "idle") return;
    discardedBackup = null;
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    set({
      phase: b.phase,
      prePausePhase: b.prePausePhase,
      sessionId: b.sessionId,
      kind: b.kind,
      presetId: b.presetId,
      cycleGroupId: b.cycleGroupId,
      roundIndex: b.roundIndex,
      activeTaskId: b.activeTaskId,
      plannedSec: b.plannedSec,
      accumulatedActiveSec: b.accumulatedActiveSec,
      accumulatedOvertimeSec: b.accumulatedOvertimeSec,
      accumulatedPausedSec: b.accumulatedPausedSec,
      pauseCount: b.pauseCount,
      sessionStartedUtc: b.sessionStartedUtc,
      runStartMs: nowMs,
      pauseStartMs: b.phase === "paused" ? nowMs : null,
      segments: b.segments,
      currentSegmentStartUtc: nowUtc,
      currentSegmentType:
        b.phase === "paused"
          ? "paused"
          : b.phase === "overtimeFocus"
            ? "overtime"
            : "active",
      currentSegmentTaskId:
        b.phase === "paused" || b.kind !== "focus" ? null : b.activeTaskId,
      activities: b.activities,
      currentActivity: null,
      sessionOverrides: new Map(b.sessionOverrides),
      breakComplete: false,
    });
    const counters = computeDisplayCounters(get(), nowMs);
    set({
      elapsedSec: counters.elapsedSec,
      remainingSec: counters.remainingSec,
      overtimeSec: counters.overtimeSec,
    });
    persistCheckpointFromState(get(), nowMs);
    pushTimerNotification(get(), nowMs);
    get().refreshActivity();
    useToastStore.getState().show("Restored session", { durationMs: 2000 });
  },

  startBreakNow: () => {
    const s = get();
    if (!s.sessionId) return;
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const { activeSec, overtimeSec } = computeDisplayCounters(s, nowMs);
    const totalWork = activeSec + overtimeSec;
    const preset = s.presets.find((p) => p.id === s.presetId);
    const pausedDelta =
      s.phase === "paused" && s.pauseStartMs
        ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
        : 0;
    const snapSessionId = s.sessionId;
    const snapKind = s.kind;
    const snapPresetId = s.presetId;
    const snapCycleGroupId = s.cycleGroupId;
    const snapRoundIndex = s.roundIndex;
    const snapPlannedSec = s.plannedSec;
    const snapPausedSec = s.accumulatedPausedSec + pausedDelta;
    const snapPauseCount = s.pauseCount;
    const snapStartedUtc = s.sessionStartedUtc;
    const snapTaskId = s.activeTaskId;
    const snapRules = s.rules;
    const snapOverrides = new Map(s.sessionOverrides);
    const snapTracking = s.settings.appTrackingEnabled;
    const snapSegments = closeSegmentToList(s, nowUtc);
    const fallbackActivities = buildLiveActivities(s.activities, s.currentActivity, nowMs);

    discardedBackup = null;
    pendingFeel = null;

    const shouldPersist = totalWork >= 15;
    const finishedId = snapKind === "focus" && totalWork >= 120 ? snapSessionId : null;

    const isLong = s.roundIndex >= s.roundsBeforeLong;
    const breakKind: SessionKind = isLong ? "long_break" : "short_break";
    const breakSec = Math.max(
      60,
      isLong ? (preset?.longBreakSec ?? 900) : (preset?.shortBreakSec ?? 300),
    );

    set({
      phase: "runningBreak",
      prePausePhase: null,
      sessionId: generateId(),
      kind: breakKind,
      plannedSec: breakSec,
      accumulatedActiveSec: 0,
      accumulatedOvertimeSec: 0,
      accumulatedPausedSec: 0,
      pauseCount: 0,
      runStartMs: nowMs,
      pauseStartMs: null,
      sessionStartedUtc: nowUtc,
      segments: [],
      currentSegmentStartUtc: nowUtc,
      currentSegmentType: "active",
      currentSegmentTaskId: null,
      activities: [],
      currentActivity: null,
      elapsedSec: 0,
      remainingSec: breakSec,
      overtimeSec: 0,
      breakComplete: false,
      lastFinishedSessionId: finishedId,
      feelPromptUntilUtc: finishedId ? nowUtc + 10 : null,
    });
    persistCheckpointFromState(get(), nowMs);
    pushTimerNotification(get(), nowMs);

    if (shouldPersist) {
      void commitSessionAsync({
        id: snapSessionId,
        kind: snapKind,
        mode: preset?.mode ?? "pomodoro",
        presetId: snapPresetId,
        cycleGroupId: snapCycleGroupId,
        roundIndex: preset?.mode === "pomodoro" ? snapRoundIndex : null,
        plannedSec: snapPlannedSec,
        activeSec,
        overtimeSec,
        pausedSec: snapPausedSec,
        pauseCount: snapPauseCount,
        outcome: computeSessionOutcome(activeSec, overtimeSec, snapPlannedSec),
        startedAtUtc: snapStartedUtc,
        endedAtUtc: nowUtc,
        nowMs,
        taskId: snapKind === "focus" ? snapTaskId : null,
        segments: snapSegments,
        fallbackActivities,
        rules: snapRules,
        overrides: snapOverrides,
        trackingEnabled: snapTracking,
        onDone: () => {
          if (get().phase !== "idle") {
            persistCheckpointFromState(get(), Date.now());
          }
          get().refreshData();
        },
      });
    } else {
      get().refreshData();
    }
  },

  skipBreak: () => {
    const s = get();
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const preset = s.presets.find((p) => p.id === s.presetId);

    if (s.kind !== "focus" && s.phase !== "idle" && s.sessionId) {
      const { activeSec } = computeDisplayCounters(s, nowMs);
      const pausedDelta =
        s.phase === "paused" && s.pauseStartMs
          ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
          : 0;
      commitSession({
        id: s.sessionId,
        kind: s.kind,
        mode: preset?.mode ?? "pomodoro",
        presetId: s.presetId,
        cycleGroupId: s.cycleGroupId,
        roundIndex: preset?.mode === "pomodoro" ? s.roundIndex : null,
        plannedSec: s.plannedSec,
        activeSec,
        overtimeSec: 0,
        pausedSec: s.accumulatedPausedSec + pausedDelta,
        pauseCount: s.pauseCount,
        outcome: "skipped",
        startedAtUtc: s.sessionStartedUtc,
        endedAtUtc: nowUtc,
        taskId: null,
        activities: [],
        segments: closeSegmentToList(s, nowUtc),
      });
    }

    discardedBackup = null;
    pendingFeel = null;

    const nextRound = s.roundIndex >= s.roundsBeforeLong ? 1 : s.roundIndex + 1;
    const isPomodoro = (preset?.mode ?? "pomodoro") === "pomodoro";
    const nextCycleGroupId = isPomodoro
      ? nextRound === 1 || !s.cycleGroupId
        ? generateId()
        : s.cycleGroupId
      : null;
    const focusSec = isPomodoro ? (preset?.focusSec ?? 1500) : null;

    set({
      phase: "runningFocus",
      prePausePhase: null,
      sessionId: generateId(),
      kind: "focus",
      cycleGroupId: nextCycleGroupId,
      roundIndex: isPomodoro ? nextRound : 1,
      plannedSec: focusSec,
      accumulatedActiveSec: 0,
      accumulatedOvertimeSec: 0,
      accumulatedPausedSec: 0,
      pauseCount: 0,
      runStartMs: nowMs,
      pauseStartMs: null,
      sessionStartedUtc: nowUtc,
      segments: [],
      currentSegmentStartUtc: nowUtc,
      currentSegmentType: "active",
      currentSegmentTaskId: s.activeTaskId,
      activities: [],
      currentActivity: null,
      sessionOverrides: nextRound === 1 ? new Map() : s.sessionOverrides,
      elapsedSec: 0,
      remainingSec: focusSec,
      overtimeSec: 0,
      breakComplete: false,
      feelPromptUntilUtc: null,
      lastFinishedSessionId: null,
    });
    persistCheckpointFromState(get(), nowMs);
    pushTimerNotification(get(), nowMs);
    get().refreshData();
  },

  dismissBreakComplete: () => {
    if (get().breakComplete) {
      set({ breakComplete: false });
    }
  },

  selectPreset: (presetId) => {
    const s = get();
    if (presetId === s.presetId) return;
    const p = s.presets.find((x) => x.id === presetId);
    if (!p) return;
    if (s.phase !== "idle") return;
    const plannedSec = p.mode === "pomodoro" ? p.focusSec : null;
    set({
      presetId: p.id,
      roundsBeforeLong: p.roundsBeforeLong,
      roundIndex: 1,
      cycleGroupId: null,
      sessionOverrides: new Map(),
      breakComplete: false,
      plannedSec,
      remainingSec: plannedSec,
      elapsedSec: 0,
      overtimeSec: 0,
    });
  },

  setRounds: (rounds) => {
    const clamped = Math.max(2, Math.min(12, Math.floor(rounds)));
    const s = get();
    const nextRoundIndex = s.roundIndex > clamped ? clamped : s.roundIndex;
    set({ roundsBeforeLong: clamped, roundIndex: nextRoundIndex });
    const next = get();
    const nowMs = Date.now();
    if (next.phase !== "idle") {
      persistCheckpointFromState(next, nowMs);
    }
    pushTimerNotification(next, nowMs);
  },

  setActiveTask: (taskId) => {
    const s = get();
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const changed = taskId !== s.activeTaskId;

    let nextSegments = s.segments;
    let nextSegStart = s.currentSegmentStartUtc;
    let nextSegType = s.currentSegmentType;
    let nextSegTaskId = s.currentSegmentTaskId;

    if (changed && (s.phase === "runningFocus" || s.phase === "overtimeFocus")) {
      nextSegments = closeSegmentToList(s, nowUtc);
      nextSegStart = nowUtc;
      nextSegType = s.phase === "overtimeFocus" ? "overtime" : "active";
      nextSegTaskId = taskId;
    }

    set({
      activeTaskId: taskId,
      sessionOverrides: changed ? new Map() : s.sessionOverrides,
      segments: nextSegments,
      currentSegmentStartUtc: nextSegStart,
      currentSegmentType: nextSegType,
      currentSegmentTaskId: nextSegTaskId,
    });
    const next = get();
    if (changed && next.phase !== "idle") {
      persistCheckpointFromState(next, nowMs);
    }
    if (changed) {
      next.refreshActivity();
    }
    pushTimerNotification(next, nowMs);
  },

  submitFeel: (feel) => {
    const sid = get().lastFinishedSessionId;
    if (!sid) return;
    pendingFeel = { sessionId: sid, feel };
    setSessionSubjectiveFeel(sid, feel);
    set({ feelPromptUntilUtc: null });
    get().refreshData();
  },

  saveCustomPreset: (preset) => {
    const saved = dbSavePreset(preset);
    const presets = listPresets();
    set({ presets });
    if (get().phase === "idle") {
      get().selectPreset(saved.id);
    }
  },

  removeCustomPreset: (id) => {
    dbDeletePreset(id);
    const presets = listPresets();
    set({ presets });
    if (get().presetId === id) {
      const def = presets.find((p) => p.isDefault) ?? presets[0];
      if (def) get().selectPreset(def.id);
    }
  },

  addTask: (title, status = "today", deadline = null) => {
    const clean = title.trim();
    if (!clean) return;
    dbCreateTask(clean, status, deadline);
    set({ tasks: listTasks() });
    syncAlarmsFromDb();
  },

  editTask: (id, patch) => {
    dbUpdateTask(id, patch);
    set({ tasks: listTasks() });
    syncAlarmsFromDb();
    pushTimerNotification(get(), Date.now());
  },

  setTaskDeadline: (id, draft) => {
    dbSetTaskDeadline(
      id,
      draft.dueAtUtc,
      draft.reminderMode,
      draft.reminderCount,
      draft.reminderSpacingSec,
      draft.remindAtDue,
      draft.reminderOffsetsSec,
    );
    set({ tasks: listTasks() });
    syncAlarmsFromDb();
  },

  snoozeReminder: (taskId, sec) => {
    dbSnoozeTaskReminder(taskId, sec);
    syncAlarmsFromDb();
    useToastStore.getState().show("Snoozed 15m", { durationMs: 2000 });
  },

  removeTask: (id) => {
    dbDeleteTask(id);
    set((s) => ({
      tasks: listTasks(),
      activeTaskId: s.activeTaskId === id ? null : s.activeTaskId,
    }));
    syncAlarmsFromDb();
  },

  updateSettings: (patch) => {
    const next = saveSettings({ ...get().settings, ...patch });
    set({ settings: next });
  },

  reclassifyApp: (appExe, appName, classification, scope) => {
    const exe = appExe.toLowerCase();
    const ovKey = `${exe}::${appName}`;
    if (scope === "always") {
      setDefaultAppClassification(exe, appName, classification);
      const rules = listAppRules();
      set((s) => {
        const nextOverrides = new Map(s.sessionOverrides);
        nextOverrides.delete(ovKey);
        const activities = s.activities.map((a) =>
          a.appExe === exe && a.appName === appName ? { ...a, classification } : a,
        );
        const currentActivity =
          s.currentActivity && s.currentActivity.appExe === exe && s.currentActivity.appName === appName
            ? { ...s.currentActivity, classification }
            : s.currentActivity;
        return { rules, sessionOverrides: nextOverrides, activities, currentActivity };
      });
    } else if (scope === "reset") {
      const def = classifyApp(get().rules, exe, appName).classification;
      set((s) => {
        const nextOverrides = new Map(s.sessionOverrides);
        nextOverrides.delete(ovKey);
        const activities = s.activities.map((a) =>
          a.appExe === exe && a.appName === appName ? { ...a, classification: def } : a,
        );
        const currentActivity =
          s.currentActivity && s.currentActivity.appExe === exe && s.currentActivity.appName === appName
            ? { ...s.currentActivity, classification: def }
            : s.currentActivity;
        return { sessionOverrides: nextOverrides, activities, currentActivity };
      });
    } else {
      set((s) => {
        const nextOverrides = new Map(s.sessionOverrides);
        nextOverrides.set(ovKey, classification);
        const activities = s.activities.map((a) =>
          a.appExe === exe && a.appName === appName ? { ...a, classification } : a,
        );
        const currentActivity =
          s.currentActivity && s.currentActivity.appExe === exe && s.currentActivity.appName === appName
            ? { ...s.currentActivity, classification }
            : s.currentActivity;
        return { sessionOverrides: nextOverrides, activities, currentActivity };
      });
    }
    if (get().phase !== "idle") {
      persistCheckpointFromState(get(), Date.now());
    }
    get().refreshActivity();
  },

  saveRule: (rule) => {
    dbSaveAppRule(rule);
    set({ rules: listAppRules() });
    get().refreshActivity();
  },

  removeRule: (id) => {
    dbDeleteAppRule(id);
    set({ rules: listAppRules() });
    get().refreshActivity();
  },

  removeSession: (sessionId) => {
    dbDeleteSession(sessionId);
    get().refreshData();
  },
}));
