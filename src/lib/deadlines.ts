import type { AppSettings, ReminderMode, TaskItem } from "./types";

export interface DeadlineDraft {
  dueAtUtc: number | null;
  reminderMode: ReminderMode;
  reminderCount: number;
  reminderSpacingSec: number;
  remindAtDue: boolean;
  reminderOffsetsSec: number[];
}

export type DeadlineUrgency = "none" | "upcoming" | "approaching" | "overdue";

export const APPROACHING_WINDOW_SEC = 2 * 3600;

export function defaultDeadlineDraft(settings?: AppSettings | null): DeadlineDraft {
  return {
    dueAtUtc: null,
    reminderMode: settings?.defaultReminderMode ?? "custom",
    reminderCount: settings?.defaultReminderCount ?? 2,
    reminderSpacingSec: settings?.defaultReminderSpacingSec ?? 1800,
    remindAtDue: settings?.defaultRemindAtDue ?? true,
    reminderOffsetsSec: settings?.defaultReminderOffsetsSec?.length
      ? [...settings.defaultReminderOffsetsSec]
      : [3600, 900],
  };
}

export function taskToDeadlineDraft(task: TaskItem, settings?: AppSettings | null): DeadlineDraft {
  if (task.dueAtUtc == null) {
    return defaultDeadlineDraft(settings);
  }
  return {
    dueAtUtc: task.dueAtUtc,
    reminderMode: task.reminderMode,
    reminderCount: task.reminderCount,
    reminderSpacingSec: task.reminderSpacingSec,
    remindAtDue: task.remindAtDue,
    reminderOffsetsSec: task.reminderOffsetsSec.filter((v) => v > 0),
  };
}

export function computeReminderOffsetsSec(
  mode: ReminderMode,
  count: number,
  spacingSec: number,
  remindAtDue: boolean,
  customOffsetsSec: number[],
): number[] {
  const set = new Set<number>();
  if (mode === "spaced") {
    const n = Math.max(0, Math.min(10, Math.round(count)));
    const step = Math.max(60, Math.min(604_800, Math.round(spacingSec)));
    for (let i = 1; i <= n; i++) {
      set.add(i * step);
    }
    if (remindAtDue) set.add(0);
  } else if (mode === "custom") {
    for (const off of customOffsetsSec) {
      if (off >= 60 && off <= 2_592_000) {
        set.add(Math.round(off));
      }
    }
    const sorted = Array.from(set).sort((a, b) => b - a).slice(0, 10);
    set.clear();
    sorted.forEach((v) => set.add(v));
    if (remindAtDue) set.add(0);
  }
  return Array.from(set).sort((a, b) => b - a);
}

