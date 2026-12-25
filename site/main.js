/**
 * The site's opening screen: the README demo's landscape, with the app's real pill and panel over
 * it. Loco starts as the sun and leaps into the pill, and from then on the sky follows its timer.
 */
import { BOT_AVATAR_OVERSCAN, BOT_AVATAR_RISE, autoInk, botAvatarPresets, botAvatarShapes, drawBotAvatarFrame, restPose } from "bot-avatars";
import { SKIES, drawBack, drawCat, drawFront, toCss, toLab } from "../scripts/demo/world.js";

const $ = (id) => document.getElementById(id);
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const touch = matchMedia("(hover: none)").matches;
const pill = $("pill");
const popover = $("popover");
const app = (frame) => frame.contentWindow?.__locus;
const ready = (frame) => Boolean(app(frame) && frame.contentDocument.querySelector("#root")?.children.length);

const clamp = (v) => Math.min(1, Math.max(0, v));
const inOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// ── Layout: the landscape covers the screen and stands on its bottom edge ──
const W = 1200;
const H = 675;
const view = { w: 0, h: 0, s: 1, x: 0, y: 0, dpr: 1, pillS: 1, popS: 1 };
const layers = ["back", "loco", "front", "flyer"].map($);
const [back, locoLayer, front, flyer] = layers.map((el) => el.getContext("2d"));
/** Loco on the horizon, in page pixels, with his eyes above the hill. */
const home = { x: 0, y: 0, size: 0 };

function layout() {
  const hero = $("hero");
  view.w = hero.clientWidth;
  view.h = hero.clientHeight;
  view.dpr = Math.min(2, devicePixelRatio);
  view.s = Math.max(view.w / W, view.h / H);
  view.x = (view.w - W * view.s) / 2;
  view.y = view.h - H * view.s;
  for (const el of layers) {
    el.width = view.w * view.dpr;
    el.height = (el.id === "flyer" ? innerHeight : view.h) * view.dpr;
  }
  home.size = Math.min(310 * view.s, view.w * 0.62);
  home.x = view.w / 2;
  home.y = view.y + 524 * view.s - home.size * (view.w < 700 ? 0.25 : 0.19);
  Object.assign($("wake").style, { left: `${home.x - home.size * 0.42}px`, top: `${home.y - home.size * 0.42}px`, width: `${home.size * 0.84}px`, height: `${home.size * 0.6}px` });

  view.pillS = Math.min(1.6, Math.max(1.25, innerWidth / 900), (innerWidth - 8) / 340);
  view.popS = Math.min(1.1, innerWidth / 420, (innerHeight - 40 * view.pillS) / 572);
  pill.style.transform = `translateX(${-170 * view.pillS}px) scale(${view.pillS})`;
  popover.style.transform = `translate(${-224 * view.popS}px, ${42 * view.pillS}px) scale(${view.popS})`;

  // Below a readable size the window is cut off at the side instead
  const box = $("window");
  const scale = Math.max(0.62, box.clientWidth / 1112);
  box.style.height = `${720 * scale}px`;
  $("dashboard").style.transform = `scale(${scale})`;
  dirty = true;
}

// ── The sky ──
const place = { zoom: 1, panX: 0, panY: 0, glowX: 600, glowY: 524, glowR: 0.74, stars: 0, lamp: 0 };
let skyName = "dawn";
let land = { ...place, sky: SKIES.dawn.map(toLab) };
let before = null;
let waveStart = 0;
const WAVE_MS = 1200;

function sky(name) {
  if (name === skyName) return;
  skyName = name;
  before = calm.matches ? null : land;
  land = { ...place, sky: SKIES[name].map(toLab) };
  waveStart = performance.now();
  document.documentElement.style.setProperty("--ground", toCss(land.sky[9]));
  dirty = true;
}

function drawLand(now) {
  // From the pill to past the furthest corner
  const from = { x: W / 2, y: (26 * view.pillS - view.y) / view.s };
  const p = clamp((now - waveStart) / WAVE_MS);
  const r = 1420 * (0.25 * p + 0.75 * p * p);
  if (p >= 1) before = null;
  for (const [ctx, paint] of [[back, drawBack], [front, drawFront]]) {
    const k = view.s * view.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(k, 0, 0, k, view.x * view.dpr, view.y * view.dpr);
    if (before) paint(ctx, before.sky, before);
    ctx.save();
    if (before) {
      ctx.beginPath();
      ctx.arc(from.x, from.y, r, 0, 7);
      ctx.clip();
      if (ctx === front) ctx.clearRect(-W, -H, W * 3, H * 3);
    }
    paint(ctx, land.sky, land);
    ctx.restore();
    if (before && ctx === front) {
      ctx.lineWidth = 14;
      ctx.strokeStyle = toCss(land.sky[1]);
      ctx.beginPath();
      ctx.arc(from.x, from.y, r, 0, 7);
      ctx.stroke();
    }
  }
}

