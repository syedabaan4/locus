import { useEffect, useMemo, useRef } from "react";
import { useWindowDimensions } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Where Loco can be: his middle and his radius, in points from the top left of the window. */
export interface Spot {
  x: number;
  y: number;
  r: number;
}

export type LocoMood = "open" | "happy" | "asleep";

/** Loco as the welcome screens move him. There is one, and he stays on screen from step to step. */
export interface LocoActor {
  /** His middle. Written on the UI thread, so a line or a knob can follow him exactly. */
  x: SharedValue<number>;
  y: SharedValue<number>;
  /** Puts him somewhere without moving there. */
  place(spot: Partial<Spot>): void;
  /** Crouches, jumps in an arc and lands with a small squash. Resolves once he has landed. */
  hop(to: Partial<Spot>, opts?: { height?: number; ms?: number; crouch?: boolean }): Promise<void>;
  /** Rolls along the ground like the ball he is, and ends upright. */
  roll(toX: number, opts?: { ms?: number; turns?: number }): Promise<void>;
  /** Follows a finger: moves there now, turning as he goes. */
  drag(toX: number): void;
  feel(mood: LocoMood): void;
  /** A point he looks at, or null to look around by himself. */
  look(at: { x: number; y: number } | null): void;
}

export interface Stage {
  width: number;
  height: number;
  /** Safe area. */
  top: number;
  bottom: number;
  /** Left and right margin. */
  margin: number;
  /** Size of the sentences. */
  type: number;
  /** A share of the height, in whole points. */
  y: (share: number) => number;
}

export interface StepProps {
  loco: LocoActor;
  stage: Stage;
  /** 1 while the welcome screen covers the app, 0 when the app shows through. Only `land` fades it. */
  backdrop: SharedValue<number>;
  next: () => void;
}

export function useStage(): Stage {
  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  return useMemo(
    () => ({
      width,
      height,
      top,
      bottom,
      margin: 28,
      type: Math.round(Math.min(48, Math.max(34, width * 0.113))),
      y: (share: number) => Math.round(height * share),
    }),
    [width, height, top, bottom],
  );
}

/** Thrown inside a script that something else has replaced. */
const CANCELLED = Symbol("cancelled");

export interface Script {
  wait: (ms: number) => Promise<void>;
  /** Waits for something, then stops the script if it was replaced meanwhile. */
  after: <T>(promise: Promise<T>) => Promise<T>;
}

/**
 * Runs one animation script at a time. Starting another, or leaving the step, ends the one before
 * at its next `wait` or `after`.
 */
export function useScript(): (run: (s: Script) => Promise<void>) => void {
  const current = useRef(0);
  useEffect(
    () => () => {
      current.current += 1;
    },
    [],
  );
  return useMemo(
    () => (run) => {
      const id = ++current.current;
      const check = () => {
        if (id !== current.current) throw CANCELLED;
      };
      const script: Script = {
        wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)).then(check),
        after: (promise) =>
          promise.then((value) => {
            check();
            return value;
          }),
      };
      run(script).catch((err: unknown) => {
        if (err !== CANCELLED) throw err;
      });
    },
    [],
  );
}
