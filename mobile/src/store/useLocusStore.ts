import * as Haptics from "expo-haptics";
import { AppState, Linking, PermissionsAndroid, Platform } from "react-native";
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
  getCycleFocusSec,
  getLongestFocusSec,
  getPhoneDistractionGuard,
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
  setDefaultPreset,
  setPhoneDistractionGuard as dbSetPhoneDistractionGuard,
  getStayConnected,
  getWelcomeStep,
  saveWelcomeStep,
  setStayConnected as dbSetStayConnected,
  setSessionSubjectiveFeel,
  setTaskDeadline as dbSetTaskDeadline,
  snoozeTaskReminder as dbSnoozeTaskReminder,
  summarizeActivities,
  updateTask as dbUpdateTask,
} from "../db/queries";
import { formatDuration, formatClock, generateId, localDateStr } from "../format";
import { locusNative, type TimerCycle, type TimerNotificationPayload } from "../native/locusNative";
import { locusSyncClient } from "../sync/client";
import {
  DEFAULT_SETTINGS,
  type ActivityEventRecord,
  type ActivitySummary,
  type AppRule,
  type AppSettings,
  type Classification,
  type CompanionState,
  type DeadlineDraft,
  type LiveTimerSyncState,
  type PairedDeviceInfo,
  type PhoneUse,
  type Preset,
  type SessionFinish,
  type SessionKind,
  type SessionSegmentRecord,
  type SyncStatus,
  type SyncTimerPhase,
  type TaskItem,
  type TaskStatus,
  type TimerMode,
  type TimerPhase,
} from "../types";
import {
  buildPhoneUse,
  countPickups,
  focusRunsFromSegments,
  trackRemoteFocus,
  type RemoteFocus,
} from "@/lib/phone-use";
import { noteDistraction } from "@/lib/recent-distraction";
import { buildSessionFinish, FINISH_MIN_SEC } from "@/lib/session-finish";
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
  /** The step the welcome screens are on, or null once they are done. This phone only. */
  welcomeStep: number | null;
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
  /** Shown on the Focus screen for a few seconds, see useSessionFinish. */
  finish: SessionFinish | null;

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
  /** Null when it isn't measured, or outside focus. */
  phoneUse: PhoneUse | null;

  // Displayed tick counters (updated at 1 Hz)
  elapsedSec: number;
  remainingSec: number | null;
  overtimeSec: number;
  sessionsRevision: number;

  // LAN sync & mirroring state
  syncStatus: SyncStatus;
  companion: CompanionState;
  phoneDistractionGuard: boolean;
  stayConnected: boolean;

  // Lifecycle & actions
  init: () => void;
  setWelcomeStep: (step: number) => void;
  finishWelcome: () => void;
  /** Asks for notifications with Android's own dialog. True if Locus may show them. */
  askForNotifications: () => Promise<boolean>;
  tick: () => void;
  onAppForeground: () => void;
  refreshData: () => void;
  refreshActivity: () => void;
  syncUsageFromOs: () => Promise<ActivityEventRecord[]>;

  // Sync actions
  pairWithQr: (rawQr: string) => Promise<void>;
  pairWithManualCode: (host: string, port: number, code: string) => Promise<void>;
  unpairDevice: () => Promise<PairedDeviceInfo | null>;
  restoreUnpairedDevice: (device: PairedDeviceInfo) => Promise<void>;
  syncNow: () => Promise<void>;
  updateSyncManualHost: (host: string, port: number) => Promise<void>;
  setPhoneDistractionGuard: (enabled: boolean) => void;
  setStayConnected: (enabled: boolean) => void;
  detachMirroredTimer: () => void;
  resolveRemoteAway: (action: "resume" | "count_offline") => void;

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
  clearFinish: () => void;
  selectPreset: (presetId: string) => void;
  /** Selects a cadence and keeps it for the next launch too. */
  setUsualPreset: (presetId: string) => void;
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
  /** Several at once, refreshing and syncing a single time. */
  setTaskStatuses: (ids: string[], status: TaskStatus) => void;
  removeTasks: (ids: string[]) => void;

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

const DEFAULT_SYNC_STATUS: SyncStatus = {
  paired: false,
  pairedDevice: null,
  connected: false,
  syncing: false,
  lastSyncedAtUtc: null,
  lastError: null,
  onWifi: true,
  deviceId: "",
  deviceName: "Android",
};

let tickerHandle: ReturnType<typeof setInterval> | null = null;
let tickCounter = 0;
let lastNotifKey = "";
let lastNotifBaseMs: number | null = null;
let discardedBackup: DiscardedBackup | null = null;
let pendingFeel: { sessionId: string; feel: 1 | 2 | 3 } | null = null;
let notifPermRequested = false;

/** Opens Android's page for Locus. Resolves once the app is in front again. */
function visitAppSettings(): Promise<void> {
  return new Promise((resolve) => {
    let away = false;
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        away = true;
      } else if (away) {
        sub.remove();
        resolve();
      }
    });
    Linking.openSettings().catch(() => {
      sub.remove();
      resolve();
    });
  });
}

type StoreSet = (
  partial: Partial<LocusState> | ((state: LocusState) => Partial<LocusState>),
) => void;
type StoreGet = () => LocusState;

const IDLE_COMPANION: CompanionState = {
  kind: "none",
  startingDesktopAtMs: null,
};

/** The computer's latest timer state, or null while it isn't connected. */
let lastRemote: LiveTimerSyncState | null = null;
/** What Start asked for, so this phone can run it if the computer doesn't answer. */
let pendingStart: { presetId?: string | null; taskId?: string | null } | null = null;
/** The computer's place in its cycle that this phone last took over, so a repeat doesn't undo a change made here. */
let followedCycle: { id: string | null; key: string } | null = null;
/** The phone session last offered to the computer, so each is only offered once. */
let offeredSessionId: string | null = null;

const COMPUTER_START_TIMEOUT_MS = 3000;
/** A session this new hasn't recorded anything worth keeping, so it can still move. */
const MOVE_TO_COMPUTER_MS = 15_000;

function sendRemoteCommand(
  get: StoreGet,
  cmd: Parameters<typeof locusSyncClient.sendTimerCommand>[0],
): boolean {
  if (!get().syncStatus.connected) {
    const name = get().syncStatus.pairedDevice?.name?.trim() || "Your computer";
    useToastStore.getState().show(`${name} isn't connected`, { durationMs: 2500 });
    return false;
  }
  void locusSyncClient.sendTimerCommand(cmd);
  return true;
}

let guardSentSessionId: string | null = null;
let guardPollInFlight = false;
const guardSentDurations = new Map<string, number>();
const DISTRACTION_NOTIF_ID = 4060;
const DISTRACTION_ALERT_COOLDOWN_MS = 30_000;
const PHONE_DISTRACTION_MIN_SEC = 3;
/** How long "How did that session feel?" stays when no break follows. */
const FEEL_PROMPT_IDLE_SEC = 300;

let usageSyncInFlight = false;
let lastTickAtMs = 0;
let activeDistractionApp: { pkg: string; appName: string; isGame: boolean } | null = null;
const lastDistractionAlertByPkg = new Map<string, number>();
let lastPhoneFgSent: {
  sessionId: string;
  appExe: string | null;
  classification: string | null;
  sentAtMs: number;
} | null = null;
let mirrorFocus: RemoteFocus | null = null;
let lastPickupsSent: { sessionId: string; count: number } | null = null;

function reportPickups(sessionId: string, count: number): void {
  if (lastPickupsSent?.sessionId === sessionId && lastPickupsSent.count >= count) return;
  const report = { sessionId, count };
  lastPickupsSent = report;
  // The message also says which distracting app is open, so it has to repeat that
  const app = activeDistractionApp;
  void locusSyncClient
    .sendPhoneForeground({
      sessionId,
      appExe: app?.pkg ?? null,
      appName: app?.appName ?? null,
      classification: app ? "distracting" : null,
      pickupCount: count,
    })
    .catch(() => false)
    .then((sent) => {
      if (!sent && lastPickupsSent === report) lastPickupsSent = null;
    });
}

