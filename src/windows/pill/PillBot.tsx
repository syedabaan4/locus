import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import {
  BOT_AVATAR_OVERSCAN,
  BOT_AVATAR_RISE,
  BotAvatarSim,
  autoInk,
  botAvatarPresets,
  botAvatarShapes,
  drawBotAvatarFrame,
  restPose,
  type BotAvatarDrawConfig,
  type BotAvatarPose,
  type BotAvatarState,
} from "bot-avatars";

/**
 * The pill's bot, drawn with bot-avatars' own simulator and renderer rather than its
 * <BotAvatar> component, so the pose can be adjusted before each frame: the working hops are
 * scaled down to keep the bot centred, and distraction narrows the eyes into a glare.
 *
 * The canvas is larger than the bot, with negative margins, so the body stays centred in its
 * `box` while it moves into the space around it.
 *
 * The library gives the body its depth by filling 17 slabs on top of each other, which adds their
 * half-covered edge pixels up to nearly solid ones: at pill size the outline comes out as
 * stair-steps. So each frame is drawn several times larger and scaled down onto a canvas that
 * matches the screen's pixels one to one.
 *
 * It is scaled down by halves, since a 2:1 bilinear step averages every pixel. Don't replace that
 * with one drawImage and imageSmoothingQuality "high": WebView2 can skip pixels there on a real
 * GPU, which looks as jagged as before, while the browser preview looks fine.
 */
const supersampleFor = (dpr: number) => (dpr < 2 ? 8 : 4);

/** The canvas for a `size` px bot in a `box` px space, in whole device pixels. */
function canvasLayout(size: number, box: number, dpr: number) {
  const boxPx = Math.round(box * dpr);
  // Room to move, plus the rise the library leaves for hops, on every side.
  const reach = size * (BOT_AVATAR_OVERSCAN + 2 * BOT_AVATAR_RISE);
  const pad = Math.max(0, Math.ceil((reach * dpr - boxPx) / 2));
  const px = boxPx + 2 * pad;
  return { px, css: px / dpr, margin: -pad / dpr };
}

// The pearl of the app icon's ring: calm on the graphite pill, so the red distraction cue stands out.
const PEARL = "#DCE2F2";
const TYPE = "circle";
const preset = botAvatarPresets[TYPE];
/** Larger than the library's face: the eyes carry every mood, and are only a few pixels here. */
const FACE_SCALE = preset.faceScale * 1.28;

let cachedBodyPath: Path2D | null = null;
function getBodyPath(): Path2D {
  if (!cachedBodyPath) cachedBodyPath = new Path2D(botAvatarShapes[TYPE]);
  return cachedBodyPath;
}

interface Motion {
  state: BotAvatarState;
  /** Multiplier on every animation. */
  speed: number;
  /** Scales the body's vertical travel: 1 as the library moves it, lower keeps it nearer the middle. */
  lift: number;
  /** Seconds between idle flips (default state only); 0 for none. */
  jumpEvery: number;
  /** Idle flip height, in body units (the body is 100 tall). */
  jumpHeight: number;
  /** How far the head turns while looking around, 0–2. */
  turn: number;
  /** How much of the library's looking around to keep, 0–1. */
  gaze: number;
  /** 0–1: narrowed eyes, a lowered head and a fixed stare. */
  glare: number;
}

/** A one-off reaction, played over whatever the bot is doing. */
export interface BotCue {
  kind: "nod" | "perk" | "cheer" | "catch" | "wake";
  /** performance.now() when it happened; a bot that mounts later skips it. */
  at: number;
}

const CUE_S: Record<BotCue["kind"], number> = { nod: 0.9, perk: 1.3, cheer: 3.6, catch: 1.2, wake: 1.7 };
const CUE_STALE_MS = 600;

const smooth = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};
/** 0 to 1 and back over `from`–`to`, rounded at both ends. */
const bump = (p: number, from: number, to: number) => {
  const t = (p - from) / (to - from);
  return t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t) ** 2;
};

