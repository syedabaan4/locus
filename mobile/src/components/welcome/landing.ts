import { useFocusEffect } from "expo-router";
import { useCallback, type RefObject } from "react";
import type { ViewInstance } from "react-native";
import { Easing, ReduceMotion, withDelay, withTiming, type SharedValue } from "react-native-reanimated";
import { create } from "zustand";
import type { LocoActor, Spot, Stage } from "@/components/welcome/stage";
import { useLocusStore } from "@/store/useLocusStore";

/**
 * The end of the welcome screens: Loco jumps onto his real place on Focus, which is already there
 * under them, and the bot there takes over. Focus says where that is when asked.
 */

/** The top left corner of the clock's minutes, and the size they are given to `RollingDigits`. */
export interface ClockPlace {
  x: number;
  y: number;
  size: number;
}

interface Places {
  bot: Spot;
  clock: ClockPlace;
}

type Measure<T> = () => Promise<T | null>;

const measures: { [K in keyof Places]: Measure<Places[K]> | null } = { bot: null, clock: null };

/** How long the jump takes. The backdrop goes near the end of it, when the number has all but arrived. */
export const FLIGHT_MS = 620;
const FADE_AFTER_MS = 470;
const FADE_MS = 300;
const MEASURE_MS = 500;
/** Between two measurements. A place counts once two in a row agree, because a new cadence moves things. */
const SETTLE_MS = 32;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const inTime = <T>(promise: Promise<T | null>, ms: number) =>
  Promise.race([promise.catch(() => null), pause(ms).then(() => null)]);

/** Where a view is in the window. Null if it isn't laid out. */
export function boxOf(ref: RefObject<ViewInstance | null>): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return new Promise((resolve) => {
    if (!ref.current) return resolve(null);
    // Not `measureInWindow`, which can be off by the status bar. The welcome screens start at the same corner
    ref.current.measure((_x, _y, width, height, x, y) => resolve(width > 0 && height > 0 ? { x, y, width, height } : null));
  });
}

/** Answers for one part of Focus while its tab is in front. `measure` has to be memoised. */
export function useLandingPlace<K extends keyof Places>(part: K, measure: Measure<Places[K]>) {
  useFocusEffect(
    useCallback(() => {
      const all: { [P in K]: Measure<Places[P]> | null } = measures;
      all[part] = measure;
      return () => {
        if (all[part] === measure) all[part] = null;
      };
    }, [part, measure]),
  );
}

/** Where a part of Focus is once it has stopped moving, or null if it isn't there. */
export async function whereIs<K extends keyof Places>(part: K): Promise<Places[K] | null> {
  const end = performance.now() + MEASURE_MS;
  let last: Places[K] | null = null;
  for (let left = MEASURE_MS; left > 0; left = end - performance.now()) {
    const measure: Measure<Places[K]> | null = measures[part];
    const place: Places[K] | null = measure ? await inTime(measure(), left) : null;
    if (place && last && JSON.stringify(place) === JSON.stringify(last)) return place;
    last = place;
    await pause(SETTLE_MS);
  }
  return last;
}

const useLanded = create<{ landed: boolean }>(() => ({ landed: false }));

/** The bot on Focus stays away while Loco is on the welcome screens, so there are never two of him. */
export function useBotAway(): boolean {
  const landed = useLanded((s) => s.landed);
  const welcoming = useLocusStore((s) => !s.ready || s.welcomeStep !== null);
  return welcoming && !landed;
}

/**
 * Jumps Loco onto the bot's place, uncovers the app and ends the welcome screens. If Focus can't say
 * where that is, he leaves by the bottom edge instead. `before` starts as he jumps, and is told
 * where the clock is.
 */
export async function land({
  loco,
  backdrop,
  stage,
  before,
}: {
  loco: LocoActor;
  backdrop: SharedValue<number>;
  stage: Stage;
  before?: (clock: ClockPlace | null) => void;
}): Promise<void> {
  // A cadence chosen a moment ago has to be on Focus first
  await pause(48);
  const [bot, clock] = await Promise.all([whereIs("bot"), whereIs("clock")]);

  loco.look(null);
  loco.feel("open");
  before?.(bot ? clock : null);
  const uncover = { duration: FADE_MS, easing: Easing.inOut(Easing.quad), reduceMotion: ReduceMotion.Never };
  backdrop.set(withDelay(bot ? FADE_AFTER_MS : 120, withTiming(0, uncover), ReduceMotion.Never));

  if (!bot) {
    const jump = loco.hop({ y: stage.height + 80 }, { height: 70, ms: 460 });
    await Promise.all([Promise.race([jump, pause(1000)]), pause(120 + FADE_MS)]);
    useLocusStore.getState().finishWelcome();
    return;
  }

  const jump = loco.hop(bot, { height: 60, ms: FLIGHT_MS - 20 });
  await Promise.all([Promise.race([jump, pause(FLIGHT_MS + 600)]), pause(FADE_AFTER_MS + FADE_MS)]);
  loco.feel("happy");
  await Promise.race([loco.hop({}, { height: 10, ms: 230 }), pause(800)]);
  await pause(320);
  loco.feel("open");
  await pause(260);

  // The real one is drawn under him first, so there is no moment without either
  useLanded.setState({ landed: true });
  await pause(120);
  useLocusStore.getState().finishWelcome();
  useLanded.setState({ landed: false });
}
