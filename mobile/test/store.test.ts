/// <reference types="node" />
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "./support/app";
import { clock } from "./support/clock";
import { computer } from "./support/computer";
import { NOW_MS } from "./support/lock-cases";
import { phone } from "./support/phone";
import { openDatabaseSync } from "./support/stubs/expo-sqlite";

interface Row {
  id: string;
  kind: string;
  active_sec: number;
  overtime_sec: number;
  paused_sec: number;
  outcome: string;
  round_index: number;
  started_at_utc: number;
  ended_at_utc: number;
}
const sessions = () => openDatabaseSync().getAllSync("SELECT * FROM sessions ORDER BY started_at_utc, ended_at_utc") as unknown as Row[];
const segments = (id: string) =>
  openDatabaseSync().getAllSync(
    "SELECT segment_type, duration_sec FROM session_segments WHERE session_id = ? ORDER BY id",
    [id],
  );
const MIN = 60_000;
const kind = () => phone.lock()?.kind ?? null;

beforeEach(async () => {
  await app.fresh();
  // Real times: the counts of seconds below then come out even
  assert.equal(clock.now() - NOW_MS, 20);
});
afterEach(() => phone.close());

test("a session started and locked shows on the lock screen, and stopping there saves it", async () => {
  app.get().startFocus();
  await app.lock();
  assert.equal(kind(), "focus");
  await clock.advance(10 * MIN);
  await app.press("stop");
  assert.equal(kind(), null);
  const [row, ...rest] = sessions();
  assert.equal(rest.length, 0);
  assert.equal(row.active_sec, 600);
  assert.equal(row.outcome, "abandoned");
});

test("a task doesn't end before the session is written, even if Android is slow", async () => {
  phone.usageDelayMs = 6000;
  app.get().startFocus();
  await app.lock();
  await clock.advance(10 * MIN);
  await app.press("stop");
  assert.equal(sessions().length, 1);
});

test("overtime counts from the real end, however late JS wakes up", async () => {
  phone.alarmWorks = false;
  app.get().startFocus();
  await app.lock();
  await clock.advance(35 * MIN);
  assert.equal(kind(), "overtime");
  await app.press("start_break");
  assert.equal(kind(), "break");
  const [row] = sessions();
  assert.deepEqual([row.active_sec, row.overtime_sec, row.outcome], [1500, 600, "extended"]);
  assert.deepEqual(
    segments(row.id).map((s) => ({ ...s })),
    [
      { segment_type: "active", duration_sec: 1500 },
      { segment_type: "overtime", duration_sec: 600 },
    ],
  );
});

test("without gentle overtime, a round and its break that ended in the meantime are both saved as they were", async () => {
  app.get().updateSettings({ gentleOvertime: false });
  phone.alarmWorks = false;
  app.get().startFocus();
  await app.lock();
  const startedUtc = Math.floor(clock.now() / 1000);
  await clock.advance(42 * MIN);
  assert.equal(kind(), "breakOver");
  await app.press("tick");
  const rows = sessions();
  assert.deepEqual(
    rows.map((r) => [r.kind, r.active_sec, r.overtime_sec, r.outcome, r.started_at_utc - startedUtc, r.ended_at_utc - startedUtc]),
    [
      ["focus", 1500, 0, "completed", 0, 1500],
      ["short_break", 300, 0, "completed", 1500, 1800],
    ],
  );
  assert.equal(app.get().roundIndex, 2);
  assert.deepEqual([...phone.alerts], [4051], "only the alert that is still true");
});

test("Break over goes away after half an hour, counted from when the break ended", async () => {
  app.get().updateSettings({ gentleOvertime: false });
  app.get().startFocus();
  await app.lock();
  await clock.advance(31 * MIN);
  assert.equal(phone.shown?.title, "Break over");
  assert.equal(phone.shown?.subtitle, "Ready for round 2 of 4");
  assert.ok(phone.alerts.has(4051));
  await clock.advance(28 * MIN);
  await app.open();
  assert.equal(kind(), "breakOver", "opening the app doesn't take it away");
  await app.lock();
  await clock.advance(2 * MIN);
  assert.equal(kind(), null);
  await app.open();
  assert.equal(phone.shown, null);
  assert.equal(phone.alerts.size, 0);
});

