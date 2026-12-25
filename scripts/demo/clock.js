/**
 * Virtual time for the demo recording. Injected into the stage and every window on it before
 * anything else runs. Date, performance.now, timers and requestAnimationFrame only move when
 * `__clock.advance(ms)` is called, and CSS and Web Animations are stepped by the same amount,
 * so a frame looks the same however long it took to draw.
 */
(() => {
  const START = new Date(2026, 11, 18, 15, 12, 0).getTime(); // a Friday afternoon
  const RealDate = Date;
  let now = 0;
  let nextId = 1;
  let timers = [];
  let frames = [];
  const realTimeout = window.setTimeout.bind(window);
  const realFrame = window.requestAnimationFrame.bind(window);

  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(START + now);
      else super(...args);
    }
    static now() {
      return Math.floor(START + now);
    }
  }
  window.Date = FakeDate;
  Object.defineProperty(performance, "now", { value: () => now, configurable: true });

  // The same "random" numbers every time
  let seed = 20261218;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const add = (fn, ms, args, every) => {
    const id = nextId++;
    timers.push({ id, at: now + Math.max(0, Number(ms) || 0), fn, args, every: every ? Math.max(4, Number(ms) || 0) : 0 });
    return id;
  };
  const drop = (id) => {
    timers = timers.filter((t) => t.id !== id);
  };
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  window.clearTimeout = drop;
  window.clearInterval = drop;
  window.requestAnimationFrame = (fn) => {
    const id = nextId++;
    frames.push({ id, fn });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames = frames.filter((f) => f.id !== id);
  };
  const call = (fn, ...args) => {
    try {
      fn(...args);
    } catch (e) {
      console.error(e);
    }
  };

  const held = new WeakMap();
  const stepAnimations = (ms) => {
    for (const a of document.getAnimations()) {
      if (a.playState === "finished" || a.playState === "idle") continue;
      if (!held.has(a)) {
        // Started since the last step: hold it at its first frame
        a.pause();
        a.currentTime = 0;
        held.set(a, 0);
        continue;
      }
      const t = held.get(a) + ms;
      held.set(a, t);
      if (t >= a.effect.getComputedTiming().endTime) a.finish();
      else a.currentTime = t;
    }
  };

  window.__clock = {
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        now = Math.max(now, due.at);
        if (due.every) due.at += due.every;
        else drop(due.id);
        call(due.fn, ...due.args);
      }
      now = until;
      const run = frames;
      frames = [];
      for (const f of run) call(f.fn, now);
      stepAnimations(ms);
    },
    now: () => now,
    realTimeout,
    realFrame,
  };

  // While the page loads, time runs by itself. The stage stops this once everything is ready.
  let live = true;
  const run = () => {
    if (!live) return;
    window.__clock.advance(16);
    realTimeout(run, 8);
  };
  realTimeout(run, 0);
  window.__clock.hold = () => {
    live = false;
  };
})();