function clearActiveDistractionAlert(opts?: {
  clearRemoteSessionId?: string | null;
}): void {
  if (activeDistractionApp !== null) {
    activeDistractionApp = null;
    void locusNative.cancelNotification(DISTRACTION_NOTIF_ID);
  }
  const remoteSid = opts?.clearRemoteSessionId;
  if (remoteSid && lastPhoneFgSent?.classification === "distracting") {
    lastPhoneFgSent = {
      sessionId: remoteSid,
      appExe: null,
      classification: null,
      sentAtMs: Date.now(),
    };
    void locusSyncClient.sendPhoneForeground({
      sessionId: remoteSid,
      appExe: null,
      appName: null,
      classification: null,
    });
  }
}

function reconcileActiveDistraction(cur: LocusState): void {
  if (activeDistractionApp === null) return;
  const isMirrored = cur.companion.kind === "mirroring";
  const classified = classifyApp(
    cur.rules,
    activeDistractionApp.pkg,
    activeDistractionApp.appName,
    activeDistractionApp.isGame,
  );
  const ovKey = `${activeDistractionApp.pkg}::${classified.appName}`;
  const finalCls: Classification = isMirrored
    ? classified.classification
    : (cur.sessionOverrides.get(ovKey) ?? classified.classification);
  if (finalCls !== "distracting") {
    clearActiveDistractionAlert({
      clearRemoteSessionId: isMirrored ? cur.sessionId : null,
    });
  }
}

function resetSyncHelpers(): void {
  guardSentSessionId = null;
  guardPollInFlight = false;
  guardSentDurations.clear();
  usageSyncInFlight = false;
  lastTickAtMs = 0;
  lastDistractionAlertByPkg.clear();
  lastPhoneFgSent = null;
  lastPickupsSent = null;
  clearActiveDistractionAlert();
}

async function pollPhoneDistractionGuard(get: StoreGet): Promise<void> {
  const s = get();
  if (
    s.companion.kind !== "mirroring" ||
    !s.syncStatus.connected ||
    !s.phoneDistractionGuard ||
    (s.phase !== "runningFocus" && s.phase !== "overtimeFocus") ||
    !s.sessionId ||
    guardPollInFlight
  ) {
    return;
  }

  const pollSessionId = s.sessionId;
  if (guardSentSessionId !== pollSessionId) {
    guardSentSessionId = pollSessionId;
    guardSentDurations.clear();
  }
  if (AppState.currentState === "active") {
    clearActiveDistractionAlert({ clearRemoteSessionId: pollSessionId });
  }

  guardPollInFlight = true;
  try {
    const nowMs = Date.now();
    const clockOffsetMs = locusSyncClient.getClockOffsetMs();
    const startMs =
      s.sessionStartedUtc > 0
        ? Math.min(nowMs - 1000, s.sessionStartedUtc * 1000 - clockOffsetMs)
        : nowMs - 60_000;
    const rulesSnap = get().rules;
    const cachedPkgs = Array.from(getCachedIconMap().keys());
    const [intervals, pickups] = await Promise.all([
      locusNative.queryUsageIntervals(startMs, nowMs, cachedPkgs),
      locusNative.queryPickups(startMs, nowMs),
    ]);
    const cur = get();
    if (cur.companion.kind !== "mirroring" || cur.sessionId !== pollSessionId) return;

    const used: ActivityEventRecord[] = [];
    for (const iv of intervals) {
      const pkg = iv.packageName.toLowerCase();
      if (iv.iconBase64) {
        cacheAppIcon(pkg, `data:image/png;base64,${iv.iconBase64}`);
      }
      const classified = classifyApp(rulesSnap, pkg, iv.appName, Boolean(iv.isGame));
      used.push({
        appExe: pkg,
        appName: classified.appName,
        classification: classified.classification,
        startedAtUtc: iv.startedAtUtc,
        durationSec: iv.durationSec,
      });
      if (classified.classification === "distracting" && iv.durationSec >= PHONE_DISTRACTION_MIN_SEC) {
        const key = `${pkg}@${iv.startedAtUtc}`;
        const prevSent = guardSentDurations.get(key) ?? 0;
        if (iv.durationSec > prevSent) {
          guardSentDurations.set(key, iv.durationSec);
          void locusSyncClient.sendPhoneActivity({
            sessionId: pollSessionId,
            appExe: pkg,
            appName: classified.appName,
            startedAtUtc: iv.startedAtUtc,
            durationSec: iv.durationSec,
          });
        }
      }
    }

    if (pickups && mirrorFocus?.sessionId === pollSessionId) {
      const phoneUse = buildPhoneUse(pollSessionId, mirrorFocus.runs, pickups, used, mirrorFocus.missingSec);
      useLocusStore.setState({ phoneUse });
      reportPickups(pollSessionId, phoneUse.pickups);
    }
  } catch {
    // ignore OS UsageStats poll errors
  } finally {
    guardPollInFlight = false;
  }
}

function triggerDeltaPush(): void {
  void locusSyncClient.pushDelta(Math.max(0, Math.floor(Date.now() / 1000) - 5));
}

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
  if (s.phase === "idle" || !s.sessionId || s.companion.kind === "mirroring") return;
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
      const classified = classifyApp(rules, pkg, item.appName, Boolean(item.isGame));
      const ovKey = `${pkg}::${classified.appName}`;
      return {
        appExe: pkg,
        appName: classified.appName,
        classification: overrides.get(ovKey) ?? classified.classification,
        startedAtUtc: item.startedAtUtc,
        durationSec: item.durationSec,
        sourcePlatform: "android",
      };
    });
  } catch {
    return fallback;
  }
}

/** Null when pickups weren't measured. */
async function fetchFinalPickupCount(
  trackingEnabled: boolean,
  kind: SessionKind,
  startedUtc: number,
  nowMs: number,
  segments: SessionSegmentRecord[],
): Promise<number | null> {
  if (!trackingEnabled || kind !== "focus" || startedUtc <= 0) return null;
  const pickups = await locusNative.queryPickups(startedUtc * 1000, nowMs);
  return pickups && countPickups(pickups, focusRunsFromSegments(segments));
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
  /** Set to sum the session up on the Focus screen. */
  finishRoundsTotal?: number;
  onDone: (finish: SessionFinish | null) => void;
}) {
  const [finalActivities, pickupCount] = await Promise.all([
    fetchFinalUsageActivities(
      params.trackingEnabled,
      params.kind,
      params.startedAtUtc,
      params.nowMs,
      params.rules,
      params.overrides,
      params.fallbackActivities,
    ),
    fetchFinalPickupCount(
      params.trackingEnabled,
      params.kind,
      params.startedAtUtc,
      params.nowMs,
      params.segments,
    ),
  ]);
  const { deepSec, localDate } = commitSession({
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
    pickupCount,
  });
  if (pendingFeel && pendingFeel.sessionId === params.id) {
    setSessionSubjectiveFeel(params.id, pendingFeel.feel);
    pendingFeel = null;
  }
  params.onDone(summarizeFinish(params, deepSec, localDate));
}

function summarizeFinish(
  p: Parameters<typeof commitSessionAsync>[0],
  deepSec: number,
  localDate: string,
): SessionFinish | null {
  const focusSec = p.activeSec + p.overtimeSec;
  if (p.finishRoundsTotal == null || p.kind !== "focus" || focusSec < FINISH_MIN_SEC) return null;
  const cycleDone =
    p.mode === "pomodoro" && (p.roundIndex ?? 0) >= p.finishRoundsTotal && p.outcome !== "abandoned";
  return buildSessionFinish({
    focusSec,
    deepSec,
    longestOtherSec: getLongestFocusSec(localDate, p.id),
    roundsTotal: p.finishRoundsTotal,
    cycleFocusSec: cycleDone && p.cycleGroupId ? getCycleFocusSec(p.cycleGroupId) : null,
  });
}

/** Unless another session has started while this one was being saved. */
function showFinish(set: StoreSet, get: StoreGet, finish: SessionFinish | null): void {
  const { phase, breakComplete } = get();
  if (finish && (phase === "runningBreak" || (phase === "idle" && !breakComplete))) set({ finish });
}