test("a second tap on Skip break or Start break does nothing", async () => {
  app.get().startFocus();
  await app.lock();
  await clock.advance(26 * MIN);
  await Promise.all([app.press("start_break"), app.press("start_break")]);
  const breakId = app.get().sessionId;
  await clock.advance(MIN);
  await Promise.all([app.press("skip_break"), app.press("skip_break")]);
  assert.equal(kind(), "focus");
  const focusId = app.get().sessionId;
  await clock.advance(MIN);
  await app.press("skip_break");
  await app.press("start_break");
  await app.press("resume");
  await app.press("start_round");
  await app.press("nonsense" as "tick");
  assert.equal(app.get().sessionId, focusId);
  assert.equal(app.get().roundIndex, 2);
  assert.deepEqual(sessions().map((r) => r.kind), ["focus", "short_break"]);
  assert.equal(sessions()[1].id, breakId);
});

test("a button that no longer fits shows the picture again as it should be", async () => {
  app.get().startFocus();
  await app.lock();
  const before = phone.pushes;
  await app.press("skip_break");
  assert.equal(phone.pushes, before + 1);
  assert.equal(kind(), "focus");
});

test("the store's own buttons can't throw a new session away either", async () => {
  app.get().startFocus();
  const id = app.get().sessionId;
  app.get().skipBreak();
  app.get().startBreakNow();
  assert.equal(app.get().sessionId, id);
});

test("alerts leave once they are no longer true", async () => {
  app.get().startFocus();
  await app.lock();
  await clock.advance(26 * MIN);
  assert.deepEqual([...phone.alerts], [4050]);
  await app.press("pause");
  assert.deepEqual([...phone.alerts], [4050], "still overtime, only paused");
  await app.press("resume");
  await app.press("start_break");
  assert.deepEqual([...phone.alerts], []);
  await clock.advance(6 * MIN);
  assert.deepEqual([...phone.alerts], [4051]);
  await app.press("start_round");
  assert.deepEqual([...phone.alerts], []);
});

test("an alert from before a restart is taken away", async () => {
  app.get().startFocus();
  await app.lock();
  await clock.advance(26 * MIN);
  assert.equal(phone.alerts.size, 1);
  await app.restart();
  await app.press("tick");
  assert.equal(phone.alerts.size, 0);
});

test("a button works in a process that was only just started", async () => {
  app.get().startFocus();
  await clock.advance(5 * MIN);
  await app.lock();
  await app.restart();
  await app.press("resume");
  assert.equal(kind(), "focus");
  const left = phone.lock()?.clock;
  assert.ok(left?.mode === "down" && Math.abs(left.atMs - clock.now() - 20 * MIN) < 2000);
});

// --- Android closes Locus ---

/** Closed `afterMs` into a locked phone, and opened again an hour later. */
async function closedAfter(afterMs: number) {
  await app.lock();
  await clock.advance(afterMs);
  await app.restart();
  await clock.advance(60 * MIN);
  await app.open();
}

test("focus counts up to the moment Android closed Locus", async () => {
  app.get().startFocus();
  await clock.advance(MIN);
  await closedAfter(15 * MIN);
  assert.equal(kind(), "paused");
  assert.ok(Math.abs(app.get().elapsedSec - 16 * 60) <= 2, `${app.get().elapsedSec}s`);
  app.get().stopTimer();
  await clock.advance(1000);
  assert.ok(Math.abs(sessions()[0].active_sec - 16 * 60) <= 2);
});

