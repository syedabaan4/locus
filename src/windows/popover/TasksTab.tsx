import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bell,
  CalendarClock,
  CheckCheck,
  Clock,
  CornerDownLeft,
  Inbox,
  MoreHorizontal,
  Play,
  Plus,
  Sun,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Hint } from "@/components/locus/hint";
import { StateEmpty } from "@/components/locus/state-empty";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUndoableDelete } from "@/hooks/use-undoable-delete";
import { api } from "@/lib/api";
import {
  formatDeadlineLabel,
  getTaskDeadlineUrgency,
  sortTasksForDisplay,
  type DeadlineDraft,
} from "@/lib/deadlines";
import { formatDuration } from "@/lib/format";
import type { AppSettings, TaskItem } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TasksTabProps {
  tasks: TaskItem[];
  activeTaskId: string | null;
  settings: AppSettings | null;
  draftDeadline: DeadlineDraft | null;
  onOpenTaskDeadline: (task: TaskItem) => void;
  onOpenDraftDeadline: (draftTitle: string) => void;
  onClearDraftDeadline: () => void;
  onToggleAutoSort: () => void;
  onTasksUpdated: () => void;
  onStartTask: (taskId: string) => void;
  /** Reports the task hidden while its delete can still be undone, so counts elsewhere stay in sync. */
  onPendingDeleteChange?: (taskId: string | null) => void;
}

type Filter = "today" | "backlog" | "done";

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: "today", label: "Today" },
  { value: "backlog", label: "Backlog" },
  { value: "done", label: "Done" },
];

/** "Today: 5 tasks, about 3h 10m", counting only the estimated time that is left. */
function todayPlanLine(tasks: TaskItem[]): string {
  const today = tasks.filter((t) => t.status === "today");
  const leftSec = today.reduce((sum, t) => sum + Math.max(0, (t.estimatedSec ?? 0) - t.trackedSec), 0);
  const count = today.length === 0 ? "no tasks" : today.length === 1 ? "1 task" : `${today.length} tasks`;
  return leftSec > 0 ? `Today: ${count}, about ${formatDuration(Math.ceil(leftSec / 60) * 60)}` : `Today: ${count}`;
}

type Action = {
  id: string;
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
  separatorBefore?: boolean;
};

