import type { BotMood, LockState, TimerAction } from "@/native/locusNative";
import type { Preset, SessionKind, TimerPhase } from "@/types";

/** How long "Break over" waits for the next round before it goes away by itself. */
export const BREAK_OVER_MS = 30 * 60_000;

/** Said instead of everything else while the computer running the session can't be reached. */
export const COMPUTER_GONE = "Computer not connected";

/** How long a session on a computer that can't be reached stays, after contact was lost or its time was up. */
export const GONE_MS = 30 * 60_000;

export interface LockInput {
  nowMs: number;
  phase: TimerPhase;
  prePausePhase: TimerPhase | null;
  kind: SessionKind;
  plannedSec: number | null;
  /** Time before the current run, which began at `runStartMs`. */
  accumulatedActiveSec: number;
  accumulatedOvertimeSec: number;
  runStartMs: number;
  roundIndex: number;
  roundsBeforeLong: number;
  preset: Preset | null;
  taskTitle: string | null;
  gentleOvertime: boolean;
  /** When the break ended, while the next round is waiting to be started. */
  breakEndedAtMs: number | null;
  /** When the user left the computer, while it waits for an answer. */
  awaySinceMs: number | null;
  /** Since when the computer running the session can't be reached. Null while it can, or without one. */
  computerGoneSinceMs: number | null;
  mood: BotMood;
}

/** The break that follows a round. */
export function breakAfterRound(
  round: number,
  rounds: number,
  preset: Preset | null | undefined,
): { kind: "short_break" | "long_break"; sec: number } {
  const isLong = round >= rounds;
  const sec = isLong ? (preset?.longBreakSec ?? 900) : (preset?.shortBreakSec ?? 300);
  return { kind: isLong ? "long_break" : "short_break", sec: Math.max(60, sec) };
}

/** The round that follows a break. After the last one a new cycle begins. */
export function roundAfterBreak(round: number, rounds: number): number {
  return round >= rounds ? 1 : round + 1;
}

const button = (action: TimerAction, label: string) => ({ action, label });
const PAUSE = button("pause", "Pause");
const RESUME = button("resume", "Resume");
const STOP = button("stop", "Stop");
const START_BREAK = button("start_break", "Start break");
const SKIP_BREAK = button("skip_break", "Skip break");

/**
 * What the lock screen shows for the timer, and what follows it while JS is asleep. Null when there
 * is nothing to show. It has to foresee what `tick` in the store will do, so change them together.
 */
export function buildLockState(s: LockInput): LockState | null {
  const state = currentState(s);
  // The next round can start on this phone instead
  if (!state || s.computerGoneSinceMs == null || state.kind === "breakOver") return state;
  // Only the computer can act on it, and what it does next can't be known. It may never come back, so
  // it isn't left on the lock screen for good.
  const endsAtMs = state.clock.mode === "down" ? state.clock.atMs : 0;
  const expiresAtMs = Math.max(s.computerGoneSinceMs, endsAtMs) + GONE_MS;
  if (s.nowMs >= expiresAtMs) return null;
  return { ...state, meta: COMPUTER_GONE, primary: null, secondary: null, expiresAtMs, next: null };
}

