/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLockState } from "@/lib/lock-state";
import type { LockKind, LockState, TimerAction } from "@/native/locusNative";
import { app } from "./support/app";
import { clock } from "./support/clock";
import { computer } from "./support/computer";
import { lockAt, lockChangesAtMs } from "./support/lock-at";
import { NOW_MS } from "./support/lock-cases";
import { phone } from "./support/phone";
import { openDatabaseSync } from "./support/stubs/expo-sqlite";

/**
 * Random use of the timer: buttons pressed at the wrong time or twice, JS asleep for hours, a computer
 * that comes, goes and stops answering, the app closed by Android. After every step the lock screen has
 * to be right, and the database has to hold what the lock screen has shown.
 *
 * To repeat a failure and see every step: FUZZ_SEED=12 npm test. For a longer run: FUZZ_SEEDS=1-1000 npm test.
 */
const [FIRST, LAST] = (process.env.FUZZ_SEED ?? process.env.FUZZ_SEEDS ?? "1-40").split("-").map(Number);
const SEEDS = Array.from({ length: (LAST ?? FIRST) - FIRST + 1 }, (_, i) => FIRST + i);
const log = process.env.FUZZ_SEED ? (...said: unknown[]) => console.log(clock.now() / 1000, ...said) : () => undefined;
const STEPS = 120;
const MIN = 60_000;

const ACTIONS: TimerAction[] = [
  "tick", "pause", "resume", "stop", "start_break", "skip_break", "start_round", "away_leave_out", "away_count",
];
/** What the store may do in each state, offered or not. */
const ALLOWED: Record<LockKind, TimerAction[]> = {
  focus: ["pause", "stop"],
  flow: ["pause", "stop"],
  overtime: ["pause", "stop", "start_break"],
  paused: ["resume", "stop"],
  break: ["pause", "stop", "skip_break"],
  breakPaused: ["resume", "stop", "skip_break"],
  breakOver: ["start_round"],
  away: ["stop", "away_leave_out", "away_count"],
  ended: ["stop"],
};

function random(seed: number) {
  let a = seed * 2654435761;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)],
  };
}

/** One session on this phone, as the lock screen showed it. */
interface Seen {
  /** Null for a break JS has slept through so far. */
  id: string | null;
  kind: "focus" | "break";
  startMs: number;
  ms: number;
  pauses: number;
  discarded: boolean;
}

/** Adds up what the lock screen shows, which is what the user goes by. */
class Watcher {
  seen: Seen[] = [];
  open: Seen | null = null;
  fromMs = clock.now();
  local = true;
  sessionId: string | null = null;
  lastKind: LockKind | null = null;

  pushed() {
    const s = app.get();
    this.local = s.companion.kind !== "mirroring";
    this.sessionId = s.sessionId;
    log("  shown", phone.shown?.lock?.kind ?? null, s.phase, s.companion.kind, s.sessionId);
  }

  look() {
    const lock = phone.shown?.lock ?? null;
    const now = clock.now();
    while (this.fromMs < now) {
      const state = lockAt(lock, this.fromMs);
      const until = Math.min(now, lockChangesAtMs(lock, this.fromMs) ?? Infinity);
      this.add(state, lock, until - this.fromMs);
      this.fromMs = until;
    }
  }

  private add(state: LockState | null, pushed: LockState | null, ms: number) {
    const k = state?.kind;
    const kind =
      k === "focus" || k === "flow" || k === "overtime" || k === "paused"
        ? "focus"
        : k === "break" || k === "breakPaused"
          ? "break"
          : null;
    if (!state || !kind || !this.local) {
      this.open = null;
      this.lastKind = k ?? null;
      return;
    }
    // A break that only `next` has told about doesn't have its id yet
    const foreseen = kind === "break" && pushed?.kind !== "break" && pushed?.kind !== "breakPaused";
    const id = foreseen ? null : this.sessionId;
    if (this.open?.kind === kind && this.open.id === null) this.open.id = id;
    if (!this.open || this.open.kind !== kind || this.open.id !== id) {
      this.open = (id && this.seen.find((x) => x.id === id)) || null;
      if (!this.open) {
        this.open = { id, kind, startMs: this.fromMs, ms: 0, pauses: 0, discarded: false };
        this.seen.push(this.open);
      }
    }
    const paused = k === "paused" || k === "breakPaused";
    if (paused && this.lastKind !== k) this.open.pauses++;
    if (!paused) this.open.ms += ms;
    this.lastKind = k ?? null;
  }
}

