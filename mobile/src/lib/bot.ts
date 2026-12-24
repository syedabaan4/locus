import { shade, type BotAvatarPose } from "bot-avatars";

/**
 * Draws the pill's bot as SVG paths. The movement comes from bot-avatars, and so do the shapes and
 * numbers here (its `crisp` circle), so both bots look and move alike. Its own React Native version
 * needs Skia, which would add 15 MB to the app.
 */

/** Everything is drawn in this box, with room around the 100-unit bot for its hops. */
export const BOX = 150;
const CX = 75;
const CY = 85;

const RADIUS = 42;
/** How far along a quarter circle's tangent its control points sit. */
const CURVE = 0.5523 * RADIUS;
/** The body is a stack of discs through its depth. The library draws 17; a circle needs fewer. */
const SLICES = 16;
const LAYERS = [0, 3, 6, 9, 12, 15, 16];
const HALF_DEPTH = 15 * 0.65;
const RIM = 0.95;

const EYE_GAP = 25;
/** The face sits on a ball this big, so turning the head slides it round. */
const FACE_RADIUS = 30;
/** Larger than the library draws it, as on the pill, so the eyes read at this size. */
const FACE_SCALE = 1.28;

export type BotPose = BotAvatarPose & {
  /** 0–1: slanted eyelids. The library has no angry face. */
  glare: number;
};

export interface BotDrawing {
  layers: string[];
  eyes: { d: string; width: number; opacity: number }[];
  lids: string[];
}

export function drawBot(pose: BotPose): BotDrawing {
  const { yaw, pitch, roll, sx, sy } = pose;
  const cosRoll = Math.cos(roll);
  const sinRoll = Math.sin(roll);
  // Squash and stretch from the feet, not the middle
  const lift = 50 * (1 - sy);
  const ox = CX + pose.x - sinRoll * lift;
  const oy = CY + pose.y + cosRoll * lift;
  const at = (x: number, y: number) =>
    `${(ox + cosRoll * sx * x - sinRoll * sy * y).toFixed(2)} ${(oy + sinRoll * sx * x + cosRoll * sy * y).toFixed(2)}`;

  const facing = Math.cos(yaw) * Math.cos(pitch);
  // Edge-on, the discs would thin to a line
  const solid = (v: number) => (Math.abs(v) < 0.22 ? (v < 0 ? -0.22 : 0.22) : v);
  const cosYaw = solid(Math.cos(yaw));
  const cosPitch = solid(Math.cos(pitch));
  const sinYaw = Math.sin(yaw);
  const sinPitch = Math.sin(pitch);

  const layers = LAYERS.map((layer) => {
    const z = -1 + (2 * (facing >= 0 ? layer : SLICES - layer)) / SLICES;
    const scale = RIM + (1 - RIM) * Math.sqrt(Math.max(0, 1 - z * z));
    const p = (x: number, y: number) =>
      at(
        cosYaw * scale * x + z * sinYaw * HALF_DEPTH,
        sinYaw * sinPitch * scale * x + cosPitch * scale * y - z * cosYaw * sinPitch * HALF_DEPTH,
      );
    const r = RADIUS;
    const c = CURVE;
    return (
      `M${p(r, 0)}C${p(r, c)} ${p(c, r)} ${p(0, r)}C${p(-c, r)} ${p(-r, c)} ${p(-r, 0)}` +
      `C${p(-r, -c)} ${p(-c, -r)} ${p(0, -r)}C${p(c, -r)} ${p(r, -c)} ${p(r, 0)}Z`
    );
  });

  // Each eye is one curve with round ends. Open, shut, laughing and asleep are the same curve with
  // different numbers, so a change of mood is a real morph.
  const [awake, working, asleep] = pose.w;
  const open = awake + working * (1 - pose.laugh);
  const laugh = working * pose.laugh;
  const rise = Math.max(0, -pose.y) / 26;
  const sag = 0.5 + 0.5 * pose.breath;
  const eyes: BotDrawing["eyes"] = [];
  const lids: string[] = [];
  for (const side of [-1, 1]) {
    const lid = side < 0 ? pose.blinkL : pose.blinkR;
    const seen = Math.max(0, Math.min(1, pose.eyeOpen * (1 - lid)));
    const wide = open * seen;
    const shut = open * (1 - seen);
    const halfWidth = wide * 0.01 + shut * 5.4 + laugh * 6.2 + asleep * 6;
    const ends = wide * 1.1 + shut * 0.6 + laugh * (2.2 - rise * 1.5) + asleep * (-1.4 + sag);
    const middle = wide * -3.3 + shut * 0.6 + laugh * (-11.4 - 4 * rise) + asleep * (5.4 + 2 * sag);
    const width = wide * 12.6 + shut * 2.8 + laugh * 4.4 + asleep * 4;

    const x = (side * EYE_GAP) / 2 + pose.lookX * (wide + 0.5 * (shut + laugh));
    const y = 1 + pose.lookY * (wide + 0.5 * shut);
    const across = Math.asin(Math.max(-1, Math.min(1, x / FACE_RADIUS))) + yaw;
    const up = Math.asin(Math.max(-1, Math.min(1, -y / FACE_RADIUS))) + pitch;
    const depth = facing > -0.2 ? Math.cos(across) * Math.cos(up) : 0;
    const squashX = Math.max(0.02, Math.cos(across));
    const squashY = Math.max(0.02, Math.cos(up));
    const p = (px: number, py: number) =>
      at(
        FACE_SCALE * (squashX * px + FACE_RADIUS * Math.sin(across) * Math.cos(up)),
        FACE_SCALE * (squashY * py - FACE_RADIUS * Math.sin(up)),
      );
    eyes.push({
      d: `M${p(-halfWidth, ends)}Q${p(0, middle)} ${p(halfWidth, ends)}`,
      width: width * FACE_SCALE * Math.sqrt(squashX * squashY),
      opacity: depth <= 0.02 ? 0 : Math.min(1, depth * 5),
    });
    if (pose.glare > 0.01) {
      // Covers the top of the eye, lower towards the nose
      const inner = -7.4 + 9.8 * pose.glare;
      const outer = -7.4 + 0.3 * pose.glare;
      lids.push(`M${p(-9 * side, -10)}L${p(9 * side, -10)}L${p(9 * side, outer)}L${p(-9 * side, inner)}Z`);
    }
  }
  return { layers, eyes, lids };
}

