/**
 * Everything on the demo's stage, as one object of numbers (`S`) that tweens move and `draw()`
 * puts on screen. Time comes from clock.js, so nothing here waits for a real one.
 */
import { BOT_AVATAR_OVERSCAN, BOT_AVATAR_RISE, autoInk, botAvatarPresets, botAvatarShapes, drawBotAvatarFrame, restPose } from "bot-avatars";
import { BatteryFull, ChevronDown, Eye, Minus, Pause, Play, Plus, Square, Target, Trash2, Wifi } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SKIES, drawBack, drawCat, drawFront, toCss, toLab } from "./world.js";

const $ = (id) => document.getElementById(id);
const clock = window.__clock;
const FRAME_MS = 40;
const DPR = 2;
/** The phone is drawn at its real size in dp, then a little larger. */
const PHONE = 1.2;
const windows = { pill: $("pill"), popover: $("popover"), dashboard: $("dashboard") };
const app = (name) => windows[name].contentWindow.__locus;

// ── Tweens ──────────────────────────────────────────────────────────────────
const EASE = {
  linear: (t) => t,
  in: (t) => t * t * t,
  out: (t) => 1 - (1 - t) ** 3,
  outQuint: (t) => 1 - (1 - t) ** 5,
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  wave: (t) => 0.25 * t + 0.75 * t ** 2,
  back: (t) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2,
};

const S = {
  // The desktop: its scale, where its middle is, and a bounce
  scale: 1.25, deskX: 600, deskY: 0,
  // Loco off the pill
  loco: 1, locoX: 600, locoY: 464, locoSize: 310, yaw: 0, pitch: 0, roll: 0, sx: 1, sy: 1, lookX: 0, lookY: 0, blink: 0, laugh: 0,
  tagline: 1, keys: 0, keyDown: 0,
  video: 0, videoT: 0,
  winY: 0, winX: 0, winS: 0.9, winTilt: 0, win: 0,
  phone: 0,
  phoneStart: 1, phoneBar: 0, phoneLoco: 0,
  cursor: 0, curX: 1010, curY: 560, press: 0,
  touch: 0, touchX: 0, touchY: 0,
};
let tweens = [];
const LAND = { zoom: 1, panX: 0, panY: 0, glowX: 600, glowY: 524, glowR: 0.74, stars: 0, lamp: 0 };
// A change of state spreads out from the pill as a wave, with the new land inside it and the old
// one outside. It also keeps the GIF small: each pixel changes once, not on every frame of a fade.
let land = { ...LAND, sky: SKIES.dawn.map(toLab) };
let before = null;
const wave = { r: 0, x: 0, y: 0 };
/** The phone telling the computer: a ring from the tap to the pill. */
const signal = { r: 0, x: 0, y: 0, reach: 1 };

function to(target, props, ms, ease = "out", delay = 0) {
  const start = clock.now() + delay;
  for (const [key, end] of Object.entries(props)) {
    // A new move takes over from an older one, from where that had got to
    if (!delay) tweens = tweens.filter((t) => t.target !== target || t.key !== key);
    tweens.push({ target, key, end, start, ms: Math.max(1, ms), ease: EASE[ease], from: null });
  }
}
function stepTweens() {
  const now = clock.now();
  const done = new Set();
  for (const t of tweens) {
    if (now < t.start) continue;
    if (t.from === null) t.from = t.target[t.key];
    const p = Math.min(1, (now - t.start) / t.ms);
    t.target[t.key] = t.from + (t.end - t.from) * t.ease(p);
    if (p >= 1) done.add(t);
  }
  if (done.size) tweens = tweens.filter((t) => !done.has(t));
}

// ── Canvases ────────────────────────────────────────────────────────────────
function canvas(id, w = 1200, h = 675) {
  const el = $(id);
  el.width = w * DPR;
  el.height = h * DPR;
  const ctx = el.getContext("2d");
  return { el, ctx, clear: () => (ctx.setTransform(DPR, 0, 0, DPR, 0, 0), ctx.clearRect(0, 0, w, h)) };
}
const back = canvas("back");
const locoLayer = canvas("loco");
const front = canvas("front");
const flyer = canvas("flyer");
const cat = canvas("cat", 540, 320);

