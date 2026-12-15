import type {
  LiveTimerSyncState,
  SyncTimerPhase,
  TimerConflictInfo,
} from "../types";

export function formatShortDur(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (s >= 60) {
    return `${Math.floor(s / 60)}m`;
  }
  return `${s}s`;
}

export function computeRemoteElapsedSec(
  remote: LiveTimerSyncState,
  nowUtcMs: number,
  clockOffsetMs: number,
): number {
  let runningDelta = 0;
  if (
    (remote.phase === "runningFocus" ||
      remote.phase === "overtimeFocus" ||
      remote.phase === "runningBreak") &&
    remote.runStartUtcMs != null
  ) {
    // clockOffsetMs = serverNowMs - clientNowMs, so remoteNowMs = clientNowMs + clockOffsetMs
    const remoteNowMs = nowUtcMs + clockOffsetMs;
    runningDelta = Math.floor(Math.max(0, remoteNowMs - remote.runStartUtcMs) / 1000);
  }
  return Math.max(
    0,
    remote.accumulatedActiveSec + remote.accumulatedOvertimeSec + runningDelta,
  );
}

export function buildDesktopConflictInfo(
  local: {
    sessionId: string | null;
    phase: SyncTimerPhase;
    elapsedSec: number;
    taskTitle: string | null;
    label: string;
  },
  remote: LiveTimerSyncState,
  nowUtcMs: number = Date.now(),
  clockOffsetMs: number = 0,
): TimerConflictInfo {
  const remoteElapsed = computeRemoteElapsedSec(remote, nowUtcMs, clockOffsetMs);
  const remoteLabel =
    remote.kind === "focus"
      ? remote.presetName
      : remote.kind === "long_break"
        ? "Long break"
        : "Break";
  const desktopOwnerName =
    remote.ownerName.trim() ||
    (remote.ownerPlatform === "windows" ? "Your computer" : "Phone");

  return {
    desktopSessionId: remote.sessionId ?? "",
    desktopOwnerName,
    desktopLabel: remoteLabel,
    desktopElapsedSec: remoteElapsed,
    desktopTaskTitle: remote.activeTaskTitle,
    desktopPhase: remote.phase,
    phoneSessionId: local.sessionId ?? "",
    phoneLabel: local.label,
    phoneElapsedSec: local.elapsedSec,
    phoneTaskTitle: local.taskTitle,
    phonePhase: local.phase,
  };
}
