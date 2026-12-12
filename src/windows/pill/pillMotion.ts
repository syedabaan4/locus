/**
 * One easing curve for every pill morph, shared by CSS transitions and motion/react.
 *
 * It is a near-critically damped spring (about 0.5% overshoot) sampled into CSS
 * `linear()`. Compared with a steep cubic ease-out, it starts gently (half the
 * distance in ~55 ms instead of ~30 ms), so the first frame of a morph no longer
 * jumps, and it settles softly instead of creeping.
 */
const ZETA = 0.86;
const OMEGA = 24;
const V0 = 6;

export const SHELL_MS = 340;

const T = SHELL_MS / 1000;
const WD = OMEGA * Math.sqrt(1 - ZETA * ZETA);
const raw = (t: number) =>
  1 - Math.exp(-ZETA * OMEGA * t) * (Math.cos(WD * t) + ((ZETA * OMEGA - V0) / WD) * Math.sin(WD * t));
const END = raw(T);

/** Progress 0..1 to eased value; exactly 0 and 1 at the ends. */
export const springEase = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : raw(p * T) + p * (1 - END));

const SPRING_LINEAR = `linear(${Array.from({ length: 49 }, (_, i) => +springEase(i / 48).toFixed(4)).join(", ")})`;

export const SHELL_EASE_CSS =
  typeof CSS !== "undefined" && CSS.supports("transition-timing-function", SPRING_LINEAR)
    ? SPRING_LINEAR
    : "cubic-bezier(0.32, 0.72, 0, 1)";

/** Short, non-spatial fades and the reduced-motion morph. */
export const FADE_EASE = [0.23, 1, 0.32, 1] as const;
export const FADE_EASE_CSS = "cubic-bezier(0.23, 1, 0.32, 1)";
export const REDUCED_MS = 140;
