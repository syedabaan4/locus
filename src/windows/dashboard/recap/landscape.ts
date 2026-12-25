/**
 * The recap's landscape: ridges, pines and a cabin under a banded sky, the app icon's own scene.
 * It is an illustration with its own palette, so its colours are set here and not in the theme.
 */
export const W = 1200;
export const H = 675;
export const SUN = { x: 600, y: 440 };

export type Lab = [number, number, number];
/** Ten colours from the sun outwards; the last is the darkest. */
export type Sky = Lab[];

// ── OKLab, so the sky doesn't go grey between two colours ──
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function toLab(hex: string): Lab {
  const channel = (i: number) => lin(parseInt(hex.slice(i, i + 2), 16) / 255);
  const r = channel(1);
  const g = channel(3);
  const b = channel(5);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function toCss([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `rgb(${rgb.map((c) => Math.round(255 * Math.min(1, Math.max(0, gam(Math.max(0, c)))))).join(" ")})`;
}

export const mix = (a: Lab, b: Lab, k: number): Lab => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];
export const mixSky = (a: Sky, b: Sky, k: number): Sky => a.map((c, i) => mix(c, b[i], k));

/** The colour at a place between two bands: 0 at the sun, 9 at the far edge. */
export function skyAt(sky: Sky, i: number): Lab {
  const at = Math.min(9, Math.max(0, i));
  const low = Math.floor(at);
  return mix(sky[low], sky[Math.min(9, low + 1)], at - low);
}

export const DAWN: Sky = ["#ffdcb4", "#f6bd95", "#e39a7d", "#b87a80", "#8f6285", "#665080", "#45417a", "#30305f", "#1f2148", "#141531"].map(toLab);
export const NIGHT: Sky = ["#6f7dc4", "#5463a8", "#404d8c", "#313c74", "#262f60", "#1d254e", "#161c3e", "#111630", "#0d1024", "#090b19"].map(toLab);

const PEARL = "#dce2f2";
const LAMP = toLab("#ffd28a");

// The same scene every time
let seed = 7;
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};

const STARS = Array.from({ length: 110 }, () => ({
  x: -300 + random() * (W + 600),
  y: random() ** 1.35 * 400,
  r: 0.7 + random() * 1.1,
  a: 0.35 + random() * 0.65,
}));

export function drawStars(ctx: CanvasRenderingContext2D, alpha: number) {
  if (alpha <= 0.01) return;
  ctx.save();
  const base = ctx.globalAlpha;
  ctx.fillStyle = PEARL;
  for (const star of STARS) {
    ctx.globalAlpha = base * star.a * alpha;
    ctx.beginPath();
    ctx.arc(star.x, star.y, star.r, 0, 7);
    ctx.fill();
  }
  ctx.restore();
}

// ── Ridges ──────────────────────────────────────────────────────────────────

/** The picture is cropped to fill any window, so the land runs on past both sides. */
const LEFT = -400;
const RIGHT = W + 400;
/** Captions stand over the near hills between these, so nothing grows there. */
const CLEAR = { from: 300, to: 900 };

interface Ridge {
  y: number;
  waves: [height: number, frequency: number, phase: number][];
  /** 0 is the sky just above the horizon, 1 the darkest band. */
  at: number;
  pines: number;
  pineHeight: number;
}

/** Far to near. */
const RIDGES: Ridge[] = [
  { y: 415, waves: [[22, 0.0052, 0.4], [10, 0.0131, 2.1], [3, 0.031, 0.3]], at: 0.18, pines: 0, pineHeight: 0 },
  { y: 455, waves: [[20, 0.0044, 2.6], [9, 0.0117, 0.2], [3, 0.036, 1.3]], at: 0.42, pines: 0, pineHeight: 0 },
  { y: 505, waves: [[18, 0.0049, 5.1], [8, 0.0143, 1.7]], at: 0.64, pines: 46, pineHeight: 36 },
  { y: 560, waves: [[16, 0.0041, 3.4], [7, 0.0127, 4.4]], at: 0.84, pines: 34, pineHeight: 42 },
  { y: 625, waves: [[13, 0.0046, 1.1], [5, 0.0151, 0.6]], at: 1, pines: 18, pineHeight: 52 },
];
const CABIN = { ridge: 3, x: 170 };

