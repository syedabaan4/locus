/**
 * Films the README demo: plays film.mjs on scripts/demo/stage.html in headless Edge and encodes
 * docs/demo.gif, plus scripts/demo/out/demo.mp4 at full quality to upload through GitHub's editor.
 *
 *   pnpm dev                      (in another terminal)
 *   node scripts/demo/record.mjs
 *
 * Time on the stage is virtual (clock.js), so every frame is exact however slowly it is drawn, and
 * several browsers can each film a part. Needs Microsoft Edge (ships with Windows 11) and ffmpeg
 * (winget install Gyan.FFmpeg). Set FFMPEG if it isn't on PATH, and DEMO_URL if the dev server
 * isn't on localhost:1420.
 *
 *   --stills        one picture per scene, no film
 *   --every 10      only every tenth frame, for a quick look
 *   --encode        encode the frames already in out/
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { film } from "./film.mjs";
import { encodeGif } from "./gif.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out");
const FRAMES = join(OUT, "frames");
const GIF = join(HERE, "..", "..", "docs", "demo.gif");
const BASE = process.env.DEMO_URL ?? "http://localhost:1420";
const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
const FPS = 25;
const FRAME_MS = 1000 / FPS;

const flag = (name) => process.argv.includes(`--${name}`);
const option = (name, fallback) => (flag(name) ? Number(process.argv[process.argv.indexOf(`--${name}`) + 1]) : fallback);
const WORKERS = option("workers", 3);
const EVERY = option("every", 1);

const pad = (n) => String(n).padStart(5, "0");
const DONE = Symbol("done");

/** Plays the film, filming the frames for which `wanted(n)` is true, and stops before `end`. */
async function play({ page, cdp }, { wanted, end = Infinity, onMark }) {
  let frame = 0;
  const call = (fn, ...args) => page?.evaluate(([f, a]) => window.stage[f](...a), [fn, args]);
  const shoot = async (file) => {
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
    writeFileSync(file, Buffer.from(data, "base64"));
  };
  let owed = 0;
  const run = async (ms) => {
    owed += ms / FRAME_MS;
    let n = Math.round(owed);
    owed -= n;
    let skip = 0;
    for (; n > 0; n--) {
      if (frame >= end) throw DONE;
      skip++;
      if (page && wanted(frame)) {
        await call("frames", skip);
        skip = 0;
        await shoot(join(FRAMES, `${pad(frame)}.png`));
      }
      frame++;
    }
    if (skip) await call("frames", skip);
  };
  const moveTo = async (p, ms) => {
    if (!page) return run(ms);
    await call("to", { curX: p.x, curY: p.y }, ms, "inOut");
    await run(ms);
    await page.mouse.move(p.x, p.y);
  };
  const press = async () => {
    await call("to", { press: 1 }, 60);
    await run(80);
    await call("to", { press: 0 }, 140);
  };
  const stage = new Proxy({}, {
    get: (_, name) => {
      if (name === "press") return press;
      return (...args) => call(name, ...args) ?? { x: 0, y: 0 };
    },
  });
  const click = async (name, selector, text, ms) => {
    await moveTo(await stage.locate(name, selector, text), ms);
    // It may have moved in the meantime
    const at = await stage.locate(name, selector, text);
    await run(80);
    await press();
    await page?.mouse.click(at.x, at.y);
    await call("blur");
  };
  /** Drags one element onto another's place, a mouse move per frame. */
  const drag = async (name, selector, text, onto, ms) => {
    await moveTo(await stage.locate(name, selector, text), 420);
    const from = await stage.locate(name, selector, text);
    const to = await stage.locate(name, selector, onto);
    await call("to", { press: 1 }, 60);
    await page?.mouse.down();
    await run(120);
    const steps = Math.round(ms / FRAME_MS);
    for (let i = 1; i <= steps; i++) {
      const p = i / steps;
      const y = from.y + (to.y - from.y) * (p * p * (3 - 2 * p));
      await call("to", { curY: y }, 1);
      await page?.mouse.move(from.x, y);
      await run(FRAME_MS);
    }
    await run(120);
    await call("to", { press: 0 }, 140);
    await page?.mouse.up();
    await run(FRAME_MS);
  };
  const type = async (text, ms) => {
    for (const ch of text) {
      await page?.keyboard.type(ch);
      await run(ch === " " ? ms * 1.5 : ms);
    }
  };
  const mark = (name) => onMark?.(name, frame);
  try {
    await film({ stage, run, click, drag, moveTo, type, press: (key) => page?.keyboard.press(key), mark });
  } catch (e) {
    if (e !== DONE) throw e;
  }
  return frame;
}