// ── Loco, drawn as the pill draws him ──
const PEARL = "#DCE2F2";
const preset = botAvatarPresets.circle;
const look = {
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
/** home: on the horizon · leaping · pill: the pill's own Loco has taken over */
let where = "home";
let leapStart = 0;
let blinkAt = performance.now() + 1800;
const eyes = { x: 0, y: 0, toX: 0, toY: 0 };
const CROUCH_MS = 240;
const LEAP_MS = 900;

function drawLoco(ctx, x, y, size, pose) {
  const middle = (size * BOT_AVATAR_OVERSCAN) / 2;
  ctx.setTransform(view.dpr, 0, 0, view.dpr, (x - middle) * view.dpr, (y - middle - size * BOT_AVATAR_RISE) * view.dpr);
  drawBotAvatarFrame(ctx, size, pose, look);
}
const wipe = (ctx) => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
};

/** Where the pill draws its own, in page pixels. */
function pillLoco() {
  const c = pill.contentDocument.querySelector("canvas");
  const box = pill.getBoundingClientRect();
  if (!c) return { x: box.left + box.width / 2, y: 20 };
  const r = c.getBoundingClientRect();
  return { x: box.left + (r.left + r.width / 2) * view.pillS, y: box.top + (r.top + r.height / 2) * view.pillS };
}

function drawBot(now) {
  wipe(locoLayer);
  wipe(flyer);
  if (where === "pill") return;
  const pose = restPose("default");
  if (where === "home") {
    const b = clamp((now - blinkAt) / 170);
    if (b >= 1) blinkAt = now + 2200 + Math.random() * 2600;
    pose.blinkL = pose.blinkR = b < 1 ? Math.sin(b * Math.PI) : 0;
    pose.lookX = eyes.x;
    pose.lookY = eyes.y;
    drawLoco(locoLayer, home.x, home.y, home.size, pose);
    return;
  }
  const t = now - leapStart;
  if (t < CROUCH_MS) {
    const k = Math.sin((t / CROUCH_MS) * Math.PI);
    pose.sy = 1 - 0.14 * k;
    pose.sx = 1 + 0.08 * k;
    pose.lookY = -3 * k;
    drawLoco(locoLayer, home.x, home.y + home.size * 0.04 * k, home.size, pose);
    return;
  }
  const p = clamp((t - CROUCH_MS) / LEAP_MS);
  const end = pillLoco();
  const e = 1 - (1 - p) ** 1.7;
  const pull = Math.sin(Math.PI * Math.min(1, p * 1.25));
  pose.yaw = 2 * Math.PI * inOut(Math.min(1, p * 1.08));
  pose.sy = 1 + 0.13 * pull;
  pose.sx = 1 - 0.08 * pull;
  const top = $("hero").getBoundingClientRect().top;
  const x = home.x + (end.x - home.x) * (0.35 * p + 0.65 * inOut(p));
  const y = home.y + top + (end.y - home.y - top) * e - 160 * p * (1 - p);
  drawLoco(p < 0.12 ? locoLayer : flyer, x, y, home.size + (16 * view.pillS - home.size) * inOut(p), pose);
  if (p > 0.3 && !letters[0].loose) scatter();
  if (p > 0.45) hold();
  if (p >= 1) landed();
}

// ── The title, which he goes straight through ──
const letters = [..."Locus"].map((ch) => {
  const el = document.createElement("span");
  el.textContent = ch;
  el.ariaHidden = "true";
  $("word").append(el);
  return { el, x: 0, y: 0, r: 0, vx: 0, vy: 0, vr: 0, loose: false };
});
function scatter() {
  const throws = [[-330, -640, -200], [-190, -900, -150], [40, -1180, 120], [230, -900, 170], [360, -640, 220]];
  letters.forEach((l, i) => Object.assign(l, { loose: true, vx: throws[i][0], vy: throws[i][1], vr: throws[i][2] }));
}
function dropLetters(dt) {
  for (const l of letters) {
    if (!l.loose) continue;
    l.vy += 3000 * dt;
    l.x += l.vx * dt;
    l.y += l.vy * dt;
    l.r += l.vr * dt;
    l.el.style.transform = `translate(${l.x}px, ${l.y}px) rotate(${l.r}deg)`;
    if (l.y > view.h) {
      l.loose = false;
      l.el.style.visibility = "hidden";
    }
  }
}