/** The cycle as the timer notification draws it. Null in Flow, which has no planned end. */
function timerCycle(s: LocusState, elapsedSec: number): TimerCycle | null {
  if (s.phase === "idle" || s.plannedSec == null || s.plannedSec <= 0) return null;
  const preset = s.presets.find((p) => p.id === s.presetId);
  const inBreak = s.kind !== "focus";
  const now = { kind: inBreak ? ("break" as const) : ("focus" as const), sec: s.plannedSec };
  const done = Math.min(elapsedSec, s.plannedSec);
  if (preset?.mode !== "pomodoro" || s.roundsBeforeLong < 2) {
    return { segments: [now], current: 0, elapsedSec: done };
  }
  const round = Math.max(1, s.roundIndex);
  const rounds = Math.max(s.roundsBeforeLong, round);
  const segments: TimerCycle["segments"] = [];
  for (let i = 1; i <= rounds; i++) {
    const breakSec = i === rounds ? preset.longBreakSec : preset.shortBreakSec;
    segments.push({ kind: "focus", sec: preset.focusSec });
    segments.push({ kind: "break", sec: Math.max(60, breakSec) }); // as in startBreakNow
  }
  const current = (round - 1) * 2 + (inBreak ? 1 : 0);
  segments[current] = now;
  return { segments, current, elapsedSec: done };
}

function pushTimerNotification(s: LocusState, nowMs: number, force = false) {
  const { elapsedSec, remainingSec, overtimeSec } = computeDisplayCounters(s, nowMs);
  const preset = s.presets.find((p) => p.id === s.presetId);
  const activeTask = s.tasks.find((t) => t.id === s.activeTaskId);
  const taskSuffix = activeTask ? ` · ${activeTask.title}` : "";
  const isMirrored = s.companion.kind === "mirroring";
  const awaySinceMs = s.companion.kind === "mirroring" ? s.companion.awaySinceMs : null;
  const ownerPrefix =
    s.companion.kind === "mirroring"
      ? `${s.companion.ownerName?.trim() || (s.companion.ownerPlatform === "windows" ? "Computer" : "Phone")} · `
      : "";

  const inActiveFocus = s.phase === "runningFocus" || s.phase === "overtimeFocus";
  const monitorUsage =
    inActiveFocus && (isMirrored ? s.phoneDistractionGuard : s.settings.appTrackingEnabled);
  const guardSubtitleSuffix = isMirrored && monitorUsage ? " · Phone distractions count" : "";
  const roundLabel = preset?.mode === "free" ? "Flow" : `Round ${s.roundIndex} of ${s.roundsBeforeLong}`;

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
      monitorUsage: false,
    };
  } else if (s.phase === "runningFocus") {
    const isFree = preset?.mode === "free";
    payload = {
      active: true,
      title: `${ownerPrefix}Focus${taskSuffix}`,
      subtitle: `${isFree ? "Flow" : `Round ${s.roundIndex} of ${s.roundsBeforeLong}`}${guardSubtitleSuffix}`,
      chronometerBaseMs: isFree
        ? nowMs - elapsedSec * 1000
        : nowMs + (remainingSec ?? 0) * 1000,
      countDown: !isFree,
      showPause: true,
      showResume: false,
      showStartBreak: false,
      showSkipBreak: false,
      showStop: true,
      monitorUsage,
    };
  } else if (s.phase === "overtimeFocus") {
    payload = {
      active: true,
      title: `${ownerPrefix}Overtime${taskSuffix}`,
      subtitle: `Time is up${guardSubtitleSuffix}`,
      chronometerBaseMs: nowMs - overtimeSec * 1000,
      countDown: false,
      showPause: false,
      showResume: false,
      showStartBreak: true,
      showSkipBreak: false,
      showStop: true,
      monitorUsage,
    };
  } else if (s.phase === "runningBreak") {
    payload = {
      active: true,
      title: `${ownerPrefix}${s.kind === "long_break" ? "Long break" : "Short break"}`,
      subtitle: `Round ${s.roundIndex} of ${s.roundsBeforeLong}`,
      chronometerBaseMs: nowMs + (remainingSec ?? 0) * 1000,
      countDown: true,
      showPause: false,
      showResume: false,
      showStartBreak: false,
      showSkipBreak: true,
      showStop: true,
      monitorUsage: false,
    };
  } else if (awaySinceMs != null) {
    payload = {
      active: true,
      title: `${ownerPrefix}Away`,
      subtitle: "Open Locus to choose whether it counts",
      chronometerBaseMs: awaySinceMs,
      countDown: false,
      showPause: false,
      showResume: false,
      showStartBreak: false,
      showSkipBreak: false,
      showStop: false,
      monitorUsage: false,
    };
  } else {
    const shown =
      s.prePausePhase === "overtimeFocus" ? overtimeSec : (remainingSec ?? elapsedSec);
    payload = {
      active: true,
      title: `${ownerPrefix}${s.kind === "focus" ? "Paused" : "Break paused"} · ${formatClock(shown).text}`,
      subtitle: activeTask?.title ?? roundLabel,
      chronometerBaseMs: null,
      countDown: true,
      showPause: false,
      showResume: true,
      showStartBreak: false,
      showSkipBreak: false,
      showStop: true,
      monitorUsage: false,
    };
  }

  const cycle = timerCycle(s, elapsedSec);
  payload.cycle = cycle;
  if (s.phase === "paused") payload.chipText = awaySinceMs != null ? "Away" : "Paused";
  payload.mood =
    s.phase === "runningBreak" ? "resting" : monitorUsage && activeDistractionApp !== null ? "angry" : "awake";

  // Whole seconds make the base wander by up to a second, which isn't worth a new notification
  const baseMs = payload.chronometerBaseMs;
  const sameClock =
    baseMs != null && lastNotifBaseMs != null
      ? Math.abs(baseMs - lastNotifBaseMs) < 3000
      : baseMs === lastNotifBaseMs;
  const cycleKey = cycle ? `${cycle.current}:${cycle.segments.map((seg) => seg.sec).join(",")}` : "";
  const key = `${payload.active}|${payload.monitorUsage ? 1 : 0}|${isMirrored}|${awaySinceMs != null}|${s.phase}|${payload.title}|${payload.subtitle}|${payload.countDown}|${payload.mood}|${cycleKey}`;
  if (!force && sameClock && key === lastNotifKey) return;
  lastNotifKey = key;
  lastNotifBaseMs = baseMs;
  void locusNative.updateTimerNotification(payload);
}

let lastConnectionKey: string | null = null;

/** Tells the native side whether to keep running for the paired computer, and what to show meanwhile. */
function updateBackgroundConnection(s: LocusState): void {
  const { paired, pairedDevice, connected } = s.syncStatus;
  const enabled = paired && s.stayConnected;
  const name = pairedDevice?.name.trim() || "your computer";
  const title = connected ? `Connected to ${name}` : `Waiting for ${name}`;
  const key = `${enabled}|${title}`;
  if (key === lastConnectionKey) return;
  lastConnectionKey = key;
  void locusNative.setBackgroundConnection(enabled, connected, title);
}

function clearMirrorToIdle(
  set: StoreSet,
  get: StoreGet,
): void {
  const cur = get();
  const preset =
    cur.presets.find((p) => p.id === cur.presetId) ??
    cur.presets.find((p) => p.isDefault) ??
    cur.presets[0];
  const idlePlanned = preset && preset.mode === "pomodoro" ? preset.focusSec : null;
  followedCycle = null;
  guardSentSessionId = null;
  guardSentDurations.clear();
  lastPhoneFgSent = null;
  clearActiveDistractionAlert({ clearRemoteSessionId: cur.sessionId });
  set({
    companion: IDLE_COMPANION,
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
    breakComplete: false,
  });
  pushTimerNotification(get(), Date.now());
  get().refreshActivity();
}

type CyclePlace = Pick<LocusState, "presetId" | "cycleGroupId" | "roundIndex" | "roundsBeforeLong">;

/**
 * Between rounds nothing runs on the computer, but its cycle goes on, so this phone shows and starts
 * the same round. A cycle that began on this phone is left alone.
 */
