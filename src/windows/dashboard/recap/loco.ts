import {
  BOT_AVATAR_OVERSCAN,
  BOT_AVATAR_RISE,
  autoInk,
  botAvatarPresets,
  botAvatarShapes,
  drawBotAvatarFrame,
  restPose,
  type BotAvatarDrawConfig,
} from "bot-avatars";

/** Everything is optional; left out, Loco sits still and looks ahead. */
export interface LocoPose {
  /** Radians. Above 0 turns the face to the viewer's right; 2π is a full turn. */
  yaw?: number;
  /** Radians. Above 0 looks up. */
  pitch?: number;
  /** Radians. Above 0 leans clockwise. */
  roll?: number;
  /** Width and height, 1 at rest. A squash keeps the feet where they are. */
  sx?: number;
  sy?: number;
  /** How far the eyes slide on the face, in hundredths of the body. Above 0 is right, and down. */
  lookX?: number;
  lookY?: number;
  /** How far both lids are down, 0 to 1. */
  blink?: number;
  /** Eyes closing into a laugh, 0 to 1. */
  laugh?: number;
}

// The same bot as the pill's (PillBot.tsx). Its pearl isn't a theme colour, so it is set here.
const PEARL = "#DCE2F2";
const preset = botAvatarPresets.circle;

const LOOK: BotAvatarDrawConfig = {
  path: new Path2D(botAvatarShapes.circle),
  face: "eyes",
  faceX: preset.faceX,
  faceY: preset.faceY,
  faceScale: preset.faceScale * 1.28,
  color: PEARL,
  ink: autoInk(PEARL),
  shading: "crisp",
  theme: "dark",
};

// The library wipes its whole square before it draws, so Loco is drawn on a separate canvas and copied over.
const stage = document.createElement("canvas");
const own = stage.getContext("2d");

/** Draws Loco with the middle of the body at (x, y), in the context's own units. The body is 0.84 of `size` wide. */
export function drawLoco(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, pose: LocoPose = {}) {
  if (!own || size <= 0) return;
  const { blink = 0, laugh = 0, ...body } = pose;
  const full = { ...restPose("default"), ...body, blinkL: blink, blinkR: blink };
  if (laugh > 0) {
    // The library only laughs while "working"
    full.w = [1 - laugh, laugh, 0];
    full.laugh = laugh;
  }
  const box = size * BOT_AVATAR_OVERSCAN;
  const at = ctx.getTransform();
  // Twice as large and scaled down, because the library's edges come out jagged
  const scale = 2 * Math.hypot(at.a, at.b);
  const pixels = Math.ceil(box * scale);
  if (pixels < 1) return;
  // Only ever grows, because resizing a canvas every frame is slow
  if (stage.width < pixels) stage.width = stage.height = pixels;
  own.setTransform(1, 0, 0, 1, 0, 0);
  own.clearRect(0, 0, stage.width, stage.height);
  own.setTransform(pixels / box, 0, 0, pixels / box, 0, 0);
  drawBotAvatarFrame(own, size, full, LOOK);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(stage, 0, 0, pixels, pixels, x - box / 2, y - box / 2 - size * BOT_AVATAR_RISE, box, box);
}
