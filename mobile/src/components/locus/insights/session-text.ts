import { formatDuration, formatTimeOfDay } from "@/format";
import type { SessionSummaryRow } from "@/types";

export function describeSession(s: SessionSummaryRow): string {
  if (s.kind !== "focus") return s.kind === "long_break" ? "Long break" : "Break";
  return s.taskTitle ?? (s.mode === "free" ? "Flow session" : "Focus session");
}

export function sessionTimes(s: SessionSummaryRow): string {
  return `${formatTimeOfDay(s.startedAtUtc)} – ${formatTimeOfDay(s.endedAtUtc)}`;
}

/** Times, then what stood out: "09:00 – 09:52 · +7m overtime · Quality 84 · 4 pickups". */
export function sessionMeta(s: SessionSummaryRow): string {
  const parts = [sessionTimes(s)];
  if (s.kind === "focus") {
    if (s.outcome === "abandoned") parts.push("Abandoned");
    else if (s.overtimeSec > 0) parts.push(`+${formatDuration(s.overtimeSec)} overtime`);
    if (s.qualityScore != null) parts.push(`Quality ${Math.round(s.qualityScore)}`);
    if (s.pickupCount) parts.push(`${s.pickupCount} ${s.pickupCount === 1 ? "pickup" : "pickups"}`);
  } else if (s.outcome === "skipped") {
    parts.push("Skipped");
  }
  if (s.sourcePlatform === "windows") parts.push("Computer");
  return parts.join(" · ");
}
