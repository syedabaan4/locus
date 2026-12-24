import { autoInk, BotAvatarSim } from "bot-avatars";
import { useEffect, useMemo, useState } from "react";
import { AppState, PixelRatio, StyleSheet, View } from "react-native";
import Animated, { makeMutable, useAnimatedStyle, useReducedMotion, type SharedValue } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { COLORS } from "@/components/locus/phone-bot";
import { feelTick } from "@/components/welcome/haptics";
import type { LocoActor, LocoMood, Spot } from "@/components/welcome/stage";
import { botColors, drawBot, movement, type BotPose } from "@/lib/bot";
import { useResolvedTheme } from "@/theme";

const TAU = Math.PI * 2;

/** His canvas never changes size, so growing redraws him instead of stretching a picture. Room for a radius of 45. */
const CANVAS = 112;
/** His radius in the units `drawBot` works in, as at 32 points on the Focus screen. */
const UNITS = 42.4;
/** His middle in those units. Slightly high, so his feet end exactly on the ground. */
const MIDDLE_X = 75;
const MIDDLE_Y = 85 - 0.4;

const CROUCH_MS = 110;
const CROUCH = 0.2;
const STRETCH = 0.12;
/** He reaches his new size this far into a jump, so he lands at it. */
const GROWN = 0.8;
const SETTLE_SEC = 0.7;
const FADE_SEC = 0.16;

const FRAME_MS = 15;
/** A calm Loco is only looked at this often. */
const CALM_MS = 66;
/** Smaller moves than this, in points, aren't drawn. About half a pixel. */
const VISIBLE = 0.19;
/** Faster than this, in points a second, needs every frame. */
const QUICK = 2.5;
const SPEED = 0.7;

const MOOD_SEC = 0.16;
/** How quickly his eyes find something to look at, a second. */
const GAZE_RATE = 12;
/** How far he turns towards it: the head in radians, the eyes in `drawBot`'s units. */
const GAZE = { yaw: 0.3, pitch: 0.28, eyesX: 2, eyesY: 2 };
/** How much of the library's own looking around is left. */
const IDLE_LOOK = 0.5;

interface Values {
  x: SharedValue<number>;
  y: SharedValue<number>;
  r: SharedValue<number>;
  /** Radians. */
  spin: SharedValue<number>;
  /** Above 0 he is squashed, below 0 stretched. */
  squash: SharedValue<number>;
  opacity: SharedValue<number>;
  /** The move being played. A move stops as soon as this isn't its own number. */
  move: SharedValue<number>;
}

// --- On the UI thread ---

const smooth = (t: number) => {
  "worklet";
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

const arcY = (from: number, to: number, height: number, p: number) => {
  "worklet";
  return from + (to - from) * p - 4 * height * p * (1 - p);
};

const rollEase = (p: number) => {
  "worklet";
  return p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p);
};

/** The nearest way back to upright. */
const unwind = (spin: number) => {
  "worklet";
  return spin - Math.round(spin / (Math.PI * 2)) * Math.PI * 2;
};

function playPlace(v: Values, id: number, to: Spot, spin: number) {
  "worklet";
  v.move.set(id);
  v.x.set(to.x);
  v.y.set(to.y);
  v.r.set(to.r);
  v.spin.set(spin);
  v.squash.set(0);
  v.opacity.set(1);
}