function followIdleCycle(set: StoreSet, get: StoreGet, place: CyclePlace): void {
  const s = get();
  if (s.phase !== "idle") return;
  if (s.cycleGroupId != null && s.cycleGroupId !== followedCycle?.id) return;
  const { presetId, cycleGroupId, roundIndex, roundsBeforeLong } = place;
  const key = [presetId, cycleGroupId, roundIndex, roundsBeforeLong].join("|");
  if (key === followedCycle?.key) return;
  followedCycle = { id: cycleGroupId, key };

  const preset = s.presets.find((p) => p.id === presetId);
  if (cycleGroupId != null && preset?.mode === "pomodoro") {
    set({
      presetId,
      cycleGroupId,
      roundIndex,
      roundsBeforeLong,
      plannedSec: preset.focusSec,
      remainingSec: preset.focusSec,
      breakComplete: false,
    });
  } else if (s.cycleGroupId != null) {
    set({ cycleGroupId: null, roundIndex: 1 });
  }
}

function applyRemoteMirror(
  set: StoreSet,
  get: StoreGet,
  remote: LiveTimerSyncState,
): void {
  const prev = get();
  const wasMirroring = prev.companion.kind === "mirroring";
  const prevPhase: SyncTimerPhase | null =
    prev.companion.kind === "mirroring"
      ? (prev.companion.lastRemotePhase ?? prev.phase)
      : null;

  if (wasMirroring && prev.settings.soundEnabled && remote.hostIdleSec >= 60) {
    if (
      prevPhase === "runningFocus" &&
      (remote.phase === "runningBreak" || remote.phase === "overtimeFocus")
    ) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void locusNative.notifyAlert({
        id: 4050,
        title: "Focus round complete",
        body:
          remote.phase === "overtimeFocus"
            ? "Overtime is counting. Start a break when you're ready."
            : "Time for a break.",
        vibrate: true,
      });
    } else if (prevPhase === "runningBreak" && remote.phase === "idle" && remote.breakComplete) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void locusNative.notifyAlert({
        id: 4051,
        title: "Break complete",
        body: "Ready for your next focus round.",
        vibrate: true,
      });
    }
  }

  const clockOffsetMs = locusSyncClient.getClockOffsetMs();
  const nowMs = Date.now();
  const mappedPhase: TimerPhase = remote.phase === "awayPrompt" ? "paused" : remote.phase;
  const mappedPrePause: TimerPhase | null =
    remote.prePausePhase === "awayPrompt" ? "paused" : remote.prePausePhase;
  const runStartMs =
    remote.runStartUtcMs != null ? remote.runStartUtcMs - clockOffsetMs : nowMs;
  const pauseStartMs =
    remote.pauseStartUtcMs != null ? remote.pauseStartUtcMs - clockOffsetMs : null;
  const sessionStartedUtc = remote.sessionStartedUtc ?? Math.floor(nowMs / 1000);
  mirrorFocus = trackRemoteFocus(mirrorFocus, remote, clockOffsetMs, nowMs);
  const sameMirroredSession =
    wasMirroring && prev.sessionId === remote.sessionId && remote.sessionId != null;

  if (!sameMirroredSession) {
    guardSentSessionId = remote.sessionId;
    guardSentDurations.clear();
    lastPhoneFgSent = null;
    clearActiveDistractionAlert();
  } else if (mappedPhase !== "runningFocus" && mappedPhase !== "overtimeFocus") {
    clearActiveDistractionAlert({ clearRemoteSessionId: remote.sessionId });
  }

  set({
    companion: {
      kind: "mirroring",
      ownerName: remote.ownerName,
      ownerPlatform: remote.ownerPlatform,
      link: prev.syncStatus.connected ? "connected" : "grace",
      disconnectedSinceMs: prev.syncStatus.connected ? null : nowMs,
      awaySinceMs: remote.phase === "awayPrompt" ? nowMs - Math.max(0, remote.awaySec) * 1000 : null,
      lastRemotePhase: remote.phase,
    },
    phase: mappedPhase,
    prePausePhase: mappedPrePause,
    sessionId: remote.sessionId,
    kind: remote.kind,
    presetId: remote.presetId,
    cycleGroupId: remote.cycleGroupId,
    roundIndex: remote.roundIndex,
    roundsBeforeLong: remote.roundsBeforeLong,
    activeTaskId: remote.activeTaskId,
    plannedSec: remote.plannedSec,
    accumulatedActiveSec: remote.accumulatedActiveSec,
    accumulatedOvertimeSec: remote.accumulatedOvertimeSec,
    accumulatedPausedSec: remote.accumulatedPausedSec,
    pauseCount: remote.pauseCount,
    runStartMs,
    pauseStartMs,
    sessionStartedUtc,
    breakComplete: remote.breakComplete,
    feelPromptUntilUtc: null,
    segments: [],
    currentSegmentStartUtc: 0,
    currentSegmentType: "active",
    currentSegmentTaskId: null,
    activities: sameMirroredSession ? prev.activities : [],
    currentActivity: null,
    sessionOverrides: new Map(),
  });

  const counters = computeDisplayCounters(get(), nowMs);
  set({
    elapsedSec: counters.elapsedSec,
    remainingSec: counters.remainingSec,
    overtimeSec: counters.overtimeSec,
  });
  if (!sameMirroredSession) {
    get().refreshActivity();
  }
  pushTimerNotification(get(), nowMs);
}

function isRemoteActive(remote: LiveTimerSyncState): boolean {
  return !remote.detached && (remote.phase !== "idle" || remote.breakComplete);
}

function settleAfterLocalIdle(set: StoreSet, get: StoreGet): void {
  if (lastRemote && isRemoteActive(lastRemote) && get().syncStatus.connected) {
    applyRemoteMirror(set, get, lastRemote);
  }
}

/** What to save when this phone's session ends to make way for another, or null if it's too short. */
function endingSessionCommit(
  s: LocusState,
  nowMs: number,
  onDone: () => void,
): Parameters<typeof commitSessionAsync>[0] | null {
  if (s.phase === "idle" || !s.sessionId) return null;
  const nowUtc = Math.floor(nowMs / 1000);
  const { activeSec, overtimeSec } = computeDisplayCounters(s, nowMs);
  const shouldPersist = s.kind === "focus" ? activeSec + overtimeSec >= 15 : activeSec >= 5;
  if (!shouldPersist) return null;
  const preset = s.presets.find((p) => p.id === s.presetId);
  const pausedDelta =
    s.phase === "paused" && s.pauseStartMs
      ? Math.floor(Math.max(0, nowMs - s.pauseStartMs) / 1000)
      : 0;
  return {
    id: s.sessionId,
    kind: s.kind,
    mode: preset?.mode ?? "pomodoro",
    presetId: s.presetId,
    cycleGroupId: s.cycleGroupId,
    roundIndex: preset?.mode === "pomodoro" ? s.roundIndex : null,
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
    onDone,
  };
}

/** Both devices were running a timer. The computer's carries on and this phone's time is saved. */
function handOverToComputer(set: StoreSet, get: StoreGet, remote: LiveTimerSyncState): void {
  const s = get();
  const commit = endingSessionCommit(s, Date.now(), () => {
    get().refreshData();
    triggerDeltaPush();
  });
  if (commit) {
    void commitSessionAsync(commit);
    if (commit.kind === "focus") {
      const name = remote.ownerName.trim() || "your computer";
      useToastStore
        .getState()
        .show(`Saved ${formatDuration(commit.activeSec + commit.overtimeSec)} from this phone. Now following ${name}`, {
          durationMs: 5000,
        });
    }
  } else {
    clearCheckpoint();
  }
  discardedBackup = null;
  pendingFeel = null;
  lastDistractionAlertByPkg.clear();
  clearActiveDistractionAlert();
  applyRemoteMirror(set, get, remote);
}