/** Adds a reaction to the pose at progress `p`, and returns how much wider the eyes are. */
function applyCue(pose: BotAvatarPose, kind: BotCue["kind"], p: number): number {
  // Face forward while it plays, so it reads the same wherever the bot was looking.
  const hold = smooth(p / 0.12) * smooth((1 - p) / 0.2);
  pose.yaw *= 1 - 0.85 * hold;
  pose.lookX *= 1 - 0.85 * hold;

  if (kind === "nod") {
    // Two dips, the second smaller.
    const dip = bump(p, 0, 0.55) + 0.6 * bump(p, 0.5, 1);
    pose.pitch -= 0.5 * dip;
    pose.y += 4 * dip;
    return 0;
  }
  if (kind === "perk") {
    const up = smooth(p / 0.14) * smooth((1 - p) / 0.35);
    pose.sy *= 1 + 0.1 * up;
    pose.sx *= 1 - 0.05 * up;
    pose.y -= 7 * up;
    pose.pitch += 0.1 * up;
    pose.blinkL *= 1 - up;
    pose.blinkR *= 1 - up;
    return 0.2 * up;
  }
  if (kind === "cheer" || kind === "catch") {
    const arc = (from: number, to: number) =>
      p > from && p < to ? Math.sin((Math.PI * (p - from)) / (to - from)) : 0;
    // cheer: two hops, the second smaller, with the library's laughing eyes held until the summary
    // goes. catch: a squash as the thought lands, then one small hop.
    const [smile, hop, crouch] =
      kind === "cheer"
        ? [
            smooth(p / 0.05) * smooth((1 - p) / 0.08),
            arc(0.06, 0.18) + 0.55 * arc(0.21, 0.31),
            bump(p, 0.01, 0.08) + 0.8 * bump(p, 0.165, 0.225) + 0.6 * bump(p, 0.3, 0.37),
          ]
        : [
            smooth(p / 0.12) * smooth((1 - p) / 0.18),
            0.8 * arc(0.26, 0.58),
            1.2 * bump(p, 0.02, 0.3) + 0.6 * bump(p, 0.54, 0.76),
          ];
    pose.y -= 18 * hop;
    pose.sy *= 1 - 0.12 * crouch + 0.05 * hop;
    pose.sx *= 1 + 0.09 * crouch - 0.03 * hop;
    // The laughing eyes belong to the working state, so blend towards its face.
    const [idle, working, sleeping] = pose.w;
    pose.w = [idle * (1 - smile), working + (1 - working) * smile, sleeping * (1 - smile)];
    pose.laugh += (1 - pose.laugh) * smile;
    pose.blinkL *= 1 - smile;
    pose.blinkR *= 1 - smile;
    return 0;
  }
  // wake: a long stretch with the eyes shut, then a hop.
  const stretch = bump(p, 0, 0.55);
  const crouch = bump(p, 0.48, 0.66) + bump(p, 0.86, 1);
  const hop = p > 0.6 && p < 0.9 ? Math.sin((Math.PI * (p - 0.6)) / 0.3) : 0;
  pose.sy *= 1 + 0.17 * stretch - 0.12 * crouch + 0.05 * hop;
  pose.sx *= 1 - 0.09 * stretch + 0.09 * crouch - 0.03 * hop;
  pose.y -= 15 * hop;
  pose.pitch += 0.16 * stretch;
  pose.blinkL = Math.max(pose.blinkL, stretch);
  pose.blinkR = Math.max(pose.blinkR, stretch);
  return 0.12 * hop;
}

function drawConfig(color: string): BotAvatarDrawConfig {
  return {
    path: getBodyPath(),
    face: "eyes",
    faceX: preset.faceX,
    faceY: preset.faceY,
    faceScale: FACE_SCALE,
    color,
    ink: autoInk(color),
    shading: "crisp",
    // The pill window is always dark (it never applies the light theme).
    theme: "dark",
    // No dpr: the renderer then keeps the canvas's own transform, offset included.
  };
}

/** Drop stale pointer tracking if no move arrives (Windows WS_EX_TRANSPARENT can skip pointerleave). */
const POINTER_STALE_MS = 1800;

