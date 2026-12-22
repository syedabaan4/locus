import { useEffect, useRef, useState } from "react";
import type { SessionFinish, TimerSnapshot } from "@/lib/types";
import type { ActiveBotMood, BotCue } from "./PillBot";

/** The nod when focus starts, before the bot gets going. */
const NOD_MS = 900;
/** How long it bobs before it settles, so a session starts lively and then stays out of the way. */
const BOB_MS = 6000;
const LAST_MINUTE_SEC = 60;

/**
 * What the active pill's bot is doing: its mood and one-off reactions. It lives outside the bot because the bot unmounts whenever the pill is a notch, and
 * these timings have to carry on.
 */
export function useBotMood(
  snapshot: TimerSnapshot | null,
  isDistracted: boolean,
  finish: SessionFinish | null,
  /** The pill is taking down a thought. */
  capturing: boolean,
  /** Changes each time one is saved; 0 before the first. */
  savedAt: number,
) {
  const phase = snapshot?.phase ?? null;
  const breakDone = phase === "idle" && (snapshot?.breakComplete ?? false);
  const [warmUp, setWarmUp] = useState<"nod" | "bob" | null>(null);
  const [cue, setCue] = useState<BotCue | null>(null);

  const prevPhase = useRef(phase);
  useEffect(() => {
    const prev = prevPhase.current;
    prevPhase.current = phase;
    // Nothing to react to when the app opens in the middle of a session.
    if (prev === null || prev === phase) return;

    if (breakDone && prev === "runningBreak") setCue({ kind: "wake", at: performance.now() });
    if (phase !== "runningFocus") return;

    const fresh = prev === "idle" || prev === "runningBreak";
    if (fresh) setCue({ kind: "nod", at: performance.now() });
    setWarmUp(fresh ? "nod" : "bob");
    const nodMs = fresh ? NOD_MS : 0;
    const bob = window.setTimeout(() => setWarmUp("bob"), nodMs);
    const settle = window.setTimeout(() => setWarmUp(null), nodMs + BOB_MS);
    return () => {
      window.clearTimeout(bob);
      window.clearTimeout(settle);
      setWarmUp(null);
    };
  }, [phase, breakDone]);

  const remaining =
    phase === "runningFocus" && snapshot?.mode !== "free" ? (snapshot?.remainingSec ?? null) : null;
  const prevRemaining = useRef(remaining);
  useEffect(() => {
    const prev = prevRemaining.current;
    prevRemaining.current = remaining;
    if (prev === null || remaining === null || isDistracted) return;
    if (prev > LAST_MINUTE_SEC && remaining <= LAST_MINUTE_SEC) {
      setCue({ kind: "perk", at: performance.now() });
    }
  }, [remaining, isDistracted]);

  useEffect(() => {
    if (finish) setCue({ kind: "cheer", at: performance.now() });
  }, [finish]);

  useEffect(() => {
    if (savedAt) setCue({ kind: "catch", at: performance.now() });
  }, [savedAt]);

  const mood: ActiveBotMood = finish || capturing
    ? "settled"
    : phase === "runningBreak"
      ? "resting"
      : phase === "overtimeFocus"
        ? "hurrying"
        : phase === "runningFocus"
          ? warmUp === "bob"
            ? "working"
            : "settled"
          : "waiting";

  return { mood, cue };
}
