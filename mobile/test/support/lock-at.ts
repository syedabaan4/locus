import type { LockState } from "@/native/locusNative";

/** The same as `LockState.at` in LockState.kt. */
export function lockAt(lock: LockState | null, nowMs: number): LockState | null {
  let state = lock;
  while (state) {
    if (state.expiresAtMs != null && nowMs >= state.expiresAtMs) return null;
    if (state.clock.mode !== "down" || nowMs < state.clock.atMs) return state;
    if (!state.next) {
      return {
        ...state,
        kind: "ended",
        clock: { mode: "still", sec: 0 },
        meta: "Time is up",
        bar: state.bar && { ...state.bar, doneSec: state.bar.lengthSec },
        primary: null,
        secondary: null,
      };
    }
    state = state.next;
  }
  return null;
}

/** The same as `LockState.changesAtMs`. */
export function lockChangesAtMs(lock: LockState | null, nowMs: number): number | null {
  const state = lockAt(lock, nowMs);
  if (!state) return null;
  const times = [state.clock.mode === "down" ? state.clock.atMs : null, state.expiresAtMs].filter((t) => t != null);
  return times.length ? Math.min(...times) : null;
}

/** The same as `LockState.seconds`. */
export function lockSeconds(state: LockState, nowMs: number): number {
  const { clock } = state;
  if (clock.mode === "still") return clock.sec;
  return Math.max(0, clock.mode === "down" ? Math.ceil((clock.atMs - nowMs) / 1000) : Math.floor((nowMs - clock.atMs) / 1000));
}