/** Narrowed eyes: the lids partly down, one a little more than the other. */
function applyGlare(pose: BotAvatarPose, g: number) {
  pose.blinkL = Math.max(pose.blinkL, 0.5 * g);
  pose.blinkR = Math.max(pose.blinkR, 0.58 * g);
  pose.laugh *= 1 - g;
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function Bot({
  size,
  box,
  motion,
  color,
  colorTweenMs = 0,
  cue = null,
  watch = null,
}: {
  size: number;
  /**
   * The layout space it takes, in px. Even, as the pill's heights are, so centring never puts the
   * canvas on a half pixel, which would blur it.
   */
  box: number;
  motion: Motion;
  color: string;
  colorTweenMs?: number;
  cue?: BotCue | null;
  /** Follow text being typed beside the bot: how far along the line it is, 0–1. */
  watch?: number | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reducedMotion = useReducedMotion();
  const simRef = useRef<BotAvatarSim | null>(null);
  if (!simRef.current) simRef.current = new BotAvatarSim(Math.random(), motion.state);

  // Read by the frame loop, so prop changes never restart it or force React re-renders.
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const colorRef = useRef(color);
  colorRef.current = color;
  const colorTweenMsRef = useRef(colorTweenMs);
  colorTweenMsRef.current = colorTweenMs;
  const cueRef = useRef(cue);
  cueRef.current = cue;
  const watchRef = useRef(watch);
  watchRef.current = watch;

  useEffect(() => {
    const sim = simRef.current!;
    sim.setState(motion.state);
    sim.setTurn(motion.turn);
    sim.setJump({ every: motion.jumpEvery, height: motion.jumpHeight });
  }, [motion.state, motion.turn, motion.jumpEvery, motion.jumpHeight]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const sim = simRef.current!;
    const pose: BotAvatarPose = { ...restPose("default") };
    let cfg: BotAvatarDrawConfig | null = null;
    let { glare, gaze } = motionRef.current;
    let shakeT = -1;
    let eyesWider = 0;
    let watching = 0;
    let watchX = 0;
    let playing: BotCue | null = null;
    let lastCue: BotCue | null = null;
    let cueT = 0;
    let pointer: { x: number; y: number } | null = null;
    let lastPointerAt = 0;
    let cachedRect: DOMRect | null = null;
    let rectDirty = true;

    // Color tween runs inside this RAF loop (zero React re-renders and zero Path2D reallocs).
    let targetHex = colorRef.current;
    let activeHex = targetHex;
    let fromRgb = hexToRgb(activeHex);
    let toRgb = fromRgb;
    let curRgb: [number, number, number] = [...fromRgb];
    let tweenStart = 0;
    let tweenDur = 0;

    // The full-size frame, then each half of it down to twice the visible canvas.
    let steps: CanvasRenderingContext2D[] = [];
    let drawnDpr = 0;
    let supersample = 1;

    const draw = (hex: string) => {
      const dpr = window.devicePixelRatio || 1;
      if (dpr !== drawnDpr) {
        drawnDpr = dpr;
        const { px, css, margin } = canvasLayout(size, box, dpr);
        canvas.width = canvas.height = px;
        canvas.style.width = canvas.style.height = `${css}px`;
        canvas.style.margin = `${margin}px`;
        supersample = supersampleFor(dpr);
        steps = [];
        for (let k = supersample; k > 1; k /= 2) {
          const step = document.createElement("canvas");
          step.width = step.height = px * k;
          const stepCtx = step.getContext("2d");
          if (stepCtx) steps.push(stepCtx);
        }
      }
      if (!cfg) {
        cfg = drawConfig(hex);
      } else if (cfg.color !== hex) {
        cfg.color = hex;
        cfg.ink = autoInk(hex);
      }
      cfg.faceScale = FACE_SCALE * (1 + eyesWider);
      const [largeCtx] = steps;
      if (!largeCtx) return;
      const large = largeCtx.canvas;
      const scale = dpr * supersample;
      // The renderer puts the resting body's centre here; move it to the middle of the canvas.
      const x = large.width / 2 - (size * BOT_AVATAR_OVERSCAN * scale) / 2;
      const y = x - size * BOT_AVATAR_RISE * scale;
      largeCtx.setTransform(1, 0, 0, 1, 0, 0);
      largeCtx.clearRect(0, 0, large.width, large.height);
      largeCtx.setTransform(scale, 0, 0, scale, x, y);
      drawBotAvatarFrame(largeCtx, size, pose, cfg);
      let from = large;
      for (const to of [...steps.slice(1), ctx]) {
        to.clearRect(0, 0, to.canvas.width, to.canvas.height);
        to.drawImage(from, 0, 0, to.canvas.width, to.canvas.height);
        from = to.canvas;
      }
    };

    if (reducedMotion) {
      const m = motionRef.current;
      Object.assign(pose, restPose(m.state));
      if (m.glare > 0) applyGlare(pose, 1);
      draw(colorRef.current);
      return;
    }

    // The mood, layered over the simulated pose.
    let shaken = glare > 0.5;
    const shape = (dt: number, now: number, pointerPull: number) => {
      const m = motionRef.current;
      // One shake as the glare sets in. It isn't repeated: that would be a distraction too.
      if (m.glare > 0.5 && !shaken) shakeT = 0;
      shaken = m.glare > 0.5;
      glare += (m.glare - glare) * Math.min(1, dt * 10);
      gaze += (m.gaze - gaze) * Math.min(1, dt * 3);
      Object.assign(pose, sim.pose);
      pose.y *= m.lift;
      // A pointer nearby still gets the bot's full attention.
      const look = Math.max(gaze, pointerPull);
      pose.yaw *= look;
      pose.pitch *= look;
      pose.roll *= look;
      pose.lookX *= look;
      pose.lookY *= look;
      // Even scaled down, the working bob lifts the body ~6 units on average (measured); settle it
      // back by that much, in step with the state's blend weight, so it reads as centred.
      pose.y += WORKING_SETTLE * pose.w[1];

      const target = watchRef.current;
      watching += ((target === null ? 0 : 1) - watching) * Math.min(1, dt * 9);
      if (target !== null) watchX += (target - watchX) * Math.min(1, dt * 9);
      if (watching > 0.001) {
        const to = (from: number, at: number) => from + (at - from) * watching;
        pose.yaw = to(pose.yaw, 0.08 + 0.26 * watchX);
        pose.pitch = to(pose.pitch, 0);
        pose.lookX = to(pose.lookX, 1.5 + 4 * watchX);
        pose.lookY = to(pose.lookY, 0);
      }

      eyesWider = 0;
      const next = cueRef.current;
      if (next !== lastCue) {
        lastCue = next;
        playing = next && now - next.at < CUE_STALE_MS ? next : null;
        cueT = 0;
      }
      if (playing) {
        cueT += dt;
        const p = cueT / CUE_S[playing.kind];
        if (p >= 1) playing = null;
        else eyesWider = applyCue(pose, playing.kind, p);
      }

      if (glare > 0.001) {
        applyGlare(pose, glare);
        // Head lowered a little and turned to face you, eyes fixed and looking up from under it.
        pose.yaw *= 1 - 0.8 * glare;
        pose.pitch -= 0.22 * glare;
        pose.lookX *= 1 - glare;
        pose.lookY = pose.lookY * (1 - glare) - 1.2 * glare;
        // Puffed up a little.
        pose.sx *= 1 + 0.06 * glare;
        pose.sy *= 1 - 0.05 * glare;
      }
      if (shakeT >= 0) {
        shakeT += dt;
        const decay = Math.max(0, 1 - shakeT / 0.42);
        pose.x += Math.sin(shakeT * 55) * 5 * decay;
        if (decay === 0) shakeT = -1;
      }
    };

    const onPointer = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      lastPointerAt = performance.now();
      rectDirty = true;
    };
    const onLeave = () => {
      pointer = null;
      cachedRect = null;
    };
    document.addEventListener("pointermove", onPointer, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    document.addEventListener("pointercancel", onLeave);
    window.addEventListener("blur", onLeave);

    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;

      // Advance in-loop color tween when target changes
      if (colorRef.current !== targetHex) {
        targetHex = colorRef.current;
        fromRgb = [...curRgb];
        toRgb = hexToRgb(targetHex);
        tweenDur = colorTweenMsRef.current;
        tweenStart = now;
        if (tweenDur <= 0) {
          curRgb = [...toRgb];
          activeHex = targetHex;
        }
      }
      if (tweenDur > 0 && activeHex !== targetHex) {
        const t = Math.min(1, (now - tweenStart) / tweenDur);
        const e = 1 - Math.pow(1 - t, 3);
        curRgb = [
          Math.round(fromRgb[0] + (toRgb[0] - fromRgb[0]) * e),
          Math.round(fromRgb[1] + (toRgb[1] - fromRgb[1]) * e),
          Math.round(fromRgb[2] + (toRgb[2] - fromRgb[2]) * e),
        ];
        activeHex = t >= 1 ? targetHex : rgbToHex(curRgb[0], curRgb[1], curRgb[2]);
      }

      // Eyes and head follow a pointer within a few head widths, refreshing layout rect only on move.
      if (pointer && now - lastPointerAt > POINTER_STALE_MS) {
        pointer = null;
        cachedRect = null;
      }
      let pull = 0;
      if (pointer) {
        if (rectDirty || !cachedRect) {
          cachedRect = canvas.getBoundingClientRect();
          rectDirty = false;
        }
        const r = cachedRect;
        const dx = (pointer.x - (r.left + r.width / 2)) / size;
        const dy = (pointer.y - (r.top + r.height / 2)) / size;
        const d = Math.hypot(dx, dy);
        pull = (d < 1 ? 1 : d > 3 ? 0 : 1 - (d - 1) / 2) * (1 - motionRef.current.glare);
        sim.setPointer(dx / Math.max(1, d), dy / Math.max(1, d), pull);
      } else {
        sim.setPointer(0, 0, 0);
      }
      sim.update(dt * motionRef.current.speed);
      shape(dt, now, pull);
      draw(activeHex);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointermove", onPointer);
      document.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("pointercancel", onLeave);
      window.removeEventListener("blur", onLeave);
    };
    // In reduced motion there's no loop, so redraw the still pose when the look changes.
  }, [
    size,
    box,
    reducedMotion,
    reducedMotion && motion.state,
    reducedMotion && motion.glare,
    reducedMotion && color,
  ]);

  const { css, margin } = canvasLayout(size, box, window.devicePixelRatio || 1);
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      // A click is a hop and a turn, as in the library; the pill's own pointer handlers still run.
      onClick={() => simRef.current?.poke()}
      style={{
        width: css,
        height: css,
        margin,
        transform: "translate3d(0, 0, 0)",
      }}
      className="block shrink-0"
    />
  );
}