/** Asks the computer to run the session. `startFocusHere` takes over if it doesn't answer. */
function startOnComputer(
  set: StoreSet,
  get: StoreGet,
  presetId?: string | null,
  taskId?: string | null,
): void {
  const s = get();
  const preset = s.presets.find((p) => p.id === (presetId ?? s.presetId)) ?? s.presets[0];
  const nextTaskId = taskId !== undefined ? taskId : s.activeTaskId;
  const samePreset = preset?.id === s.presetId;
  const isPomodoro = preset?.mode === "pomodoro";
  pendingStart = { presetId, taskId };
  offeredSessionId = s.sessionId;
  set({ companion: { kind: "none", startingDesktopAtMs: Date.now() } });
  // A start without a task keeps whichever one the computer had
  if (!nextTaskId) sendRemoteCommand(get, { command: "set_active_task", taskId: null });
  sendRemoteCommand(get, {
    command: "start_focus",
    presetId: preset?.id ?? s.presetId,
    taskId: nextTaskId,
    rounds: isPomodoro ? (samePreset ? s.roundsBeforeLong : preset.roundsBeforeLong) : null,
    cycleGroupId: isPomodoro && samePreset ? s.cycleGroupId : null,
    roundIndex: isPomodoro && samePreset && s.cycleGroupId ? s.roundIndex : null,
  });
}

/** The computer didn't answer, so run the session here, counting from when Start was pressed. */
function startHereInstead(set: StoreSet, get: StoreGet): void {
  const { companion } = get();
  if (companion.kind !== "none" || companion.startingDesktopAtMs == null) return;
  const request = pendingStart;
  pendingStart = null;
  set({ companion: IDLE_COMPANION });
  // Start was pressed over a session that is already running here, so there is nothing to begin
  if (!request) return;
  startFocusHere(set, get, request.presetId, request.taskId, companion.startingDesktopAtMs);
  // It had its chance while connected. After a lost connection it's worth offering again
  if (get().syncStatus.connected) offeredSessionId = get().sessionId;
}