test("Flow too, and the hour it was closed isn't added", async () => {
  app.get().selectPreset("preset_free");
  app.get().startFocus();
  await closedAfter(90 * MIN);
  await clock.advance(5 * MIN);
  assert.ok(Math.abs(app.get().elapsedSec - 90 * 60) <= 2, `${app.get().elapsedSec}s`);
});

test("a pause doesn't gain time when Locus is closed", async () => {
  app.get().startFocus();
  await clock.advance(5 * MIN);
  app.get().togglePause();
  await closedAfter(30 * MIN);
  assert.equal(kind(), "paused");
  assert.equal(app.get().elapsedSec, 300);
});

test("a round that ended before Locus was closed went on as overtime", async () => {
  phone.alarmWorks = false;
  app.get().startFocus();
  await closedAfter(40 * MIN);
  assert.equal(app.get().prePausePhase, "overtimeFocus");
  assert.equal(app.get().elapsedSec, 1500);
  assert.ok(Math.abs(app.get().overtimeSec - 15 * 60) <= 2);
});

test("a round and its break that ended before Locus was closed are both saved", async () => {
  phone.alarmWorks = false;
  app.get().updateSettings({ gentleOvertime: false });
  app.get().startFocus();
  await closedAfter(40 * MIN);
  await clock.advance(1000);
  assert.deepEqual(sessions().map((s) => [s.kind, s.active_sec]), [["focus", 1500], ["short_break", 300]]);
  assert.equal(app.get().phase, "idle");
  assert.equal(app.get().roundIndex, 2);
});

test("closed twice before anyone looks: only the first time counts", async () => {
  app.get().startFocus();
  await app.lock();
  await clock.advance(10 * MIN);
  await app.restart();
  await clock.advance(30 * MIN);
  await closedAfter(0);
  assert.ok(Math.abs(app.get().elapsedSec - 600) <= 2, `${app.get().elapsedSec}s`);
});

test("closed again right after it came back: nothing is counted twice", async () => {
  app.get().startFocus();
  await closedAfter(10 * MIN);
  await closedAfter(20 * MIN);
  assert.ok(Math.abs(app.get().elapsedSec - 600) <= 2, `${app.get().elapsedSec}s`);
});

test("if nobody knows when it was closed, no time is made up", async () => {
  app.get().startFocus();
  await clock.advance(5 * MIN);
  phone.remembersExits = false;
  await closedAfter(10 * MIN);
  const sec = app.get().elapsedSec;
  assert.ok(sec <= 300 && sec >= 285, `${sec}s`);
});

test("closed while a round is being saved: the round and what follows are both there", async () => {
  phone.usageDelayMs = 4000;
  app.get().startFocus();
  await clock.advance(26 * MIN);
  app.get().startBreakNow();
  await clock.advance(100);
  assert.equal(sessions().length, 0);
  await app.restart();
  await app.open();
  assert.equal(kind(), "breakPaused");
  await clock.advance(5000);
  assert.deepEqual(sessions().map((s) => [s.kind, s.active_sec]), [["focus", 1500]]);
  await app.restart();
  await app.open();
  await clock.advance(5000);
  assert.equal(kind(), "breakPaused");
  assert.equal(sessions().length, 1);
});

test("closed while a stopped session is being saved: it's saved once and stays stopped", async () => {
  phone.usageDelayMs = 4000;
  app.get().startFocus();
  await clock.advance(10 * MIN);
  app.get().stopTimer();
  await clock.advance(100);
  await app.restart();
  await app.open();
  assert.equal(app.get().phase, "idle");
  await clock.advance(5000);
  assert.deepEqual(sessions().map((s) => s.active_sec), [600]);
});

// --- With the computer ---

async function onComputer(command = "start_focus") {
  computer.connect();
  computer.run({ command: "start_focus" });
  if (command !== "start_focus") computer.run({ command });
  await clock.advance(200);
}