function clampScale(scale: number) {
  return Math.min(1.4, Math.max(0.85, scale));
}

const IDLE: Motion = {
  state: "default",
  speed: 0.9,
  lift: 1,
  jumpEvery: 12,
  // Low enough that the 26px orb never clips the flip.
  jumpHeight: 14,
  turn: 1,
  gaze: 1,
  glare: 0,
};

/** Idle: the orb, and the hover bar. Looks around, and now and then hops and flips. */
export function IdleBot({ size = "orb", scale = 1 }: { size?: "orb" | "compact"; scale?: number }) {
  const px = Math.round((size === "orb" ? 21 : 16) * clampScale(scale));
  // The orb and the hover bar are both an even number of px tall.
  return <Bot size={px} box={Math.round(px / 2) * 2} motion={IDLE} color={PEARL} />;
}

export type ActiveBotMood = "working" | "settled" | "hurrying" | "resting" | "waiting";

// The library's working hops have a fixed height; `lift` brings them down to a bob.
const WORKING_SETTLE = 6;
const WORKING: Motion = {
  ...IDLE,
  state: "working",
  speed: 0.75,
  lift: 0.35,
  jumpEvery: 0,
};

const MOODS: Record<ActiveBotMood, Motion> = {
  working: WORKING,
  // Most of a session: breathing, blinking and the odd small look around. Same lift as the bob, so
  // a hop that is still finishing doesn't jump.
  settled: { ...WORKING, state: "default", speed: 0.7, gaze: 0.3 },
  hurrying: { ...WORKING, speed: 0.95 },
  resting: { ...WORKING, state: "sleeping", speed: 1, lift: 1 },
  waiting: { ...IDLE, jumpEvery: 0 },
};