// The pill's own Loco: same shape, colour, shading and face size as PillBot.tsx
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
function drawLoco(ctx, x, y, size, pose, scale = DPR) {
  const middle = (size * BOT_AVATAR_OVERSCAN) / 2;
  ctx.setTransform(scale, 0, 0, scale, (x - middle) * scale, (y - middle - size * BOT_AVATAR_RISE) * scale);
  drawBotAvatarFrame(ctx, size, pose, look);
}

// ── Words ───────────────────────────────────────────────────────────────────
const letters = [..."Locus"].map((ch) => {
  const el = document.createElement("span");
  el.textContent = ch;
  $("word").append(el);
  return { el, x: 0, y: 0, r: 0, vx: 0, vy: 0, vr: 0, loose: false };
});

let lines = [];
function say(text, { x = 600, y = 212, size = 50, align = "center", dot = null, delay = 0, gap = 45 } = {}) {
  // The one before leaves first
  if (lines.some((l) => !l.leaving)) delay += 260;
  hush();
  text.split("\n").forEach((row, i) => {
    const el = document.createElement("div");
    el.className = "line";
    el.style.fontSize = `${size}px`;
    const words = row.split(" ").map((word) => {
      const outer = document.createElement("span");
      outer.className = "word";
      const inner = document.createElement("span");
      inner.textContent = word;
      outer.append(inner);
      el.append(outer, " ");
      return { inner, y: 1 };
    });
    const last = i === text.split("\n").length - 1;
    const point = { s: 0 };
    let dotEl = null;
    if (dot && last) {
      dotEl = document.createElement("span");
      dotEl.className = "dot";
      dotEl.style.background = dot;
      el.lastChild.remove();
      el.append(dotEl);
    }
    $("captions").append(el);
    const left = align === "center" ? x - el.offsetWidth / 2 : x;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(y + i * size * 1.1)}px`;
    const wait = delay + i * 120;
    words.forEach((w, n) => to(w, { y: 0 }, 520, "outQuint", wait + n * gap));
    if (dotEl) to(point, { s: 1 }, 380, "back", wait + words.length * gap + 160);
    lines.push({ el, words, point, dotEl, leaving: false });
  });
}
function hush() {
  for (const l of lines) {
    if (l.leaving) continue;
    l.leaving = true;
    l.words.forEach((w, n) => to(w, { y: -1 }, 260, "in", 1 + n * 18));
    to(l.point, { s: 0 }, 180, "in");
    l.gone = clock.now() + 320 + l.words.length * 18;
  }
}

// ── The phone ───────────────────────────────────────────────────────────────
const icon = (type, size, props = {}) => renderToStaticMarkup(createElement(type, { size, strokeWidth: 2, ...props }));
const MUTED = "#9c9ea5";
/** The phone app's own pencil (mobile/src/components/locus/pencil-scribble.ts). */
const SCRIBBLE = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${MUTED}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 5.4a2.3 2.3 0 0 0-3.3-3.3L8.3 11.9a2 2 0 0 0-.5.8l-1 3.4a.4.4 0 0 0 .5.5l3.4-1a2 2 0 0 0 .8-.5Z"/><path d="M2.5 21.5c2.5-2.8 5.2-2.6 7-.8s4.6 2 6.6 0 3.9-1.7 5.4-.2"/></svg>`;
const phoneTimer = { on: false, live: false, left: 1500 };
$("phone").innerHTML = `
  <div class="screen">
    <div class="status"><span>21:40</span><span style="display:flex;gap:6px">${icon(Wifi, 16)}${icon(BatteryFull, 19)}</span></div>
    <div class="body">
      <div class="row" style="height:40px">
        <span style="display:flex;align-items:center;gap:6px;font-size:15px;font-weight:500">Classic 25 / 5 <span id="p-chevron">${icon(ChevronDown, 16, { color: MUTED })}</span></span>
        <span class="muted num" style="display:flex;align-items:center;gap:17px;margin-right:1px">Round 3 of 4${SCRIBBLE}</span>
      </div>
      <div class="row" style="padding-top:16px">
        <div class="clock"><span id="p-min">25</span><i>:</i><span id="p-sec">00</span></div>
        <div class="controls">
          <div id="p-idle"><span class="round start" style="align-items:center">${icon(Play, 16, { fill: "currentColor" })}Start round 3</span></div>
          <div id="p-run">
            <span class="round" style="background:#202023">${icon(Pause, 20, { fill: "currentColor" })}</span>
            <span class="round" style="background:#202023">${icon(Square, 14, { fill: "currentColor" })}</span>
            <span class="round" style="color:${MUTED}">${icon(Trash2, 18)}</span>
          </div>
        </div>
      </div>
      <div class="row" style="margin-top:20px;gap:10px">
        <div class="bars" id="p-bars">
          <span><b style="width:100%;background:rgb(245 245 246 / .7)"></b></span><span><b style="width:100%;background:rgb(245 245 246 / .7)"></b></span>
          <span><b id="p-fill" style="width:0;background:#44d89f"></b></span><span></span>
        </div>
        <span class="muted num" style="display:flex;align-items:center;gap:9px;font-size:12px;padding:0 7px">${icon(Minus, 14)}<span>4</span>${icon(Plus, 14)}</span>
      </div>
      <div class="row" style="margin-top:16px;height:32px">
        <span style="display:flex;align-items:center;gap:6px">${icon(Target, 14, { color: MUTED })}Draft Q1 roadmap narrative</span>
        <span class="muted num">3h 2m today</span>
      </div>
      <div class="muted" id="p-where" style="margin-top:8px;font-size:12px">Starts on Workstation</div>
      <div style="padding-top:28px">
        <div class="row" style="align-items:flex-start">
          <div><div class="num" style="font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.02em">79%<span class="muted" style="font-size:16px;font-weight:400"> focused</span></div>
          <div class="muted num" style="font-size:12px;line-height:16px">3h 14m of app activity today</div></div>
          <div style="display:flex;align-items:center;gap:16px;height:36px;margin-right:10px"><span class="scope" id="p-scope"><span>Session</span><span>Today</span></span>${icon(Eye, 16, { color: MUTED })}</div>
        </div>
        <div style="display:flex;gap:2px;height:8px;border-radius:4px;overflow:hidden;margin:16px 0 10px"><span style="flex:154;background:#44d89f"></span><span style="flex:25;background:#4a4b50"></span><span style="flex:15;background:#f96f70"></span></div>
        <div class="num" style="display:flex;gap:16px;font-size:12px">${[["#44d89f", "Focused", "2h 34m"], ["#4a4b50", "Neutral", "25m"], ["#f96f70", "Distracting", "15m"]]
          .map(([c, n, d]) => `<span style="display:flex;align-items:center;gap:6px"><span class="dot" style="background:${c}"></span><span class="muted">${n}</span>${d}</span>`)
          .join("")}</div>
        <div class="apps" style="margin-top:16px">${[["#44d89f", "VS Code", "Focused", "1h 42m"], ["#44d89f", "Figma", "Focused", "33m"], ["#4a4b50", "Slack", "Neutral", "25m"]]
          .map(([c, n, kind, d]) => `<div><span class="dot" style="width:6px;height:6px;background:${c}"></span><span class="app">${n[0]}</span><span style="flex:1">${n}<small class="muted">${kind}</small></span><span class="muted num" style="font-size:13px">${d}</span></div>`)
          .join("")}</div>
      </div>
    </div>
  </div>`;

// ── Loco's leaps ────────────────────────────────────────────────────────────
/** From one place to another, each looked up every frame because the camera may be moving too. */
let leap = null;
function startLeap({ to: end, ms, arc = 120, turns = 0, over = true, grow = "inOut", land }) {
  leap = { t0: clock.now(), ms, arc, turns, over, grow: EASE[grow], end, land, from: { x: S.locoX, y: S.locoY, size: S.locoSize } };
}
function stepLeap() {
  if (!leap) {
    // Standing on the phone, he goes where it goes
    if (S.phoneLoco) {
      const at = phoneLoco();
      Object.assign(S, { locoX: at.x, locoY: at.y + (1 - S.sy) * 13, locoSize: at.size });
    }
    return;
  }
  const p = Math.min(1, (clock.now() - leap.t0) / leap.ms);
  const end = leap.end();
  const { from } = leap;
  const e = 1 - (1 - p) ** 1.7;
  S.locoX = from.x + (end.x - from.x) * (0.35 * p + 0.65 * EASE.inOut(p));
  S.locoY = from.y + (end.y - from.y) * e - leap.arc * 4 * p * (1 - p);
  S.locoSize = from.size + (end.size - from.size) * leap.grow(p);
  S.yaw = leap.turns * 2 * Math.PI * EASE.inOut(Math.min(1, p * 1.08));
  // Stretched along the way, round again by the end
  const pull = Math.sin(Math.PI * Math.min(1, p * 1.25));
  S.sy = 1 + 0.13 * pull;
  S.sx = 1 - 0.08 * pull;
  if (p >= 1) {
    const { land } = leap;
    leap = null;
    S.yaw = 0;
    S.sx = S.sy = 1;
    land?.();
  }
}

// ── Frame ───────────────────────────────────────────────────────────────────
let last = 0;
let copied = null;
let lap = null;
let locoAbove = false;
/** Past the furthest corner, wherever it starts. */
const WAVE_END = 1420;

function draw() {
  const now = clock.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (before && wave.r >= WAVE_END) before = null;
  for (const [layer, paint] of [[back, drawBack], [front, drawFront]]) {
    layer.clear();
    const { ctx } = layer;
    if (before) paint(ctx, before.sky, before);
    ctx.save();
    if (before) {
      ctx.beginPath();
      ctx.arc(wave.x, wave.y, Math.max(0, wave.r), 0, 7);
      ctx.clip();
      if (layer === front) ctx.clearRect(0, 0, 1200, 675);
    }
    paint(ctx, land.sky, land);
    ctx.restore();
    if (before && layer === front) {
      ctx.lineWidth = 16;
      ctx.strokeStyle = toCss(land.sky[1]);
      ctx.beginPath();
      ctx.arc(wave.x, wave.y, Math.max(0, wave.r), 0, 7);
      ctx.stroke();
    }
  }

  if (signal.r > 0 && signal.r < signal.reach) {
    front.ctx.lineWidth = 10 * (1 - signal.r / signal.reach) + 3;
    front.ctx.strokeStyle = "#44d89f";
    front.ctx.beginPath();
    front.ctx.arc(signal.x, signal.y, signal.r, 0, 7);
    front.ctx.stroke();
  }

  const pose = { ...restPose("default"), yaw: S.yaw, pitch: S.pitch, roll: S.roll, sx: S.sx, sy: S.sy, lookX: S.lookX, lookY: S.lookY, blinkL: S.blink, blinkR: S.blink };
  if (S.laugh > 0) {
    pose.w = [1 - S.laugh, S.laugh, 0];
    pose.laugh = S.laugh;
  }
  locoLayer.clear();
  flyer.clear();
  if (S.loco > 0.5) drawLoco((locoAbove ? flyer : locoLayer).ctx, S.locoX, S.locoY, S.locoSize, pose);

  // Letters Loco has knocked out of the way
  for (const l of letters) {
    if (l.loose) {
      l.vy += 3000 * dt;
      l.x += l.vx * dt;
      l.y += l.vy * dt;
      l.r += l.vr * dt;
    }
    l.el.style.transform = `translate(${l.x}px, ${l.y}px) rotate(${l.r}deg)`;
    l.el.style.visibility = Math.abs(l.y) > 640 ? "hidden" : "";
  }
  $("tagline").style.opacity = S.tagline;

  for (const l of lines) {
    for (const w of l.words) w.inner.style.transform = `translateY(${w.y * 125}%)`;
    if (l.dotEl) l.dotEl.style.transform = `scale(${Math.max(0, l.point.s)})`;
    if (l.leaving && now > l.gone) l.el.remove();
  }
  lines = lines.filter((l) => !(l.leaving && now > l.gone));

  $("keys").style.visibility = S.keys > 0.01 ? "" : "hidden";
  [...$("keys").children].forEach((k, i) => {
    const up = Math.min(1, Math.max(0, S.keys * 1.5 - i * 0.25));
    k.style.transform = `translateY(${(1 - up) * 26 + S.keyDown * 3}px)`;
    k.style.opacity = up;
    k.style.borderBottomWidth = `${3 - 3 * S.keyDown}px`;
  });

  $("video").style.visibility = S.video > 0.001 ? "" : "hidden";
  $("video").style.transform = `translateY(${690 - 384 * S.video}px)`;
  if (S.video > 0.001) {
    cat.ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    drawCat(cat.ctx, S.videoT);
    $("video").querySelector("b").style.width = `${20 + S.videoT * 3}%`;
  }

  $("desk").style.transform = `translate(${S.deskX - 600 * S.scale}px, ${S.deskY}px) scale(${S.scale})`;
  $("space").style.visibility = S.win > 0.001 ? "" : "hidden";
  $("window").style.transform = `translate3d(${S.winX}px, ${S.winY}px, 0) rotateX(${S.winTilt}deg) scale(${S.winS})`;

  $("phone").style.visibility = S.phone > 0.001 ? "" : "hidden";
  $("phone").style.transform = `translateY(${700 - 610 * S.phone}px) scale(${PHONE})`;
  if (phoneTimer.live) phoneTimer.left = app("pill").get().remainingSec ?? phoneTimer.left;
  $("p-min").textContent = String(Math.floor(phoneTimer.left / 60)).padStart(2, "0");
  $("p-sec").textContent = String(Math.floor(phoneTimer.left % 60)).padStart(2, "0");
  $("p-idle").style.opacity = S.phoneStart;
  $("p-idle").style.transform = `scale(${1 - 0.05 * S.press})`;
  $("p-run").style.opacity = 1 - S.phoneStart;
  $("p-chevron").style.opacity = S.phoneStart;
  $("p-scope").style.opacity = 1 - S.phoneStart;
  $("p-where").textContent = phoneTimer.on ? "Running on Workstation · Phone distractions count" : "Starts on Workstation";
  $("p-fill").style.width = `${Math.max(phoneTimer.on ? 2 : 0, S.phoneBar)}%`;

  $("cursor").style.opacity = S.cursor;
  $("cursor").style.transform = `translate(${S.curX - 4}px, ${S.curY - 3}px)`;
  $("cursor").firstElementChild.style.transform = `scale(${1 - 0.14 * S.press})`;
  $("touch").style.opacity = S.touch;
  $("touch").style.transform = `translate(${S.touchX}px, ${S.touchY}px) scale(${1.35 - 0.35 * S.touch - 0.12 * S.press})`;
}

/** Lets React, promises and layout in every window catch up with the virtual clock. */
const settle = async () => {
  await new Promise((r) => clock.realTimeout(r, 0));
  await new Promise((r) => clock.realFrame(r));
  await new Promise((r) => clock.realTimeout(r, 0));
};

function syncWindows() {
  const snap = app("pill").get();
  if (snap === copied) return;
  copied = snap;
  app("popover").timer({ ...snap });
  app("dashboard").timer({ ...snap });
}

/** Loco in the pill watches the drawn cursor when it comes near. */
function pointNear() {
  if (S.cursor < 0.5) return;
  const r = windows.pill.getBoundingClientRect();
  const k = r.width / windows.pill.offsetWidth;
  const doc = windows.pill.contentDocument;
  doc.dispatchEvent(new windows.pill.contentWindow.PointerEvent("pointermove", { clientX: (S.curX - r.left) / k, clientY: (S.curY - r.top) / k }));
}

window.stage = {
  ready: () =>
    Object.values(windows).every((f) => {
      const w = f.contentWindow;
      return w?.__clock && w.__locus && w.document.querySelector("#root")?.children.length;
    }) && document.fonts.status === "loaded",

  async setup() {
    await document.fonts.load('600 50px "Geist Variable"');
    for (const name of Object.keys(windows)) app(name).settings({ pillDeadlineIndicator: false });
    app("popover").popover(false, true);
    // Its Loco stays out of sight until the big one has landed there
    const style = windows.pill.contentDocument.createElement("style");
    style.id = "demo";
    style.textContent = "canvas { opacity: 0 }";
    windows.pill.contentDocument.head.append(style);
    // A caret that doesn't blink on the real clock
    for (const f of Object.values(windows)) {
      const s = f.contentDocument.createElement("style");
      s.textContent = "input { caret-animation: manual }";
      f.contentDocument.head.append(s);
    }
    await new Promise((r) => clock.realTimeout(r, 600));
    clock.hold();
    for (const f of Object.values(windows)) f.contentWindow.__clock.hold();
    last = clock.now();
    draw();
    await settle();
  },

  async frames(n) {
    for (let i = 0; i < n; i++) {
      for (let half = 0; half < 2; half++) {
        clock.advance(FRAME_MS / 2);
        stepTweens();
        stepLeap();
        lap?.();
        syncWindows();
        for (const f of Object.values(windows)) f.contentWindow.__clock.advance(FRAME_MS / 2);
        if (half === 0) await new Promise((r) => clock.realTimeout(r, 0));
      }
      pointNear();
      draw();
      await settle();
    }
  },

  to: (props, ms, ease, delay) => to(S, props, ms, ease, delay),
  say,
  hush,
  sky(name, ms = 900, place = {}, from = null) {
    before = land;
    land = { ...LAND, zoom: before.zoom, panY: before.panY, ...place, sky: SKIES[name].map(toLab) };
    const at = from ?? { x: S.deskX, y: 26 * S.scale };
    Object.assign(wave, { x: at.x, y: at.y, r: 0 });
    to(wave, { r: WAVE_END }, ms, "wave");
  },
  camera: (props, ms, ease) => to(land, props, ms, ease),

  hover: (on) => app("pill").hover(on),
  timer: (patch) => app("pill").timer(patch),
  capture: () => {
    windows.pill.contentWindow.focus();
    app("pill").capture();
  },
  popover(open) {
    app("pill").popover(open);
    app("popover").popover(open);
    windows.popover.classList.toggle("open", open);
  },
  /** The thought saved on the pill, in the popover's own copy of the tasks. */
  addThought: (title) => void windows.popover.contentWindow.__TAURI_INTERNALS__.invoke("add_task", { title, status: "backlog" }),

  /** Runs the clock through part of a session in `ms`. */
  lapse(patch, ms, ease = "inOut") {
    const from = app("pill").get();
    const keys = Object.keys(patch);
    const p = { k: 0 };
    to(p, { k: 1 }, ms, ease);
    lap = () => {
      app("pill").timer(Object.fromEntries(keys.map((k) => [k, Math.round(from[k] + (patch[k] - from[k]) * p.k)])));
      if (p.k >= 1) lap = null;
    };
  },

  locate(name, selector, text = null) {
    const f = windows[name];
    const all = [...f.contentDocument.querySelectorAll(selector)];
    const el = text ? all.find((e) => e.textContent.trim().startsWith(text)) : all[0];
    if (!el) throw new Error(`no ${selector} ${text ?? ""} in ${name}`);
    const r = el.getBoundingClientRect();
    const fr = f.getBoundingClientRect();
    const k = fr.width / f.offsetWidth;
    return { x: fr.left + (r.left + r.width / 2) * k, y: fr.top + (r.top + r.height / 2) * k };
  },
  scrollTo(name, top) {
    const { document: doc, getComputedStyle: styleOf } = windows[name].contentWindow;
    const el = [...doc.querySelectorAll("*")].find((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(styleOf(e).overflowY)) ?? doc.scrollingElement;
    const box = { y: el.scrollTop };
    to(box, { y: Math.min(top, el.scrollHeight - el.clientHeight) }, 640, "inOut");
    lap = () => {
      el.scrollTop = box.y;
      if (!tweens.some((t) => t.target === box)) lap = null;
    };
  },
  blur() {
    for (const f of Object.values(windows)) f.contentDocument.activeElement?.blur?.();
  },

  /** Out of the landscape, through the title and into the notch. */
  leapToPill(ms) {
    locoAbove = false;
    startLeap({
      ms,
      arc: 40,
      turns: 1,
      to: () => {
        const at = pillLoco();
        return { x: at.x, y: at.y, size: 16 * S.scale };
      },
      land: () => {
        S.loco = 0;
        windows.pill.contentDocument.getElementById("demo").textContent = "";
        to(S, { deskY: -9 }, 70, "out");
        to(S, { deskY: 0 }, 420, "back", 71);
      },
    });
  },
  above: (on) => {
    locoAbove = on;
  },
  scatter() {
    const throws = [[-330, -640, -200], [-190, -900, -150], [40, -1180, 120], [230, -900, 170], [360, -640, 220]];
    letters.forEach((l, i) => Object.assign(l, { loose: true, vx: throws[i][0], vy: throws[i][1], vr: throws[i][2] }));
  },
  gather() {
    letters.forEach((l, i) => {
      Object.assign(l, { loose: false, x: 0, y: -330, r: [-24, 16, -10, 18, -20][i] });
      to(l, { y: 0, r: 0 }, 620, "back", 1 + [120, 40, 0, 60, 150][i]);
    });
  },
  /** Loco leaves the pill for the phone's round bars. */
  leapToPhone(ms) {
    const at = pillLoco();
    Object.assign(S, { loco: 1, locoX: at.x, locoY: at.y, locoSize: 16 * S.scale });
    windows.pill.contentDocument.getElementById("demo").textContent = "canvas { opacity: 0 }";
    locoAbove = true;
    startLeap({
      ms,
      arc: 90,
      turns: 1,
      to: phoneLoco,
      land: () => {
        S.phoneLoco = 1;
        to(S, { sy: 0.84, sx: 1.12 }, 80, "out");
        to(S, { sy: 1, sx: 1 }, 360, "back", 81);
      },
    });
  },
  leapHome(ms) {
    S.phoneLoco = 0;
    phoneTimer.live = false;
    locoAbove = true;
    startLeap({
      ms,
      arc: 330,
      turns: -1,
      grow: "in",
      to: () => ({ x: 600, y: 540, size: 310 }),
      land: () => {
        to(S, { locoY: 464 }, 520, "back");
      },
    });
  },
  phoneStart() {
    phoneTimer.on = phoneTimer.live = true;
    // The computer's pill opens with a Loco of its own, as it does for real
    windows.pill.contentDocument.getElementById("demo").textContent = "";
    to(S, { phoneStart: 0 }, 180);
  },
  /** From the tap until it reaches the pill. */
  signal(from, ms) {
    const at = pillLoco();
    Object.assign(signal, { ...from, r: 1, reach: Math.hypot(at.x - from.x, at.y - from.y) });
    to(signal, { r: signal.reach }, ms, "linear");
  },
  phoneButton: () => center($("p-idle").firstElementChild),
};

const center = (el) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};
/** Where the pill draws its Loco. Collapsed, there is none, so aim at the notch. */
function pillLoco() {
  const c = windows.pill.contentDocument.querySelector("canvas");
  return c ? window.stage.locate("pill", "canvas") : window.stage.locate("pill", "#root > div > div");
}
/** On the phone he stands at the start of the third bar, his feet on it (BotOnBars in phone-bot.tsx). */
function phoneLoco() {
  const bar = $("p-bars").children[2].getBoundingClientRect();
  return { x: bar.left + PHONE * (12 + (68 * S.phoneBar) / 100), y: bar.top - PHONE * 32 * 0.42 + 0.5, size: 32 * PHONE };
}
