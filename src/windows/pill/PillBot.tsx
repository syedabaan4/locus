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
  /** 0–1: narrowed eyes, a lowered head and a fixed stare. */
  glare: number;
}

function drawConfig(color: string): BotAvatarDrawConfig {
  return {
    path: getBodyPath(),
    face: "eyes",
    faceX: preset.faceX,
    faceY: preset.faceY,
    faceScale: preset.faceScale,
    color,
    ink: autoInk(color),
    shading: "crisp",
    // The pill window is always dark (it never applies the light theme).
    theme: "dark",
    // No dpr: the renderer then keeps the canvas's own transform, offset included.
  };
}

/** Seconds between the small fuming shakes while the bot glares. */
const FUME_EVERY_S = 3;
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
    let glare = motionRef.current.glare;
    let shakeT = -1;
    let shakeAmp = 5;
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
    let fumeAt = 0;
    const shape = (dt: number) => {
      const m = motionRef.current;
      // A shake as the glare sets in, then a smaller one now and then while it lasts.
      if (m.glare > 0.5 && glare <= 0.5) {
        shakeT = 0;
        shakeAmp = 5;
        fumeAt = FUME_EVERY_S;
      } else if (m.glare > 0.5 && shakeT < 0 && (fumeAt -= dt) <= 0) {
        shakeT = 0;
        shakeAmp = 3;
        fumeAt = FUME_EVERY_S * (0.8 + Math.random() * 0.4);
      }
      glare += (m.glare - glare) * Math.min(1, dt * 10);
      Object.assign(pose, sim.pose);
      pose.y *= m.lift;
      // Even scaled down, the working bob lifts the body ~6 units on average (measured); settle it
      // back by that much, in step with the state's blend weight, so it reads as centred.
      pose.y += WORKING_SETTLE * pose.w[1];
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
        pose.x += Math.sin(shakeT * 55) * shakeAmp * decay;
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
      if (pointer) {
        if (rectDirty || !cachedRect) {
          cachedRect = canvas.getBoundingClientRect();
          rectDirty = false;
        }
        const r = cachedRect;
        const dx = (pointer.x - (r.left + r.width / 2)) / size;
        const dy = (pointer.y - (r.top + r.height / 2)) / size;
        const d = Math.hypot(dx, dy);
        const pull = d < 1 ? 1 : d > 3 ? 0 : 1 - (d - 1) / 2;
        sim.setPointer(dx / Math.max(1, d), dy / Math.max(1, d), pull * (1 - motionRef.current.glare));
      } else {
        sim.setPointer(0, 0, 0);
      }
      sim.update(dt * motionRef.current.speed);
      shape(dt);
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
  glare: 0,
};

/** Idle: the orb, and the hover bar. Looks around, and now and then hops and flips. */
export function IdleBot({ size = "orb", scale = 1 }: { size?: "orb" | "compact"; scale?: number }) {
  const px = Math.round((size === "orb" ? 21 : 16) * clampScale(scale));
  // The orb and the hover bar are both an even number of px tall.
  return <Bot size={px} box={Math.round(px / 2) * 2} motion={IDLE} color={PEARL} />;
}

export type ActiveBotMood = "working" | "hurrying" | "resting" | "waiting";

// The library's working hops have a fixed height; `lift` brings them down to a bob.
const WORKING_SETTLE = 6;
const WORKING: Motion = { state: "working", speed: 0.75, lift: 0.35, jumpEvery: 0, jumpHeight: 14, turn: 1, glare: 0 };

const MOODS: Record<ActiveBotMood, Motion> = {
  working: WORKING,
  hurrying: { ...WORKING, speed: 0.95 },
  resting: { ...WORKING, state: "sleeping", speed: 1, lift: 1 },
  waiting: { ...IDLE, jumpEvery: 0 },
};

const ANGRY: Motion = { state: "default", speed: 0.9, lift: 1, jumpEvery: 0, jumpHeight: 14, turn: 0, glare: 1 };

/**
 * Active sessions: one bot stays mounted through every phase, so a change of mood is the
 * simulator's own cross-animation rather than a swap. While a distracting app is in front it
 * turns red and glares, as the old progress ring turned red.
 */
export function ActiveBot({
  mood,
  box,
  distracted = false,
  scale = 1,
}: {
  mood: ActiveBotMood;
  /** The glyph slot it sits in, in px. */
  box: number;
  distracted?: boolean;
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