interface Row {
  id: string;
  kind: string;
  outcome: string;
  active_sec: number;
  overtime_sec: number;
  started_at_utc: number;
  ended_at_utc: number;
}

const savedRows = () =>
  openDatabaseSync().getAllSync("SELECT * FROM sessions ORDER BY started_at_utc") as unknown as Row[];

function rowOf(x: Seen, rows: Row[]): Row | undefined {
  if (x.id) return rows.find((r) => r.id === x.id);
  return rows.find(
    (r) => (r.kind === "focus") === (x.kind === "focus") && Math.abs(r.started_at_utc * 1000 - x.startMs) < 3000,
  );
}

function checkDatabase(w: Watcher) {
  const rows = savedRows();
  const left = new Set(rows);
  for (const x of w.seen) {
    if (x === w.open) continue;
    const sec = x.ms / 1000;
    const row = rowOf(x, rows);
    if (!row) {
      // Too short to keep. A start can also move to the computer in its first seconds
      const short = x.kind === "focus" ? 20 : 7;
      assert.ok(x.discarded || sec < short, `lost: ${JSON.stringify(x)}`);
      continue;
    }
    assert.ok(!x.discarded, `saved although discarded: ${JSON.stringify(x)}`);
    assert.ok(left.delete(row), "saved twice");
    const saved = row.active_sec + row.overtime_sec;
    // Whole seconds at each pause, and up to 4 seconds in which the computer might still have answered
    const slack = 2 + x.pauses + 4;
    assert.ok(Math.abs(saved - sec) <= slack, `saved ${saved}s, shown ${sec}s: ${JSON.stringify(x)}`);
    assert.ok(row.ended_at_utc - row.started_at_utc + 1 >= saved, "longer than the time it took");
  }
  // A break that was skipped at once
  const unseen = [...left].filter((r) => r.kind === "focus" || r.active_sec > 0);
  assert.deepEqual(unseen, [], "saved but never shown");
}

/** The lock state the store should have sent. */
function expectedLock(): LockState | null {
  const s = app.get();
  return buildLockState({
    ...s,
    nowMs: clock.now(),
    preset: s.presets.find((p) => p.id === s.presetId) ?? s.presets[0],
    taskTitle: s.tasks.find((t) => t.id === s.activeTaskId)?.title ?? null,
    gentleOvertime: s.settings.gentleOvertime,
    breakEndedAtMs: s.breakComplete ? s.breakEndedAtMs : null,
    awaySinceMs: s.companion.kind === "mirroring" ? s.companion.awaySinceMs : null,
    computerGoneSinceMs:
      s.companion.kind === "mirroring" && !computer.connected ? (s.companion.disconnectedSinceMs ?? clock.now()) : null,
    mood: "awake",
  });
}

function assertSame(actual: LockState | null, expected: LockState | null, what: string) {
  const said = (l: LockState | null) =>
    l && [l.kind, l.label, l.meta, l.primary, l.secondary, l.clock.mode, l.bar?.total, l.bar?.index, l.bar?.lengthSec];
  assert.deepEqual(said(actual), said(expected), what);
  if (!actual || !expected) return;
  const time = (l: LockState) => (l.clock.mode === "still" ? l.clock.sec * 1000 : l.clock.atMs);
  assert.ok(Math.abs(time(actual) - time(expected)) < 3000, `${what}: clocks ${time(actual) - time(expected)} ms apart`);
  assert.ok(Math.abs((actual.expiresAtMs ?? 0) - (expected.expiresAtMs ?? 0)) < 3000, `${what}: expiry`);
}