function currentState(s: LockInput): LockState | null {
  if (s.phase === "idle") {
    if (s.breakEndedAtMs == null || s.nowMs >= s.breakEndedAtMs + BREAK_OVER_MS) return null;
    return breakOver(s, s.roundIndex, s.breakEndedAtMs);
  }

  const paused = s.phase === "paused";
  const running = paused ? (s.prePausePhase ?? "runningFocus") : s.phase;
  const inOvertime = running === "overtimeFocus";
  const runSec = paused ? 0 : Math.max(0, Math.floor((s.nowMs - s.runStartMs) / 1000));
  const doneSec = s.accumulatedActiveSec + (inOvertime ? 0 : runSec);

  const base = {
    label: s.kind === "focus" ? (s.taskTitle ?? "") : breakLabel(s.kind),
    bar: s.kind === "focus" ? roundBar(s, s.roundIndex, s.plannedSec, inOvertime ? Infinity : doneSec) : breakBar(s.plannedSec, doneSec),
    mood: s.mood,
    expiresAtMs: null,
    next: null,
  };

  if (s.awaySinceMs != null) {
    return {
      ...base,
      kind: "away",
      clock: { mode: "up", atMs: s.awaySinceMs },
      meta: "Away",
      primary: button("away_leave_out", "Leave it out"),
      secondary: button("away_count", "Count it"),
    };
  }
  if (paused) {
    const sec = inOvertime
      ? s.accumulatedOvertimeSec
      : s.plannedSec != null
        ? Math.max(0, s.plannedSec - doneSec)
        : doneSec;
    return {
      ...base,
      kind: s.kind === "focus" ? "paused" : "breakPaused",
      clock: { mode: "still", sec },
      meta: "Paused",
      primary: RESUME,
      secondary: STOP,
    };
  }
  if (inOvertime) return overtime(s, s.runStartMs - s.accumulatedOvertimeSec * 1000);

  const startedAtMs = s.runStartMs - s.accumulatedActiveSec * 1000;
  if (s.plannedSec == null) {
    return {
      ...base,
      kind: "flow",
      clock: { mode: "up", atMs: startedAtMs },
      meta: "Flow",
      primary: PAUSE,
      secondary: STOP,
    };
  }
  const endsAtMs = startedAtMs + s.plannedSec * 1000;
  if (s.kind !== "focus") return runningBreak(s, s.kind, s.plannedSec, endsAtMs, doneSec);
  return {
    ...base,
    kind: "focus",
    clock: { mode: "down", atMs: endsAtMs },
    meta: null,
    primary: PAUSE,
    secondary: STOP,
    next: afterFocus(s, endsAtMs),
  };
}

function afterFocus(s: LockInput, endsAtMs: number): LockState {
  if (s.gentleOvertime && (s.preset?.allowOvertime ?? true)) return overtime(s, endsAtMs);
  const { kind, sec } = breakAfterRound(s.roundIndex, s.roundsBeforeLong, s.preset);
  return runningBreak(s, kind, sec, endsAtMs + sec * 1000, 0);
}

function overtime(s: LockInput, sinceMs: number): LockState {
  return {
    kind: "overtime",
    clock: { mode: "up", atMs: sinceMs },
    label: s.taskTitle ?? "",
    meta: "Overtime",
    bar: roundBar(s, s.roundIndex, s.plannedSec, Infinity),
    primary: START_BREAK,
    secondary: STOP,
    mood: s.mood,
    expiresAtMs: null,
    next: null,
  };
}

function runningBreak(
  s: LockInput,
  kind: SessionKind,
  lengthSec: number,
  endsAtMs: number,
  doneSec: number,
): LockState {
  return {
    kind: "break",
    clock: { mode: "down", atMs: endsAtMs },
    label: breakLabel(kind),
    meta: null,
    bar: breakBar(lengthSec, doneSec),
    primary: SKIP_BREAK,
    secondary: STOP,
    mood: "resting",
    expiresAtMs: null,
    next: breakOver(s, roundAfterBreak(s.roundIndex, s.roundsBeforeLong), endsAtMs),
  };
}

/** `round` is the one that comes next. */
function breakOver(s: LockInput, round: number, sinceMs: number): LockState {
  const hasRounds = s.preset?.mode === "pomodoro";
  const focusSec = hasRounds ? (s.preset?.focusSec ?? 0) : null;
  return {
    kind: "breakOver",
    clock: { mode: "still", sec: focusSec ?? 0 },
    label: s.taskTitle ?? "",
    meta: "Break over",
    bar: roundBar(s, round, focusSec, 0),
    // The same words as on the Focus screen
    primary: button("start_round", hasRounds && round > 1 ? `Start round ${round}` : "Start focus"),
    secondary: null,
    mood: "awake",
    expiresAtMs: sinceMs + BREAK_OVER_MS,
    next: null,
  };
}

function breakLabel(kind: SessionKind): string {
  return kind === "long_break" ? "Long break" : "Short break";
}

function breakBar(lengthSec: number | null, doneSec: number): LockState["bar"] {
  if (!lengthSec) return null;
  return { total: 1, index: 0, lengthSec, doneSec: Math.min(doneSec, lengthSec) };
}

/** Null in Flow, which has no rounds and no end. */
function roundBar(s: LockInput, round: number, lengthSec: number | null, doneSec: number): LockState["bar"] {
  if (!lengthSec) return null;
  const index = Math.max(0, round - 1);
  return {
    total: Math.max(1, s.roundsBeforeLong, index + 1),
    index,
    lengthSec,
    doneSec: Math.min(doneSec, lengthSec),
  };
}
