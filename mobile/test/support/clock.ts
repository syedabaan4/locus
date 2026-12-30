/// <reference types="node" />
/**
 * A clock the tests move by hand. JS timers stand still while no screen is open and no background
 * task runs, as in React Native on Android; `world` events, such as a message arriving, don't.
 */
const RealDate = Date;
const realImmediate = setImmediate;

interface Timer {
  id: number;
  atMs: number;
  /** False if nothing came of it, which saves waiting for promises. */
  run: () => unknown;
  everyMs: number | null;
}

let nowMs = 0;
let nextId = 1;
let js = new Map<number, Timer>();
let world = new Map<number, Timer>();

export const clock = {
  /** Whether JS timers run. */
  isAwake: () => true as boolean,
  now: () => nowMs,
  reset(ms: number) {
    nowMs = ms;
    js = new Map();
    world = new Map();
  },
  /** Everything JS was waiting for is gone, as when the app is closed. */
  dropJsTimers() {
    js = new Map();
  },
  /** Something outside JS: the computer, or Android's answer to a call. */
  after(ms: number, run: () => void) {
    const id = nextId++;
    world.set(id, { id, atMs: nowMs + ms, run, everyMs: null });
    return () => world.delete(id);
  },
  every(ms: number, run: () => unknown) {
    const id = nextId++;
    world.set(id, { id, atMs: nowMs + ms, run, everyMs: ms });
    return () => world.delete(id);
  },
  /** Lets all promises that can go on do so. */
  flush: () => new Promise<void>((r) => realImmediate(r)),
  async advance(ms: number) {
    const endMs = nowMs + ms;
    await clock.flush();
    for (;;) {
      const next = earliest(endMs);
      if (!next) break;
      // A timer that was due while JS was asleep runs now
      nowMs = Math.max(nowMs, next.timer.atMs);
      if (next.timer.everyMs != null) next.timer.atMs = nowMs + next.timer.everyMs;
      else next.from.delete(next.timer.id);
      if (next.timer.run() !== false) await clock.flush();
    }
    nowMs = Math.max(nowMs, endMs);
  },
};

function earliest(endMs: number): { timer: Timer; from: Map<number, Timer> } | null {
  let best: { timer: Timer; from: Map<number, Timer> } | null = null;
  for (const from of clock.isAwake() ? [world, js] : [world]) {
    for (const timer of from.values()) {
      if (timer.atMs <= endMs && (!best || timer.atMs < best.timer.atMs)) best = { timer, from };
    }
  }
  return best;
}

class FakeDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(nowMs);
    else super(...(args as [number]));
  }
  static now() {
    return nowMs;
  }
}

/** Puts the clock in place of the real one. Call it before loading the store. */
export function installClock(startMs: number): void {
  clock.reset(startMs);
  const add = (run: () => void, ms: number | undefined, repeat: boolean) => {
    const id = nextId++;
    const wait = Math.max(1, ms ?? 0);
    js.set(id, { id, atMs: nowMs + wait, run, everyMs: repeat ? wait : null });
    return id;
  };
  Object.assign(globalThis, {
    Date: FakeDate,
    setTimeout: (run: () => void, ms?: number) => add(run, ms, false),
    setInterval: (run: () => void, ms?: number) => add(run, ms, true),
    clearTimeout: (id: number) => js.delete(id),
    clearInterval: (id: number) => js.delete(id),
  });
}