function checkPicture() {
  const now = clock.now();
  const shown = phone.shown?.lock ?? null;
  const expected = expectedLock();
  // The two may be 3 seconds apart, so just then one has moved on and the other hasn't
  const changing = Math.abs((lockChangesAtMs(expected, now - 3000) ?? 0) - now) <= 3000;
  if (!changing) assertSame(lockAt(shown, now), lockAt(expected, now), "the picture isn't the store's");

  // Follow it to the end without JS
  let at: number | null = now;
  for (let i = 0; at != null; i++) {
    assert.ok(i < 5, "it never comes to rest");
    const state: LockState | null = lockAt(shown, at);
    if (!state) break;
    const gone = state.meta === "Computer not connected";
    assert.ok(state.primary || gone || state.kind === "ended", `stuck without a word: ${JSON.stringify(state)}`);
    if (state.kind === "ended") {
      assert.ok(!computer.connected, "ended although the computer is there");
      if (at === now && caughtUp) assert.equal(app.get().kind, "focus", "the next round could start here");
    }
    if (gone) assert.ok(app.get().companion.kind === "mirroring" && !computer.connected);
    if (state.clock.mode === "down") assert.ok(state.clock.atMs > at, "a countdown past its end");
    if (state.kind === "breakOver") assert.ok(state.expiresAtMs != null, "Break over that never leaves");
    if (!state.primary) assert.ok(state.expiresAtMs != null, "nothing to press, and it never leaves");
    at = lockChangesAtMs(shown, at);
  }

  const s = app.get();
  const running = s.phase === "paused" ? s.prePausePhase : s.phase;
  if (phone.alerts.has(4050)) assert.ok(running === "overtimeFocus" || running === "runningBreak", "old round alert");
  if (phone.alerts.has(4051)) assert.ok(s.phase === "idle" && s.breakComplete, "old break alert");
}

/** Whether JS has had its turn since the last countdown ended. */
let caughtUp = true;

async function settle() {
  // There and back
  await clock.advance(2 * computer.latencyMs + 10);
  // Android's answers come without JS timers
  for (let i = 0; phone.waiting > 0 || phone.running > 0; i++) {
    assert.ok(i < 600, "it never settles");
    await clock.advance(50);
  }
}

/** Presses what the picture offers, and expects it to do that. */
async function pressOffered(primary: boolean) {
  const before = phone.lock();
  const button = primary ? before?.primary : (before?.secondary ?? before?.primary);
  if (!before || !button) return;
  const mirroring = app.get().companion.kind === "mirroring";
  const deaf = mirroring && computer.connected && !computer.answers;
  // Changed there just before the tap: the button may no longer fit, and what arrives is shown instead
  const overtaken = mirroring && computer.isSending;
  await app.press(button.action);
  await settle();
  if (deaf) assert.ok(!computer.connected, "nobody noticed that the computer is gone");
  if (overtaken || (deaf && button.action !== "start_round")) return;
  // The computer's own session came in just then and took over
  if (!mirroring && app.get().companion.kind === "mirroring" && app.get().phase !== "idle") return;
  const kind = phone.lock()?.kind ?? null;
  const mirrored = app.get().companion.kind === "mirroring";
  const fits: Record<string, () => boolean> = {
    pause: () => kind === "paused" || kind === "breakPaused",
    resume: () => kind !== "paused" && kind !== "breakPaused" && kind !== null,
    // Once this phone is free, what goes on at the computer shows
    stop: () => kind === null || (mirrored && computer.phase !== "idle") || kind === "breakOver",
    start_break: () => kind === "break",
    skip_break: () => kind === "focus" || kind === "flow",
    start_round: () => kind === "focus" || kind === "flow",
    away_leave_out: () => kind !== "away" && kind !== null,
    away_count: () => kind !== "away" && kind !== null,
  };
  assert.ok(fits[button.action]?.(), `${button.label} on ${before.kind} gave ${kind}`);
}