// ── From the horizon into the pill ──
/** The pill keeps its Loco out of sight until this one has landed. */
const hideBot = (on) => {
  const doc = pill.contentDocument;
  let style = doc.getElementById("site");
  if (!style) {
    style = doc.createElement("style");
    style.id = "site";
    doc.head.append(style);
  }
  style.textContent = on ? "canvas { opacity: 0 }" : "";
};
let hovered = false;
let shownOpen = null;
/** Idle, the pill would shrink to a notch. Here it stays open, so it can be found. */
function hold() {
  const open = where !== "home" && (hovered || touch || snap.phase === "idle");
  if (open === shownOpen) return;
  shownOpen = open;
  app(pill).hover(open);
}
function wake(then) {
  if (where !== "home" || !ready(pill)) return;
  afterLanding = then;
  $("wake").hidden = true;
  $("tagline").style.opacity = 0;
  $("buttons").classList.add("away");
  scrollTo({ top: 0 });
  leapStart = performance.now();
  where = "leaping";
  if (calm.matches) {
    $("title").classList.add("away");
    hold();
    landed();
  }
}
let afterLanding = null;
function landed() {
  where = "pill";
  hideBot(false);
  $("title").ariaHidden = "true";
  $("buttons").classList.remove("away");
  if (!calm.matches) pill.animate([{ translate: "0 -8px" }, { translate: "0 0" }], { duration: 380, easing: "cubic-bezier(0.34, 1.7, 0.6, 1)" });
  dirty = true;
  told = "";
  tell();
  afterLanding?.();
}

// ── What the timer is doing ──
let snap = { phase: "idle" };
let open = false;
let video = 0;
let told = "";
const run = (cmd, args = {}) => pill.contentWindow.__TAURI_INTERNALS__.invoke(cmd, args);
const start = () => run("start_focus", {});
const watch = () => {
  video = performance.now();
  $("video").classList.add("on");
  app(pill).timer({ currentAppClassification: "distracting" });
};
const stopWatching = () => {
  video = 0;
  $("video").classList.remove("on");
  app(pill).timer({ currentAppClassification: "focused" });
};
const nearEnd = () => {
  const total = snap.plannedSec ?? 1500;
  if (video) stopWatching();
  if (snap.remainingSec === null) return run("start_break_now");
  app(pill).timer({ elapsedSec: total - 3, remainingSec: 3 });
};
const think = () => {
  pill.contentWindow.focus();
  app(pill).capture();
};

const SCENES = {
  idle: { sky: "dawn", line: "Press play to start.", buttons: [["Start focusing", start]] },
  ready: { sky: "dawn", line: "Break’s over. Ready for the next round?", buttons: [["Start focusing", start]] },
  focus: { sky: "focus", line: "Loco keeps you company while you focus.", buttons: [["Play a cat video", watch], ["Save a thought", think], ["Skip to the end", nearEnd]] },
  drift: { sky: "drift", line: "It notices when you drift.", buttons: [["Close the video", stopWatching]] },
  gold: { sky: "gold", line: "Past zero, it keeps counting.", buttons: [["Take a break", () => run("start_break_now")], ["Save a thought", think]] },
  rest: { sky: "rest", line: "Enjoy the break.", buttons: [["Open the panel", () => site.panel(true)], ["Skip to the end", nearEnd]] },
  paused: { sky: null, line: "Loco waits while you’re paused.", buttons: [["Carry on", () => run("toggle_pause")]] },
};
function sceneName() {
  if (snap.phase === "paused") return "paused";
  if (snap.phase === "overtimeFocus") return "gold";
  if (snap.phase === "runningBreak") return "rest";
  if (snap.phase === "idle") return snap.breakComplete ? "ready" : "idle";
  return snap.currentAppClassification === "distracting" ? "drift" : "focus";
}
function tell() {
  if (where !== "pill") return;
  // Stopped or paused from the pill, with the video still on
  if (video && snap.phase !== "runningFocus") stopWatching();
  hold();
  const name = sceneName();
  if (name === told) return;
  told = name;
  const scene = SCENES[name];
  if (scene.sky) sky(scene.sky);
  const line = $("line");
  line.textContent = scene.line;
  line.classList.remove("arrive");
  void line.offsetWidth;
  line.classList.add("arrive");
  const row = $("buttons");
  const hadFocus = row.contains(document.activeElement);
  row.replaceChildren(
    ...scene.buttons.map(([label, act]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.onclick = act;
      return b;
    }),
  );
  if (hadFocus) row.firstElementChild?.focus({ preventScroll: true });
}

