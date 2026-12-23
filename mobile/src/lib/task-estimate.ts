import { formatDuration } from "@/format";
import type { TaskItem } from "@/types";

/** The lengths offered when choosing an estimate, in seconds. */
export const ESTIMATE_CHOICES = [900, 1500, 2700, 3600, 5400, 7200];

/** "Today: 5 tasks, about 3h 10m", counting only the estimated time that is left. */
export function todayPlanLine(tasks: TaskItem[]): string {
  const today = tasks.filter((t) => t.status === "today");
  const leftSec = today.reduce((sum, t) => sum + Math.max(0, (t.estimatedSec ?? 0) - t.actualSec), 0);
  const count = today.length === 0 ? "no tasks" : today.length === 1 ? "1 task" : `${today.length} tasks`;
  return leftSec > 0 ? `Today: ${count}, about ${formatDuration(Math.ceil(leftSec / 60) * 60)}` : `Today: ${count}`;
}