async function open() {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({ viewport: { width: 1200, height: 675 }, deviceScaleFactor: 2 });
  await context.addInitScript({ path: join(HERE, "clock.js") });
  // The camera zooms in on the pill, so its canvas needs the pixels for that
  await context.addInitScript(() => {
    if (location.pathname === "/pill.html") Object.defineProperty(window, "devicePixelRatio", { value: 8 });
    // Only the pill counts: the others copy its timer, and their own would tick at another moment
    if (/^\/(popover|dashboard)\.html$/.test(location.pathname)) {
      const every = window.setInterval;
      window.setInterval = (fn, ms, ...rest) => (ms === 1000 && String(fn).includes("overtimeFocus") ? 0 : every(fn, ms, ...rest));
    }
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error("page:", e.message));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("404") && console.error("console:", m.text()));
  await page.goto(`${BASE}/scripts/demo/stage.html`, { waitUntil: "commit" });
  await page.waitForFunction(() => window.stage?.ready(), null, { timeout: 60_000, polling: 100 }).catch(async (e) => {
    throw new Error(`the stage did not load: ${e.message}`);
  });
  await page.evaluate(() => window.stage.setup());
  return { browser, page, cdp: await context.newCDPSession(page) };
}

if (!flag("encode")) {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });
  const marks = [];
  const total = await play({}, { wanted: () => false, onMark: (name, frame) => marks.push({ name, frame }) });
  console.log(`${total} frames, ${(total / FPS).toFixed(1)} s`);
  console.log(marks.map((m) => `${m.name} ${(m.frame / FPS).toFixed(1)}`).join(" · "));

  const t0 = Date.now();
  // The first page makes Vite bundle what the stage needs, and the others can then load at once
  const first = await open();
  const part = Math.ceil(total / WORKERS);
  await Promise.all(
    Array.from({ length: WORKERS }, async (_, i) => {
      const [from, to] = [i * part, Math.min(total, (i + 1) * part)];
      const window = i === 0 ? first : await open();
      const scene = (n) => marks.some((m) => n === Math.max(0, m.frame - 1));
      try {
        await play(window, { wanted: (n) => n >= from && n < to && (flag("stills") ? scene(n) : n % EVERY === 0), end: to });
      } finally {
        await window.browser.close();
        console.log(`part ${i + 1} of ${WORKERS}: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      }
    }),
  );
  console.log(`filmed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

if (!flag("stills") && EVERY === 1) {
  const ff = (args) => execFileSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
  const mp4 = join(OUT, "demo.mp4");
  const t0 = Date.now();
  await Promise.all([
    encodeGif({ ffmpeg: FFMPEG, input: join(FRAMES, "%05d.png"), count: readdirSync(FRAMES).length, width: option("width", 1200), fps: FPS, out: GIF, workers: 8 }),
    new Promise((resolve) => {
      ff(["-framerate", String(FPS), "-i", join(FRAMES, "%05d.png"), "-vf", "scale=1920:-2:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-crf", "17", "-preset", "medium", "-movflags", "+faststart", mp4]);
      resolve();
    }),
  ]);
  const mb = (p) => `${(statSync(p).size / 1024 / 1024).toFixed(1)} MB`;
  console.log(`${GIF} ${mb(GIF)} · ${mp4} ${mb(mp4)} · encoded in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
