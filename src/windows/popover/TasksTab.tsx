import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckSquare,
  ListTodo,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { ContextMenu, type ContextMenuItem } from "../../components/ui/ContextMenu";
import { EmptyState } from "../../components/ui/EmptyState";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Tooltip } from "../../components/ui/Tooltip";
import { api } from "../../lib/api";
import { formatDuration } from "../../lib/format";
import type { TaskItem } from "../../lib/types";

interface TasksTabProps {
  tasks: TaskItem[];
  activeTaskId: string | null;
  onTasksUpdated: () => void;
  onStartTask: (taskId: string) => void;
}

type TaskFilter = "today" | "backlog" | "done";

export function TasksTab({
  tasks,
  activeTaskId,
  onTasksUpdated,
  onStartTask,
}: TasksTabProps) {
  const [filter, setFilter] = useState<TaskFilter>("today");
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<TaskItem | null>(null);
  const [lastToggleUndo, setLastToggleUndo] = useState<{
    taskId: string;
    prevStatus: TaskFilter;
    title: string;
  } | null>(null);
  const [taskMenuState, setTaskMenuState] = useState<{
    task: TaskItem;
    idx: number;
    x: number;
    y: number;
  } | null>(null);
  const [liveStatus, setLiveStatus] = useState("");

  const inputRef = useRef<HTMLInputElement | null>(null);
  const pendingDeleteRef = useRef<TaskItem | null>(null);
  pendingDeleteRef.current = pendingDelete;
  const lastToggleRef = useRef<{
    taskId: string;
    prevStatus: TaskFilter;
    title: string;
  } | null>(null);
  lastToggleRef.current = lastToggleUndo;

  // Commit any staged task delete if the tab unmounts before user dismisses
  useEffect(() => {
    return () => {
      if (pendingDeleteRef.current) {
        void api.removeTask(pendingDeleteRef.current.id);
      }
    };
  }, []);

  const closeTaskMenu = useCallback(() => setTaskMenuState(null), []);

  const visibleTasks = tasks.filter(
    (t) => t.id !== pendingDelete?.id && t.status === filter,
  );

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean) {
      setDraftError("Enter a task title before adding.");
      inputRef.current?.focus();
      return;
    }
    setDraftError(null);
    await api.addTask(clean, null, null, filter === "done" ? "today" : filter);
    setDraft("");
    setLiveStatus(`Added task ${clean}`);
    onTasksUpdated();
  };

  const handleMoveOrder = useCallback(
    async (index: number, dir: -1 | 1) => {
      const targetIdx = index + dir;
      if (targetIdx < 0 || targetIdx >= visibleTasks.length) return;
      const ids = visibleTasks.map((t) => t.id);
      const [moved] = ids.splice(index, 1);
      ids.splice(targetIdx, 0, moved);
      await api.reorderTaskList(ids);
      onTasksUpdated();
    },
    [visibleTasks, onTasksUpdated],
  );

  const handleStageDelete = useCallback(
    async (task: TaskItem) => {
      if (pendingDeleteRef.current && pendingDeleteRef.current.id !== task.id) {
        await api.removeTask(pendingDeleteRef.current.id);
        onTasksUpdated();
      }
      setLastToggleUndo(null);
      setPendingDelete(task);
      setLiveStatus(`Removed ${task.title}. Press Ctrl+Z or select Undo to restore.`);
    },
    [onTasksUpdated],
  );

  const handleUndoDelete = useCallback(() => {
    if (!pendingDeleteRef.current) return;
    const title = pendingDeleteRef.current.title;
    setPendingDelete(null);
    setLiveStatus(`Restored ${title}`);
  }, []);

  const handleUndoToggle = useCallback(async () => {
    const tUndo = lastToggleRef.current;
    if (!tUndo) return;
    setLastToggleUndo(null);
    await api.editTask({ id: tUndo.taskId, status: tUndo.prevStatus });
    setLiveStatus(`Restored ${tUndo.title} to ${tUndo.prevStatus}`);
    onTasksUpdated();
  }, [onTasksUpdated]);

  const handleDismissDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    await api.removeTask(target.id);
    onTasksUpdated();
  };

  // Standard desktop Ctrl+Z undo for deleted task or recent completion toggle
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "z") return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable)
      ) {
        return;
      }
      if (pendingDeleteRef.current) {
        e.preventDefault();
        handleUndoDelete();
      } else if (lastToggleRef.current) {
        e.preventDefault();
        void handleUndoToggle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndoDelete, handleUndoToggle]);

  const filterLabels: Record<TaskFilter, string> = {
    today: "Today",
    backlog: "Backlog",
    done: "Done",
  };

  const filterOptions = (["today", "backlog", "done"] as const).map((f) => ({
    value: f,
    label: filterLabels[f],
    count: tasks.filter((t) => t.id !== pendingDelete?.id && t.status === f).length,
  }));

  const taskContextItems: ContextMenuItem[] = taskMenuState
    ? (() => {
        const { task, idx } = taskMenuState;
        const isDone = task.status === "done";
        const items: ContextMenuItem[] = [];
        if (!isDone) {
          items.push({
            id: "start",
            label: "Start focusing",
            icon: <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.75} />,
            onSelect: () => onStartTask(task.id),
          });
        }
        items.push({
          id: "toggle-done",
          label: isDone ? "Mark active" : "Mark complete",
          icon: <Check className="w-3.5 h-3.5" strokeWidth={1.75} />,
          onSelect: () => {
            const nextStatus: TaskFilter = isDone ? "today" : "done";
            void api.editTask({ id: task.id, status: nextStatus }).then(() => {
              setLastToggleUndo({
                taskId: task.id,
                prevStatus: (task.status as TaskFilter) || "today",
                title: task.title,
              });
              setLiveStatus(isDone ? `Moved ${task.title} back to today` : `Completed ${task.title}`);
              onTasksUpdated();
            });
          },
        });
        if (task.status !== "today") {
          items.push({
            id: "move-today",
            label: "Move to Today",
            onSelect: () => {
              void api.editTask({ id: task.id, status: "today" }).then(() => onTasksUpdated());
            },
          });
        }
        if (task.status !== "backlog") {
          items.push({
            id: "move-backlog",
            label: "Move to Backlog",
            onSelect: () => {
              void api.editTask({ id: task.id, status: "backlog" }).then(() => onTasksUpdated());
            },
          });
        }
        items.push(
          {
            id: "move-up",
            label: "Move up",
            icon: <ArrowUp className="w-3.5 h-3.5" strokeWidth={1.75} />,
            disabled: idx === 0,
            onSelect: () => void handleMoveOrder(idx, -1),
          },
          {
            id: "move-down",
            label: "Move down",
            icon: <ArrowDown className="w-3.5 h-3.5" strokeWidth={1.75} />,
            disabled: idx >= visibleTasks.length - 1,
            onSelect: () => void handleMoveOrder(idx, 1),
          },
          {
            id: "delete",
            label: "Delete task",
            icon: <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />,
            destructive: true,
            separatorBefore: true,
            onSelect: () => void handleStageDelete(task),
          },
        );
        return items;
      })()
    : [];

  return (
    <div className="space-y-3">
      {/* Stable pre-rendered polite live region */}
      <div role="status" aria-live="polite" className="sr-only">
        {liveStatus}
      </div>

      {/* Quick Add */}
      <form onSubmit={handleAdd} noValidate>
        <label htmlFor="locus-new-task" className="sr-only">
          New task title
        </label>
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <input
              ref={inputRef}
              id="locus-new-task"
              name="taskTitle"
              type="text"
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                if (draftError) setDraftError(null);
              }}
              placeholder="Write architecture spec ~2"
              aria-invalid={draftError ? "true" : undefined}
              aria-describedby={draftError ? "locus-new-task-error" : undefined}
              className={`w-full py-2 pl-3 rounded-xl bg-white/[0.06] border border-[var(--color-border-control)] focus:border-white/75 text-[13px] text-white placeholder:text-[var(--color-text-muted)] outline-none transition-colors duration-150 ${
                draft.length > 0 ? "pr-8" : "pr-3"
              }`}
            />
            {draft.length > 0 && (
              <button
                type="button"
                aria-label="Clear task title"
                onClick={() => {
                  setDraft("");
                  setDraftError(null);
                  inputRef.current?.focus();
                }}
                className="btn-press-icon absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center text-[var(--color-text-muted)] hover:text-white hover:bg-white/[0.08] cursor-pointer"
              >
                <X aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <Tooltip content="Add task" side="bottom" align="right">
            <button
              type="submit"
              aria-label="Add task"
              className="btn-press-icon w-9 h-9 rounded-xl bg-white hover:bg-zinc-200 text-[#141416] flex items-center justify-center cursor-pointer shrink-0"
            >
              <Plus aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>
        {draftError && (
          <p
            id="locus-new-task-error"
            role="alert"
            className="mt-1.5 text-[11px] text-[var(--color-status-distracting)]"
          >
            {draftError}
          </p>
        )}
      </form>

      {/* Filter Segmented Control */}
      <SegmentedControl
        ariaLabel="Task queue filter"
        options={filterOptions}
        value={filter}
        onChange={setFilter}
        size="sm"
        fullWidth
      />

      {/* Lossless Inline Undo Bar */}
      {pendingDelete && (
        <div
          role="status"
          aria-live="polite"
          className="px-3 py-2 rounded-xl bg-white/[0.06] border border-[var(--color-border-subtle)] flex items-center justify-between gap-2 text-xs"
        >
          <span className="text-white/90 truncate min-w-0">
            Removed &ldquo;{pendingDelete.title}&rdquo;.
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleUndoDelete}
              className="btn-press px-2.5 py-1 rounded-lg bg-white hover:bg-zinc-200 text-[#141416] font-semibold text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Undo</span>
              <kbd className="kbd-chip !bg-black/10 !border-black/15 !text-[#141416] !text-[11px] !px-1">
                Ctrl+Z
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => void handleDismissDelete()}
              className="btn-press px-2 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white/85 text-[11px] cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Task List or Blank State */}
      {visibleTasks.length === 0 ? (
        filter === "today" ? (
          <EmptyState
            compact
            icon={<ListTodo strokeWidth={1.75} className="w-4 h-4" />}
            title="Today's focus list is clear"
            description="Add a task above with an optional estimate like ~2 or ~45m, then select Start to track time."
          />
        ) : filter === "backlog" ? (
          <EmptyState
            compact
            icon={<ListTodo strokeWidth={1.75} className="w-4 h-4" />}
            title="Backlog is empty"
            description="Capture upcoming work here without crowding today's focus queue."
          />
        ) : (
          <EmptyState
            compact
            icon={<CheckSquare strokeWidth={1.75} className="w-4 h-4" />}
            title="No completed tasks yet"
            description="Completed tasks and their total tracked focus time appear here."
          />
        )
      ) : (
        <div className="space-y-1">
          {visibleTasks.map((task, idx) => {
            const isDone = task.status === "done";
            const isSelected = task.id === activeTaskId;
            return (
              <div
                key={task.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTaskMenuState({ task, idx, x: e.clientX, y: e.clientY });
                }}
                className={`px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 group transition-[background-color,border-color] duration-150 ${
                  isSelected
                    ? "bg-white/[0.09] border border-white/[0.15]"
                    : "hover:bg-white/[0.05] border border-transparent"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <button
                    type="button"
                    aria-label={isDone ? `Mark "${task.title}" active` : `Complete "${task.title}"`}
                    onClick={async () => {
                      const prevStatus = (task.status as TaskFilter) || "today";
                      await api.editTask({
                        id: task.id,
                        status: isDone ? "today" : "done",
                      });
                      setLastToggleUndo({
                        taskId: task.id,
                        prevStatus,
                        title: task.title,
                      });
                      setLiveStatus(
                        isDone
                          ? `Moved ${task.title} back to today`
                          : `Completed ${task.title}`,
                      );
                      onTasksUpdated();
                    }}
                    className={`btn-press-icon relative after:content-[''] after:absolute after:-inset-1 w-4 h-4 rounded-[5px] flex items-center justify-center border shrink-0 cursor-pointer ${
                      isDone
                        ? "bg-white border-white text-[#141416]"
                        : "border-[var(--color-border-control)] hover:border-white"
                    }`}
                  >
                    {isDone && <Check aria-hidden="true" strokeWidth={2.5} className="w-3 h-3" />}
                  </button>

                  <div className="min-w-0 flex-1">
                    <Tooltip
                      content={task.title}
                      side="top"
                      wrapperClassName="block min-w-0"
                    >
                      <span
                        className={`block text-[13.5px] truncate ${
                          isDone ? "line-through text-[var(--color-text-muted)]" : "text-white/90"
                        }`}
                      >
                        {task.title}
                      </span>
                    </Tooltip>
                    {(task.trackedSec > 0 || task.estimatedSec) && (
                      <div className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                        {formatDuration(task.trackedSec)}
                        {task.estimatedSec ? ` / ${formatDuration(task.estimatedSec)}` : " tracked"}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <div className="touch-reveal flex items-center gap-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-150">
                    <Tooltip content="Move up" side="top">
                      <button
                        type="button"
                        aria-label={`Move ${task.title} up`}
                        onClick={() => void handleMoveOrder(idx, -1)}
                        disabled={idx === 0}
                        className="btn-press-icon w-6 h-6 rounded flex items-center justify-center text-[var(--color-text-secondary)] hover:text-white disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowUp aria-hidden="true" strokeWidth={1.75} className="w-3 h-3" />
                      </button>
                    </Tooltip>
                    <Tooltip content="Move down" side="top">
                      <button
                        type="button"
                        aria-label={`Move ${task.title} down`}
                        onClick={() => void handleMoveOrder(idx, 1)}
                        disabled={idx === visibleTasks.length - 1}
                        className="btn-press-icon w-6 h-6 rounded flex items-center justify-center text-[var(--color-text-secondary)] hover:text-white disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowDown aria-hidden="true" strokeWidth={1.75} className="w-3 h-3" />
                      </button>
                    </Tooltip>
                    <Tooltip content="Delete task" side="top">
                      <button
                        type="button"
                        aria-label={`Delete ${task.title}`}
                        onClick={() => void handleStageDelete(task)}
                        className="btn-press-icon w-6 h-6 rounded flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-status-distracting)] cursor-pointer"
                      >
                        <Trash2 aria-hidden="true" strokeWidth={1.75} className="w-3 h-3" />
                      </button>
                    </Tooltip>
                  </div>

                  {!isDone && (
                    <Tooltip content="Start focusing on this task" side="top" align="right">
                      <button
                        type="button"
                        aria-label={`Start focusing on ${task.title}`}
                        onClick={() => onStartTask(task.id)}
                        className="btn-press-icon w-7 h-7 rounded-lg bg-white/[0.08] hover:bg-white text-white hover:text-[#141416] flex items-center justify-center cursor-pointer"
                      >
                        <Play aria-hidden="true" strokeWidth={1.75} className="w-3 h-3 fill-current translate-x-[0.5px]" />
                      </button>
                    </Tooltip>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ContextMenu
        open={taskMenuState !== null}
        x={taskMenuState?.x ?? 0}
        y={taskMenuState?.y ?? 0}
        ariaLabel={taskMenuState ? `Actions for ${taskMenuState.task.title}` : "Task actions"}
        items={taskContextItems}
        onClose={closeTaskMenu}
      />
    </div>
  );
}