/** Presses anything, perhaps twice. What the state doesn't allow must change nothing. */
async function pressAnything(action: TimerAction, twice: boolean) {
  const before = phone.lock();
  const changesMs = lockChangesAtMs(before, clock.now()) ?? Infinity;
  const { commands, arrivals } = computer;
  const { sessionId, companion } = app.get();
  // The picture has moved on by itself, and the store follows it first
  const behind = before !== phone.shown?.lock;
  const twin = twice ? app.press(action) : null;
  await app.press(action);
  await twin;
  const allowed = before ? ALLOWED[before.kind].includes(action) : false;
  if (allowed || changesMs < clock.now() + 1000) return;
  // This phone's own timer had ended, which brought the computer's to light before the button was tried
  if (companion.kind === "none" && app.get().companion.kind === "mirroring") return;
  assert.equal(computer.commands, commands, `${action} on ${before?.kind ?? "nothing"} went to the computer`);
  // The computer had something to say of its own, or turned out to be gone
  if (computer.arrivals !== arrivals || !computer.answers) return;
  // JS has just noticed that the computer's break ended while it was gone, perhaps long ago
  if (before?.kind === "ended" && app.get().companion.kind === "none") return;
  assertSame(phone.lock(), before, `${action} on ${before?.kind ?? "nothing"} did something`);
  if (before && !behind) assert.equal(app.get().sessionId, sessionId);
}

async function useApp(r: ReturnType<typeof random>, w: Watcher) {
  await app.open();
  const s = app.get();
  const local = s.companion.kind !== "mirroring";
  const what = r.int(1, 12);
  if (what <= 3 && s.phase === "idle") s.startFocus();
  else if (what === 4) s.togglePause();
  else if (what === 5) s.stopTimer();
  else if (what === 6 && local && s.phase !== "idle") {
    w.look();
    const mine = w.seen.find((x) => x.id === s.sessionId);
    s.discardSession();
    if (mine) mine.discarded = true;
    await clock.advance(r.int(0, 5000));
    if (r.chance(0.5) && app.get().phase === "idle" && app.get().companion.kind === "none") {
      app.get().restoreDiscardedSession();
      if (mine) mine.discarded = false;
    }
  } else if (what === 7) s.setRounds(r.int(2, 5));
  else if (what === 8) s.selectPreset(r.pick(["preset_25_5", "preset_25_5", "preset_50_10", "preset_free"]));
  else if (what === 9) {
    const gentleOvertime = r.chance(0.5);
    computer.gentleOvertime = gentleOvertime;
    s.updateSettings({ gentleOvertime });
  } else if (what === 10) {
    s.addTask(`Task ${r.int(1, 99)}`);
    if (local) s.setActiveTask(app.get().tasks[0].id);
  } else if (what === 11 && s.tasks.length) s.removeTasks([s.tasks[0].id]);
  else if (what === 12) s.updateSettings({ soundEnabled: r.chance(0.7) });
  await clock.advance(r.int(0, 3000));
}

async function restart(r: ReturnType<typeof random>, w: Watcher) {
  // Also while a session is still being saved
  if (r.chance(0.7)) await settle();
  w.look();
  // The session that is open. It may well be saved by the first button after the restart
  const cut = w.open;
  w.open = null;
  // A whole second at the last save and one when it was closed
  if (cut) cut.pauses += 2;
  await app.restart();
  await clock.advance(r.int(0, 10 * MIN));
  if (r.chance(0.5)) await app.press(r.pick(ACTIONS));
  else await app.open();
  await settle();
  if (!cut || cut.discarded) return;
  const s = app.get();
  // A break JS had slept through until now
  if (cut.id === null && s.sessionId && Math.abs(s.sessionStartedUtc * 1000 - cut.startMs) < 3000) cut.id = s.sessionId;
  if (s.sessionId !== cut.id || s.phase !== "paused") return; // It has been saved, and `checkDatabase` looks at it
  const sec = s.accumulatedActiveSec + s.accumulatedOvertimeSec;
  assert.ok(Math.abs(sec - cut.ms / 1000) <= 6 + cut.pauses, `closed at ${cut.ms / 1000}s, came back with ${sec}s`);
}