const heightAt = (ridge: Ridge, x: number) => ridge.y + ridge.waves.reduce((sum, [a, f, p]) => sum + a * Math.sin(x * f + p), 0);

function addPine(path: Path2D, x: number, y: number, h: number) {
  const w = h * 0.2;
  path.moveTo(x, y - h);
  path.lineTo(x + w * 0.55, y - h * 0.58);
  path.lineTo(x + w * 0.28, y - h * 0.58);
  path.lineTo(x + w * 0.8, y - h * 0.3);
  path.lineTo(x + w * 0.45, y - h * 0.3);
  path.lineTo(x + w, y);
  path.lineTo(x - w, y);
  path.lineTo(x - w * 0.45, y - h * 0.3);
  path.lineTo(x - w * 0.8, y - h * 0.3);
  path.lineTo(x - w * 0.28, y - h * 0.58);
  path.lineTo(x - w * 0.55, y - h * 0.58);
  path.closePath();
}

function ridgePaths(ridge: Ridge): { hill: Path2D; pines: Path2D } {
  const hill = new Path2D();
  hill.moveTo(LEFT, H + 600);
  for (let x = LEFT; x <= RIGHT; x += 6) hill.lineTo(x, heightAt(ridge, x));
  hill.lineTo(RIGHT, H + 600);
  hill.closePath();

  // Pines stand in loose groups at the sides
  const pines = new Path2D();
  const side = () => (random() < 0.5 ? LEFT + random() * (CLEAR.from - LEFT) : CLEAR.to + random() * (RIGHT - CLEAR.to));
  const groups = Array.from({ length: 8 }, side);
  for (let i = 0; i < ridge.pines; i++) {
    const x = groups[Math.floor(random() * groups.length)] + (random() + random() - 1) * 110;
    const h = ridge.pineHeight * (0.65 + random() * 0.7);
    const inCaption = x > CLEAR.from - 15 && x < CLEAR.to + 15;
    const atCabin = ridge === RIDGES[CABIN.ridge] && Math.abs(x - CABIN.x) < 48;
    if (!inCaption && !atCabin) addPine(pines, x, heightAt(ridge, x) + 4, h);
  }
  return { hill, pines };
}
const PATHS = RIDGES.map(ridgePaths);

const CABIN_Y = heightAt(RIDGES[CABIN.ridge], CABIN.x) + 6;
const cabin = new Path2D();
cabin.rect(CABIN.x - 24, CABIN_Y - 26, 48, 30);
cabin.moveTo(CABIN.x - 32, CABIN_Y - 24);
cabin.lineTo(CABIN.x, CABIN_Y - 48);
cabin.lineTo(CABIN.x + 32, CABIN_Y - 24);
cabin.closePath();
cabin.rect(CABIN.x + 12, CABIN_Y - 48, 7, 18);

function drawRidge(ctx: CanvasRenderingContext2D, sky: Sky, i: number) {
  ctx.fillStyle = toCss(mix(sky[6], sky[9], RIDGES[i].at));
  ctx.fill(PATHS[i].hill);
  ctx.fill(PATHS[i].pines);
}

/** The ridge on the horizon. Loco comes up between this one and the rest. */
export function drawFarRidge(ctx: CanvasRenderingContext2D, sky: Sky) {
  drawRidge(ctx, sky, 0);
}

/** The hills in front, their pines and the cabin. `lamp` lights its windows, 0 to 1. */
export function drawNearRidges(ctx: CanvasRenderingContext2D, sky: Sky, lamp: number) {
  for (let i = 1; i < RIDGES.length; i++) {
    drawRidge(ctx, sky, i);
    if (i !== CABIN.ridge) continue;
    const [L, a, b] = sky[9];
    ctx.fillStyle = toCss([L * 0.8, a * 0.8, b * 0.8]);
    ctx.fill(cabin);
    ctx.fillStyle = toCss(mix(sky[9], LAMP, lamp));
    ctx.fillRect(CABIN.x - 13, CABIN_Y - 19, 11, 11);
    ctx.fillRect(CABIN.x + 3, CABIN_Y - 19, 11, 11);
  }
}