test("a round on the computer is followed, with its buttons", async () => {
  await onComputer();
  await app.lock();
  assert.equal(kind(), "focus");
  await app.press("pause");
  assert.equal(computer.phase, "paused");
  assert.equal(kind(), "paused");
  await app.press("resume");
  await clock.advance(25 * MIN + 2000);
  assert.equal(kind(), "overtime");
  await app.press("start_break");
  assert.equal(kind(), "break");
  await clock.advance(5 * MIN + 2000);
  assert.equal(kind(), "breakOver");
  await app.press("start_round");
  assert.equal(computer.phase, "runningFocus");
  assert.equal(kind(), "focus");
  assert.equal(sessions().length, 0, "the computer saves its own");
});

test("away is answered from the lock screen", async () => {
  for (const [action, counted] of [["away_leave_out", false], ["away_count", true]] as const) {
    await onComputer();
    await app.lock();
    await clock.advance(MIN);
    computer.goAway();
    await clock.advance(5 * MIN);
    assert.equal(kind(), "away");
    await app.press("resume");
    assert.equal(kind(), "away", "resume isn't the question that was asked");
    await app.press(action);
    assert.equal(kind(), "focus");
    const ends = phone.lock()?.clock;
    const leftMs = ends?.mode === "down" ? ends.atMs - clock.now() : 0;
    assert.ok(Math.abs(leftMs - (counted ? 19 : 24) * MIN) < 5000, `${action}: ${leftMs / MIN}`);
    await app.press("stop");
    await app.open();
  }
});

test("losing the computer takes the buttons away and says so, and they come back with it", async () => {
  await onComputer();
  await app.lock();
  computer.disconnect();
  await clock.advance(100);
  assert.equal(phone.lock()?.meta, "Computer not connected");
  assert.equal(phone.lock()?.primary, null);
  await app.press("stop");
  assert.equal(computer.phase, "runningFocus");
  await clock.advance(30 * MIN);
  assert.equal(kind(), "ended");
  computer.connect();
  await clock.advance(200);
  assert.equal(kind(), "overtime");
  assert.ok(phone.lock()?.primary);
});

test("with the computer gone after a break, the next round starts here", async () => {
  await onComputer("start_break");
  await app.lock();
  await clock.advance(6 * MIN);
  assert.equal(kind(), "breakOver");
  const { roundIndex, cycleGroupId } = app.get();
  computer.disconnect();
  await clock.advance(MIN);
  assert.equal(phone.lock()?.primary?.label, "Start round 2");
  await app.press("start_round");
  assert.equal(kind(), "focus");
  assert.equal(app.get().companion.kind, "none");
  assert.deepEqual([app.get().roundIndex, app.get().cycleGroupId], [roundIndex, cycleGroupId]);
});

test("Break over stays when the phone stops waiting for the computer", async () => {
  await onComputer("start_break");
  await clock.advance(6 * MIN);
  const expires = phone.lock()?.expiresAtMs;
  computer.disconnect();
  await clock.advance(15_000);
  assert.equal(app.get().companion.kind, "none");
  assert.equal(kind(), "breakOver");
  assert.equal(phone.lock()?.expiresAtMs, expires);
  assert.equal(phone.lock()?.primary?.label, "Start round 2");
});

test("a computer that doesn't answer Start: the round begins here, from when it was pressed", async () => {
  app.get().updateSettings({ gentleOvertime: false });
  app.get().startFocus();
  await app.lock();
  await clock.advance(31 * MIN);
  computer.connect();
  await clock.advance(200);
  computer.answers = false;
  const pressedMs = clock.now();
  await app.press("start_round");
  assert.equal(kind(), "focus");
  assert.equal(app.get().companion.kind, "none");
  const c = phone.lock()?.clock;
  assert.ok(c?.mode === "down" && Math.abs(c.atMs - pressedMs - 25 * MIN) < 100);
});