const ANGRY: Motion = { ...MOODS.settled, speed: 0.9, turn: 0, glare: 1 };

/**
 * Active sessions: one bot stays mounted through every phase, so a change of mood is the
 * simulator's own cross-animation rather than a swap. While a distracting app is in front it
 * turns red and glares. `useBotMood` decides the rest.
 */
export function ActiveBot({
  mood,
  box,
  distracted,
  cue,
  watch,
  scale = 1,
}: {
  mood: ActiveBotMood;
  /** The glyph slot it sits in, in px. */
  box: number;
  distracted: boolean;
  cue: BotCue | null;
  watch: number | null;
  scale?: number;
}) {
  const px = Math.round(17 * clampScale(scale));
  const reducedMotion = useReducedMotion();
  const targetColor = distracted ? tokenHex("--distract") : PEARL;
  return (
    <Bot
      size={px}
      box={box}
      motion={distracted ? ANGRY : MOODS[mood]}
      cue={cue}
      watch={watch}
      color={targetColor}
      colorTweenMs={reducedMotion ? 0 : 220}
    />
  );
}

const tokenCache = new Map<string, string>();

/**
 * A theme token as #rrggbb. The tokens are oklch, which the library can't parse; a canvas
 * converts them. The pill is always dark, so each token resolves once.
 */
function tokenHex(name: string): string {
  const cached = tokenCache.get(name);
  if (cached) return cached;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!value || !ctx) return PEARL;
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  tokenCache.set(name, hex);
  return hex;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
