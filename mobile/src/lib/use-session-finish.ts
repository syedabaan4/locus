import { useIsFocused } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { useLocusStore } from "@/store/useLocusStore";
import type { SessionFinish } from "@/types";

const FINISH_MS = 6000;

/**
 * The session that just ended, for the few seconds the Focus screen sums it up. The time only runs
 * while the screen is in view, because a round often ends with the phone locked.
 */
export function useSessionFinish(): SessionFinish | null {
  const finish = useLocusStore((s) => s.finish);
  const inView = useIsFocused();
  const clearFinish = useLocusStore((s) => s.clearFinish);
  // Anything after the break has started and ended, or a new session, makes it old news.
  const current = useLocusStore((s) => (s.phase === "idle" && !s.breakComplete) || s.phase === "runningBreak");

  useEffect(() => {
    if (!finish) return;
    if (!current) {
      clearFinish();
      return;
    }
    if (!inView) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = (state: typeof AppState.currentState) => {
      clearTimeout(timer);
      if (state === "active") timer = setTimeout(clearFinish, FINISH_MS);
    };
    run(AppState.currentState);
    const sub = AppState.addEventListener("change", run);
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [finish, current, inView, clearFinish]);

  return current ? finish : null;
}
