import { buildLockState, type LockInput } from "@/lib/lock-state";
import type { LockState } from "@/native/locusNative";
import type { Preset } from "@/types";

/** 30 December 2026, 16:16:18 UTC. */
export const NOW_MS = Date.UTC(2026, 11, 30, 16, 16, 18);

export const CLASSIC: Preset = {
  id: "preset_25_5",
  name: "Classic 25 / 5",
  mode: "pomodoro",
  focusSec: 1500,
  shortBreakSec: 300,
  longBreakSec: 900,
  roundsBeforeLong: 4,
  allowOvertime: true,
  isDefault: true,
  sortOrder: 1,
};
const FLOW: Preset = { ...CLASSIC, id: "preset_free", name: "Flow", mode: "free", focusSec: 0, allowOvertime: false };

/** 16:42 into round 2 of 4, with 8:18 left. */
export const FOCUS: LockInput = {
  nowMs: NOW_MS,
  phase: "runningFocus",
  prePausePhase: null,
  kind: "focus",
  plannedSec: 1500,
  accumulatedActiveSec: 0,
  accumulatedOvertimeSec: 0,
  runStartMs: NOW_MS - 1002_000,
  roundIndex: 2,
  roundsBeforeLong: 4,
  preset: CLASSIC,
  taskTitle: "Draft the pairing guide",
  gentleOvertime: true,
  breakEndedAtMs: null,
  awaySinceMs: null,
  computerGoneSinceMs: null,
  mood: "awake",
};
const PAUSED: LockInput = { ...FOCUS, phase: "paused", prePausePhase: "runningFocus", accumulatedActiveSec: 1002 };
const BREAK: LockInput = {
  ...FOCUS,
  phase: "runningBreak",
  kind: "short_break",
  plannedSec: 300,
  runStartMs: NOW_MS - 94_000,
  mood: "resting",
};
const BREAK_OVER: LockInput = { ...FOCUS, phase: "idle", roundIndex: 3, breakEndedAtMs: NOW_MS - 60_000 };
const FLOWING: LockInput = {
  ...FOCUS,
  plannedSec: null,
  preset: FLOW,
  roundIndex: 1,
  runStartMs: NOW_MS - 4328_000,
};

export const CASES: Record<string, LockInput> = {
  focus: FOCUS,
  focusNoTask: { ...FOCUS, taskTitle: null },
  focusAngry: { ...FOCUS, mood: "angry" },
  focusThenBreak: { ...FOCUS, gentleOvertime: false },
  focusThenLongBreak: { ...FOCUS, gentleOvertime: false, roundIndex: 4 },
  focusTwelveRounds: { ...FOCUS, roundIndex: 11, roundsBeforeLong: 12 },
  flow: FLOWING,
  overtime: { ...FOCUS, phase: "overtimeFocus", accumulatedActiveSec: 1500, runStartMs: NOW_MS - 197_000 },
  paused: PAUSED,
  pausedFlow: { ...FLOWING, phase: "paused", prePausePhase: "runningFocus", accumulatedActiveSec: 4328 },
  pausedOvertime: {
    ...PAUSED,
    prePausePhase: "overtimeFocus",
    accumulatedActiveSec: 1500,
    accumulatedOvertimeSec: 197,
  },
  break: BREAK,
  longBreak: { ...BREAK, kind: "long_break", plannedSec: 900, roundIndex: 4 },
  breakPaused: { ...BREAK, phase: "paused", prePausePhase: "runningBreak", accumulatedActiveSec: 94 },
  breakOver: BREAK_OVER,
  breakOverNewCycle: { ...BREAK_OVER, roundIndex: 1 },
  away: { ...PAUSED, awaySinceMs: NOW_MS - 312_000 },
  focusComputerGone: { ...FOCUS, computerGoneSinceMs: NOW_MS - 60_000 },
  overtimeComputerGone: {
    ...FOCUS,
    phase: "overtimeFocus",
    accumulatedActiveSec: 1500,
    runStartMs: NOW_MS - 197_000,
    computerGoneSinceMs: NOW_MS - 60_000,
  },
  pausedComputerGone: { ...PAUSED, computerGoneSinceMs: NOW_MS - 60_000 },
  breakComputerGone: { ...BREAK, computerGoneSinceMs: NOW_MS - 60_000 },
  breakOverComputerGone: { ...BREAK_OVER, computerGoneSinceMs: NOW_MS - 60_000 },
  awayComputerGone: { ...PAUSED, awaySinceMs: NOW_MS - 312_000, computerGoneSinceMs: NOW_MS - 60_000 },
};

/** Read by the Kotlin tests, so both sides agree on the same examples. */
export const FIXTURE_FILE = new URL(
  "../../modules/locus-native/android/src/test/resources/lock-states.json",
  import.meta.url,
);

export function fixtureText(): string {
  const states: Record<string, LockState> = {};
  for (const [name, input] of Object.entries(CASES)) {
    const state = buildLockState(input);
    if (!state) throw new Error(`${name} shows nothing`);
    states[name] = state;
  }
  return JSON.stringify({ nowMs: NOW_MS, states }, null, 2) + "\n";
}
