import type { LiveTimerSyncState, Preset, SyncStatus, SyncTimerPhase, SessionKind } from "@/types";
import { clock } from "./clock";
import { CLASSIC } from "./lock-cases";

interface Command {
  command: string;
  presetId?: string | null;
  taskId?: string | null;
  rounds?: number | null;
  awayAction?: string | null;
  cycleGroupId?: string | null;
  roundIndex?: number | null;
}

interface PhoneHandlers {
  onStatusChanged?: (status: SyncStatus) => void;
  onRemoteTimerState?: (state: LiveTimerSyncState) => void;
}

const FLOW: Preset = { ...CLASSIC, id: "preset_free", mode: "free", focusSec: 0, allowOvertime: false };

const fresh = () => ({
  phase: "idle" as SyncTimerPhase,
  prePausePhase: null as SyncTimerPhase | null,
  kind: "focus" as SessionKind,
  preset: { ...CLASSIC },
  sessionId: null as string | null,
  cycleGroupId: null as string | null,
  roundIndex: 1,
  taskId: null as string | null,
  plannedSec: null as number | null,
  activeSec: 0,
  overtimeSec: 0,
  pausedSec: 0,
  pauseCount: 0,
  runStartMs: 0,
  pauseStartMs: null as number | null,
  startedMs: 0,
  breakComplete: false,
});

let t = fresh();
let ids = 0;
let link = 0;
let lastArrivalMs = 0;

/** The paired computer: the parts of `engine/timer.rs` and `sync/server.rs` that the phone can see. */
export const computer = {
  phone: {} as PhoneHandlers,
  paired: false,
  connected: false,
  /** False: the connection looks fine, but nothing arrives any more in either direction. */
  answers: true,
  gentleOvertime: true,
  clockAheadMs: 0,
  latencyMs: 60,
  /** How many commands the phone has sent, and states it has been sent. */
  commands: 0,
  arrivals: 0,
  get phase() {
    return t.phase;
  },
  /** Something it did is still on its way to the phone. */
  get isSending() {
    return computer.connected && lastArrivalMs > clock.now();
  },

  reset() {
    t = fresh();
    computer.phone = {};
    computer.paired = false;
    computer.connected = false;
    computer.answers = true;
    computer.gentleOvertime = true;
    computer.clockAheadMs = 0;
    computer.latencyMs = 60;
    lastArrivalMs = 0;
    clock.every(1000, tick);
  },

  offsetMs: () => computer.clockAheadMs,

  status: (): SyncStatus => ({
    paired: computer.paired,
    pairedDevice: null,
    connected: computer.connected,
    syncing: false,
    lastSyncedAtUtc: null,
    lastError: null,
    onWifi: true,
    deviceId: "phone",
    deviceName: "Phone",
  }),

  connect() {
    if (computer.connected) return;
    link++;
    computer.paired = true;
    computer.connected = true;
    computer.answers = true;
    computer.phone.onStatusChanged?.(computer.status());
    send();
  },

  disconnect() {
    if (!computer.connected) return;
    link++;
    computer.connected = false;
    computer.phone.onStatusChanged?.(computer.status());
  },

  /** The phone asks whether the connection still works. */
  check(): Promise<void> {
    const on = link;
    return new Promise((resolve) => {
      clock.after(computer.answers ? 2 * computer.latencyMs : 4000, () => {
        if (on === link && !computer.answers) computer.disconnect();
        resolve();
      });
    });
  },

  /** A command from the phone. */
  receive(cmd: Command) {
    computer.commands++;
    const on = link;
    clock.after(computer.latencyMs, () => {
      if (on !== link || !computer.answers) return;
      computer.run(cmd);
    });
  },

  run(cmd: Command) {
    switch (cmd.command) {
      case "start_focus":
        if (cmd.cycleGroupId && t.phase === "idle") {
          t.cycleGroupId = cmd.cycleGroupId;
          t.roundIndex = cmd.roundIndex ?? 1;
        }
        if (cmd.presetId) t.preset = cmd.presetId === "preset_free" ? { ...FLOW } : { ...t.preset, ...CLASSIC };
        if (cmd.taskId) t.taskId = cmd.taskId;
        startFocus();
        if (cmd.rounds) t.preset.roundsBeforeLong = cmd.rounds;
        break;
      case "pause":
        pause();
        break;
      case "resume":
        if (t.phase === "paused") resume();
        break;
      case "stop":
        stop();
        t.roundIndex = 1;
        t.cycleGroupId = null;
        t.breakComplete = false;
        break;
      case "start_break":
        startBreak();
        break;
      case "skip_break":
        if (t.phase !== "idle" && t.kind !== "focus") stop();
        if (t.roundIndex >= t.preset.roundsBeforeLong) {
          t.roundIndex = 1;
          t.cycleGroupId = `cyc_pc${ids++}`;
        } else {
          t.roundIndex++;
        }
        startFocus();
        break;
      case "resolve_away":
        if (t.phase !== "awayPrompt") break;
        if (cmd.awayAction === "count_offline") {
          // What the round had no room for is overtime
          const total = t.activeSec + secSince(t.pauseStartMs ?? clock.now());
          t.activeSec = t.plannedSec == null ? total : Math.min(total, t.plannedSec);
          t.overtimeSec += total - t.activeSec;
        }
        resume();
        break;
      case "set_active_task":
        t.taskId = cmd.taskId ?? null;
        break;
    }
    send();
  },

  /** Nobody has touched the computer for a while. */
  goAway() {
    if (t.phase !== "runningFocus" && t.phase !== "overtimeFocus") return;
    pause();
    t.phase = "awayPrompt";
    send();
  },
};

