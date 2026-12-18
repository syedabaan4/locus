/**
 * Shared critically-damped spring physics and easing curves for every pill morph.
 *
 * A critically-damped harmonic oscillator (zeta = 1, omega = 22 rad/s) gives:
 * - Zero overshoot: never crosses target by a fraction of a pixel only to snap
 *   back by 1px near the end of the morph.
 * - True velocity preservation on mid-flight interruption (hover-in -> hover-out,
 *   phase change mid-expand) via the closed-form analytical step.
 * - Exact refresh-rate independence at 60 / 120 / 144 / 240 Hz.
 */

export const SPRING_OMEGA = 22;
export const SPRING_OMEGA_REDUCED = 44;

/** Equivalent motion/react spring parameters for zeta = 1, omega = 22 (stiffness = w^2, damping = 2w). */
export const SHELL_SPRING = {
  type: "spring" as const,
  stiffness: SPRING_OMEGA * SPRING_OMEGA,
  damping: 2 * SPRING_OMEGA,
  mass: 1,
  restDelta: 0.04,
  restSpeed: 0.4,
};

export const SHELL_MS = 320;
export const REDUCED_MS = 140;

const T = SHELL_MS / 1000;
const raw = (t: number) => 1 - (1 + SPRING_OMEGA * t) * Math.exp(-SPRING_OMEGA * t);
const END = raw(T);

/** Progress 0..1 to eased value; monotonic, zero overshoot, exact 0 and 1 at ends. */
export const springEase = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : raw(p * T) / END);

const SPRING_LINEAR = `linear(${Array.from({ length: 65 }, (_, i) => +springEase(i / 64).toFixed(4)).join(", ")})`;

export const SHELL_EASE_CSS =
  typeof CSS !== "undefined" && CSS.supports("transition-timing-function", SPRING_LINEAR)
    ? SPRING_LINEAR
    : "cubic-bezier(0.22, 1, 0.36, 1)";

/** Short, non-spatial fades and reduced-motion transitions. */
export const FADE_EASE = [0.22, 1, 0.36, 1] as const;
export const FADE_EASE_CSS = "cubic-bezier(0.22, 1, 0.36, 1)";

export interface SpringChannel {
  value: number;
  velocity: number;
  target: number;
}

export function createSpring(initial: number): SpringChannel {
  return { value: initial, velocity: 0, target: initial };
}

export function snapSpring(s: SpringChannel, value: number) {
  s.value = value;
  s.target = value;
  s.velocity = 0;
}

/**
 * Exact closed-form step of a critically-damped spring (zeta = 1, angular frequency `omega`).
 * Returns true if the channel is still in motion.
 */
export function stepSpring(
  s: SpringChannel,
  dt: number,
  omega: number,
  posEps = 0.03,
  velEps = 0.4,
): boolean {
  const d = s.value - s.target;
  if (Math.abs(d) <= posEps && Math.abs(s.velocity) <= velEps) {
    s.value = s.target;
    s.velocity = 0;
    return false;
  }
  const e = Math.exp(-omega * dt);
  const c = s.velocity + omega * d;
  const nextD = e * (d + c * dt);
  const nextV = e * (s.velocity - c * omega * dt);
  if (Math.abs(nextD) <= posEps && Math.abs(nextV) <= velEps) {
    s.value = s.target;
    s.velocity = 0;
    return false;
  }
  s.value = s.target + nextD;
  s.velocity = nextV;
  return true;
}
