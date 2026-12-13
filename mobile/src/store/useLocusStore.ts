import * as Haptics from "expo-haptics";
import { create } from "zustand";
import {
  cacheAppIcon,
  classifyApp,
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
  markDueRemindersFired,
  saveAppRule as dbSaveAppRule,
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
  type TaskItem,
  type TaskStatus,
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

  // Live activity tracking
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

  const elapsedSec = s.phase === "overtimeFocus" ? overtimeSec : activeSec;
  let remainingSec: number | null = null;
  if (s.phase === "idle") {
    remainingSec = preset && preset.mode === "pomodoro" ? preset.focusSec : null;
  } else if (s.phase === "overtimeFocus") {
    remainingSec = 0;
  } else if (s.plannedSec != null) {
    remainingSec = Math.max(0, s.plannedSec - activeSec);
  }
  return { activeSec, overtimeSec, elapsedSec, remainingSec };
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
    const shown = remainingSec ?? elapsedSec;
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
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        if (s.settings.gentleOvertime && (preset?.allowOvertime ?? true)) {
          set({
            phase: "overtimeFocus",
            accumulatedActiveSec: s.plannedSec,
            accumulatedOvertimeSec: Math.max(0, activeSec - s.plannedSec),
            runStartMs: nowMs,
            elapsedSec: Math.max(0, activeSec - s.plannedSec),
            remainingSec: 0,
            overtimeSec: Math.max(0, activeSec - s.plannedSec),
          });
          void locusNative.notifyAlert({
            id: 4050,
            title: "Focus block complete",
            body: "Counting gentle overtime. Tap Start break when ready.",
            vibrate: true,
          });
          pushTimerNotification(get(), nowMs);
        } else {
          // Auto-transition to break
          void locusNative.notifyAlert({
            id: 4050,
            title: "Focus block complete",
            body: "Time for a break.",
            vibrate: true,
          });
          get().startBreakNow();
        }
        return;
      }

      if (s.phase === "runningBreak" && s.plannedSec != null && activeSec >= s.plannedSec) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        void locusNative.notifyAlert({
          id: 4051,
          title: "Break finished",
          body: "Ready for the next round.",
          vibrate: true,
        });
        get().skipBreak();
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

    // Poll due task reminders every 5 seconds while running
    if (tickCounter % 5 === 1) {
      const inFocus = s.phase === "runningFocus" || s.phase === "overtimeFocus";
      const fired = markDueRemindersFired(nowUtc, inFocus, s.settings.holdRemindersDuringFocus);
      if (fired.length > 0) {
        for (const ev of fired) {
          const title = ev.isAtDue ? `Due now: ${ev.taskTitle}` : `Upcoming: ${ev.taskTitle}`;
          useToastStore.getState().show(title, {
            durationMs: 7000,
            actionLabel: "Snooze 15m",
            onAction: () => get().snoozeReminder(ev.taskId, 900),
          });
          void locusNative.notifyAlert({
            id: stableTaskNotifId(ev.taskId),
            title: ev.isAtDue ? "Task due now" : "Upcoming deadline",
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
    const targetPreset =
      s.presets.find((p) => p.id === (presetId ?? s.presetId)) ?? s.presets[0];
    if (!targetPreset) return;

    if (!notifPermRequested) {
      notifPermRequested = true;
      void locusNative.getPermissions().then((p) => {
        if (!p.notifications) return locusNative.requestNotificationPermission();
        return undefined;
      });
    }

    discardedBackup = null;
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const plannedSec = targetPreset.mode === "pomodoro" ? targetPreset.focusSec : null;
    const nextTaskId = taskId !== undefined ? taskId : s.activeTaskId;

    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    set({
      phase: "runningFocus",
      prePausePhase: null,
      sessionId: generateId(),
      kind: "focus",
      presetId: targetPreset.id,
      cycleGroupId: targetPreset.mode === "pomodoro" ? generateId() : null,
      roundIndex: 1,
      roundsBeforeLong: targetPreset.roundsBeforeLong,
      activeTaskId: nextTaskId,
      plannedSec,
      accumulatedActiveSec: 0,
      accumulatedOvertimeSec: 0,
      accumulatedPausedSec: 0,
      pauseCount: 0,
      runStartMs: nowMs,
      pauseStartMs: null,
      sessionStartedUtc: nowUtc,
      activities: [],
      currentActivity: null,
      sessionOverrides: new Map(),
      elapsedSec: 0,
      remainingSec: plannedSec,
      overtimeSec: 0,
      feelPromptUntilUtc: null,
    });
    pushTimerNotification(get(), nowMs);
    get().refreshActivity();
  },

  pauseTimer: () => {
    const s = get();
    if (s.phase !== "runningFocus" && s.phase !== "overtimeFocus" && s.phase !== "runningBreak") {
      return;
    }
    const nowMs = Date.now();
    const { activeSec, overtimeSec, elapsedSec, remainingSec } = computeDisplayCounters(s, nowMs);
    const nextActivities = buildLiveActivities(s.activities, s.currentActivity, nowMs);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    set({
      prePausePhase: s.phase,
      phase: "paused",
      accumulatedActiveSec: activeSec,
      accumulatedOvertimeSec: overtimeSec,
      pauseCount: s.pauseCount + 1,
      pauseStartMs: nowMs,
      activities: nextActivities,
      currentActivity: null,
      elapsedSec,
      remainingSec,
      overtimeSec,
    });
    pushTimerNotification(get(), nowMs);
  },

  resumeTimer: () => {
    const s = get();
    if (s.phase !== "paused") return;
    const nowMs = Date.now();
    const pausedDelta = s.pauseStartMs
      ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
      : 0;
    const resumePhase = s.prePausePhase ?? "runningFocus";
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    set({
      phase: resumePhase,
      prePausePhase: null,
      accumulatedPausedSec: s.accumulatedPausedSec + pausedDelta,
      pauseStartMs: null,
      runStartMs: nowMs,
    });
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
    const snapPausedSec = s.accumulatedPausedSec;
    const snapPauseCount = s.pauseCount;
    const snapStartedUtc = s.sessionStartedUtc;
    const snapTaskId = s.activeTaskId;
    const snapRules = s.rules;
    const snapOverrides = new Map(s.sessionOverrides);
    const snapTracking = s.settings.appTrackingEnabled;
    const fallbackActivities = buildLiveActivities(s.activities, s.currentActivity, nowMs);

    discardedBackup = null;
    const idlePlanned = preset && preset.mode === "pomodoro" ? preset.focusSec : null;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    const finishedId = snapKind === "focus" && totalWork >= 60 ? snapSessionId : null;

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
      activities: [],
      currentActivity: null,
      sessionOverrides: new Map(),
      elapsedSec: 0,
      remainingSec: idlePlanned,
      overtimeSec: 0,
      lastFinishedSessionId: finishedId,
      feelPromptUntilUtc: finishedId ? nowUtc + 12 : null,
    });
    pushTimerNotification(get(), nowMs);

    const finalizeCommit = async () => {
      if (totalWork < 10) {
        get().refreshData();
        return;
      }
      let finalActivities = fallbackActivities;
      if (snapTracking && snapKind === "focus" && snapStartedUtc > 0) {
        try {
          const cachedPkgs = Array.from(getCachedIconMap().keys());
          const intervals = await locusNative.queryUsageIntervals(
            snapStartedUtc * 1000,
            nowMs,
            cachedPkgs,
          );
          if (intervals.length > 0) {
            finalActivities = intervals.map((item) => {
              const pkg = item.packageName.toLowerCase();
              if (item.iconBase64) {
                cacheAppIcon(pkg, `data:image/png;base64,${item.iconBase64}`);
              }
              const classified = classifyApp(snapRules, pkg, item.appName);
              const ovKey = `${pkg}::${classified.appName}`;
              return {
                appExe: pkg,
                appName: classified.appName,
                classification: snapOverrides.get(ovKey) ?? classified.classification,
                startedAtUtc: item.startedAtUtc,
                durationSec: item.durationSec,
              };
            });
          }
        } catch {
          // keep fallbackActivities
        }
      }
      const outcome =
        overtimeSec > 0
          ? "extended"
          : snapPlannedSec != null && activeSec >= snapPlannedSec
            ? "completed"
            : snapPlannedSec == null
              ? "completed"
              : "abandoned";
      commitSession({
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
        outcome,
        startedAtUtc: snapStartedUtc,
        endedAtUtc: nowUtc,
        taskId: snapKind === "focus" ? snapTaskId : null,
        activities: finalActivities,
      });
      get().refreshData();
    };

    void finalizeCommit();
  },

  discardSession: () => {
    const s = get();
    if (s.phase === "idle" || !s.sessionId) return;
    const nowMs = Date.now();
    const { activeSec, overtimeSec } = computeDisplayCounters(s, nowMs);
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
      accumulatedPausedSec: s.accumulatedPausedSec,
      pauseCount: s.pauseCount,
      sessionStartedUtc: s.sessionStartedUtc,
      activities: buildLiveActivities(s.activities, s.currentActivity, nowMs),
      sessionOverrides: Array.from(s.sessionOverrides.entries()),
    };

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
      activities: [],
      currentActivity: null,
      sessionOverrides: new Map(),
      elapsedSec: 0,
      remainingSec: idlePlanned,
      overtimeSec: 0,
      feelPromptUntilUtc: null,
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
      activities: b.activities,
      currentActivity: null,
      sessionOverrides: new Map(b.sessionOverrides),
    });
    const counters = computeDisplayCounters(get(), nowMs);
    set({
      elapsedSec: counters.elapsedSec,
      remainingSec: counters.remainingSec,
      overtimeSec: counters.overtimeSec,
    });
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
    const preset = s.presets.find((p) => p.id === s.presetId);
    const finalActivities = buildLiveActivities(s.activities, s.currentActivity, nowMs);

    if (activeSec + overtimeSec >= 10) {
      commitSession({
        id: s.sessionId,
        kind: "focus",
        mode: preset?.mode ?? "pomodoro",
        presetId: s.presetId,
        cycleGroupId: s.cycleGroupId,
        roundIndex: s.roundIndex,
        plannedSec: s.plannedSec,
        activeSec,
        overtimeSec,
        pausedSec: s.accumulatedPausedSec,
        pauseCount: s.pauseCount,
        outcome: overtimeSec > 0 ? "extended" : "completed",
        startedAtUtc: s.sessionStartedUtc,
        endedAtUtc: nowUtc,
        taskId: s.activeTaskId,
        activities: finalActivities,
      });
    }

    const isLong = s.roundIndex >= s.roundsBeforeLong;
    const breakKind: SessionKind = isLong ? "long_break" : "short_break";
    const breakSec = isLong
      ? (preset?.longBreakSec ?? 900)
      : (preset?.shortBreakSec ?? 300);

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
      activities: [],
      currentActivity: null,
      elapsedSec: 0,
      remainingSec: breakSec,
      overtimeSec: 0,
    });
    pushTimerNotification(get(), nowMs);
    get().refreshData();
  },

  skipBreak: () => {
    const s = get();
    const nowMs = Date.now();
    const nowUtc = Math.floor(nowMs / 1000);
    const preset = s.presets.find((p) => p.id === s.presetId);
    const nextRound = s.roundIndex >= s.roundsBeforeLong ? 1 : s.roundIndex + 1;
    const focusSec = preset?.focusSec ?? 1500;

    set({
      phase: "runningFocus",
      prePausePhase: null,
      sessionId: generateId(),
      kind: "focus",
      roundIndex: nextRound,
      plannedSec: focusSec,
      accumulatedActiveSec: 0,
      accumulatedOvertimeSec: 0,
      accumulatedPausedSec: 0,
      pauseCount: 0,
      runStartMs: nowMs,
      pauseStartMs: null,
      sessionStartedUtc: nowUtc,
      activities: [],
      currentActivity: null,
      sessionOverrides: nextRound === 1 ? new Map() : s.sessionOverrides,
      elapsedSec: 0,
      remainingSec: focusSec,
      overtimeSec: 0,
    });
    pushTimerNotification(get(), nowMs);
    get().refreshData();
  },

  selectPreset: (presetId) => {
    const s = get();
    const p = s.presets.find((x) => x.id === presetId);
    if (!p) return;
    if (s.phase !== "idle") return;
    const plannedSec = p.mode === "pomodoro" ? p.focusSec : null;
    set({
      presetId: p.id,
      roundsBeforeLong: p.roundsBeforeLong,
      roundIndex: 1,
      plannedSec,
      remainingSec: plannedSec,
      elapsedSec: 0,
    });
  },

  setRounds: (rounds) => {
    const clamped = Math.max(2, Math.min(12, Math.floor(rounds)));
    set({ roundsBeforeLong: clamped });
    pushTimerNotification(get(), Date.now());
  },

  setActiveTask: (taskId) => {
    set({ activeTaskId: taskId });
    pushTimerNotification(get(), Date.now());
  },

  submitFeel: (feel) => {
    const sid = get().lastFinishedSessionId;
    if (!sid) return;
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
