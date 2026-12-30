/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BREAK_OVER_MS, buildLockState, GONE_MS } from "@/lib/lock-state";
import type { LockState } from "@/native/locusNative";
import { lockAt, lockChangesAtMs, lockSeconds } from "./support/lock-at";
import { CASES, FIXTURE_FILE, fixtureText, FOCUS, NOW_MS } from "./support/lock-cases";

const build = (name: keyof typeof CASES) => {
  const state = buildLockState(CASES[name]);
  assert.ok(state, name);
  return state;
};
const labels = (s: LockState | null) => [s?.primary?.label ?? null, s?.secondary?.label ?? null];
const END = NOW_MS + 498_000;

test("the Kotlin tests read the same examples", () => {
  assert.equal(readFileSync(FIXTURE_FILE, "utf8").replaceAll("\r\n", "\n"), fixtureText(), "Run: npm run test:fixtures");
});

test("focus counts down to its end, then into overtime", () => {
  const s = build("focus");
  assert.equal(s.kind, "focus");
  assert.deepEqual(s.clock, { mode: "down", atMs: END });
  assert.equal(s.label, "Draft the pairing guide");
  assert.equal(s.meta, null);
  assert.deepEqual(s.bar, { total: 4, index: 1, lengthSec: 1500, doneSec: 1002 });
  assert.deepEqual(labels(s), ["Pause", "Stop"]);
  assert.equal(s.expiresAtMs, null);

  const next = lockAt(s, END);
  assert.equal(next?.kind, "overtime");
  assert.deepEqual(next?.clock, { mode: "up", atMs: END });
  assert.deepEqual(next?.bar, { total: 4, index: 1, lengthSec: 1500, doneSec: 1500 });
  assert.deepEqual(labels(next), ["Start break", "Stop"]);
  assert.equal(lockChangesAtMs(s, END), null);
});

test("without gentle overtime a break follows, then Break over, then nothing", () => {
  const s = build("focusThenBreak");
  const rest = lockAt(s, END);
  assert.equal(rest?.kind, "break");
  assert.deepEqual(rest?.clock, { mode: "down", atMs: END + 300_000 });
  assert.equal(rest?.label, "Short break");
  assert.equal(rest?.mood, "resting");
  const over = lockAt(s, END + 300_000);
  assert.equal(over?.kind, "breakOver");
  assert.deepEqual(over?.clock, { mode: "still", sec: 1500 });
  assert.deepEqual(labels(over), ["Start round 3", null]);
  assert.deepEqual(over?.bar, { total: 4, index: 2, lengthSec: 1500, doneSec: 0 });
  assert.equal(over?.expiresAtMs, END + 300_000 + BREAK_OVER_MS);
  assert.equal(lockAt(s, END + 300_000 + BREAK_OVER_MS), null);
});

test("a cadence can rule overtime out by itself", () => {
  const preset = { ...FOCUS.preset!, allowOvertime: false };
  assert.equal(buildLockState({ ...FOCUS, preset })?.next?.kind, "break");
});

test("the last round has a long break, and a new cycle after it", () => {
  const rest = build("focusThenLongBreak").next;
  assert.equal(rest?.label, "Long break");
  assert.deepEqual(rest?.clock, { mode: "down", atMs: END + 900_000 });
  assert.deepEqual(labels(rest?.next ?? null), ["Start focus", null]);
  assert.equal(rest?.next?.bar?.index, 0);
});

test("a break lasts at least a minute", () => {
  const preset = { ...FOCUS.preset!, shortBreakSec: 5 };
  assert.deepEqual(buildLockState({ ...FOCUS, preset, gentleOvertime: false })?.next?.clock, {
    mode: "down",
    atMs: END + 60_000,
  });
});

test("Flow counts up and has no end", () => {
  const s = build("flow");
  assert.equal(s.kind, "flow");
  assert.equal(lockSeconds(s, NOW_MS), 4328);
  assert.equal(s.meta, "Flow");
  assert.equal(s.bar, null);
  assert.equal(s.next, null);
  assert.deepEqual(labels(s), ["Pause", "Stop"]);
});

test("overtime counts up with a full bar", () => {
  const s = build("overtime");
  assert.equal(lockSeconds(s, NOW_MS), 197);
  assert.equal(s.meta, "Overtime");
  assert.equal(s.bar?.doneSec, 1500);
  assert.deepEqual(labels(s), ["Start break", "Stop"]);
});

test("a pause stands still at what was left, passed or over", () => {
  for (const [name, sec] of [["paused", 498], ["pausedFlow", 4328], ["pausedOvertime", 197]] as const) {
    const s = build(name);
    assert.equal(s.kind, "paused");
    assert.deepEqual(s.clock, { mode: "still", sec }, name);
    assert.equal(s.meta, "Paused");
    assert.deepEqual(labels(s), ["Resume", "Stop"]);
  }
  const s = build("breakPaused");
  assert.equal(s.kind, "breakPaused");
  assert.deepEqual(s.clock, { mode: "still", sec: 206 });
  assert.equal(s.label, "Short break");
  assert.deepEqual(s.bar, { total: 1, index: 0, lengthSec: 300, doneSec: 94 });
});

test("a break has one bar and can be skipped", () => {
  const s = build("break");
  assert.equal(s.label, "Short break");
  assert.equal(lockSeconds(s, NOW_MS), 206);
  assert.deepEqual(s.bar, { total: 1, index: 0, lengthSec: 300, doneSec: 94 });
  assert.deepEqual(labels(s), ["Skip break", "Stop"]);
  assert.equal(build("longBreak").label, "Long break");
});

test("away counts from when the user left", () => {
  const s = build("away");
  assert.equal(s.kind, "away");
  assert.equal(lockSeconds(s, NOW_MS), 312);
  assert.equal(s.meta, "Away");
  assert.deepEqual([s.primary?.action, s.secondary?.action], ["away_leave_out", "away_count"]);
  assert.deepEqual(labels(s), ["Leave it out", "Count it"]);
});

test("without the computer there are no buttons, and it says so", () => {
  const gone = Object.keys(CASES).filter((name) => name.endsWith("ComputerGone") && name !== "breakOverComputerGone");
  assert.equal(gone.length, 5);
  for (const name of gone) {
    const s = build(name);
    assert.deepEqual(labels(s), [null, null], name);
    assert.equal(s.meta, "Computer not connected", name);
    assert.equal(s.next, null, name);
  }
  const ended = lockAt(build("focusComputerGone"), END);
  assert.equal(ended?.kind, "ended");
  assert.equal(ended?.meta, "Time is up");
});

test("a session on a computer that never comes back leaves by itself", () => {
  const lostAt = NOW_MS - 60_000;
  // Paused: half an hour after contact was lost. Running: half an hour after its time was up
  const paused = buildLockState(CASES.pausedComputerGone);
  assert.equal(lockAt(paused, lostAt + GONE_MS - 1)?.kind, "paused");
  assert.equal(lockAt(paused, lostAt + GONE_MS), null);
  const focus = buildLockState(CASES.focusComputerGone);
  assert.equal(lockAt(focus, END + GONE_MS - 1)?.kind, "ended");
  assert.equal(lockAt(focus, END + GONE_MS), null);
});

test("the next round can start without the computer", () => {
  assert.deepEqual(build("breakOverComputerGone"), build("breakOver"));
});

test("nothing is shown while idle, or once Break over has waited long enough", () => {
  const idle = { ...FOCUS, phase: "idle" as const };
  assert.equal(buildLockState(idle), null);
  assert.equal(buildLockState({ ...idle, breakEndedAtMs: NOW_MS - BREAK_OVER_MS }), null);
});
