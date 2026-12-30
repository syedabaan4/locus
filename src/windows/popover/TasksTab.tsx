import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  Bell,
  CalendarClock,
  Check,
  CheckCheck,
  Clock,
  CornerDownLeft,
  Inbox,
  ListChecks,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  Sun,
  Trash2,
  X,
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
  formatDraftDeadline,
  getTaskDeadlineUrgency,
  groupDoneByDay,
  sortTasksForDisplay,
  type DeadlineDraft,
} from "@/lib/deadlines";
import { formatDuration } from "@/lib/format";
import { isTypingTarget } from "@/lib/keyboard";
import type { AppSettings, TaskItem } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useRowDrag } from "./useRowDrag";

interface TasksTabProps {
  tasks: TaskItem[];
  activeTaskId: string | null;
  /** The focus session under way. "none" when idle or on a break. */
  focus: "none" | "running" | "paused" | "away";
  settings: AppSettings | null;
  draftDeadline: DeadlineDraft | null;
  onOpenTaskDeadline: (task: TaskItem) => void;
  onOpenDraftDeadline: (draftTitle: string) => void;
  onClearDraftDeadline: () => void;
  onToggleAutoSort: () => void;
  onTasksUpdated: () => Promise<void>;
  onStartTask: (taskId: string) => void;
  /** Moves the session under way to another task. The clock carries on. */
  onSwitchTask: (taskId: string) => void;
  onTogglePause: () => void;
  /** Reports the tasks hidden while their delete can still be undone, so counts elsewhere stay in sync. */
  onPendingDeleteChange?: (taskIds: string[]) => void;
}

type Filter = "today" | "backlog" | "done";

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: "today", label: "Today" },
  { value: "backlog", label: "Backlog" },
  { value: "done", label: "Done" },
];

const FILTER_ICON: Record<Filter, React.ReactNode> = { today: <Sun />, backlog: <Inbox />, done: <CheckCheck /> };

