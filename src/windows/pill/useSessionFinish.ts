import { useEffect, useState } from "react";
import { onSessionFinished } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import type { SessionFinish, TimerPhase } from "@/lib/types";

const FINISH_MS = 4200;

/** The session that just ended, for the few seconds the pill sums it up. */
export function useSessionFinish(phase: TimerPhase): SessionFinish | null {
  const [finish, setFinish] = useState<SessionFinish | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void onSessionFinished(setFinish).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!finish) return;
    const id = window.setTimeout(() => setFinish(null), FINISH_MS);
    return () => window.clearTimeout(id);
  }, [finish]);

  // The event arrives just before the phase changes to a break or idle. Starting, pausing or
  // discarding anything after that takes the pill back at once.
  useEffect(() => {
    if (phase !== "idle" && phase !== "runningBreak") setFinish(null);
  }, [phase]);

  return finish;
}

/** One line: how long, then the most notable thing about it, if there is one. */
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
