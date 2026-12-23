import { formatDuration } from "@/format";
import type { SessionFinish } from "@/types";

/** Shorter sessions end without a summary. */
export const FINISH_MIN_SEC = 300;
/** "Longest today" has to beat the others by more than a rounding error. */
const LONGEST_MARGIN_SEC = 60;

/** What the summary says about a session, decided as in the desktop's `session_finish`. */
export function buildSessionFinish(s: {
  focusSec: number;
  deepSec: number;
  /** The longest other focus session of the same day, 0 if there is none. */
  longestOtherSec: number;
  roundsTotal: number;
  /** Focus across the cycle, if this session completed its last round. */
  cycleFocusSec: number | null;
}): SessionFinish {
  return {
    focusSec: s.focusSec,
    deepSec: Math.min(Math.max(0, s.deepSec), s.focusSec),
    longestToday: s.longestOtherSec > 0 && s.focusSec >= s.longestOtherSec + LONGEST_MARGIN_SEC,
    roundsTotal: s.roundsTotal,
    cycleFocusSec: s.cycleFocusSec,
  };
}

/** One line: how long, then the most notable thing about it, if there is one. Same wording as the desktop pill. */
export function finishSummary(f: SessionFinish): { main: string; detail: string | null } {
  const focus = `${formatDuration(f.focusSec)} focused`;
  if (f.cycleFocusSec !== null) {
    return { main: `${f.roundsTotal} rounds done`, detail: `${formatDuration(f.cycleFocusSec)} focused` };
  }
  if (f.longestToday) return { main: focus, detail: "longest today" };
  // A scattered session gets its time and nothing else.
  if (f.deepSec * 2 < f.focusSec) return { main: focus, detail: null };
  const deep = formatDuration(f.deepSec);
  return { main: focus, detail: deep === formatDuration(f.focusSec) ? "all deep" : `${deep} deep` };
}
