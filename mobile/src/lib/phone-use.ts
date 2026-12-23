import type { PickupResult } from "@/native/locusNative";
import type { ActivityEventRecord, LiveTimerSyncState, PhoneUse, SessionSegmentRecord } from "@/types";

/** A stretch of focus without a pause. `endMs` is Infinity while it's still going. */
export interface FocusRun {
  startMs: number;
  endMs: number;
}

export function focusRunsFromSegments(segments: SessionSegmentRecord[]): FocusRun[] {
  return segments
    .filter((s) => s.segmentType === "active" || s.segmentType === "overtime")
    .map((s) => ({ startMs: s.startedAtUtc * 1000, endMs: s.endedAtUtc * 1000 }));
}

/** The focus runs of a session on the computer, pieced together from the timer states it sends. */
export interface RemoteFocus {
  sessionId: string;
  runs: FocusRun[];
  /** Both as they were when the last run was seen. */
  pauseCount: number;
  pausedSec: number;
  seenMs: number;
  /** Focus from before the known runs, which an older desktop doesn't say more about. */
  missingSec: number;
}

/**
 * The desktop sends all of a session's runs. Older versions don't, so there they are worked out from
 * each state. States can go missing while the phone is disconnected. One missed pause can be worked out from how
 * long it took. After several, only what's certain is kept, so a pickup during a pause isn't counted.
 */
export function trackRemoteFocus(
  prev: RemoteFocus | null,
  remote: LiveTimerSyncState,
  clockOffsetMs: number,
  nowMs: number,
): RemoteFocus | null {
  if (!remote.sessionId || remote.kind !== "focus") return null;
  const toLocalMs = (utcMs: number | null) => (utcMs ? utcMs - clockOffsetMs : nowMs);
  const isRunning = remote.phase === "runningFocus" || remote.phase === "overtimeFocus";

  if (remote.focusRuns?.length) {
    const runs = remote.focusRuns.map(([start, end]) => ({
      startMs: toLocalMs(start * 1000),
      endMs: end == null ? Infinity : toLocalMs(end * 1000),
    }));
    return {
      sessionId: remote.sessionId,
      runs,
      pauseCount: remote.pauseCount,
      pausedSec: remote.accumulatedPausedSec,
      seenMs: nowMs,
      missingSec: 0,
    };
  }

  const accumulatedSec = remote.accumulatedActiveSec + remote.accumulatedOvertimeSec;
  const missingFrom = (runs: FocusRun[]) =>
    Math.max(0, accumulatedSec - focusMsUntil(isRunning ? toLocalMs(remote.runStartUtcMs) : nowMs, runs) / 1000);

  const startedMs = toLocalMs(remote.sessionStartedUtc ? remote.sessionStartedUtc * 1000 : null);
  const known: RemoteFocus =
    prev?.sessionId === remote.sessionId
      ? prev
      : {
          sessionId: remote.sessionId,
          runs: [{ startMs: startedMs, endMs: Infinity }],
          pauseCount: 0,
          pausedSec: 0,
          seenMs: startedMs,
          missingSec: 0,
        };
  const runs = known.runs.slice(0, -1);
  const last = known.runs[known.runs.length - 1];
  const pauses = remote.pauseCount - known.pauseCount;
  const endLast = (endMs: number) => runs.push({ startMs: last.startMs, endMs: Math.max(last.startMs, endMs) });
  const lastCertainMs = last.endMs === Infinity ? known.seenMs : last.endMs;

  if (!isRunning) {
    if (last.endMs !== Infinity) return known;
    endLast(pauses <= 1 ? toLocalMs(remote.pauseStartUtcMs) : lastCertainMs);
    return { ...known, runs, missingSec: missingFrom(runs) };
  }

  if (pauses <= 0) {
    runs.push({ startMs: last.startMs, endMs: Infinity });
  } else {
    const runStartMs = toLocalMs(remote.runStartUtcMs);
    // Time away that was counted as focus isn't in the paused time, so the runs then meet
    const pausedMs = Math.max(0, remote.accumulatedPausedSec - known.pausedSec) * 1000;
    endLast(pauses === 1 ? runStartMs - pausedMs : lastCertainMs);
    runs.push({ startMs: runStartMs, endMs: Infinity });
  }
  return {
    sessionId: remote.sessionId,
    runs,
    pauseCount: remote.pauseCount,
    pausedSec: remote.accumulatedPausedSec,
    seenMs: nowMs,
    missingSec: missingFrom(runs),
  };
}

function focusMsUntil(ms: number, runs: FocusRun[]): number {
  return runs.reduce((sum, r) => sum + Math.max(0, Math.min(ms, r.endMs) - r.startMs), 0);
}

function inFocus(ms: number, runs: FocusRun[]): boolean {
  return runs.some((r) => ms >= r.startMs && ms <= r.endMs);
}

/** Unlocking to use Locus, such as to pause and only then open another app, isn't a pickup. */
function isPickupInFocus(p: PickupResult, runs: FocusRun[]): boolean {
  return inFocus(p.unlockedAtMs, runs) && (p.glanced || (p.otherAppAtMs != null && inFocus(p.otherAppAtMs, runs)));
}

export function countPickups(pickups: PickupResult[], runs: FocusRun[]): number {
  return pickups.filter((p) => isPickupInFocus(p, runs)).length;
}

/** `activities` are the phone's own app intervals, which can reach into pauses. */
export function buildPhoneUse(
  sessionId: string,
  runs: FocusRun[],
  pickups: PickupResult[],
  activities: ActivityEventRecord[],
  missingSec = 0,
): PhoneUse {
  const counted = pickups.filter((p) => isPickupInFocus(p, runs));
  const apps = new Map<string, PhoneUse["apps"][number]>();
  let phoneSec = 0;
  let distractedSec = 0;
  const marks: PhoneUse["marks"] = [];
  const focusSecAt = (ms: number) => missingSec + focusMsUntil(ms, runs) / 1000;

  for (const p of counted) {
    if (!p.glanced) continue;
    const atSec = focusSecAt(p.unlockedAtMs);
    marks.push({ startSec: atSec, endSec: atSec, classification: "neutral" });
  }

  for (const a of activities) {
    const startMs = a.startedAtUtc * 1000;
    const endMs = startMs + a.durationSec * 1000;
    let usedMs = 0;
    for (const r of runs) {
      const from = Math.max(startMs, r.startMs);
      const to = Math.min(endMs, r.endMs);
      if (to <= from) continue;
      usedMs += to - from;
      marks.push({ startSec: focusSecAt(from), endSec: focusSecAt(to), classification: a.classification });
    }
    const sec = Math.round(usedMs / 1000);
    if (sec <= 0) continue;
    phoneSec += sec;
    if (a.classification === "distracting") distractedSec += sec;
    const key = `${a.appExe}::${a.appName}`;
    const app = apps.get(key);
    if (app) app.durationSec += sec;
    else apps.set(key, { appExe: a.appExe, appName: a.appName, classification: a.classification, durationSec: sec });
  }

  return {
    sessionId,
    pickups: counted.length,
    phoneSec,
    distractedSec,
    marks: marks.sort((a, b) => a.startSec - b.startSec),
    apps: [...apps.values()].sort((a, b) => b.durationSec - a.durationSec),
  };
}
