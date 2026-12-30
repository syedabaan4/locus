import type { AppSettings, DeadlineDraft, ReminderMode, TaskItem } from "./types";

export function formatClock(totalSec: number): { mins: string; secs: string; text: string } {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  const mins = String(m).padStart(2, "0");
  const secs = String(r).padStart(2, "0");
  return { mins, secs, text: `${mins}:${secs}` };
}

export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

export function formatTimeOfDay(utcSec: number): string {
  const d = new Date(utcSec * 1000);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDateShort(utcSec: number): string {
  const d = new Date(utcSec * 1000);
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function localDateStr(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Finished tasks grouped by day, latest first. Days are named for the past week; the rest is "Earlier". */
export function groupDoneByDay(tasks: TaskItem[], today = localDateStr()): { label: string; tasks: TaskItem[] }[] {
  const yesterday = shiftDateStr(today, -1);
  const weekAgo = shiftDateStr(today, -6);
  const groups: { label: string; tasks: TaskItem[] }[] = [];
  for (const t of [...tasks].sort((a, b) => (b.completedAtUtc ?? 0) - (a.completedAtUtc ?? 0))) {
    const at = new Date((t.completedAtUtc ?? 0) * 1000);
    const day = localDateStr(at);
    const label =
      day >= today ? "Today" : day === yesterday ? "Yesterday" : day >= weekAgo ? at.toLocaleDateString([], { weekday: "long" }) : "Earlier";
    const last = groups[groups.length - 1];
    if (last?.label === label) last.tasks.push(t);
    else groups.push({ label, tasks: [t] });
  }
  return groups;
}

export function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return localDateStr(dt);
}

export function currentWeekStartStr(date: Date = new Date()): string {
  const dow = (date.getDay() + 6) % 7; // Mon=0..Sun=6
  const dt = new Date(date.getFullYear(), date.getMonth(), date.getDate() - dow);
  return localDateStr(dt);
}

export function currentYearMonthStr(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(y, m - 1 + deltaMonths, 1);
  return currentYearMonthStr(dt);
}

export function formatHumanDate(dateStr: string): string {
  const today = localDateStr();
  if (dateStr === today) return "Today";
  if (dateStr === shiftDateStr(today, -1)) return "Yesterday";
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function formatHumanMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString([], { month: "long", year: "numeric" });
}

export function formatHumanWeekRange(weekStart: string): string {
  const end = shiftDateStr(weekStart, 6);
  const [sy, sm, sd] = weekStart.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const s = new Date(sy, sm - 1, sd).toLocaleDateString([], { month: "short", day: "numeric" });
  const e = new Date(ey, em - 1, ed).toLocaleDateString([], { month: "short", day: "numeric" });
  return `${s} – ${e}`;
}

export function formatDeadlineChip(dueAtUtc: number, nowUtc: number): {
  label: string;
  urgency: "overdue" | "soon" | "normal";
} {
  const diff = dueAtUtc - nowUtc;
  if (diff <= 0) {
    const past = Math.abs(diff);
    return {
      label: past < 60 ? "Overdue" : `${formatDuration(past)} overdue`,
      urgency: "overdue",
    };
  }
  if (diff < 3600) {
    return { label: `Due in ${formatDuration(diff)}`, urgency: "soon" };
  }
  if (diff < 86400) {
    return { label: `Today ${formatTimeOfDay(dueAtUtc)}`, urgency: diff < 4 * 3600 ? "soon" : "normal" };
  }
  return {
    label: `${formatDateShort(dueAtUtc)} ${formatTimeOfDay(dueAtUtc)}`,
    urgency: "normal",
  };
}

export function computeReminderOffsetsSec(
  mode: ReminderMode,
  count: number,
  spacingSec: number,
  remindAtDue: boolean,
  customOffsets: number[],
): number[] {
  if (mode === "none") return [];
  const set = new Set<number>();
  if (mode === "spaced") {
    const c = Math.max(0, Math.min(10, Math.floor(count)));
    const sp = Math.max(60, Math.floor(spacingSec));
    for (let i = 1; i <= c; i++) {
      set.add(i * sp);
    }
  } else {
    for (const off of customOffsets) {
      if (off >= 60) set.add(Math.floor(off));
    }
  }
  if (remindAtDue) set.add(0);
  return Array.from(set).sort((a, b) => b - a);
}

export function spacingToUnitParts(sec: number): { value: number; unit: "min" | "hr" | "day" } {
  if (sec >= 86400 && sec % 86400 === 0) return { value: sec / 86400, unit: "day" };
  if (sec >= 3600 && sec % 3600 === 0) return { value: sec / 3600, unit: "hr" };
  return { value: Math.max(1, Math.round(sec / 60)), unit: "min" };
}

export function unitPartsToSec(value: number, unit: "min" | "hr" | "day"): number {
  const v = Math.max(1, Math.floor(value));
  if (unit === "day") return v * 86400;
  if (unit === "hr") return v * 3600;
  return v * 60;
}

export function defaultDeadlineDraft(settings: AppSettings): DeadlineDraft {
  return {
    dueAtUtc: null,
    reminderMode: settings.defaultReminderMode === "none" ? "custom" : settings.defaultReminderMode,
    reminderCount: settings.defaultReminderCount,
    reminderSpacingSec: settings.defaultReminderSpacingSec,
    remindAtDue: settings.defaultRemindAtDue,
    reminderOffsetsSec: [...settings.defaultReminderOffsetsSec],
  };
}

export function taskToDeadlineDraft(task: TaskItem, settings: AppSettings): DeadlineDraft {
  if (task.dueAtUtc == null) return defaultDeadlineDraft(settings);
  return {
    dueAtUtc: task.dueAtUtc,
    reminderMode: task.reminderMode,
    reminderCount: task.reminderCount,
    reminderSpacingSec: task.reminderSpacingSec,
    remindAtDue: task.remindAtDue,
    reminderOffsetsSec: [...task.reminderOffsetsSec],
  };
}

export function generateId(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** Today at 17:00 or, once that is close or past, on the hour about two hours from now. Null when that would be tomorrow. */
export function laterTodaySlot(now = new Date()): Date | null {
  const slot = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 17);
  if (slot.getTime() > now.getTime() + 5 * 60_000) return slot;
  if (now.getHours() + 2 > 23) return null;
  slot.setHours(now.getHours() + 2);
  return slot;
}
