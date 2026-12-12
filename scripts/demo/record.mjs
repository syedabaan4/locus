/**
 * Records the README demo: drives scripts/demo/stage.html in headless Edge,
 * captures frames over the DevTools screencast, and encodes docs/demo.gif (for the README)
 * and scripts/demo/out/demo.mp4 (full quality, to upload through GitHub's editor).
 *
 *   pnpm dev                      (in another terminal)
 *   node scripts/demo/record.mjs
 *
 * Needs Microsoft Edge (ships with Windows 11) and ffmpeg (winget install Gyan.FFmpeg).
 * Put the background image at scripts/demo/wallpaper.webp. Set FFMPEG to the ffmpeg
 * path if it isn't on PATH, and DEMO_URL if the dev server isn't on localhost:1420.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const OUT = join(HERE, "out");
const FRAMES = join(OUT, "frames");
const BASE = process.env.DEMO_URL ?? "http://localhost:1420";
const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
const STILLS = process.argv.includes("--stills");

rmSync(OUT, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 });
await page.goto(`${BASE}/scripts/demo/stage.html`);
await page.waitForFunction(() => window.stage?.ready(), null, { timeout: 30_000 });
await page.evaluate(() => window.stage.setup());
await page.waitForTimeout(1500); // fonts, first data loads

// ── helpers ─────────────────────────────────────────────────────────────────
const st = (fn, ...args) => page.evaluate(([f, a]) => window.stage[f](...a), [fn, args]);
const wait = (ms) => page.waitForTimeout(ms);
let stillIndex = 0;
let t0 = 0;
const still = async (name) => {
  if (STILLS) await page.screenshot({ path: join(OUT, `${String(++stillIndex).padStart(2, "0")}-${name}.png`) });
  else if (process.env.DEMO_TIMING) console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${name}`);
};

async function moveTo(p, ms = 700) {
  await st("moveCursor", p.x, p.y, ms);
  await page.mouse.move(p.x, p.y);
}

async function click(p, ms = 600) {
  await moveTo(p, ms);
  await wait(120);
  await st("press");
  await page.mouse.click(p.x, p.y);
  await st("blurAll");
}

const at = (frame, selector, text = null) => st("locate", frame, selector, text);
const PILL = "#root > div > div";

// ── capture ─────────────────────────────────────────────────────────────────
const frames = [];
const cdp = await page.context().newCDPSession(page);
cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
  const file = join(FRAMES, `${String(frames.length).padStart(5, "0")}.jpg`);
  writeFileSync(file, Buffer.from(data, "base64"));
  frames.push({ file, t: metadata.timestamp });
  void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
});

// Start on the whole desktop; the first scene zooms in on the notch.
await st("camera", 1, 800, 0, 800, 0, true);
await wait(300);
t0 = Date.now();
if (!STILLS) await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1600, maxHeight: 900 });

// ── scenes ──────────────────────────────────────────────────────────────────
// 1. Idle notch, hover, start a focus session
await wait(800);
await st("camera", 3.2, 800, 0, 800, 0);
await wait(1200);
await still("idle-notch");
await moveTo(await at("pill", PILL), 900);
await st("hover", true);
await wait(800);
await still("idle-hover");
await click(await at("pill", '[aria-label="Start focus"]'), 500);
await wait(1350);
await still("focus-open");

// 2. Leave: the pill tucks into its compact running state
await st("hover", false);
await moveTo({ x: 1240, y: 640 }, 800);
await wait(1200);
await still("focus-compact");

// 3. A distracting app turns the clock red
await st("timer", { currentAppClassification: "distracting", currentAppName: "YouTube" });
await wait(1300);
await still("distracted");
await st("timer", { currentAppClassification: "focused", currentAppName: "VS Code" });
await wait(550);

// 4. Time runs out: gentle overtime keeps counting
await st("timer", { remainingSec: 2, elapsedSec: 1498 });
await wait(3000);
await still("overtime");

// 5. Hover, take a break, pause and resume
await moveTo(await at("pill", PILL), 800);
await st("hover", true);
await wait(550);
await click(await at("pill", '[aria-label="Take break now"]'), 450);
await wait(1300);
await still("break");
await click(await at("pill", '[aria-label="Pause"]'), 400);
await wait(1050);
await still("paused");
await click(await at("pill", '[aria-label="Resume"]'), 300);
await wait(700);
await st("hover", false);
await moveTo({ x: 1240, y: 700 }, 700);

// 6. Zoom out and open the panel
await st("camera", 1.35, 800, 0, 800, 0);
await wait(1250); // let the 1100 ms camera move finish before measuring targets
await moveTo(await at("pill", PILL), 800);
await st("hover", true);
await wait(300);
await click(await at("pill", PILL), 200);
await st("popover", true);
await wait(1600);
await still("popover-today");
await click(await at("popover", '[role="tab"]', "Tasks"), 700);
await wait(1600);
await still("popover-tasks");
await click(await at("popover", '[role="tab"]', "Insights"), 500);
await wait(1600);
await still("popover-insights");

// 7. Close the panel, open the dashboard
await st("popover", false);
await st("hover", false);
await moveTo({ x: 1490, y: 700 }, 700);
await st("camera", 1, 800, 0, 800, 0);
await wait(700);
await st("window", true);
await wait(1600);
await still("dashboard-daily");
for (const view of ["Weekly", "Patterns"]) {
  await click(await at("dashboard", '[data-sidebar="menu-button"]', view), 700);
  await wait(1600);
  await still(`dashboard-${view.toLowerCase()}`);
}
await click(await at("dashboard", '[data-sidebar="menu-button"]', "Settings"), 700);
await wait(900);
await click(await at("dashboard", '[role="tab"][aria-label="Pill"]'), 600);
await wait(1450);
await still("settings-pill");
await wait(500);

// ── encode ──────────────────────────────────────────────────────────────────
if (STILLS) {
  await browser.close();
  console.log(`stills written to ${OUT}`);
  process.exit(0);
}
await cdp.send("Page.stopScreencast");
const endT = Date.now() / 1000;
await browser.close();

const lines = [];
frames.forEach((f, i) => {
  const next = frames[i + 1]?.t ?? Math.max(f.t + 0.5, Math.min(endT, f.t + 2));
  lines.push(`file '${f.file.replaceAll("\\", "/")}'`, `duration ${Math.max(0.001, next - f.t).toFixed(4)}`);
});
lines.push(`file '${frames.at(-1).file.replaceAll("\\", "/")}'`);
const list = join(OUT, "frames.txt");
writeFileSync(list, lines.join("\n"));

// The GIF goes in the README. GitHub only plays video uploaded through its editor,
// so the full-quality MP4 stays in out/ for that.
const docs = join(ROOT, "docs");
mkdirSync(docs, { recursive: true });
const mp4 = join(OUT, "demo.mp4");
const gif = join(docs, "demo.gif");
const ff = (args) => execFileSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });

ff(["-f", "concat", "-safe", "0", "-i", list, "-vf", "fps=30,format=yuv420p",
  "-c:v", "libx264", "-crf", "18", "-preset", "slow", "-movflags", "+faststart", mp4]);
ff(["-i", mp4, "-vf",
  // ordered dithering keeps the gradient wallpaper stable between frames, which keeps the file under 10 MB
  "fps=12,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=200:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle",
  gif]);

const mb = (p) => (statSync(p).size / 1024 / 1024).toFixed(1);
console.log(`${frames.length} frames · ${mp4} ${mb(mp4)} MB · ${gif} ${mb(gif)} MB`);