/** How far anything on the bot has moved between two poses, in the units it is drawn in. */
export function movement(a: BotPose, b: BotPose): number {
  const d = (key: Exclude<keyof BotPose, "w">) => Math.abs(a[key] - b[key]);
  return Math.max(
    d("x"),
    d("y"),
    42 * d("roll"),
    30 * d("yaw"),
    30 * d("pitch"),
    d("lookX"),
    d("lookY"),
    42 * d("sx"),
    84 * d("sy"),
    8 * d("blinkL"),
    8 * d("blinkR"),
    8 * d("eyeOpen"),
    8 * d("laugh"),
    8 * d("glare"),
    2 * d("breath") * b.w[2],
    ...b.w.map((w, i) => 8 * Math.abs(w - a.w[i])),
  );
}

// --- Moods, over the library's pose ---

const smooth = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};
/** 0 to 1 and back between `from` and `to`, rounded at both ends. */
const bump = (p: number, from: number, to: number) => {
  const t = (p - from) / (to - from);
  return t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t) ** 2;
};
const arc = (p: number, from: number, to: number) =>
  p > from && p < to ? Math.sin((Math.PI * (p - from)) / (to - from)) : 0;

export type BotCueKind = "wink" | "glare" | "cheer";

/** Seconds each reaction takes. */
export const CUE_SEC: Record<BotCueKind, number> = { wink: 0.75, glare: 3.6, cheer: 3.6 };

/** Plays a reaction over the pose, `t` seconds in. */
export function applyCue(pose: BotPose, kind: BotCueKind, t: number) {
  if (kind === "wink") {
    const k = smooth(t / 0.12) * smooth((CUE_SEC.wink - t) / 0.18);
    pose.blinkR = Math.max(pose.blinkR, k);
    pose.blinkL *= 1 - k;
    pose.roll += 0.13 * k;
    pose.yaw *= 1 - k;
    pose.lookX *= 1 - k;
    pose.y -= 3 * k;
    return;
  }
  if (kind === "glare") {
    // The pill's glare: head down, a fixed stare, puffed up, and one shake as it starts
    const k = smooth(t / 0.22) * smooth((CUE_SEC.glare - t) / 0.5);
    pose.glare = k;
    pose.blinkL = pose.blinkL * (1 - k) + 0.12 * k;
    pose.blinkR = pose.blinkR * (1 - k) + 0.12 * k;
    pose.yaw *= 1 - k;
    pose.roll *= 1 - k;
    pose.pitch = pose.pitch * (1 - k) - 0.2 * k;
    pose.lookX *= 1 - k;
    pose.lookY = pose.lookY * (1 - k) - 1.2 * k;
    pose.sx *= 1 + 0.06 * k;
    pose.sy *= 1 - 0.05 * k;
    if (t < 0.42) pose.x += Math.sin(t * 55) * 5 * (1 - t / 0.42);
    return;
  }
  // The pill's session finish (`cheer` in PillBot.tsx): two hops, the second smaller, eyes laughing
  const p = t / CUE_SEC.cheer;
  const facing = 1 - 0.85 * smooth(p / 0.12) * smooth((1 - p) / 0.2);
  const smile = smooth(p / 0.05) * smooth((1 - p) / 0.08);
  const hop = arc(p, 0.06, 0.18) + 0.55 * arc(p, 0.21, 0.31);
  const crouch = bump(p, 0.01, 0.08) + 0.8 * bump(p, 0.165, 0.225) + 0.6 * bump(p, 0.3, 0.37);
  pose.yaw *= facing;
  pose.lookX *= facing;
  pose.y -= 18 * hop;
  pose.sy *= 1 - 0.12 * crouch + 0.05 * hop;
  pose.sx *= 1 + 0.09 * crouch - 0.03 * hop;
  const [awake, working, asleep] = pose.w;
  pose.w = [awake * (1 - smile), working + (1 - working) * smile, asleep * (1 - smile)];
  pose.laugh += (1 - pose.laugh) * smile;
  pose.blinkL *= 1 - smile;
  pose.blinkR *= 1 - smile;
}

// --- Colours ---

export interface BotColors {
  /** One for each layer, back to front. */
  layers: string[];
  ink: string;
}

/** The library's crisp shading at its usual strength. */
export function botColors(color: string, ink: string): BotColors {
  const back = shade(color, -0.105, 0.0175);
  const middle = shade(color, -0.042, 0.0105);
  return { layers: [back, back, back, middle, middle, back, shade(color, -0.012)], ink };
}