const describeTasks = (tasks: TaskItem[]) => (tasks.length === 1 ? `“${tasks[0].title}”` : `${tasks.length} tasks`);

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
  focus,
  settings,
  draftDeadline,
  onOpenTaskDeadline,
  onOpenDraftDeadline,
  onClearDraftDeadline,
  onToggleAutoSort,
  onTasksUpdated,
  onStartTask,
  onSwitchTask,
  onTogglePause,
  onPendingDeleteChange,
}: TasksTabProps) {
  const [filter, setFilter] = useState<Filter>("today");
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Null when not selecting
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);
  const rangeStart = useRef<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const del = useUndoableDelete<TaskItem[]>({
    getId: (ts) => ts.map((t) => t.id).join(),
    describe: describeTasks,
    commit: async (ts) => {
      for (const t of ts) await api.removeTask(t.id);
    },
    onCommitted: onTasksUpdated,
  });

  const pendingDelete = del.pending;
  useEffect(() => onPendingDeleteChange?.(pendingDelete?.map((t) => t.id) ?? []), [pendingDelete, onPendingDeleteChange]);

  const autoSort = settings?.autoSortByDeadline ?? false;
  const live = tasks.filter((t) => !pendingDelete?.some((p) => p.id === t.id));
  const filtered = live.filter((t) => t.status === filter);
  // The order just dropped, shown until the saved one comes back
  const [order, setOrder] = useState<string[] | null>(null);
  const place = (t: TaskItem) => order?.indexOf(t.id) ?? -1;
  const groups: Array<{ label: string | null; tasks: TaskItem[] }> =
    filter === "done"
      ? groupDoneByDay(filtered, nowSec)
      : [{ label: null, tasks: order && !autoSort ? [...filtered].sort((a, b) => place(a) - place(b)) : sortTasksForDisplay(filtered, autoSort) }];
  const visible = groups.flatMap((g) => g.tasks);
  const count = (f: Filter) => live.filter((t) => t.status === f).length;

  const selecting = selectedIds != null;
  if (selecting && visible.length === 0) setSelectedIds(null);
  // From the list, so a task that leaves it on another device drops out of the selection
  const selected = visible.filter((t) => selectedIds?.includes(t.id));
  const allSelected = selected.length === visible.length;

  const showList = (next: Filter) => {
    setFilter(next);
    setSelectedIds(null);
  };

  /** A click on a row: Shift takes every task from the last one clicked. */
  const select = (task: TaskItem, range: boolean) => {
    const from = range ? visible.findIndex((t) => t.id === rangeStart.current) : -1;
    const to = visible.findIndex((t) => t.id === task.id);
    if (from < 0) rangeStart.current = task.id;
    setSelectedIds((cur) => {
      const ids = cur ?? [];
      if (from >= 0) {
        const between = visible.slice(Math.min(from, to), Math.max(from, to) + 1).map((t) => t.id);
        return [...new Set([...ids, ...between])];
      }
      return ids.includes(task.id) ? ids.filter((id) => id !== task.id) : [...ids, task.id];
    });
  };
  const toggleAll = () => setSelectedIds(allSelected ? [] : visible.map((t) => t.id));

  const toggleAllRef = useRef(toggleAll);
  toggleAllRef.current = toggleAll;
  useEffect(() => {
    if (!selecting) return;
    rangeStart.current = null;
    // On document, so Escape is handled after an open menu but before the popover closes itself
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget()) return;
      if (e.key === "Escape") setSelectedIds(null);
      else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a") toggleAllRef.current();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selecting]);

  const moveSelected = async (status: Filter) => {
    const moved = selected;
    const from = filter;
    setSelectedIds(null);
    const setAll = async (to: Filter) => {
      try {
        for (const t of moved) await api.editTask({ id: t.id, status: to });
      } finally {
        await onTasksUpdated();
      }
    };
    await setAll(status);
    toast(status === "done" ? `Completed ${describeTasks(moved)}` : `Moved ${describeTasks(moved)} to ${status === "today" ? "Today" : "Backlog"}`, {
      duration: 6000,
      action: { label: "Undo", onClick: () => void setAll(from) },
    });
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = draft.trim();
    if (!title) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    const created = await api.addTask(title, null, filter === "done" ? "today" : filter);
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
    addedId.current = created.id;
    if (filter === "done") showList("today");
    onTasksUpdated();
  };

  // New tasks go on top, which can be out of view when the list is scrolled or sorted by deadline
  const addedId = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const row = addedId.current && listRef.current?.querySelector(`[data-task-id="${addedId.current}"]`);
    if (!row) return;
    addedId.current = null;
    row.scrollIntoView({ block: "nearest" });
  }, [tasks, filter]);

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

  const [editingId, setEditingId] = useState<string | null>(null);
  // Renaming starts once the menu it was picked from has closed, because a closing menu takes the focus back
  const renameNext = useRef<string | null>(null);
  const onMenuClosed = (e: Event) => {
    if (!renameNext.current) return;
    e.preventDefault();
    setEditingId(renameNext.current);
    renameNext.current = null;
  };
  const rename = async (task: TaskItem, title: string) => {
    try {
      if (title && title !== task.title) {
        await api.editTask({ id: task.id, title });
        await onTasksUpdated();
      }
    } finally {
      setEditingId((id) => (id === task.id ? null : id));
    }
  };

  const canReorder = filter !== "done" && !autoSort && !selecting && visible.length > 1;
  const reorder = async (ids: string[]) => {
    setOrder(ids);
    try {
      await api.reorderTaskList(ids);
    } finally {
      await onTasksUpdated();
      setOrder((cur) => (cur === ids ? null : cur));
    }
  };
  const startDrag = useRowDrag({ enabled: canReorder, onReorder: (ids) => void reorder(ids) });

  const onRowKeyDown = (e: React.KeyboardEvent<HTMLLIElement>, task: TaskItem) => {
    if (selecting || isTypingTarget()) return;
    if (e.key === "F2") {
      e.preventDefault();
      setEditingId(task.id);
      return;
    }
    const dir = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!dir || !e.altKey || e.ctrlKey || e.metaKey || !canReorder) return;
    e.preventDefault();
    const ids = visible.map((t) => t.id);
    const from = ids.indexOf(task.id);
    if (from + dir < 0 || from + dir >= ids.length) return;
    ids.splice(from, 1);
    ids.splice(from + dir, 0, task.id);
    const focused = document.activeElement;
    void reorder(ids);
    // Moving a row in the page drops its focus
    requestAnimationFrame(() => {
      if (!(focused instanceof HTMLElement)) return;
      focused.focus();
      focused.closest("li")?.scrollIntoView({ block: "nearest" });
    });
  };

  /** What a task's play button does: start a session, or steer the one under way without restarting its clock. */
  const playFor = (task: TaskItem) => {
    if (focus === "none") return { label: "Start focusing", pauses: false, run: () => onStartTask(task.id) };
    if (task.id !== activeTaskId) return { label: "Switch to this task", pauses: false, run: () => onSwitchTask(task.id) };
    return focus === "running"
      ? { label: "Pause", pauses: true, run: onTogglePause }
      : { label: "Resume", pauses: false, run: onTogglePause };
  };

  const actionsFor = (task: TaskItem): Action[] => {
    const done = task.status === "done";
    const list: Action[] = [];
    if (!done) {
      const play = playFor(task);
      list.push({
        id: "start",
        label: play.label,
        icon: play.pauses ? <Pause className="fill-current" /> : <Play className="fill-current" />,
        // Away asks what to do with the time first
        disabled: focus === "away",
        onSelect: play.run,
      });
    }
    list.push({ id: "rename", label: "Rename", icon: <Pencil />, onSelect: () => (renameNext.current = task.id) });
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
      { id: "select", label: "Select", icon: <ListChecks />, onSelect: () => select(task, false) },
      { id: "delete", label: "Delete", icon: <Trash2 />, destructive: true, separatorBefore: true, onSelect: () => void del.stage([task]) },
    );
    return list;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {selecting && (
        <div className="flex h-9 items-center gap-1" role="toolbar" aria-label="Selected tasks">
          <Hint label="Cancel (Esc)" side="bottom">
            <Button variant="ghost" size="icon-sm" className="-ml-1.5" aria-label="Stop selecting" onClick={() => setSelectedIds(null)}>
              <X />
            </Button>
          </Hint>
          <span className="text-sm tabular" role="status">
            {selected.length === 0 ? "Select tasks" : `${selected.length} selected`}
          </span>
          <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={toggleAll}>
            {allSelected ? "None" : "All"}
          </Button>
          <div className="ml-auto flex items-center gap-1">
            {FILTERS.filter((f) => f.value !== filter).map((f) => (
              <Button
                key={f.value}
                variant="secondary"
                size="xs"
                disabled={selected.length === 0}
                aria-label={f.value === "done" ? "Mark selected as done" : `Move selected to ${f.label}`}
                onClick={() => void moveSelected(f.value)}
              >
                {FILTER_ICON[f.value]}
                {f.label}
              </Button>
            ))}
            <Hint label="Delete" side="bottom">
              <Button
                variant="secondary"
                size="icon-xs"
                disabled={selected.length === 0}
                aria-label="Delete selected"
                onClick={() => {
                  setSelectedIds(null);
                  void del.stage(selected);
                }}
              >
                {/* A 12px icon in a box the size of the button. In its own box it lands up to a pixel off centre when the popover is scaled. */}
                <Trash2 viewBox="-12 -12 48 48" className="size-6" />
              </Button>
            </Hint>
          </div>
        </div>
      )}
      <form onSubmit={add} noValidate className={cn(selecting && "hidden")}>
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
            {draftDeadline?.dueAtUtc != null ? (
              <span className="flex h-6 items-center rounded-[calc(var(--radius)-5px)] bg-secondary text-xs text-secondary-foreground">
                <button
                  type="button"
                  aria-label={`Change deadline: ${formatDraftDeadline(draftDeadline.dueAtUtc, nowSec)}`}
                  onClick={() => onOpenDraftDeadline(draft.trim() || "New task")}
                  className="h-6 rounded-[inherit] pr-0.5 pl-2 whitespace-nowrap tabular outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {formatDraftDeadline(draftDeadline.dueAtUtc, nowSec)}
                </button>
                <button
                  type="button"
                  aria-label="Remove deadline"
                  onClick={() => {
                    onClearDraftDeadline();
                    inputRef.current?.focus();
                  }}
                  className="grid size-6 place-items-center rounded-[inherit] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <X className="size-3" />
                </button>
              </span>
            ) : (
              <Hint label="Set deadline & reminders" side="left">
                <InputGroupButton
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Set deadline and reminders for new task"
                  onClick={() => onOpenDraftDeadline(draft.trim() || "New task")}
                >
                  <CalendarClock />
                </InputGroupButton>
              </Hint>
            )}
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
          onValueChange={(v) => v && showList(v as Filter)}
          className="flex-1"
          aria-label="Task list"
        >
          {FILTERS.map((f) => (
            <ToggleGroupItem key={f.value} value={f.value} className="flex-1">
              {/* One line of text, so the two sizes share a baseline at any popover scale */}
              <span>
                {f.label} <span className="ml-0.5 text-xs text-muted-foreground tabular">{count(f.value)}</span>
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {/* Done is always latest first */}
        {filter !== "done" && (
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
        )}
        <Hint label={selecting ? "Stop selecting" : "Select tasks"} side="left">
          <Button
            type="button"
            variant={selecting ? "secondary" : "outline"}
            size="icon-sm"
            aria-label="Select tasks"
            aria-pressed={selecting}
            disabled={visible.length === 0}
            onClick={() => setSelectedIds(selecting ? null : [])}
            className={cn("h-8 w-8 shrink-0", selecting ? "text-foreground" : "text-muted-foreground")}
          >
            <ListChecks className="size-3.5" />
          </Button>
        </Hint>
      </div>

      {/* Only the list scrolls, so adding and filtering stay in reach. The -mt-3 pt-3 keeps the
          top fade over empty space until the list is scrolled. */}
      <div ref={listRef} data-task-scroll className="scroll-fade -mx-4 -mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-4">
        {visible.length === 0 ? (
          <StateEmpty
            compact
            title={filter === "today" ? "Nothing planned for today" : filter === "backlog" ? "Backlog is empty" : "Nothing finished yet"}
          />
        ) : (
          groups.map((group) => (
            <Fragment key={group.label ?? filter}>
              {group.label && <h3 className="px-[5px] pt-3 pb-1.5 text-xs text-muted-foreground first:pt-0">{group.label}</h3>}
              <ul className="task-list -mx-1 space-y-0.5" aria-label={group.label ? `Tasks done: ${group.label}` : `${filter} tasks`}>
                {group.tasks.map((task) => {
                  const done = task.status === "done";
                  const active = task.id === activeTaskId;
                  const picked = selectedIds?.includes(task.id) ?? false;
                  const inFocus = active && focus !== "none";
                  const play = playFor(task);
                  const actions = actionsFor(task);
                  const editing = task.id === editingId && !selecting;
                  const urgency = getTaskDeadlineUrgency(task, nowSec);
                  const hasTimeMeta = task.trackedSec > 0;
                  const hasDeadlineMeta = task.dueAtUtc != null && !done;
                  const menu = (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`More actions for ${task.title}`}
                          className={cn(
                            "touch-reveal absolute top-1/2 -right-2 -translate-y-1/2 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
                            selecting && "invisible",
                          )}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44" onCloseAutoFocus={onMenuClosed}>
                        {actions.map((a) => (
                          <MenuEntry key={a.id} action={a} kind="dropdown" />
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  );
                  return (
                    <ContextMenu key={task.id}>
                      <ContextMenuTrigger asChild disabled={selecting || editing}>
                        <li
                          data-task-id={task.id}
                          className={cn(
                            "group scroll-my-4 flex items-center gap-3 rounded-lg border border-transparent px-2 py-2 transition-colors hover:bg-accent/50 data-[state=open]:bg-accent/50",
                            done && "min-h-9 py-1.5",
                            active && !selecting && "border-border bg-accent/40",
                            selecting && "cursor-default select-none",
                            picked && "bg-accent/60 hover:bg-accent/60",
                          )}
                          onClick={(e) => {
                            const onControl = (e.target as Element).closest("button") != null;
                            if (selecting || ((e.ctrlKey || e.metaKey) && !onControl)) select(task, selecting && e.shiftKey);
                          }}
                          onPointerDown={editing ? undefined : startDrag}
                          onKeyDown={(e) => onRowKeyDown(e, task)}
                          // The menu acts on one task, so it stays shut while several can be selected
                          onContextMenu={(e) => selecting && e.preventDefault()}
                        >
                          {/* Round completes a task, square selects it. When selecting, the row takes the click. */}
                          <span className="group/check relative flex shrink-0">
                            <Checkbox
                              checked={selecting ? picked : done}
                              onCheckedChange={(v) => {
                                if (!selecting) void setStatus(task, v ? "done" : "today");
                              }}
                              aria-label={selecting ? `Select “${task.title}”` : done ? `Mark “${task.title}” as not done` : `Complete “${task.title}”`}
                              className={cn("border-muted-foreground/60 dark:bg-transparent", !selecting && "rounded-full")}
                            />
                            {!done && !selecting && (
                              <Check className="pointer-events-none absolute inset-0 m-auto size-3 text-muted-foreground opacity-0 transition-opacity group-hover/check:opacity-100" />
                            )}
                          </span>
                          <div className="relative min-w-0 flex-1">
                            {/* The title makes room for the menu button only while it shows. The line below always
                                does, so a row never wraps, and grows, under the cursor. */}
                            {editing ? (
                              <TitleInput title={task.title} onDone={(title) => void rename(task, title)} />
                            ) : (
                              <div
                                title={task.title}
                                onDoubleClick={() => !selecting && setEditingId(task.id)}
                                className={cn(
                                  "truncate text-sm",
                                  done && "text-foreground/80",
                                  !done && !selecting && "group-hover:pr-6 group-has-[:focus-visible]:pr-6 group-has-[[aria-haspopup=menu][data-state=open]]:pr-6 pointer-coarse:pr-6",
                                )}
                              >
                                {task.title}
                              </div>
                            )}
                            {!done && (hasTimeMeta || hasDeadlineMeta || inFocus) && (
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pr-6 text-xs text-muted-foreground tabular">
                                {hasTimeMeta && (
                                  <span className="inline-flex items-center gap-1">
                                    <Clock className="size-3" />
                                    {formatDuration(task.trackedSec)} tracked
                                  </span>
                                )}
                                {hasDeadlineMeta && (
                                  <button
                                    type="button"
                                    disabled={selecting}
                                    onClick={() => onOpenTaskDeadline(task)}
                                    className={cn(
                                      "disabled:pointer-events-none inline-flex items-center gap-1 rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                                      urgency === "overdue" && "text-distract",
                                      urgency === "approaching" && "text-overtime",
                                    )}
                                  >
                                    {task.reminderMode !== "none" ? <Bell className="size-3" /> : <CalendarClock className="size-3" />}
                                    <span>{formatDeadlineLabel(task.dueAtUtc!, nowSec)}</span>
                                  </button>
                                )}
                                {inFocus && <span className="text-focus">In focus</span>}
                              </div>
                            )}
                            {!done && !editing && menu}
                          </div>
                          {done && (
                            <div className="relative flex h-5 min-w-6 items-center justify-end">
                              {hasTimeMeta && (
                                <span
                                  className={cn(
                                    "text-xs text-muted-foreground tabular",
                                    !selecting && "group-hover:invisible group-has-[[aria-haspopup=menu]:focus-visible]:invisible group-has-[[aria-haspopup=menu][data-state=open]]:invisible pointer-coarse:pr-6 pointer-coarse:visible",
                                  )}
                                >
                                  {formatDuration(task.trackedSec)}
                                </span>
                              )}
                              {menu}
                            </div>
                          )}
                          <div className={cn("flex items-center", done && "hidden", selecting && "invisible")}>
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
                              <Hint label={play.label} side="left">
                                <Button
                                  size="icon-sm"
                                  variant={active ? "default" : "secondary"}
                                  className="rounded-full"
                                  disabled={focus === "away"}
                                  aria-label={`${play.label}: ${task.title}`}
                                  onClick={play.run}
                                >
                                  {play.pauses ? <Pause className="size-3.5 fill-current" /> : <Play className="size-3.5 fill-current" />}
                                </Button>
                              </Hint>
                            )}
                          </div>
                        </li>
                      </ContextMenuTrigger>
                      <ContextMenuContent className="w-44" onCloseAutoFocus={onMenuClosed}>
                        {actions.map((a) => (
                          <MenuEntry key={a.id} action={a} kind="context" />
                        ))}
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                })}
              </ul>
            </Fragment>
          ))
        )}
      </div>
    </div>
  );
}

/** A task's title while it is being renamed. It sits exactly where the title was, so the row keeps its height. */
function TitleInput({ title, onDone }: { title: string; onDone: (title: string) => void }) {
  const [value, setValue] = useState(title);
  const closed = useRef(false);
  const done = (next: string) => {
    if (closed.current) return;
    closed.current = true;
    onDone(next.trim());
  };
  return (
    <input
      autoFocus
      value={value}
      aria-label="Task title"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => done(value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        if (e.nativeEvent.isComposing) return;
        // Handled here, so Escape doesn't close the popover too
        e.preventDefault();
        done(e.key === "Enter" ? value : title);
      }}
      className="-mx-1.5 -my-px block h-[22px] w-[calc(100%+12px)] rounded-sm bg-accent px-1.5 text-sm ring-1 ring-ring/60 outline-none ring-inset"
    />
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
