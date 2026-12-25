/**
 * The demo's landscape: a banded sky around a glow on the horizon, ridges, pines and a cabin.
 * Flat colours only, on purpose. A GIF has 256 colours a frame, and flat bands stay clean and
 * small where a gradient would turn to noise.
 */
const W = 1200;
const H = 675;

// Ten bands from the glow outwards. Dawn is the app icon's own sky; the others follow the timer's
// colours: green in focus, red when distracted, amber in overtime, blue on a break.
export const SKIES = {
  dawn: ["#ffdcb4", "#f6bd95", "#e39a7d", "#b87a80", "#8f6285", "#665080", "#45417a", "#30305f", "#1f2148", "#141531"],
  focus: ["#d6f5dc", "#a0e3bf", "#62c9a0", "#3da58d", "#2b8079", "#226368", "#1b4b58", "#163848", "#112938", "#0d1c29"],
  drift: ["#ffc0a6", "#ff917d", "#f2635f", "#c9454f", "#983246", "#6e263d", "#4e1d35", "#37172d", "#261126", "#180b1b"],
  gold: ["#fff0c0", "#ffd98a", "#fac053", "#e59743", "#c2703d", "#95503d", "#6c3c3d", "#4a2b39", "#301f31", "#1d1526"],
  rest: ["#d9f1ff", "#a6daf8", "#68c8f4", "#499ad2", "#3a74ae", "#2f578c", "#26416e", "#1d2f55", "#152040", "#0e152c"],
  night: ["#6f7dc4", "#5463a8", "#404d8c", "#313c74", "#262f60", "#1d254e", "#161c3e", "#111630", "#0d1024", "#090b19"],
};

