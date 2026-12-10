import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  CheckCheck,
  CornerDownLeft,
  Inbox,
  MoreHorizontal,
  Play,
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
import { Kbd } from "@/components/ui/kbd";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUndoableDelete } from "@/hooks/use-undoable-delete";
import { api } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import type { TaskItem } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TasksTabProps {
  tasks: TaskItem[];
  activeTaskId: string | null;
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

type Action = {
  id: string;
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
  separatorBefore?: boolean;
};

export function TasksTab({ tasks, activeTaskId, onTasksUpdated, onStartTask, onPendingDeleteChange }: TasksTabProps) {
  const [filter, setFilter] = useState<Filter>("today");
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const del = useUndoableDelete<TaskItem>({
    getId: (t) => t.id,
    describe: (t) => `“${t.title}”`,
    commit: (t) => api.removeTask(t.id),
    onCommitted: onTasksUpdated,
  });

  const pendingId = del.pending?.id ?? null;
  useEffect(() => onPendingDeleteChange?.(pendingId), [pendingId, onPendingDeleteChange]);

  const live = tasks.filter((t) => !del.isPending(t));
  const visible = live.filter((t) => t.status === filter);
  const count = (f: Filter) => live.filter((t) => t.status === f).length;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = draft.trim();
    if (!title) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    await api.addTask(title, null, null, filter === "done" ? "today" : filter);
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
    list.push({
      id: "done",
      label: done ? "Mark as not done" : "Mark as done",
      icon: <CheckCheck />,
      onSelect: () => void setStatus(task, done ? "today" : "done"),
    });
    if (task.status !== "today") list.push({ id: "today", label: "Move to Today", icon: <Sun />, onSelect: () => void setStatus(task, "today") });
    if (task.status !== "backlog") list.push({ id: "backlog", label: "Move to Backlog", icon: <Inbox />, onSelect: () => void setStatus(task, "backlog") });
    list.push(
      { id: "up", label: "Move up", icon: <ArrowUp />, disabled: idx === 0, onSelect: () => void move(idx, -1), separatorBefore: true },
      { id: "down", label: "Move down", icon: <ArrowDown />, disabled: idx >= visible.length - 1, onSelect: () => void move(idx, 1) },
      { id: "delete", label: "Delete", icon: <Trash2 />, destructive: true, separatorBefore: true, onSelect: () => void del.stage(task) },
    );
    return list;
  };

  return (
    <div className="space-y-3">
      <form onSubmit={add} noValidate>
        <InputGroup className="bg-transparent">
          <InputGroupInput
            ref={inputRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setInvalid(false);
            }}
            placeholder={filter === "backlog" ? "Add to backlog…" : "Add a task… try “Write spec ~2h”"}
            aria-label="New task"
            aria-invalid={invalid || undefined}
          />
          <InputGroupAddon align="inline-end">
            {draft.trim() ? (
              <InputGroupButton type="submit" size="xs" variant="default" aria-label="Add task">
                Add
                <CornerDownLeft />
              </InputGroupButton>
            ) : (
              <Hint label="Add an estimate with ~45m or ~2h at the end" side="left">
                <span className="flex items-center text-muted-foreground" aria-hidden="true">
                  <Kbd>~</Kbd>
                </span>
              </Hint>
            )}
          </InputGroupAddon>
        </InputGroup>
      </form>

      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={filter}
        onValueChange={(v) => v && setFilter(v as Filter)}
        className="w-full"
        aria-label="Task list"
      >
        {FILTERS.map((f) => (
          <ToggleGroupItem key={f.value} value={f.value} className="flex-1 gap-1.5">
            {f.label}
            <span className="text-xs text-muted-foreground tabular">{count(f.value)}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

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
                      {(task.trackedSec > 0 || task.estimatedSec) && (
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground tabular">
                          <CalendarClock className="size-3" />
                          <span className={cn(over && !done && "text-overtime")}>{formatDuration(task.trackedSec)}</span>
                          {task.estimatedSec ? <span>of {formatDuration(task.estimatedSec)}</span> : <span>tracked</span>}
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
                      {!done && (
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