export function formatOffsetShort(sec: number): string {
  if (sec <= 0) return "At due";
  if (sec % 86400 === 0) return `${sec / 86400}d`;
  if (sec % 3600 === 0) return `${sec / 3600}h`;
  if (sec >= 3600) {
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${Math.max(1, Math.round(sec / 60))}m`;
}

export function getTaskDeadlineUrgency(task: TaskItem, nowSec = Math.floor(Date.now() / 1000)): DeadlineUrgency {
  if (task.status === "done" || task.status === "archived" || task.dueAtUtc == null) {
    return "none";
  }
  const diff = task.dueAtUtc - nowSec;
  if (diff <= 0) return "overdue";
  if (diff <= APPROACHING_WINDOW_SEC) return "approaching";
  return "upcoming";
}

/** The task whose deadline comes first, if that is close or already past. */
export function getPressingDeadline(
  tasks: TaskItem[],
  nowSec = Math.floor(Date.now() / 1000),
): { title: string; dueAtUtc: number; urgency: "approaching" | "overdue" } | null {
  let first: ReturnType<typeof getPressingDeadline> = null;
  for (const t of tasks) {
    const urgency = getTaskDeadlineUrgency(t, nowSec);
    if (t.dueAtUtc == null || (urgency !== "approaching" && urgency !== "overdue")) continue;
    if (!first || t.dueAtUtc < first.dueAtUtc) first = { title: t.title, dueAtUtc: t.dueAtUtc, urgency };
  }
  return first;
}

export function formatDeadlineLabel(dueAtUtc: number, nowSec = Math.floor(Date.now() / 1000)): string {
  const diff = dueAtUtc - nowSec;
  if (diff <= 0) {
    const ago = Math.abs(diff);
    if (ago < 60) return "Due now";
    if (ago < 3600) return `Overdue ${Math.floor(ago / 60)}m`;
    if (ago < 86400) return `Overdue ${Math.floor(ago / 3600)}h`;
    return `Overdue ${Math.floor(ago / 86400)}d`;
  }
  if (diff < 3600) {
    return `Due in ${Math.max(1, Math.ceil(diff / 60))}m`;
  }
  if (diff <= APPROACHING_WINDOW_SEC) {
    const h = Math.floor(diff / 3600);
    const m = Math.ceil((diff % 3600) / 60);
    return m > 0 && m < 60 ? `Due in ${h}h ${m}m` : `Due in ${h + (m === 60 ? 1 : 0)}h`;
  }
  const dueDate = new Date(dueAtUtc * 1000);
  const nowDate = new Date(nowSec * 1000);
  const hhmm = formatLocalTime(dueDate);

  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const startOfDue = new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate()).getTime();
  const dayDiff = Math.round((startOfDue - startOfToday) / 86_400_000);

  if (dayDiff === 0) return `Due ${hhmm}`;
  if (dayDiff === 1) return `Due tomorrow ${hhmm}`;
  if (dayDiff > 1 && dayDiff <= 6) {
    const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(dueDate);
    return `Due ${weekday} ${hhmm}`;
  }
  const md = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(dueDate);
  return `Due ${md} ${hhmm}`;
}

/** The deadline picked for a task that is still being typed, such as "Tomorrow 09:00". */
export function formatDraftDeadline(dueAtUtc: number, nowSec = Math.floor(Date.now() / 1000)): string {
  const label = formatDeadlineLabel(dueAtUtc, nowSec).replace(/^Due /, "");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Finished tasks grouped by day, latest first. Days are named for the past week; the rest is "Earlier". */
export function groupDoneByDay(tasks: TaskItem[], nowSec = Math.floor(Date.now() / 1000)): Array<{ label: string; tasks: TaskItem[] }> {
  const startOfDay = (sec: number) => {
    const d = new Date(sec * 1000);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const today = startOfDay(nowSec);
  const groups: Array<{ label: string; tasks: TaskItem[] }> = [];
  for (const t of [...tasks].sort((a, b) => (b.completedAtUtc ?? 0) - (a.completedAtUtc ?? 0))) {
    const days = t.completedAtUtc == null ? Infinity : Math.round((today - startOfDay(t.completedAtUtc)) / 86_400_000);
    const label =
      days <= 0
        ? "Today"
        : days === 1
          ? "Yesterday"
          : days <= 6
            ? new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(new Date(t.completedAtUtc! * 1000))
            : "Earlier";
    const last = groups[groups.length - 1];
    if (last?.label === label) last.tasks.push(t);
    else groups.push({ label, tasks: [t] });
  }
  return groups;
}

export function formatLocalTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatFireTimestamp(utcSec: number, dueAtUtc: number): string {
  const d = new Date(utcSec * 1000);
  const due = new Date(dueAtUtc * 1000);
  const sameDay =
    d.getFullYear() === due.getFullYear() &&
    d.getMonth() === due.getMonth() &&
    d.getDate() === due.getDate();
  const hhmm = formatLocalTime(d);
  if (sameDay) return hhmm;
  const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(d);
  return `${day} ${hhmm}`;
}

/** Today at 17:00 or, once that is close or past, on the hour about two hours from now. Null when that would be tomorrow. */
export function laterTodaySlot(now = new Date()): Date | null {
  const slot = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 17);
  if (slot.getTime() > now.getTime() + 5 * 60_000) return slot;
  if (now.getHours() + 2 > 23) return null;
  slot.setHours(now.getHours() + 2);
  return slot;
}

export function utcToLocalDateTimeInputs(utcSec: number): { date: string; time: string } {
  const d = new Date(utcSec * 1000);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const time = formatLocalTime(d);
  return { date, time };
}

export function localDateTimeInputsToUtc(dateStr: string, timeStr: string): number | null {
  if (!dateStr || !timeStr) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = timeStr.split(":").map(Number);
  if (!y || !m || !d || Number.isNaN(hh) || Number.isNaN(mm)) return null;
  const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (Number.isNaN(dt.getTime())) return null;
  return Math.floor(dt.getTime() / 1000);
}

export function sortTasksForDisplay(tasks: TaskItem[], autoSortByDeadline: boolean): TaskItem[] {
  if (!autoSortByDeadline) return tasks;
  return [...tasks].sort((a, b) => {
    const aHas = a.dueAtUtc != null;
    const bHas = b.dueAtUtc != null;
    if (aHas && bHas) {
      if (a.dueAtUtc !== b.dueAtUtc) return a.dueAtUtc! - b.dueAtUtc!;
      return a.sortOrder - b.sortOrder;
    }
    if (aHas) return -1;
    if (bHas) return 1;
    return a.sortOrder - b.sortOrder;
  });
}

export function spacingToUnitParts(spacingSec: number): { value: number; unit: "min" | "hr" | "day" } {
  if (spacingSec >= 86400 && spacingSec % 86400 === 0) {
    return { value: spacingSec / 86400, unit: "day" };
  }
  if (spacingSec >= 3600 && spacingSec % 3600 === 0) {
    return { value: spacingSec / 3600, unit: "hr" };
  }
  return { value: Math.max(1, Math.round(spacingSec / 60)), unit: "min" };
}

export function unitPartsToSec(value: number, unit: "min" | "hr" | "day"): number {
  const safe = Math.max(1, Math.round(value) || 1);
  if (unit === "day") return Math.min(604_800, safe * 86400);
  if (unit === "hr") return Math.min(604_800, safe * 3600);
  return Math.min(604_800, safe * 60);
}