test("a session whose computer never comes back leaves the phone, and returns with the computer", async () => {
  await onComputer("pause");
  computer.disconnect();
  await app.lock();
  await clock.advance(29 * MIN);
  assert.equal(phone.lock()?.meta, "Computer not connected");
  await clock.advance(2 * MIN);
  assert.equal(phone.lock(), null);
  // Opening Locus sends everything again, and that mustn't bring it back for a moment
  await app.open();
  await clock.advance(2000);
  assert.equal(phone.shown, null);
  computer.connect();
  await clock.advance(500);
  assert.equal(kind(), "paused");
  assert.equal(phone.lock()?.primary?.label, "Resume");
});

test("a break that ended long ago on the computer isn't shown as new", async () => {
  await onComputer("start_break");
  computer.disconnect();
  await app.lock();
  await clock.advance(60 * MIN);
  await app.restart();
  await app.press("tick");
  computer.connect();
  await clock.advance(500);
  assert.equal(kind(), null);
  assert.equal(phone.shown, null);
});

test("how long Break over still waits doesn't start again with each connection", async () => {
  await onComputer("start_break");
  await clock.advance(10 * MIN);
  const expires = phone.lock()?.expiresAtMs ?? 0;
  assert.ok(Math.abs(expires - (NOW_MS + 35 * MIN)) < 3000);
  for (let i = 0; i < 3; i++) {
    computer.disconnect();
    await clock.advance(20_000);
    computer.connect();
    await clock.advance(200);
    assert.ok(Math.abs((phone.lock()?.expiresAtMs ?? 0) - expires) < 1500);
  }
});

test("a phone session that ended in the meantime isn't saved too long when the computer takes over", async () => {
  app.get().updateSettings({ gentleOvertime: false });
  phone.alarmWorks = false;
  app.get().startFocus();
  await app.lock();
  await clock.advance(3 * 60 * MIN);
  await onComputer();
  await clock.advance(500);
  assert.equal(kind(), "focus");
  assert.deepEqual(sessions().map((r) => [r.kind, r.active_sec]), [["focus", 1500], ["short_break", 300]]);
});

test("nothing is sent again while nothing changes, though the computer's clock wanders", async () => {
  await onComputer();
  await clock.advance(5000);
  const before = phone.pushes;
  for (let i = 0; i < 20; i++) {
    computer.clockAheadMs = (i % 3) * 400;
    await clock.advance(1000);
  }
  assert.equal(phone.pushes, before);
});

test("what changes on the notification is sent: a new name, overtime off, another cadence", async () => {
  app.get().addTask("Write");
  const id = app.get().tasks[0].id;
  app.get().startFocus(null, id);
  assert.equal(phone.lock()?.label, "Write");
  app.get().editTask(id, { title: "Rewrite" });
  assert.equal(phone.lock()?.label, "Rewrite");
  app.get().updateSettings({ gentleOvertime: false });
  assert.equal(phone.lock()?.next?.kind, "break");
  app.get().removeTasks([id]);
  assert.equal(phone.lock()?.label, "");
  await clock.advance(30 * MIN + 1000);
  assert.equal(kind(), "breakOver");
  app.get().selectPreset("preset_50_10");
  assert.equal(kind(), null);
});

test("a session here goes on after its round, though the computer has a break over", async () => {
  await onComputer("start_break");
  await clock.advance(6 * MIN);
  computer.disconnect();
  await clock.advance(12_000);
  app.get().startFocus();
  await clock.advance(16 * 1000);
  computer.connect();
  await clock.advance(1000);
  await app.lock();
  await clock.advance(30 * MIN);
  assert.equal(kind(), "overtime");
  await app.press("stop");
  assert.equal(sessions().length, 1);
  assert.equal(sessions()[0].active_sec, 1500);
});