// ── OKLab, so the sky doesn't go grey between two colours ──
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
export function toLab(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
export function toCss([L, a, b]) {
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
export const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

const RINGS = [168, 222, 286, 362, 452, 558, 684, 834, 1015];

let seed = 7;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const STARS = Array.from({ length: 74 }, () => ({ x: rnd() * W, y: rnd() ** 1.35 * 430, r: 0.7 + rnd() * 1.1, a: 0.35 + rnd() * 0.65 }));

/** Far to near. `at` is how dark it is: 0 the sky just above the horizon, 1 the darkest band. */
const RIDGES = [
  { y: 470, waves: [[26, 0.0052, 0.4], [12, 0.0131, 2.1], [4, 0.031, 0.3]], at: 0.18, depth: 0.25, pines: 0 },
  { y: 520, waves: [[24, 0.0044, 2.6], [11, 0.0117, 0.2], [3, 0.036, 1.3]], at: 0.4, depth: 0.45, pines: 0 },
  { y: 566, waves: [[22, 0.0049, 5.1], [9, 0.0143, 1.7]], at: 0.6, depth: 0.7, pines: 34 },
  { y: 612, waves: [[20, 0.0041, 3.4], [8, 0.0127, 4.4]], at: 0.8, depth: 1, pines: 26 },
  { y: 655, waves: [[14, 0.0046, 1.1], [6, 0.0151, 0.6]], at: 1, depth: 1.5, pines: 0 },
];
const heightAt = (r, x) => r.y + r.waves.reduce((sum, [a, f, p]) => sum + a * Math.sin(x * f + p), 0);
for (const r of RIDGES) {
  // Pines stand in loose groups, not evenly spaced
  const groups = Array.from({ length: 6 }, () => -60 + rnd() * (W + 120));
  r.trees = Array.from({ length: r.pines }, () => {
    const x = groups[Math.floor(rnd() * groups.length)] + (rnd() + rnd() - 1) * 120;
    return { x, h: (24 + rnd() * 26) * (0.6 + 0.5 * r.depth) };
  });
}
const CABIN_X = 236;

function pine(ctx, x, y, h) {
  const w = h * 0.4;
  ctx.moveTo(x, y - h);
  for (const [dy, dx, back] of [[0.42, 0.55, 0.28], [0.7, 0.8, 0.45], [0.94, 1, 0]]) {
    ctx.lineTo(x + (w / 2) * dx, y - h + h * dy);
    if (back) ctx.lineTo(x + (w / 2) * back, y - h + h * dy);
  }
  for (const [dy, dx, back] of [[0.94, 1, 0.45], [0.7, 0.8, 0.28], [0.42, 0.55, 0]]) {
    ctx.lineTo(x - (w / 2) * dx, y - h + h * dy);
    if (back) ctx.lineTo(x - (w / 2) * back, y - h + h * (dy - 0.24));
  }
  ctx.closePath();
}

/** Ridges from `from` up to `to`; the sun's Loco stands between two of them. */
function drawRidges(ctx, sky, s, from, to) {
  for (let i = from; i < to; i++) {
    const r = RIDGES[i];
    const z = 1 + (s.zoom - 1) * r.depth;
    ctx.save();
    ctx.translate(W / 2 - s.panX * r.depth, 420 - s.panY * r.depth);
    ctx.scale(z, z);
    ctx.translate(-W / 2, -420);
    ctx.fillStyle = toCss(mix(sky[6], sky[9], r.at));
    ctx.beginPath();
    ctx.moveTo(-300, 1200);
    for (let x = -300; x <= W + 300; x += 6) ctx.lineTo(x, heightAt(r, x));
    ctx.lineTo(W + 300, 1200);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    for (const t of r.trees) pine(ctx, t.x, heightAt(r, t.x) + 4, t.h);
    ctx.fill();
    if (i === 3) {
      ctx.fillStyle = toCss(sky[9].map((v) => v * 0.8));
      const y = heightAt(r, CABIN_X) + 6;
      const x = CABIN_X;
      ctx.beginPath();
      ctx.rect(x - 24, y - 26, 48, 30);
      ctx.moveTo(x - 32, y - 24);
      ctx.lineTo(x, y - 48);
      ctx.lineTo(x + 32, y - 24);
      ctx.rect(x + 12, y - 48, 7, 18);
      ctx.fill();
      ctx.fillStyle = toCss(mix(mix(sky[6], sky[9], 1), toLab("#ffd28a"), s.lamp));
      ctx.fillRect(x - 13, y - 19, 11, 11);
      ctx.fillRect(x + 3, y - 19, 11, 11);
    }
    ctx.restore();
  }
}

export function drawBack(ctx, sky, s) {
  ctx.fillStyle = toCss(sky[9]);
  ctx.fillRect(0, 0, W, H);
  const z = 1 + (s.zoom - 1) * 0.12;
  const gx = W / 2 + (s.glowX - W / 2) * z - s.panX * 0.1;
  const gy = s.glowY - s.panY * 0.1;
  for (let i = RINGS.length - 1; i >= 0; i--) {
    ctx.fillStyle = toCss(sky[i]);
    ctx.beginPath();
    ctx.arc(gx, gy, RINGS[i] * z * s.glowR, 0, 7);
    ctx.fill();
  }
  if (s.stars > 0.01) {
    for (const st of STARS) {
      ctx.globalAlpha = st.a * s.stars;
      ctx.fillStyle = "#dce2f2";
      ctx.beginPath();
      ctx.arc(st.x - s.panX * 0.05, st.y - s.panY * 0.05, st.r, 0, 7);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  drawRidges(ctx, sky, s, 0, 1);
}

export const drawFront = (ctx, sky, s) => drawRidges(ctx, sky, s, 1, RIDGES.length);

/** What's on: a cat, a shelf and a glass that won't be there long. `t` in seconds. */
export function drawCat(ctx, t) {
  const p = Math.min(1, Math.max(0, (t - 0.55) / 1.1));
  const push = Math.sin(Math.min(1, p * 1.6) * Math.PI);
  const fall = Math.max(0, p - 0.38) / 0.62;
  ctx.fillStyle = "#f3b562";
  ctx.fillRect(0, 0, 540, 320);
  ctx.fillStyle = "#f7c67f";
  ctx.beginPath();
  ctx.arc(200, 120, 130, 0, 7);
  ctx.fill();
  ctx.fillStyle = "#7a4a3a";
  ctx.fillRect(0, 226, 400, 14);
  // tail
  ctx.strokeStyle = "#2a2730";
  ctx.lineWidth = 17;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(128, 214);
  ctx.bezierCurveTo(60, 214, 66, 150 - 10 * Math.sin(t * 4), 92, 128 + 12 * Math.sin(t * 4));
  ctx.stroke();
  // body, head, ears
  ctx.fillStyle = "#2a2730";
  ctx.beginPath();
  ctx.ellipse(190, 178, 74, 54, 0, 0, 7);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(246, 124, 50, 44, 0, 0, 7);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(202, 108);
  ctx.lineTo(206, 58);
  ctx.lineTo(242, 84);
  ctx.moveTo(252, 84);
  ctx.lineTo(288, 58);
  ctx.lineTo(292, 110);
  ctx.fill();
  // eyes stay on the camera
  ctx.fillStyle = "#f7e08a";
  for (const x of [230, 264]) {
    ctx.beginPath();
    ctx.ellipse(x, 124, 9, 10, 0, 0, 7);
    ctx.fill();
  }
  ctx.fillStyle = "#1a181e";
  for (const x of [230, 264]) {
    ctx.beginPath();
    ctx.ellipse(x, 124, 3, 8, 0, 0, 7);
    ctx.fill();
  }
  // paw
  ctx.strokeStyle = "#2a2730";
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.moveTo(240, 196);
  ctx.lineTo(292 + 50 * push, 206 - 12 * push);
  ctx.stroke();
  // glass
  ctx.save();
  ctx.translate(362 + 44 * Math.min(1, p * 2.4) + 40 * fall, 196 + 190 * fall * fall);
  ctx.rotate(1.9 * fall + 0.12 * push);
  ctx.fillStyle = "#cfe6ee";
  ctx.beginPath();
  ctx.moveTo(-17, -28);
  ctx.lineTo(17, -28);
  ctx.lineTo(12, 30);
  ctx.lineTo(-12, 30);
  ctx.fill();
  ctx.fillStyle = "#6fb6cf";
  ctx.beginPath();
  ctx.moveTo(-15, -8);
  ctx.lineTo(15, -8);
  ctx.lineTo(12, 30);
  ctx.lineTo(-12, 30);
  ctx.fill();
  ctx.restore();
}