function secSince(ms: number) {
  return Math.floor((clock.now() - ms) / 1000);
}

function flushRun() {
  if (t.phase === "runningFocus" || t.phase === "runningBreak") t.activeSec += secSince(t.runStartMs);
  if (t.phase === "overtimeFocus") t.overtimeSec += secSince(t.runStartMs);
}

function begin(kind: SessionKind, phase: SyncTimerPhase, plannedSec: number | null) {
  Object.assign(t, {
    phase,
    kind,
    plannedSec,
    sessionId: `ses_pc${ids++}`,
    prePausePhase: null,
    activeSec: 0,
    overtimeSec: 0,
    pausedSec: 0,
    pauseCount: 0,
    runStartMs: clock.now(),
    pauseStartMs: null,
    startedMs: clock.now(),
    breakComplete: false,
  });
}

function startFocus() {
  if (!t.cycleGroupId && t.preset.mode === "pomodoro") {
    t.cycleGroupId = `cyc_pc${ids++}`;
    t.roundIndex = 1;
  }
  begin("focus", "runningFocus", t.preset.mode === "pomodoro" ? t.preset.focusSec : null);
}

function startBreak() {
  const isLong = t.roundIndex >= t.preset.roundsBeforeLong;
  begin(
    isLong ? "long_break" : "short_break",
    "runningBreak",
    Math.max(60, isLong ? t.preset.longBreakSec : t.preset.shortBreakSec),
  );
}

function stop() {
  Object.assign(t, {
    phase: "idle",
    kind: "focus",
    sessionId: null,
    plannedSec: null,
    prePausePhase: null,
    pauseStartMs: null,
    activeSec: 0,
    overtimeSec: 0,
  });
}

function pause() {
  if (t.phase !== "runningFocus" && t.phase !== "overtimeFocus" && t.phase !== "runningBreak") return;
  flushRun();
  t.prePausePhase = t.phase;
  t.phase = "paused";
  t.pauseCount++;
  t.pauseStartMs = clock.now();
}

function resume() {
  t.phase = t.prePausePhase ?? "runningFocus";
  t.prePausePhase = null;
  t.pausedSec += secSince(t.pauseStartMs ?? clock.now());
  t.pauseStartMs = null;
  t.runStartMs = clock.now();
}

function tick() {
  if (t.plannedSec == null) return false;
  if (t.phase !== "runningFocus" && t.phase !== "runningBreak") return false;
  if (t.activeSec + secSince(t.runStartMs) < t.plannedSec) return false;
  if (t.phase === "runningBreak") {
    const wasLast = t.roundIndex >= t.preset.roundsBeforeLong;
    stop();
    t.roundIndex = wasLast ? 1 : t.roundIndex + 1;
    if (wasLast) t.cycleGroupId = null;
    t.breakComplete = true;
  } else if (computer.gentleOvertime && t.preset.allowOvertime) {
    t.activeSec = t.plannedSec;
    t.phase = "overtimeFocus";
    t.runStartMs = clock.now();
  } else {
    startBreak();
  }
  send();
  return true;
}

function send() {
  if (!computer.connected || !computer.answers) return;
  const nowMs = clock.now();
  const toPc = (ms: number) => ms + computer.clockAheadMs;
  const state: LiveTimerSyncState = {
    ownerDeviceId: "pc",
    ownerName: "Desk",
    ownerPlatform: "windows",
    revision: 1,
    actionAtMs: toPc(nowMs),
    sessionId: t.sessionId,
    phase: t.phase,
    prePausePhase: t.prePausePhase,
    kind: t.kind,
    mode: t.preset.mode,
    presetId: t.preset.id,
    presetName: t.preset.name,
    cycleGroupId: t.cycleGroupId,
    roundIndex: t.roundIndex,
    roundsBeforeLong: t.preset.roundsBeforeLong,
    activeTaskId: t.taskId,
    activeTaskTitle: null,
    plannedSec: t.plannedSec,
    accumulatedActiveSec: t.activeSec,
    accumulatedOvertimeSec: t.overtimeSec,
    accumulatedPausedSec: t.pausedSec,
    pauseCount: t.pauseCount,
    runStartUtcMs: toPc(t.phase === "idle" ? Math.floor(t.runStartMs / 1000) * 1000 : t.runStartMs),
    pauseStartUtcMs: t.pauseStartMs == null ? null : toPc(t.pauseStartMs),
    sessionStartedUtc: Math.floor(toPc(t.startedMs) / 1000),
    awaySec: t.phase === "awayPrompt" ? secSince(t.pauseStartMs ?? nowMs) : 0,
    breakComplete: t.phase === "idle" && t.breakComplete,
    hostIdleSec: 120,
    detached: false,
  };
  const on = link;
  lastArrivalMs = Math.max(lastArrivalMs, nowMs + computer.latencyMs);
  clock.after(lastArrivalMs - nowMs, () => {
    if (on !== link || !computer.answers) return;
    computer.arrivals++;
    computer.phone.onRemoteTimerState?.(state);
  });
}