async function wait(r: ReturnType<typeof random>) {
  const ms = r.pick([1000, 4000, 20_000, MIN, 5 * MIN, 25 * MIN, 26 * MIN, 40 * MIN, 3 * 60 * MIN]);
  const exact = r.chance(0.5) ? ms : r.int(1000, ms);
  // Hours with the screen on aren't different, only slow to run
  if (exact > 6 * MIN && r.chance(0.9)) await app.lock();
  // Up to the end of what is counting down, or just before or after it
  const endMs = lockChangesAtMs(phone.lock(), clock.now());
  if (endMs != null && r.chance(0.25)) {
    await app.lock();
    await clock.advance(Math.max(0, endMs - clock.now() + r.pick([-1000, -1, 0, 1, 1000])));
  } else {
    await clock.advance(exact);
  }
}

function useComputer(r: ReturnType<typeof random>) {
  const what = r.int(1, 10);
  if (what <= 2) computer.connect();
  else if (what <= 4) computer.disconnect();
  else if (what === 5) {
    // What was sent meanwhile isn't lost: either it arrives, or the connection starts again
    if (r.chance(0.5)) computer.answers = false;
    else if (!computer.answers) computer.disconnect();
  }
  else if (what === 6) computer.goAway();
  else {
    const command = r.pick(["start_focus", "start_focus", "pause", "resume", "stop", "start_break", "skip_break"]);
    computer.run({ command, presetId: command === "start_focus" && r.chance(0.2) ? "preset_free" : null });
  }
}

for (const seed of SEEDS) {
  test(`random use, seed ${seed}`, async () => {
    const r = random(seed);
    const trail: string[] = [];
    const warnings: unknown[][] = [];
    const { warn } = console;
    console.warn = (...args) => warnings.push(args);
    try {
      await app.fresh(NOW_MS + r.int(0, 999));
      const w = new Watcher();
      phone.onChange = () => w.look();
      phone.onChanged = () => w.pushed();
      // Half of the phones have no computer
      const paired = r.chance(0.5);
      computer.clockAheadMs = r.int(-300_000, 300_000);

      for (let i = 0; i < STEPS; i++) {
        phone.alarmWorks = r.chance(0.7);
        phone.usageDelayMs = r.pick([5, 50, 800, 4000]);
        computer.latencyMs = r.pick([20, 60, 300, 900]);
        const step = r.int(1, 100);
        const name =
          step <= 30 ? "wait" : step <= 50 ? "offered" : step <= 65 ? "anything" : step <= 80 ? "app" : step <= 83 ? "restart" : step <= 86 ? "tick" : "computer";
        trail.push(`${i} ${name} ${phone.lock()?.kind ?? "-"} ${app.get().phase}/${app.get().companion.kind}${computer.connected ? "+" : ""}`);
        log(trail[i]);
        caughtUp = false;
        if (name === "wait") await wait(r);
        else if (name === "offered") {
          if (r.chance(0.8)) await app.lock();
          await pressOffered(r.chance(0.75));
        } else if (name === "anything") await pressAnything(r.pick(ACTIONS), r.chance(0.4));
        else if (name === "app") await useApp(r, w);
        else if (name === "restart") await restart(r, w);
        else if (name === "tick") {
          const before = phone.lock();
          const { companion } = app.get();
          // A start the computer didn't answer begins here with the first tick
          const mine = companion.kind === "none" && companion.startingDesktopAtMs == null;
          const { arrivals } = computer;
          const atMs = clock.now();
          await app.press("tick");
          caughtUp = true;
          if (mine && arrivals === computer.arrivals && clock.now() - atMs < 500) assertSame(phone.lock(), before, "JS saw it differently from `next`");
        } else if (paired) useComputer(r);
        await settle();
        w.look();
        checkPicture();
        assert.deepEqual(warnings, []);
      }

      // Everything that is still open ends up in the database too
      computer.disconnect();
      await app.lock();
      await app.press("stop");
      await settle();
      w.look();
      if (app.get().companion.kind !== "mirroring") w.open = null;
      checkDatabase(w);
    } catch (err) {
      throw new Error(`${err}\nseed ${seed}, the last steps:\n${trail.slice(-12).join("\n")}`, { cause: err });
    } finally {
      console.warn = warn;
      phone.close();
    }
  });
}