const site = {
  backend: () => pill.contentWindow?.__TAURI_INTERNALS__?.invoke,
  /** Opens or closes the panel; without an argument, the other one. */
  panel(next = !open) {
    if (next !== open) {
      open = next;
      document.body.classList.toggle("open", open);
      popover.tabIndex = open ? 0 : -1;
      const instant = calm.matches;
      app(popover)?.popover(open, instant);
      app(pill)?.popover(open, instant);
    }
    return open;
  },
  analytics() {
    site.panel(false);
    $("analytics").scrollIntoView();
  },
  /** Everything the pill's backend sends. */
  heard(event, payload) {
    if (event !== "locus:pill-hover" && event !== "locus:popover-visibility") {
      void popover.contentWindow?.__TAURI_INTERNALS__?.invoke("plugin:event|emit", { event, payload });
    }
    if (event === "locus:timer-state") {
      snap = payload;
      tell();
    }
  },
};
window.locusSite = site;

// ── Pointer ──
addEventListener("pointermove", (e) => {
  const x = (e.clientX - home.x) / (view.w / 2);
  const y = (e.clientY - home.y) / (view.h / 2);
  eyes.toX = Math.max(-4, Math.min(4, x * 6));
  eyes.toY = Math.max(-3, Math.min(3, y * 4));
});
addEventListener("pointerdown", () => open && site.panel(false));
addEventListener("keydown", (e) => e.key === "Escape" && open && site.panel(false));
addEventListener("resize", layout);
// The panel belongs to the opening screen; the timer comes along
addEventListener("scroll", () => open && scrollY > view.h * 0.4 && site.panel(false), { passive: true });
$("wake").onclick = () => wake();
$("try").onclick = () => wake();

/** The app hit-tests the cursor in Rust; here the pill's own box does it. */
function watchPill() {
  const doc = pill.contentDocument;
  const over = (e) => {
    const r = doc.querySelector("#root > div > div")?.getBoundingClientRect();
    hovered = Boolean(r && e.clientX >= r.left - 6 && e.clientX <= r.right + 6 && e.clientY <= r.bottom + 6);
    if (hovered && where === "home") wake();
    hold();
  };
  doc.addEventListener("pointermove", over);
  doc.addEventListener("pointerdown", over);
  doc.documentElement.addEventListener("pointerleave", () => {
    hovered = false;
    hold();
  });
}

// ── Frames, drawn only while something moves ──
let dirty = true;
let last = performance.now();
const cat = $("cat").getContext("2d");
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (scrollY < view.h && (dirty || before)) {
    dirty = false;
    drawLand(now);
    if (where === "pill") drawBot(now);
  }
  eyes.x += (eyes.toX - eyes.x) * Math.min(1, dt * 9);
  eyes.y += (eyes.toY - eyes.y) * Math.min(1, dt * 9);
  if (where === "leaping" || (where === "home" && scrollY < view.h)) drawBot(now);
  dropLetters(dt);
  if (video) {
    // He has more than one glass
    const t = (now - video) / 1000;
    cat.setTransform(2, 0, 0, 2, 0, 0);
    drawCat(cat, calm.matches ? 0.5 : t % 4);
    $("video").querySelector("b").style.width = `${Math.min(100, 20 + t * 0.6)}%`;
  }
}

layout();
requestAnimationFrame(frame);
const waiting = setInterval(() => {
  if (!ready(pill) || !ready(popover)) return;
  clearInterval(waiting);
  hideBot(true);
  app(pill).settings({ pillDeadlineIndicator: false });
  app(popover).popover(false, true);
  watchPill();
  document.body.dataset.ready = "";
}, 60);