export function TasksTab({
  tasks,
  activeTaskId,
  settings,
  draftDeadline,
  onOpenTaskDeadline,
  onOpenDraftDeadline,
  onClearDraftDeadline,
  onToggleAutoSort,
  onTasksUpdated,
  onStartTask,
  onPendingDeleteChange,
}: TasksTabProps) {
  const [filter, setFilter] = useState<Filter>("today");
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const del = useUndoableDelete<TaskItem>({
    getId: (t) => t.id,
    describe: (t) => `“${t.title}”`,
    commit: (t) => api.removeTask(t.id),
    onCommitted: onTasksUpdated,
  });

  const pendingId = del.pending?.id ?? null;
  useEffect(() => onPendingDeleteChange?.(pendingId), [pendingId, onPendingDeleteChange]);

  const autoSort = settings?.autoSortByDeadline ?? false;
  const live = tasks.filter((t) => !del.isPending(t));
  const filtered = live.filter((t) => t.status === filter);
  const visible = filter === "done" ? filtered : sortTasksForDisplay(filtered, autoSort);
  const count = (f: Filter) => live.filter((t) => t.status === f).length;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = draft.trim();
    if (!title) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    const created = await api.addTask(title, null, null, filter === "done" ? "today" : filter);
    if (draftDeadline?.dueAtUtc != null) {
      await api.setTaskDeadline({
        id: created.id,
        dueAtUtc: draftDeadline.dueAtUtc,
        reminderMode: draftDeadline.reminderMode,
        reminderCount: draftDeadline.reminderCount,
        reminderSpacingSec: draftDeadline.reminderSpacingSec,
        remindAtDue: draftDeadline.remindAtDue,
        reminderOffsetsSec: draftDeadline.reminderOffsetsSec,
      });
      onClearDraftDeadline();
    }
    setDraft("");
    if (filter === "done") setFilter("today");
    onTasksUpdated();
  };

  const setStatus = useCallback(
    async (task: TaskItem, status: Filter) => {
      const prev = task.status as Filter;
      await api.editTask({ id: task.id, status });
      onTasksUpdated();
      if (status === "done") {
        toast(`Completed “${task.title}”`, {
          duration: 4000,
          action: {
            label: "Undo",
            onClick: () => void api.editTask({ id: task.id, status: prev }).then(onTasksUpdated),
          },
        });
      }
    },
    [onTasksUpdated],
  );

  // Keeps a second click from moving the same task twice before the list refreshes
  const planning = useRef(new Set<string>());
  const planForToday = useCallback(
    async (task: TaskItem) => {
      if (planning.current.has(task.id)) return;
      planning.current.add(task.id);
      try {
        await api.editTask({ id: task.id, status: "today" });
      } catch (err) {
        planning.current.delete(task.id);
        throw err;
      }
      onTasksUpdated();
      toast(`Moved “${task.title}” to Today`, {
        duration: 4000,
        action: {
          label: "Undo",
          onClick: () => {
            planning.current.delete(task.id);
            void api.editTask({ id: task.id, status: "backlog" }).then(onTasksUpdated);
          },
        },
      });
    },
    [onTasksUpdated],
  );
  // Once the refreshed list shows a task in Today, it can be planned again later
  useEffect(() => {
    for (const t of tasks) if (t.status !== "backlog") planning.current.delete(t.id);
  }, [tasks]);

  const move = useCallback(
    async (index: number, dir: -1 | 1) => {
      const target = index + dir;
      if (target < 0 || target >= visible.length) return;
      const ids = visible.map((t) => t.id);
      const [moved] = ids.splice(index, 1);
      ids.splice(target, 0, moved);
      await api.reorderTaskList(ids);
      onTasksUpdated();
    },
    [visible, onTasksUpdated],
  );

  const actionsFor = (task: TaskItem, idx: number): Action[] => {
    const done = task.status === "done";
    const list: Action[] = [];
    if (!done) list.push({ id: "start", label: "Start focusing", icon: <Play className="fill-current" />, onSelect: () => onStartTask(task.id) });
    if (!done) {
      list.push({
        id: "deadline",
        label: task.dueAtUtc != null ? "Edit deadline…" : "Set deadline…",
        icon: <CalendarClock />,
        onSelect: () => onOpenTaskDeadline(task),
      });
    }
    list.push({
      id: "done",
      label: done ? "Mark as not done" : "Mark as done",
      icon: <CheckCheck />,
      onSelect: () => void setStatus(task, done ? "today" : "done"),
    });
    if (task.status !== "today") list.push({ id: "today", label: "Move to Today", icon: <Sun />, onSelect: () => void setStatus(task, "today") });
    if (task.status !== "backlog") list.push({ id: "backlog", label: "Move to Backlog", icon: <Inbox />, onSelect: () => void setStatus(task, "backlog") });
    list.push(
      { id: "up", label: "Move up", icon: <ArrowUp />, disabled: autoSort || idx === 0, onSelect: () => void move(idx, -1), separatorBefore: true },
      { id: "down", label: "Move down", icon: <ArrowDown />, disabled: autoSort || idx >= visible.length - 1, onSelect: () => void move(idx, 1) },
      { id: "delete", label: "Delete", icon: <Trash2 />, destructive: true, separatorBefore: true, onSelect: () => void del.stage(task) },
    );
    return list;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <form onSubmit={add} noValidate>
        <InputGroup className="bg-transparent">
          <InputGroupInput
            ref={inputRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setInvalid(false);
            }}
            placeholder={filter === "backlog" ? "Add to backlog…" : "Add a task…"}
            aria-label="New task"
            aria-invalid={invalid || undefined}
          />
          <InputGroupAddon align="inline-end" className="gap-1">
            <Hint
              label={
                draftDeadline?.dueAtUtc != null
                  ? formatDeadlineLabel(draftDeadline.dueAtUtc, nowSec)
                  : "Set deadline & reminders"
              }
              side="left"
            >
              <InputGroupButton
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Set deadline and reminders for new task"
                onClick={() => onOpenDraftDeadline(draft.trim() || "New task")}
                className={cn(draftDeadline?.dueAtUtc != null && "text-overtime")}
              >
                <CalendarClock />
              </InputGroupButton>
            </Hint>
            {draft.trim() && (
              <InputGroupButton type="submit" size="xs" variant="default" aria-label="Add task">
                Add
                <CornerDownLeft />
              </InputGroupButton>
            )}
          </InputGroupAddon>
        </InputGroup>
      </form>

      <div className="flex items-center gap-1.5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={filter}
          onValueChange={(v) => v && setFilter(v as Filter)}
          className="flex-1"
          aria-label="Task list"
        >
          {FILTERS.map((f) => (
            <ToggleGroupItem key={f.value} value={f.value} className="flex-1 gap-1.5">
              {f.label}
              <span className="text-xs text-muted-foreground tabular">{count(f.value)}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Hint label={autoSort ? "Sorted by deadline (click for manual)" : "Manual order (click to sort by deadline)"} side="left">
          <Button
            type="button"
            variant={autoSort ? "secondary" : "outline"}
            size="icon-sm"
            aria-label={autoSort ? "Disable deadline sorting" : "Sort tasks by deadline"}
            aria-pressed={autoSort}
            onClick={onToggleAutoSort}
            className={cn("h-8 w-8 shrink-0", autoSort ? "text-foreground" : "text-muted-foreground")}
          >
            <ArrowUpDown className="size-3.5" />
          </Button>
        </Hint>
      </div>

      {/* Only the list scrolls, so adding and filtering stay in reach. The -mt-3 pt-3 keeps the
          top fade over empty space until the list is scrolled. */}
      <div className="scroll-fade -mx-4 -mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-4">
        {visible.length === 0 ? (
          <StateEmpty
            compact
            title={filter === "today" ? "Nothing planned for today" : filter === "backlog" ? "Backlog is empty" : "Nothing finished yet"}
          />
        ) : (
          <ul className="-mx-1 space-y-0.5" aria-label={`${filter} tasks`}>
            {visible.map((task, idx) => {
              const done = task.status === "done";
              const selected = task.id === activeTaskId;
              const actions = actionsFor(task, idx);
              const over = task.estimatedSec ? task.trackedSec > task.estimatedSec : false;
              const urgency = getTaskDeadlineUrgency(task, nowSec);
              const hasTimeMeta = task.trackedSec > 0 || task.estimatedSec != null;
              const hasDeadlineMeta = task.dueAtUtc != null && !done;
              return (
                <ContextMenu key={task.id}>
                  <ContextMenuTrigger asChild>
                    <li
                      className={cn(
                        "group flex items-center gap-3 rounded-lg border border-transparent px-2 py-2 transition-colors hover:bg-accent/50 data-[state=open]:bg-accent/50",
                        selected && "border-border bg-accent/40",
                      )}
                    >
                      <Checkbox
                        checked={done}
                        onCheckedChange={(v) => void setStatus(task, v ? "done" : "today")}
                        aria-label={done ? `Mark “${task.title}” as not done` : `Complete “${task.title}”`}
                        className="rounded-full"
                      />
                      <div className="min-w-0 flex-1">
                        <div className={cn("truncate text-sm", done && "text-muted-foreground line-through decoration-muted-foreground/50")} title={task.title}>
                          {task.title}
                        </div>
                        {(hasTimeMeta || hasDeadlineMeta || selected) && (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular">
                            {hasTimeMeta && (
                              <span className="inline-flex items-center gap-1">
                                <Clock className="size-3" />
                                <span className={cn(over && !done && "text-overtime")}>{formatDuration(task.trackedSec)}</span>
                                {task.estimatedSec ? <span>of {formatDuration(task.estimatedSec)}</span> : <span>tracked</span>}
                              </span>
                            )}
                            {hasDeadlineMeta && (
                              <button
                                type="button"
                                onClick={() => onOpenTaskDeadline(task)}
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                                  urgency === "overdue" && "text-distract",
                                  urgency === "approaching" && "text-overtime",
                                )}
                              >
                                {task.reminderMode !== "none" ? <Bell className="size-3" /> : <CalendarClock className="size-3" />}
                                <span>{formatDeadlineLabel(task.dueAtUtc!, nowSec)}</span>
                              </button>
                            )}
                            {selected && <span className="text-focus">· In focus</span>}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`More actions for ${task.title}`}
                              className="touch-reveal text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                            >
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-44">
                            {actions.map((a) => (
                              <MenuEntry key={a.id} action={a} kind="dropdown" />
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                        {task.status === "backlog" && (
                          <Button
                            size="xs"
                            variant="secondary"
                            // The plus has 2px of empty space on each side of its 12px box.
                            className="gap-0.5 rounded-full has-[>svg]:pr-2 has-[>svg]:pl-1.5"
                            aria-label={`Add ${task.title} to Today`}
                            onClick={() => void planForToday(task)}
                          >
                            <Plus />
                            Today
                          </Button>
                        )}
                        {task.status === "today" && (
                          <Hint label="Focus on this" side="left">
                            <Button
                              size="icon-sm"
                              variant={selected ? "default" : "secondary"}
                              className="rounded-full"
                              aria-label={`Start focusing on ${task.title}`}
                              onClick={() => onStartTask(task.id)}
                            >
                              <Play className="size-3.5 fill-current" />
                            </Button>
                          </Hint>
                        )}
                      </div>
                    </li>
                  </ContextMenuTrigger>
                  <ContextMenuContent className="w-44">
                    {actions.map((a) => (
                      <MenuEntry key={a.id} action={a} kind="context" />
                    ))}
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </ul>
        )}
        {filter === "backlog" && visible.length > 0 && (
          <p className="px-1 pt-3 text-xs text-muted-foreground tabular">{todayPlanLine(live)}</p>
        )}
      </div>
    </div>
  );
}

function MenuEntry({ action, kind }: { action: Action; kind: "dropdown" | "context" }) {
  const Item = kind === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Sep = kind === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  return (
    <>
      {action.separatorBefore && <Sep />}
      <Item disabled={action.disabled} variant={action.destructive ? "destructive" : "default"} onSelect={action.onSelect}>
        {action.icon}
        {action.label}
      </Item>
    </>
  );
}
