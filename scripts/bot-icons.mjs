// Draws the phone notification's bot pictures with bot-avatars, so they match the pill's bot.
// Run from the repo root: node scripts/bot-icons.mjs
// It needs Edge, whose canvas does the drawing.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const res = join(root, "mobile/modules/locus-native/android/src/main/res");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
// esbuild comes with Vite
const vite = createRequire(import.meta.url).resolve("vite/package.json");
const esbuild = createRequire(vite)("esbuild");

const page = `
import { BOT_AVATAR_OVERSCAN, BOT_AVATAR_RISE, autoInk, botAvatarPresets, botAvatarShapes, drawBotAvatarFrame, restPose } from "bot-avatars";
const preset = botAvatarPresets.circle;
const canvas = (px) => Object.assign(document.createElement("canvas"), { width: px, height: px }).getContext("2d", { willReadFrequently: true });

// Slanted eyelids in the body's colour. The library has no angry face, and level lids look sad at this size.
function glare(ctx) {
  const n = ctx.canvas.width, img = ctx.getImageData(0, 0, n, n).data;
  const isEye = (x, y) => { const i = (y * n + x) * 4; return img[i + 3] > 250 && img[i] < 110; };
  const boxes = [[0, n / 2], [n / 2, n]].map(([from, to]) => {
    let [l, r, t, b] = [n, 0, n, 0];
    for (let y = 0; y < n; y++) for (let x = from; x < to; x++) if (isEye(x, y)) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
    return [l, r, t, b];
  });
  const i = (Math.round((boxes[0][2] + boxes[0][3]) / 2) * n + n / 2) * 4;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "rgb(" + img.slice(i, i + 3).join() + ")";
  boxes.forEach(([l, r, t, b], right) => {
    const pad = n * 0.02, inner = t + (b - t) * 0.6, outer = t;
    ctx.beginPath();
    for (const [x, y] of [[l - pad, t - pad], [r + pad, t - pad], [r + pad, right ? outer : inner], [l - pad, right ? inner : outer]]) ctx.lineTo(x, y);
    ctx.fill();
  });
}

function draw({ mood, color, px, fill, face }) {
  const pose = { ...restPose(mood === "resting" ? "sleeping" : "default") };
  if (mood === "angry") Object.assign(pose, { yaw: 0, pitch: -0.2, lookX: 0, lookY: -1.2, sx: 1.05, sy: 0.96, blinkL: 0.1, blinkR: 0.1 });
  let big = canvas(px * 8);
  const size = px * 8 * fill, at = (px * 8 - size * BOT_AVATAR_OVERSCAN) / 2;
  big.setTransform(1, 0, 0, 1, at, at - size * BOT_AVATAR_RISE);
  drawBotAvatarFrame(big, size, pose, { path: new Path2D(botAvatarShapes.circle), face: "eyes", faceX: preset.faceX, faceY: preset.faceY, faceScale: preset.faceScale * face, color, ink: autoInk(color), shading: "crisp", theme: "dark" });
  if (mood === "angry") glare(big);
  // By halves, as in PillBot.tsx, so no pixel is skipped
  for (let s = px * 4; s >= px; s /= 2) { const half = canvas(s); half.drawImage(big.canvas, 0, 0, s, s); big = half; }
  return big.canvas.toDataURL("image/png");
}
document.body.textContent = JSON.stringify(JOBS.map((job) => [job.file, draw(job)]));
`;

// Pearl nearly disappears on a light notification, so it is darker there. All at xxxhdpi, 4 px to a dp.
const themes = [
  { dir: "drawable-xxxhdpi", pearl: "#AEB8D2", red: "#E5484D" },
  { dir: "drawable-night-xxxhdpi", pearl: "#DCE2F2", red: "#F86B6F" },
];
const jobs = themes.flatMap(({ dir, pearl, red }) => [
  { file: `${dir}/bot_awake.png`, mood: "awake", color: pearl, px: 80, fill: 0.94, face: 1.35 },
  { file: `${dir}/bot_resting.png`, mood: "resting", color: pearl, px: 80, fill: 0.94, face: 1.35 },
  { file: `${dir}/bot_angry.png`, mood: "angry", color: red, px: 80, fill: 0.92, face: 1.35 },
  { file: `${dir}/bot_angry_large.png`, mood: "angry", color: red, px: 192, fill: 0.86, face: 1.2 },
]);

const { outputFiles } = await esbuild.build({
  stdin: { contents: page, resolveDir: root },
  define: { JOBS: JSON.stringify(jobs) },
  bundle: true, minify: true, write: false, format: "iife",
});
const tmp = mkdtempSync(join(tmpdir(), "bot-icons-"));
try {
  const html = join(tmp, "page.html");
  writeFileSync(html, `<!doctype html><meta charset="utf-8"><body><script>${outputFiles[0].text.replace(/<\/script/g, "<\\/script")}</script>`);
  const dom = execFileSync(edge, ["--headless=new", "--disable-gpu", `--user-data-dir=${join(tmp, "profile")}`, "--dump-dom", pathToFileURL(html).href], { encoding: "utf8", maxBuffer: 1 << 26, timeout: 45_000, stdio: ["ignore", "pipe", "ignore"] });
  const images = JSON.parse(dom.slice(dom.lastIndexOf("[["), dom.lastIndexOf("]]") + 2));
  for (const [file, url] of images) {
    mkdirSync(join(res, file, ".."), { recursive: true });
    writeFileSync(join(res, file), Buffer.from(url.split(",")[1], "base64"));
    console.log(file);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