function playHop(
  v: Values,
  id: number,
  to: Spot,
  height: number,
  crouchSec: number,
  sec: number,
  landed: (id: number) => void,
) {
  "worklet";
  v.move.set(id);
  v.opacity.set(1);
  const x0 = v.x.get();
  const y0 = v.y.get();
  const r0 = v.r.get();
  const spin0 = unwind(v.spin.get());
  const squash0 = v.squash.get();
  const push = crouchSec > 0 ? CROUCH * Math.min(1, 0.4 + height / 80) : squash0;
  const stretch = STRETCH * Math.min(1, height / 40);
  // The knock of landing, and the spring that takes it up
  const knock = (2.2 + Math.min(3, height / 40)) / 14.3;
  let start = -1;
  let down = false;

  const step = (now: number) => {
    if (v.move.get() !== id) return;
    if (start < 0) start = now;
    const t = (now - start) / 1000 - crouchSec;
    if (t < 0) {
      v.squash.set(squash0 + (push - squash0) * smooth(1 + t / crouchSec));
    } else {
      const p = Math.min(1, t / sec);
      if (!down) {
        v.x.set(x0 + (to.x - x0) * p);
        v.y.set(arcY(y0, to.y, height, p));
        v.spin.set(spin0 * (1 - smooth(p / 0.7)));
        const taken = smooth(p / 0.2);
        v.squash.set(push * (1 - taken) - stretch * taken * (1 - smooth((p - 0.7) / 0.3)));
      }
      if (p >= 1 && !down) {
        down = true;
        scheduleOnRN(landed, id);
      }
      if (down) {
        const s = t - sec;
        if (s >= SETTLE_SEC) {
          v.squash.set(0);
          return;
        }
        v.squash.set(knock * Math.exp(-7.5 * s) * Math.sin(14.3 * s));
      }
    }
    v.r.set(r0 + (to.r - r0) * smooth((t + crouchSec) / (crouchSec + sec * GROWN)));
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function playRoll(v: Values, id: number, to: Spot, turn: number, sec: number, landed: (id: number) => void) {
  "worklet";
  v.move.set(id);
  v.opacity.set(1);
  const x0 = v.x.get();
  const y0 = v.y.get();
  const r0 = v.r.get();
  const spin0 = unwind(v.spin.get());
  const squash0 = v.squash.get();
  let start = -1;

  const step = (now: number) => {
    if (v.move.get() !== id) return;
    if (start < 0) start = now;
    const p = Math.min(1, (now - start) / 1000 / sec);
    const e = rollEase(p);
    const settled = smooth(p * 4);
    v.x.set(x0 + (to.x - x0) * e);
    v.y.set(y0 + (to.y - y0) * settled);
    v.r.set(r0 + (to.r - r0) * settled);
    v.squash.set(squash0 * (1 - settled));
    v.spin.set(p < 1 ? spin0 + turn * e : 0);
    if (p < 1) requestAnimationFrame(step);
    else scheduleOnRN(landed, id);
  };
  requestAnimationFrame(step);
}

/** For reduced motion: gone here, back there. */
function playFade(v: Values, id: number, to: Spot, landed: (id: number) => void) {
  "worklet";
  v.move.set(id);
  const from = v.opacity.get();
  let start = -1;
  let moved = false;

  const step = (now: number) => {
    if (v.move.get() !== id) return;
    if (start < 0) start = now;
    const t = (now - start) / 1000 / FADE_SEC;
    if (t >= 1 && !moved) {
      moved = true;
      v.x.set(to.x);
      v.y.set(to.y);
      v.r.set(to.r);
      v.spin.set(0);
      v.squash.set(0);
    }
    v.opacity.set(t < 1 ? from * (1 - t) : Math.min(1, t - 1));
    if (t < 2) requestAnimationFrame(step);
    else scheduleOnRN(landed, id);
  };
  requestAnimationFrame(step);
}

// --- On the JS thread ---

interface Move {
  kind: "still" | "hop" | "roll";
  from: Spot;
  to: Spot;
  height: number;
  startMs: number;
  crouchSec: number;
  sec: number;
}

export interface LocoFrame {
  pose: BotPose;
  r: number;
}

/**
 * Loco on the welcome screens. The UI thread moves him about, so he never stutters while a step does
 * its work. This side draws his face and size, and keeps its own copy of where he is, because asking
 * the UI thread would hold both up.
 */
export class LocoBody implements LocoActor {
  readonly values: Values;
  readonly x: SharedValue<number>;
  readonly y: SharedValue<number>;

  private readonly sim = new BotAvatarSim(0.37, "default");
  private readonly reduced: boolean;
  private id = 0;
  private move: Move;
  /** How far a drag has left him turned. */
  private spin = 0;
  private pending: (() => void) | null = null;
  private fading: ReturnType<typeof setTimeout> | undefined;

  private mood: LocoMood = "open";
  private happy = 0;
  private asleep = 0;
  private lookAt: { x: number; y: number } | null = null;
  private follow = 0;
  private gazeX = 0;
  private gazeY = 0;

  private wake: () => void = () => undefined;

  constructor(start: Spot, reduced: boolean) {
    this.reduced = reduced;
    this.sim.setJump({ every: 0 });
    this.values = {
      x: makeMutable(start.x),
      y: makeMutable(start.y),
      r: makeMutable(start.r),
      spin: makeMutable(0),
      squash: makeMutable(0),
      opacity: makeMutable(1),
      move: makeMutable(0),
    };
    this.x = this.values.x;
    this.y = this.values.y;
    this.move = still(start);
  }

  place(spot: Partial<Spot>) {
    const to = { ...this.move.to, ...spot };
    this.interrupt();
    this.spin = 0;
    this.move = still(to);
    scheduleOnUI(playPlace, this.values, this.id, to, 0);
    this.wake();
  }

  hop(to: Partial<Spot>, { height = 70, ms = 480, crouch = true }: { height?: number; ms?: number; crouch?: boolean } = {}) {
    const now = performance.now();
    const target = { ...this.move.to, ...to };
    const airborne = this.move.kind === "hop" && this.elapsed(now) > 0 && this.elapsed(now) < this.move.sec;
    const from = this.at(now);
    this.interrupt();
    this.spin = 0;
    if (this.reduced) return this.fade(target);

    const crouchSec = crouch && !airborne ? CROUCH_MS / 1000 : 0;
    this.move = { kind: "hop", from, to: target, height, startMs: now, crouchSec, sec: ms / 1000 };
    scheduleOnUI(playHop, this.values, this.id, target, height, crouchSec, ms / 1000, this.landed);
    this.wake();
    return this.finished();
  }

  roll(toX: number, { ms = 700, turns }: { ms?: number; turns?: number } = {}) {
    const now = performance.now();
    const from = this.at(now);
    const target = { ...this.move.to, x: toX };
    const spin = unwind(this.spin);
    this.interrupt();
    this.spin = 0;
    if (this.reduced) return this.fade(target);

    const distance = toX - from.x;
    let end: number;
    if (turns === undefined && Math.abs(spin) > 0.01) {
      // After a drag, whichever way up is nearest once he has rolled the distance
      end = Math.round((spin + distance / from.r) / TAU) * TAU;
    } else {
      const whole = Math.abs(distance) < 1 ? 0 : Math.max(1, Math.round(Math.abs(distance) / (TAU * from.r)));
      end = Math.sign(distance || 1) * (turns ?? whole) * TAU;
    }
    this.move = { kind: "roll", from, to: target, height: 0, startMs: now, crouchSec: 0, sec: ms / 1000 };
    scheduleOnUI(playRoll, this.values, this.id, target, end - spin, ms / 1000, this.landed);
    this.wake();
    return this.finished();
  }

  drag(toX: number) {
    const from = this.at(performance.now());
    const to = { ...this.move.to, x: toX };
    this.interrupt();
    if (!this.reduced) this.spin += (toX - from.x) / to.r;
    this.move = still(to);
    scheduleOnUI(playPlace, this.values, this.id, to, this.spin);
    this.wake();
  }

  feel(mood: LocoMood) {
    if (mood === this.mood) return;
    this.mood = mood;
    this.wake();
  }

  look(at: { x: number; y: number } | null) {
    this.lookAt = at;
    this.wake();
  }

  /** Draws him until the returned function is called. */
  run(draw: (frame: LocoFrame) => void): () => void {
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    let drawn: LocoFrame | null = null;
    let before: BotPose | null = null;

    const step = () => {
      raf = 0;
      timer = undefined;
      const now = performance.now();
      const ms = last ? now - last : FRAME_MS;
      if (ms < FRAME_MS && !this.reduced) {
        raf = requestAnimationFrame(step);
        return;
      }
      last = now;
      const sec = Math.min(0.1, ms / 1000);
      const { r } = this.at(now);
      const pose = this.advance(sec, now);

      // A small Loco shows less of the same move
      const size = r / UNITS;
      const grown = drawn ? Math.abs(drawn.r - r) : 0;
      const growing = r !== this.move.to.r;
      if (!drawn || movement(drawn.pose, pose) * size > VISIBLE || grown > 0.1 || (grown > 0 && !growing)) {
        drawn = { pose, r };
        draw(drawn);
      }
      const quick = growing || !this.settled() || (before !== null && (movement(before, pose) * size) / sec > QUICK);
      before = pose;
      if (this.reduced) return;
      if (quick) raf = requestAnimationFrame(step);
      else timer = setTimeout(step, CALM_MS);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      raf = 0;
      timer = undefined;
    };
    const start = () => {
      stop();
      last = 0;
      step();
    };

    this.wake = () => {
      if (this.reduced) step();
      else if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        raf = requestAnimationFrame(step);
      }
    };
    if (AppState.currentState === "active") start();
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") start();
      else stop();
    });
    return () => {
      stop();
      sub.remove();
      this.wake = () => undefined;
    };
  }

  /** Stops whatever he is doing, and lets go of anyone waiting for it. */
  interrupt() {
    this.id += 1;
    clearTimeout(this.fading);
    this.pending?.();
    this.pending = null;
  }

  private finished() {
    return new Promise<void>((resolve) => {
      this.pending = resolve;
    });
  }

  private landed = (id: number) => {
    if (id !== this.id) return;
    if (this.move.kind === "hop" && this.move.height >= 12) feelTick();
    this.pending?.();
    this.pending = null;
  };

  private fade(to: Spot) {
    const from = this.at(performance.now());
    this.move = still(from);
    this.fading = setTimeout(() => {
      this.move = still(to);
      this.wake();
    }, FADE_SEC * 1000);
    scheduleOnUI(playFade, this.values, this.id, to, this.landed);
    return this.finished();
  }

  /** Seconds since he left the ground. */
  private elapsed(now: number) {
    return (now - this.move.startMs) / 1000 - this.move.crouchSec;
  }

  private at(now: number): Spot {
    const { kind, from, to, height, crouchSec, sec } = this.move;
    if (kind === "still") return to;
    const t = this.elapsed(now);
    const p = Math.min(1, Math.max(0, t / sec));
    const grown = kind === "hop" ? smooth((t + crouchSec) / (crouchSec + sec * GROWN)) : smooth(p * 4);
    const e = kind === "roll" ? rollEase(p) : p;
    return {
      x: from.x + (to.x - from.x) * e,
      y: kind === "hop" ? arcY(from.y, to.y, height, p) : from.y + (to.y - from.y) * smooth(p * 4),
      r: grown === 1 ? to.r : from.r + (to.r - from.r) * grown,
    };
  }

  private settled() {
    const { happy, asleep } = this;
    return happy === (this.mood === "happy" ? 1 : 0) && asleep === (this.mood === "asleep" ? 1 : 0);
  }

  /** Moves his face on by `sec` seconds. */
  private advance(sec: number, now: number): BotPose {
    const step = this.reduced ? 1 : sec / MOOD_SEC;
    const towards = (v: number, goal: number) => (v < goal ? Math.min(goal, v + step) : Math.max(goal, v - step));
    this.happy = towards(this.happy, this.mood === "happy" ? 1 : 0);
    this.asleep = towards(this.asleep, this.mood === "asleep" ? 1 : 0);
    const smile = smooth(this.happy);
    const sleep = smooth(this.asleep);

    if (!this.reduced) this.sim.update(sec * SPEED);
    this.watch(sec, now);

    const from = this.sim.pose;
    const f = this.follow;
    const idle = IDLE_LOOK * (1 - f) * (1 - 0.85 * smile) * (1 - sleep);
    return {
      ...from,
      yaw: from.yaw * idle + this.gazeX * GAZE.yaw * f,
      pitch: from.pitch * idle - this.gazeY * GAZE.pitch * f - 0.28 * sleep,
      roll: from.roll * idle + 0.1 * sleep,
      lookX: from.lookX * idle + this.gazeX * GAZE.eyesX * f,
      lookY: from.lookY * idle + this.gazeY * GAZE.eyesY * f + sleep,
      // He stands on things, so only his breath moves him
      x: 0,
      y: 0,
      sx: 1 + (from.sx - 1) * 0.5,
      sy: 1 + (from.sy - 1) * 0.5,
      blinkL: from.blinkL * (1 - smile),
      blinkR: from.blinkR * (1 - smile),
      laugh: smile,
      w: [(1 - smile) * (1 - sleep), smile * (1 - sleep), sleep],
      glare: 0,
    };
  }

  /** Turns his gaze to what he was told to look at, or to where he is jumping. */
  private watch(sec: number, now: number) {
    const here = this.at(now);
    const { kind, to } = this.move;
    const jumping = kind === "hop" && this.elapsed(now) < this.move.sec && Math.hypot(to.x - here.x, to.y - here.y) > here.r;
    // A turning ball can't hold a gaze
    const turning = (kind === "roll" && now - this.move.startMs < this.move.sec * 1000) || this.spin !== 0;
    const at = turning || this.mood === "asleep" ? null : (this.lookAt ?? (jumping ? to : null));

    const k = this.reduced ? 1 : 1 - Math.exp(-sec * GAZE_RATE);
    if (at) {
      const dx = at.x - here.x;
      const dy = at.y - here.y;
      const far = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, far / (here.r * 1.2)) / far;
      const from = this.follow < 0.02 ? 1 : k;
      this.gazeX += (dx * reach - this.gazeX) * from;
      this.gazeY += (dy * reach - this.gazeY) * from;
    }
    this.follow += ((at ? (this.lookAt ? 1 : 0.7) : 0) - this.follow) * k;
  }
}