test("this phone's Break over isn't replaced by an old one on the computer", async () => {
  await onComputer("start_break");
  await clock.advance(6 * MIN);
  computer.disconnect();
  await app.lock();
  await clock.advance(60 * MIN);
  await app.restart();
  await app.open();
  app.get().updateSettings({ gentleOvertime: false });
  app.get().startFocus();
  await clock.advance(20 * MIN);
  computer.connect();
  await clock.advance(11 * MIN);
  assert.equal(kind(), "breakOver");
  assert.equal(phone.lock()?.primary?.label, "Start round 2");
  computer.disconnect();
  await clock.advance(20_000);
  computer.connect();
  await clock.advance(500);
  assert.equal(phone.lock()?.primary?.label, "Start round 2");
  await app.lock();
  await app.press("start_round");
  assert.equal(computer.phase, "runningFocus");
  assert.equal(app.get().roundIndex, 2);
});

test("Start, then lock at once: it's there even if the computer never answers", async () => {
  computer.connect();
  await clock.advance(200);
  computer.answers = false;
  app.get().startFocus();
  await app.lock();
  assert.equal(kind(), "focus");
  await clock.advance(10 * MIN);
  await app.press("stop");
  assert.equal(sessions()[0].active_sec, 600);
});

test("Start, then lock at once: the computer still takes the session over", async () => {
  computer.connect();
  await clock.advance(200);
  computer.latencyMs = 400;
  app.get().startFocus();
  await app.lock();
  await clock.advance(1000);
  assert.equal(app.get().companion.kind, "mirroring");
  assert.equal(kind(), "focus");
  await app.press("stop");
  assert.equal(computer.phase, "idle");
  assert.equal(sessions().length, 0);
});

test("saving a session doesn't take the next one's checkpoint", async () => {
  phone.usageDelayMs = 2000;
  app.get().startFocus();
  await clock.advance(MIN);
  app.get().stopTimer();
  app.get().startFocus();
  const id = app.get().sessionId;
  await clock.advance(3000);
  await app.lock();
  await app.restart();
  await app.press("tick");
  assert.equal(app.get().sessionId, id);
  assert.equal(kind(), "paused");
  assert.equal(sessions().length, 1);
});

test("a computer that is gone without a word: the first button finds out", async () => {
  await onComputer();
  await app.lock();
  computer.answers = false;
  await app.press("pause");
  assert.equal(phone.lock()?.meta, "Computer not connected");
  assert.equal(phone.lock()?.primary, null);
});

test("a round that ends on a computer that is gone without a word doesn't offer a break", async () => {
  await onComputer();
  await app.lock();
  computer.answers = false;
  await clock.advance(26 * MIN);
  assert.equal(kind(), "ended");
});

test("Start round on a computer that is gone without a word starts it here", async () => {
  await onComputer("start_break");
  await app.lock();
  await clock.advance(6 * MIN);
  computer.answers = false;
  await app.press("start_round");
  assert.equal(app.get().companion.kind, "none");
  assert.equal(app.get().roundIndex, 2);
  assert.equal(kind(), "focus");
});

test("a break that ends while the computer is gone leaves the next round to start here", async () => {
  await onComputer("start_break");
  await app.lock();
  await clock.advance(MIN);
  computer.disconnect();
  await clock.advance(5 * MIN);
  assert.equal(kind(), "breakOver");
  assert.equal(phone.lock()?.primary?.label, "Start round 2");
  const { cycleGroupId } = app.get();
  await app.press("start_round");
  assert.equal(kind(), "focus");
  assert.deepEqual([app.get().roundIndex, app.get().cycleGroupId], [2, cycleGroupId]);
});

test("the computer going without a word in a break doesn't get in the way of the next round", async () => {
  phone.alarmWorks = false;
  await onComputer("start_break");
  await app.lock();
  computer.answers = false;
  await clock.advance(6 * MIN);
  assert.equal(phone.lock()?.primary?.label, "Start round 2");
  await app.press("start_round");
  assert.equal(kind(), "focus");
  assert.equal(app.get().roundIndex, 2);
});