/** Starts focus on this phone. `startMs` is when Start was pressed. */
function startFocusHere(
  set: StoreSet,
  get: StoreGet,
  presetId?: string | null,
  taskId?: string | null,
  startMs: number = Date.now(),
): void {
  const s = get();
  const nowMs = startMs;
  const nowUtc = Math.floor(nowMs / 1000);

  // Cleanly settle an existing active session before starting a new one (without resetting cycle)
  const pendingCommit = endingSessionCommit(s, nowMs, () => {
    if (get().phase !== "idle") {
      persistCheckpointFromState(get(), Date.now());
    }
    get().refreshData();
    triggerDeltaPush();
  });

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
  lastDistractionAlertByPkg.clear();
  clearActiveDistractionAlert();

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
  welcomeStep: null,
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
  finish: null,

  segments: [],
  currentSegmentStartUtc: 0,
  currentSegmentType: "active",
  currentSegmentTaskId: null,
  activities: [],
  currentActivity: null,
  sessionOverrides: new Map(),
  todayActivity: EMPTY_ACTIVITY,
  sessionActivity: EMPTY_ACTIVITY,
  phoneUse: null,

  elapsedSec: 0,
  remainingSec: 1500,
  overtimeSec: 0,
  sessionsRevision: 0,

  syncStatus: DEFAULT_SYNC_STATUS,
  companion: IDLE_COMPANION,
  phoneDistractionGuard: true,
  stayConnected: true,

  init: () => {
    if (get().ready) return;
    resetSyncHelpers();
    const presets = listPresets();
    const defPreset = presets.find((p) => p.isDefault) ?? presets[0];
    const tasks = listTasks();
    const rules = listAppRules();
    const settings = fetchSettings();
    const todayFocusSecCached = getTodayFocusSec();
    const phoneDistractionGuard = getPhoneDistractionGuard();

    set({
      ready: true,
      welcomeStep: getWelcomeStep(),
      presets,
      tasks,
      rules,
      settings,
      phoneDistractionGuard,
      stayConnected: getStayConnected(),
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
              // The session comes first. `onAppForeground` brings the welcome screens once it is over
              welcomeStep: null,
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

    locusSyncClient.setHandlers({
      onStatusChanged: (status) => {
        const prev = get();
        const prevConnected = prev.syncStatus.connected;
        let nextCompanion = prev.companion;
        let startHere = false;

        if (!status.connected) {
          lastRemote = null;
          lastPhoneFgSent = null;
          // Whatever was on its way may be lost
          lastPickupsSent = null;
          clearActiveDistractionAlert();
          if (prev.companion.kind === "mirroring" && prev.companion.link === "connected") {
            nextCompanion = {
              ...prev.companion,
              link: "grace",
              disconnectedSinceMs: Date.now(),
            };
          } else if (prev.companion.kind === "none" && prev.companion.startingDesktopAtMs != null) {
            startHere = true;
          }
        } else {
          if (prev.companion.kind === "mirroring" && prev.companion.link !== "connected") {
            nextCompanion = {
              ...prev.companion,
              link: "connected",
              disconnectedSinceMs: null,
            };
          }
        }

        set({ syncStatus: status, companion: nextCompanion });
        updateBackgroundConnection(get());
        if (startHere) startHereInstead(set, get);
        if (status.connected && !prevConnected && nextCompanion.kind === "mirroring") {
          void pollPhoneDistractionGuard(get);
        }
      },

      onDeltaApplied: (res) => {
        const nextPresets = listPresets();
        const nextTasks = listTasks();
        const nextSettings = fetchSettings();
        const nextTodayFocusSec = getTodayFocusSec();
        const nextGuard = getPhoneDistractionGuard();
        set((s) => {
          const patch: Partial<LocusState> = {
            presets: nextPresets,
            tasks: nextTasks,
            settings: nextSettings,
            todayFocusSecCached: nextTodayFocusSec,
            phoneDistractionGuard: nextGuard,
            sessionsRevision: res.sessionsChanged ? s.sessionsRevision + 1 : s.sessionsRevision,
          };
          if (s.phase === "idle" && s.companion.kind !== "mirroring") {
            const curPreset =
              nextPresets.find((p) => p.id === s.presetId) ??
              nextPresets.find((p) => p.isDefault) ??
              nextPresets[0];
            if (curPreset) {
              patch.presetId = curPreset.id;
              if (curPreset.id !== s.presetId || s.cycleGroupId == null) {
                patch.roundsBeforeLong = curPreset.roundsBeforeLong;
              }
              patch.plannedSec = curPreset.mode === "pomodoro" ? curPreset.focusSec : null;
              patch.remainingSec = curPreset.mode === "pomodoro" ? curPreset.focusSec : null;
            }
          }
          return patch;
        });
        if (res.settingsChanged) {
          pushTimerNotification(get(), Date.now());
          if (!nextGuard) {
            const cur = get();
            clearActiveDistractionAlert({
              clearRemoteSessionId: cur.companion.kind === "mirroring" ? cur.sessionId : null,
            });
          }
        }
        if (res.tasksChanged || res.settingsChanged) {
          syncAlarmsFromDb();
        }
        get().refreshActivity();
      },

      onRemoteTimerState: (remote) => {
        const s = get();
        lastRemote = remote;

        if (!isRemoteActive(remote)) {
          if (s.companion.kind === "mirroring") {
            clearMirrorToIdle(set, get);
          }
          followIdleCycle(set, get, remote);
          if (
            // Started here just before the computer connected, so move it over
            s.companion.kind === "none" &&
            s.companion.startingDesktopAtMs == null &&
            s.phase === "runningFocus" &&
            s.sessionId !== offeredSessionId &&
            Date.now() - s.sessionStartedUtc * 1000 < MOVE_TO_COMPUTER_MS
          ) {
            startOnComputer(set, get);
            pendingStart = null;
          }
          return;
        }

        if (s.companion.kind === "mirroring" || s.phase === "idle") {
          pendingStart = null;
          applyRemoteMirror(set, get, remote);
          return;
        }

        // Both are running. A computer that's paused, away or on a break doesn't interrupt this
        // phone; it shows up here once the phone's session ends.
        if (remote.phase === "runningFocus" || remote.phase === "overtimeFocus") {
          pendingStart = null;
          handOverToComputer(set, get, remote);
        }
      },

      onReminderAction: () => {
        set({ tasks: listTasks() });
        syncAlarmsFromDb();
      },

      onRemoteLiveActivity: (ev) => {
        const s = get();
        if (s.companion.kind !== "mirroring" || s.sessionId !== ev.sessionId) return;
        set({
          activities: ev.activities,
          currentActivity: null,
        });
        get().refreshActivity();
      },

      onUnpairedByPeer: (reason) => {
        if (get().companion.kind === "mirroring") {
          clearMirrorToIdle(set, get);
        } else {
          set({ companion: IDLE_COMPANION });
        }
        void locusSyncClient.getStatus().then((syncStatus) => {
          set({ syncStatus });
        });
        useToastStore.getState().show(reason);
      },
    });

    void (async () => {
      await locusSyncClient.initDeviceIdentity();
      const syncStatus = await locusSyncClient.getStatus();
      set({ syncStatus });
      updateBackgroundConnection(get());
      await locusSyncClient.startAutoReconnect();
    })();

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

    // Wire background foreground-app monitor from FocusTimerService
    locusNative.onBackgroundUsageTick((ev) => {
      const s = get();
      if (!s.ready) return;
      const nowMs = Date.now();
      if (nowMs - lastTickAtMs >= 1500) {
        s.tick();
      }

      const cur = get();
      const isMirrored = cur.companion.kind === "mirroring";
      const inFocus = cur.phase === "runningFocus" || cur.phase === "overtimeFocus";
      const trackingEnabled = isMirrored
        ? cur.phoneDistractionGuard
        : cur.settings.appTrackingEnabled;
      if (!inFocus || !trackingEnabled) {
        clearActiveDistractionAlert({
          clearRemoteSessionId: isMirrored ? cur.sessionId : null,
        });
        return;
      }

      if (ev.packageName) {
        const pkg = ev.packageName.toLowerCase();
        const classified = classifyApp(cur.rules, pkg, ev.appName, ev.isGame);
        const ovKey = `${pkg}::${classified.appName}`;
        const finalCls: Classification = isMirrored
          ? classified.classification
          : (cur.sessionOverrides.get(ovKey) ?? classified.classification);

        if (finalCls === "distracting") {
          noteDistraction(nowMs);
          if (activeDistractionApp?.pkg !== pkg) {
            activeDistractionApp = { pkg, appName: classified.appName, isGame: ev.isGame };
            const prevAlert = lastDistractionAlertByPkg.get(pkg) ?? 0;
            if (nowMs - prevAlert >= DISTRACTION_ALERT_COOLDOWN_MS) {
              lastDistractionAlertByPkg.set(pkg, nowMs);
              void locusNative.notifyAlert({
                id: DISTRACTION_NOTIF_ID,
                title: "Distracting app open",
                body: isMirrored
                  ? `${classified.appName} counts against your focus on ${cur.companion.kind === "mirroring" ? cur.companion.ownerName?.trim() || "your computer" : "your computer"}.`
                  : `${classified.appName} is open during focus.`,
                vibrate: cur.settings.soundEnabled,
                mood: "angry",
              });
            }
          }
        } else if (activeDistractionApp !== null) {
          activeDistractionApp = null;
          void locusNative.cancelNotification(DISTRACTION_NOTIF_ID);
        }

        if (isMirrored && cur.sessionId) {
          if (cur.syncStatus.connected) {
            if (finalCls === "distracting") {
              const needSend =
                !lastPhoneFgSent ||
                lastPhoneFgSent.sessionId !== cur.sessionId ||
                lastPhoneFgSent.appExe !== pkg ||
                lastPhoneFgSent.classification !== "distracting" ||
                nowMs - lastPhoneFgSent.sentAtMs >= 7_000;
              if (needSend) {
                lastPhoneFgSent = {
                  sessionId: cur.sessionId,
                  appExe: pkg,
                  classification: "distracting",
                  sentAtMs: nowMs,
                };
                void locusSyncClient.sendPhoneForeground({
                  sessionId: cur.sessionId,
                  appExe: pkg,
                  appName: classified.appName,
                  classification: "distracting",
                });
              }
            } else if (lastPhoneFgSent?.classification === "distracting") {
              lastPhoneFgSent = {
                sessionId: cur.sessionId,
                appExe: null,
                classification: null,
                sentAtMs: nowMs,
              };
              void locusSyncClient.sendPhoneForeground({
                sessionId: cur.sessionId,
                appExe: null,
                appName: null,
                classification: null,
              });
            }
          }
          void pollPhoneDistractionGuard(get);
        } else if (!isMirrored) {
          void get().syncUsageFromOs();
        }
      } else {
        if (activeDistractionApp !== null) {
          activeDistractionApp = null;
          void locusNative.cancelNotification(DISTRACTION_NOTIF_ID);
        }
        if (isMirrored && cur.sessionId) {
          if (cur.syncStatus.connected && lastPhoneFgSent?.classification === "distracting") {
            lastPhoneFgSent = {
              sessionId: cur.sessionId,
              appExe: null,
              classification: null,
              sentAtMs: nowMs,
            };
            void locusSyncClient.sendPhoneForeground({
              sessionId: cur.sessionId,
              appExe: null,
              appName: null,
              classification: null,
            });
          }
          void pollPhoneDistractionGuard(get);
        } else if (!isMirrored) {
          void get().syncUsageFromOs();
        }
      }
      // The bot turns red, or calms down, with the app in front
      pushTimerNotification(get(), Date.now());
    });

    if (tickerHandle) clearInterval(tickerHandle);
    tickerHandle = setInterval(() => get().tick(), 1000);
  },

  setWelcomeStep: (step) => {
    saveWelcomeStep(step);
    set({ welcomeStep: step });
  },

  finishWelcome: () => {
    saveWelcomeStep(null);
    set({ welcomeStep: null });
  },

  askForNotifications: async () => {
    // Asked here, so the first Start doesn't ask again straight after a no
    notifPermRequested = true;
    if (Platform.OS === "android" && Platform.Version >= 33) {
      let dialog = false;
      const sub = AppState.addEventListener("change", (state) => {
        if (state !== "active") dialog = true;
      });
      const answer = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => null);
      sub.remove();
      // Refused twice before, so Android doesn't ask any more and only its settings can change it
      if (answer === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN && !dialog) await visitAppSettings();
    }
    return (await locusNative.getPermissions()).notifications;
  },

  onAppForeground: () => {
    const s = get();
    pushTimerNotification(s, Date.now(), true);
    // Held back at launch by a session that was still open, as after an update in the middle of one
    const free = s.phase === "idle" && s.companion.kind === "none";
    if (s.ready && s.welcomeStep === null && free && !s.finish && s.feelPromptUntilUtc == null) {
      set({ welcomeStep: getWelcomeStep() });
    }
  },

  pairWithQr: async (rawQr) => {
    try {
      await locusSyncClient.pairWithQr(rawQr);
      const syncStatus = await locusSyncClient.getStatus();
      set({ syncStatus });
    } catch (err) {
      const syncStatus = await locusSyncClient.getStatus().catch(() => get().syncStatus);
      set({ syncStatus });
      throw err;
    }
  },

  pairWithManualCode: async (host, port, code) => {
    try {
      await locusSyncClient.pairWithManualCode(host, port, code);
      const syncStatus = await locusSyncClient.getStatus();
      set({ syncStatus });
    } catch (err) {
      const syncStatus = await locusSyncClient.getStatus().catch(() => get().syncStatus);
      set({ syncStatus });
      throw err;
    }
  },

  unpairDevice: async () => {
    const removed = await locusSyncClient.unpair();
    if (get().companion.kind === "mirroring") {
      clearMirrorToIdle(set, get);
    } else {
      set({ companion: IDLE_COMPANION });
    }
    const syncStatus = await locusSyncClient.getStatus();
    set({ syncStatus });
    return removed;
  },

  restoreUnpairedDevice: async (device) => {
    await locusSyncClient.restoreUnpaired(device);
    const syncStatus = await locusSyncClient.getStatus();
    set({ syncStatus });
  },

  syncNow: async () => {
    await locusSyncClient.onAppForeground();
    const syncStatus = await locusSyncClient.getStatus();
    set({ syncStatus });
  },

  updateSyncManualHost: async (host, port) => {
    await locusSyncClient.updateManualHost(host, port);
    const syncStatus = await locusSyncClient.getStatus();
    set({ syncStatus });
  },

  setStayConnected: (enabled) => {
    dbSetStayConnected(enabled);
    set({ stayConnected: enabled });
    updateBackgroundConnection(get());
  },

  setPhoneDistractionGuard: (enabled) => {
    dbSetPhoneDistractionGuard(enabled);
    set({ phoneDistractionGuard: enabled });
    pushTimerNotification(get(), Date.now());
    triggerDeltaPush();
    const cur = get();
    const isMirrored = cur.companion.kind === "mirroring";
    if (!enabled) {
      clearActiveDistractionAlert({
        clearRemoteSessionId: isMirrored ? cur.sessionId : null,
      });
    } else if (
      isMirrored &&
      (cur.phase === "runningFocus" || cur.phase === "overtimeFocus")
    ) {
      void pollPhoneDistractionGuard(get);
    }
  },

  detachMirroredTimer: () => {
    const s = get();
    if (s.companion.kind !== "mirroring") return;
    clearMirrorToIdle(set, get);
  },

  resolveRemoteAway: (action) => {
    sendRemoteCommand(get, {
      command: "resolve_away",
      awayAction: action,
    });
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
    if (s.companion.kind === "mirroring") {
      await pollPhoneDistractionGuard(get);
      return get().activities;
    }
    if (
      !s.settings.appTrackingEnabled ||
      s.kind !== "focus" ||
      (s.phase !== "runningFocus" && s.phase !== "overtimeFocus") ||
      s.sessionStartedUtc <= 0
    ) {
      return s.activities;
    }
    if (usageSyncInFlight) {
      return s.activities;
    }
    usageSyncInFlight = true;
    try {
      const startMs = s.sessionStartedUtc * 1000;
      const endMs = Date.now();
      const cachedPkgs = Array.from(getCachedIconMap().keys());
      const [intervals, pickups] = await Promise.all([
        locusNative.queryUsageIntervals(startMs, endMs, cachedPkgs),
        locusNative.queryPickups(startMs, endMs),
      ]);

      const cur = get();
      if (cur.sessionId !== s.sessionId) return cur.activities;

      const events: ActivityEventRecord[] = [];
      for (const item of intervals) {
        const pkg = item.packageName.toLowerCase();
        if (item.iconBase64) {
          cacheAppIcon(pkg, `data:image/png;base64,${item.iconBase64}`);
        }
        const classified = classifyApp(cur.rules, pkg, item.appName, Boolean(item.isGame));
        const ovKey = `${pkg}::${classified.appName}`;
        const finalCls = cur.sessionOverrides.get(ovKey) ?? classified.classification;
        events.push({
          sessionId: cur.sessionId ?? undefined,
          appExe: pkg,
          appName: classified.appName,
          classification: finalCls,
          startedAtUtc: item.startedAtUtc,
          durationSec: item.durationSec,
          sourcePlatform: "android",
        });
      }

      if (AppState.currentState === "active") {
        clearActiveDistractionAlert();
      }

      const runs = focusRunsFromSegments(closeSegmentToList(cur, Math.ceil(endMs / 1000)));
      set({
        activities: events,
        currentActivity: null,
        phoneUse: pickups && cur.sessionId ? buildPhoneUse(cur.sessionId, runs, pickups, events) : null,
      });
      get().refreshActivity();
      return events;
    } finally {
      usageSyncInFlight = false;
    }
  },

  tick: () => {
    const s = get();
    if (!s.ready) return;
    tickCounter++;
    const nowMs = Date.now();
    lastTickAtMs = nowMs;
    const nowUtc = Math.floor(nowMs / 1000);

    // During a break the question stays until the break ends
    if (s.phase === "idle" && s.feelPromptUntilUtc != null && nowUtc > s.feelPromptUntilUtc) {
      set({ feelPromptUntilUtc: null });
    }

    // The computer didn't answer a start in time
    if (
      s.companion.kind === "none" &&
      s.companion.startingDesktopAtMs != null &&
      nowMs - s.companion.startingDesktopAtMs > COMPUTER_START_TIMEOUT_MS
    ) {
      startHereInstead(set, get);
      return;
    }

    // Mirrored remote timer path: recompute displayed counters & run distraction guard only
    const curComp = get().companion;
    if (curComp.kind === "mirroring") {
      if (
        curComp.link === "grace" &&
        !s.syncStatus.connected &&
        curComp.disconnectedSinceMs != null &&
        nowMs - curComp.disconnectedSinceMs > 10_000
      ) {
        // Nothing is running there after a break, so there's no timer to have lost
        if (s.phase === "idle") {
          clearMirrorToIdle(set, get);
          followIdleCycle(set, get, s);
          return;
        }
        set({ companion: { ...curComp, link: "lost" } });
      }

      if (s.phase === "runningFocus" || s.phase === "runningBreak" || s.phase === "overtimeFocus") {
        const { elapsedSec, remainingSec, overtimeSec } = computeDisplayCounters(s, nowMs);
        set({ elapsedSec, remainingSec, overtimeSec });
        pushTimerNotification(get(), nowMs);
      }

      if (
        tickCounter % 5 === 0 &&
        s.syncStatus.connected &&
        s.phoneDistractionGuard &&
        (s.phase === "runningFocus" || s.phase === "overtimeFocus") &&
        s.sessionId
      ) {
        void pollPhoneDistractionGuard(get);
      }

      // Poll due task reminders every 5 seconds while mirroring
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
      return;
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
              title: "Focus round complete",
              body: "Overtime is counting. Start a break when you're ready.",
              vibrate: true,
            });
          }
          pushTimerNotification(get(), nowMs);
          persistCheckpointFromState(get(), nowMs);
        } else {
          if (s.settings.soundEnabled) {
            void locusNative.notifyAlert({
              id: 4050,
              title: "Focus round complete",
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
          feelPromptUntilUtc: null,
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
        if (s.sessionId) {
          triggerDeltaPush();
        }
        settleAfterLocalIdle(set, get);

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
    if (s.companion.kind === "mirroring") {
      if (s.phase !== "idle" || s.breakComplete) {
        sendRemoteCommand(get, {
          command: "start_focus",
          presetId: presetId ?? null,
          taskId: taskId !== undefined ? taskId : null,
        });
        return;
      }
      clearMirrorToIdle(set, get);
    }
    if (s.companion.kind === "none" && s.companion.startingDesktopAtMs != null) return;
    // One session across both devices: it runs on the computer whenever that's reachable
    if (s.syncStatus.connected) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      startOnComputer(set, get, presetId, taskId);
      return;
    }
    startFocusHere(set, get, presetId, taskId);
  },

  pauseTimer: () => {
    const s = get();
    if (s.companion.kind === "mirroring") {
      if (s.companion.awaySinceMs != null) return;
      sendRemoteCommand(get, { command: "pause" });
      return;
    }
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
    if (s.companion.kind === "mirroring") {
      if (s.companion.awaySinceMs != null) return;
      sendRemoteCommand(get, { command: "resume" });
      return;
    }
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
    if (s.companion.kind === "mirroring") {
      if (s.companion.awaySinceMs != null) return;
      if (s.phase !== "idle") {
        sendRemoteCommand(get, { command: "toggle_pause" });
        return;
      }
    }
    if (s.phase === "idle") s.startFocus();
    else if (s.phase === "paused") s.resumeTimer();
    else s.pauseTimer();
  },

  stopTimer: () => {
    const s = get();
    if (s.companion.kind === "mirroring") {
      sendRemoteCommand(get, { command: "stop" });
      return;
    }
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
    lastDistractionAlertByPkg.clear();
    clearActiveDistractionAlert();
    const idlePlanned = preset && preset.mode === "pomodoro" ? preset.focusSec : null;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    const shouldPersist = snapKind === "focus" ? totalWork >= 15 : activeSec >= 5;
    const finishedId = snapKind === "focus" && totalWork >= FINISH_MIN_SEC ? snapSessionId : null;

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
      feelPromptUntilUtc: finishedId ? nowUtc + FEEL_PROMPT_IDLE_SEC : null,
      breakComplete: false,
    });
    pushTimerNotification(get(), nowMs);
    settleAfterLocalIdle(set, get);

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
      finishRoundsTotal: s.roundsBeforeLong,
      onDone: (finish) => {
        showFinish(set, get, finish);
        get().refreshData();
        triggerDeltaPush();
      },
    });
  },

  discardSession: () => {
    const s = get();
    if (s.companion.kind === "mirroring") {
      sendRemoteCommand(get, { command: "discard" });
      return;
    }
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
    lastDistractionAlertByPkg.clear();
    clearActiveDistractionAlert();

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
    settleAfterLocalIdle(set, get);

    useToastStore.getState().show(`Discarded ${label}`, {
      durationMs: 6000,
      actionLabel: "Undo",
      onAction: () => get().restoreDiscardedSession(),
    });
  },

  restoreDiscardedSession: () => {
    const b = discardedBackup;
    if (!b || get().phase !== "idle" || get().companion.kind === "mirroring") return;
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
    if (s.companion.kind === "mirroring") {
      sendRemoteCommand(get, { command: "start_break" });
      return;
    }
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
    lastDistractionAlertByPkg.clear();
    clearActiveDistractionAlert();

    const shouldPersist = totalWork >= 15;
    const finishedId = snapKind === "focus" && totalWork >= FINISH_MIN_SEC ? snapSessionId : null;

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
      feelPromptUntilUtc: finishedId ? nowUtc + FEEL_PROMPT_IDLE_SEC : null,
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
        finishRoundsTotal: s.roundsBeforeLong,
        onDone: (finish) => {
          showFinish(set, get, finish);
          if (get().phase !== "idle") {
            persistCheckpointFromState(get(), Date.now());
          }
          get().refreshData();
          triggerDeltaPush();
        },
      });
    } else {
      get().refreshData();
    }
  },

  skipBreak: () => {
    const s = get();
    if (s.companion.kind === "mirroring") {
      sendRemoteCommand(get, { command: "skip_break" });
      return;
    }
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
    lastDistractionAlertByPkg.clear();
    clearActiveDistractionAlert();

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
    if (s.kind !== "focus" && s.phase !== "idle" && s.sessionId) {
      triggerDeltaPush();
    }
  },

  clearFinish: () => {
    if (get().finish) set({ finish: null });
  },

  selectPreset: (presetId) => {
    const s = get();
    if (s.companion.kind === "mirroring") {
      sendRemoteCommand(get, { command: "select_preset", presetId });
      return;
    }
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

  setUsualPreset: (presetId) => {
    const p = get().presets.find((x) => x.id === presetId);
    if (!p || get().companion.kind === "mirroring") return;
    if (!p.isDefault) {
      setDefaultPreset(p.id);
      set({ presets: listPresets() });
    }
    get().selectPreset(p.id);
  },

  setRounds: (rounds) => {
    const clamped = Math.max(2, Math.min(12, Math.floor(rounds)));
    const s = get();
    if (s.companion.kind === "mirroring") {
      sendRemoteCommand(get, { command: "set_rounds", rounds: clamped });
      return;
    }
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
    if (s.companion.kind === "mirroring") {
      sendRemoteCommand(get, { command: "set_active_task", taskId });
      return;
    }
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
    triggerDeltaPush();
  },

  saveCustomPreset: (preset) => {
    const saved = dbSavePreset(preset);
    const presets = listPresets();
    set({ presets });
    if (get().phase === "idle" && get().companion.kind !== "mirroring") {
      get().selectPreset(saved.id);
    }
    triggerDeltaPush();
  },

  removeCustomPreset: (id) => {
    dbDeletePreset(id);
    const presets = listPresets();
    set({ presets });
    if (get().presetId === id && get().companion.kind !== "mirroring") {
      const def = presets.find((p) => p.isDefault) ?? presets[0];
      if (def) get().selectPreset(def.id);
    }
    triggerDeltaPush();
  },

  addTask: (title, status = "today", deadline = null) => {
    const clean = title.trim();
    if (!clean) return;
    dbCreateTask(clean, status, deadline);
    set({ tasks: listTasks() });
    syncAlarmsFromDb();
    triggerDeltaPush();
  },

  editTask: (id, patch) => {
    dbUpdateTask(id, patch);
    set({ tasks: listTasks() });
    syncAlarmsFromDb();
    pushTimerNotification(get(), Date.now());
    triggerDeltaPush();
    if (patch.status === "done") {
      void locusSyncClient.sendReminderAction(id, "dismiss");
    }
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
    triggerDeltaPush();
  },

  snoozeReminder: (taskId, sec) => {
    dbSnoozeTaskReminder(taskId, sec);
    syncAlarmsFromDb();
    void locusSyncClient.sendReminderAction(
      taskId,
      "snooze",
      Math.floor(Date.now() / 1000) + Math.max(60, sec),
    );
    useToastStore.getState().show("Snoozed 15m", { durationMs: 2000 });
  },

  setTaskStatuses: (ids, status) => {
    for (const id of ids) dbUpdateTask(id, { status });
    set({ tasks: listTasks() });
    syncAlarmsFromDb();
    pushTimerNotification(get(), Date.now());
    triggerDeltaPush();
    if (status === "done") {
      for (const id of ids) void locusSyncClient.sendReminderAction(id, "dismiss");
    }
  },

  removeTasks: (ids) => {
    for (const id of ids) dbDeleteTask(id);
    set((s) => ({
      tasks: listTasks(),
      activeTaskId: s.activeTaskId != null && ids.includes(s.activeTaskId) ? null : s.activeTaskId,
    }));
    syncAlarmsFromDb();
    triggerDeltaPush();
  },

  updateSettings: (patch) => {
    const next = saveSettings({ ...get().settings, ...patch });
    set({ settings: next });
    if (patch.appTrackingEnabled !== undefined) {
      pushTimerNotification(get(), Date.now());
      if (!patch.appTrackingEnabled) {
        clearActiveDistractionAlert();
      }
    }
    triggerDeltaPush();
  },

  reclassifyApp: (appExe, appName, classification, scope) => {
    const exe = appExe.toLowerCase();
    const ovKey = `${exe}::${appName}`;
    const patchList = (list: ActivityEventRecord[], cls: Classification) =>
      list.map((a) =>
        a.appExe.toLowerCase() === exe && a.appName === appName ? { ...a, classification: cls } : a,
      );
    if (scope === "always") {
      setDefaultAppClassification(exe, appName, classification);
      const rules = listAppRules();
      set((s) => {
        const nextOverrides = new Map(s.sessionOverrides);
        nextOverrides.delete(ovKey);
        const activities = patchList(s.activities, classification);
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
        const activities = patchList(s.activities, def);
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
        const activities = patchList(s.activities, classification);
        const currentActivity =
          s.currentActivity && s.currentActivity.appExe === exe && s.currentActivity.appName === appName
            ? { ...s.currentActivity, classification }
            : s.currentActivity;
        return { sessionOverrides: nextOverrides, activities, currentActivity };
      });
    }
    const after = get();
    if (after.phase !== "idle" && after.companion.kind !== "mirroring") {
      persistCheckpointFromState(after, Date.now());
    }
    reconcileActiveDistraction(after);
    after.refreshActivity();
  },

  saveRule: (rule) => {
    dbSaveAppRule(rule);
    set({ rules: listAppRules() });
    const cur = get();
    reconcileActiveDistraction(cur);
    cur.refreshActivity();
    if (cur.phase === "runningFocus" || cur.phase === "overtimeFocus") {
      void cur.syncUsageFromOs();
    }
  },

  removeRule: (id) => {
    dbDeleteAppRule(id);
    set({ rules: listAppRules() });
    const cur = get();
    reconcileActiveDistraction(cur);
    cur.refreshActivity();
    if (cur.phase === "runningFocus" || cur.phase === "overtimeFocus") {
      void cur.syncUsageFromOs();
    }
  },

  removeSession: (sessionId) => {
    dbDeleteSession(sessionId);
    get().refreshData();
    triggerDeltaPush();
  },
}));

// Sessions end and change in many places, so what no longer fits is dropped here
useLocusStore.subscribe((s) => {
  if (!s.phoneUse) return;
  const measured = s.companion.kind === "mirroring" ? s.phoneDistractionGuard : s.settings.appTrackingEnabled;
  if (s.phoneUse.sessionId !== s.sessionId || !measured) useLocusStore.setState({ phoneUse: null });
});