function still(to: Spot): Move {
  return { kind: "still", from: to, to, height: 0, startMs: 0, crouchSec: 0, sec: 0 };
}

/** The one Loco of the welcome screens. Goes to `<Loco>`, which draws him, and to every step. */
export function useLocoActor(start: Spot): LocoBody {
  const reduced = useReducedMotion();
  const [body] = useState(() => new LocoBody(start, reduced));
  useEffect(() => () => body.interrupt(), [body]);
  return body;
}

const PIXELS = PixelRatio.get();

/** Draws Loco over the whole window. */
export function Loco({ actor }: { actor: LocoBody }) {
  const theme = useResolvedTheme();
  const [frame, setFrame] = useState<LocoFrame | null>(null);
  useEffect(() => actor.run(setFrame), [actor]);

  const { x, y, r, spin, squash, opacity } = actor.values;
  const style = useAnimatedStyle(() => {
    // Whole pixels, or the picture turns soft
    const snap = (v: number) => Math.round(v * PIXELS) / PIXELS;
    const q = squash.get();
    return {
      opacity: opacity.get(),
      transform: [
        { translateX: snap(x.get() - CANVAS / 2) },
        // Squashed from the feet, not the middle
        { translateY: snap(y.get() - CANVAS / 2 + r.get() * q) },
        { rotate: `${spin.get()}rad` },
        { scaleX: 1 + q * 0.75 },
        { scaleY: 1 - q },
      ],
    };
  });

  const colors = useMemo(() => {
    const { calm } = COLORS[theme];
    return botColors(calm, autoInk(calm));
  }, [theme]);
  const drawing = frame ? drawBot(frame.pose) : null;
  const box = frame ? (CANVAS * UNITS) / frame.r : 0;

  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      <Animated.View style={[{ position: "absolute", left: 0, top: 0, width: CANVAS, height: CANVAS }, style]}>
        {drawing ? (
          <Svg
            width={CANVAS}
            height={CANVAS}
            viewBox={`${(MIDDLE_X - box / 2).toFixed(2)} ${(MIDDLE_Y - box / 2).toFixed(2)} ${box.toFixed(2)} ${box.toFixed(2)}`}
          >
            {drawing.layers.map((d, i) => (
              <Path key={i} d={d} fill={colors.layers[i]} />
            ))}
            {drawing.eyes.map((eye, i) => (
              <Path
                key={i}
                d={eye.d}
                stroke={colors.ink}
                strokeWidth={eye.width}
                strokeOpacity={eye.opacity}
                strokeLinecap="round"
                fill="none"
              />
            ))}
          </Svg>
        ) : null}
      </Animated.View>
    </View>
  );
}
