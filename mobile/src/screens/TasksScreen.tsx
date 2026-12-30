import {
  ArrowUpDown,
  CalendarClock,
  Check,
  CheckCheck,
  Inbox,
  ListChecks,
  Pause,
  Pencil,
  Play,
  Plus,
  Sun,
  Trash2,
  X,
} from "lucide-react-native";
import * as Haptics from "expo-haptics";
import { useFocusEffect } from "expo-router";
import { Fragment, useCallback, useMemo, useState } from "react";
import { BackHandler, Keyboard, Pressable, View } from "react-native";
import Animated, { FadeOut, LinearTransition } from "react-native-reanimated";
import { DeadlineSheet } from "@/components/locus/deadline-sheet";
import { RenameSheet } from "@/components/locus/rename-sheet";
import { PageHeader, Screen } from "@/components/locus/screen";
import { Sheet, SheetOption } from "@/components/locus/sheet";
import { StateEmpty } from "@/components/locus/state-empty";
import { TaskComposer } from "@/components/locus/task-composer";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatDeadlineChip, formatDuration, groupDoneByDay, localDateStr, taskToDeadlineDraft } from "@/format";
import { cn } from "@/lib/utils";
import { useNowSec } from "@/lib/use-now";
import { useShallow } from "zustand/react/shallow";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import type { TaskItem } from "@/types";

type Filter = "today" | "backlog" | "done";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "backlog", label: "Backlog" },
  { value: "done", label: "Done" },
];

const FILTER_ICON = { today: Sun, backlog: Inbox, done: CheckCheck };
// The icon is lighter than the label, so with equal padding the pair looks too far right
const BATCH_BUTTON = "flex-1 gap-1.5 px-2 pr-3";

const describeTasks = (tasks: TaskItem[]) => (tasks.length === 1 ? `“${tasks[0].title}”` : `${tasks.length} tasks`);

export function TasksScreen({ onStartTask }: { onStartTask: (taskId: string) => void }) {
  const { tasks, activeTaskId, phase, kind, away, setActiveTask, pauseTimer, resumeTimer, settings, editTask, setTaskDeadline, setTaskStatuses, removeTasks, updateSettings } = useLocusStore(
    useShallow((s) => ({ tasks: s.tasks, activeTaskId: s.activeTaskId, phase: s.phase, kind: s.kind, away: s.companion.kind === "mirroring" && s.companion.awaySinceMs != null, setActiveTask: s.setActiveTask, pauseTimer: s.pauseTimer, resumeTimer: s.resumeTimer, settings: s.settings, editTask: s.editTask, setTaskDeadline: s.setTaskDeadline, setTaskStatuses: s.setTaskStatuses, removeTasks: s.removeTasks, updateSettings: s.updateSettings })),
  );

  const [filter, setFilter] = useState<Filter>("today");
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [actionsFor, setActionsFor] = useState<TaskItem | null>(null);
  const [deadlineFor, setDeadlineFor] = useState<TaskItem | null>(null);
  const [renameFor, setRenameFor] = useState<TaskItem | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  // Tasks sent to Today from Backlog keep their row, marked, until the list is next opened
  const [plannedIds, setPlannedIds] = useState<string[]>([]);
  // Null when not selecting
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);

  const nowUtc = useNowSec();
  const autoSort = settings.autoSortByDeadline;

  const live = useMemo(() => tasks.filter((t) => !hiddenIds.includes(t.id)), [tasks, hiddenIds]);
  const count = (f: Filter) => live.filter((t) => t.status === f).length;
  const visible = useMemo(() => {
    const list = live.filter(
      (t) => t.status === filter || (filter === "backlog" && t.status === "today" && plannedIds.includes(t.id)),
    );
    if (filter === "done" || !autoSort) return list;
    return [...list].sort((a, b) => {
      if (a.dueAtUtc != null && b.dueAtUtc != null) return a.dueAtUtc - b.dueAtUtc;
      if (a.dueAtUtc != null) return -1;
      if (b.dueAtUtc != null) return 1;
      return a.sortOrder - b.sortOrder;
    });
  }, [live, filter, autoSort, plannedIds]);

  // Done is grouped by day, latest first. The other lists are one group without a label.
  const today = localDateStr(new Date(nowUtc * 1000));
  const groups = useMemo<{ label: string | null; tasks: TaskItem[] }[]>(
    () => (filter === "done" ? groupDoneByDay(visible, today) : [{ label: null, tasks: visible }]),
    [visible, filter, today],
  );

  const selectable = visible.filter((t) => t.status === filter);
  const selecting = selectedIds != null;
  if (selecting && selectable.length === 0) setSelectedIds(null);
  // From the list, so a task that leaves it on the computer drops out of the selection
  const selected = selectable.filter((t) => selectedIds?.includes(t.id));
  const allSelected = selected.length === selectable.length;

  const startSelecting = (ids: string[]) => {
    Keyboard.dismiss();
    setSelectedIds(ids);
  };
  const toggleSelected = (id: string) =>
    setSelectedIds((ids) => (ids?.includes(id) ? ids.filter((x) => x !== id) : [...(ids ?? []), id]));

  const showList = (next: Filter) => {
    setFilter(next);
    setPlannedIds([]);
    setSelectedIds(null);
  };
  useFocusEffect(
    useCallback(
      () => () => {
        setPlannedIds([]);
        setSelectedIds(null);
      },
      [],
    ),
  );
  useFocusEffect(
    useCallback(() => {
      if (!selecting) return;
      useToastStore.setState({ raised: true });
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        setSelectedIds(null);
        return true;
      });
      return () => {
        useToastStore.setState({ raised: false });
        back.remove();
      };
    }, [selecting]),
  );

  const moveSelected = (status: Filter) => {
    const ids = selected.map((t) => t.id);
    const what = describeTasks(selected);
    setSelectedIds(null);
    setTaskStatuses(ids, status);
    useToastStore.getState().show(status === "done" ? `Completed ${what}` : `Moved ${what} to ${status === "today" ? "Today" : "Backlog"}`, {
      actionLabel: "Undo",
      onAction: () => setTaskStatuses(ids, filter),
    });
  };

  const focusing = phase !== "idle" && kind === "focus";
  /** What a task's play button does: start a session, or steer the one under way without restarting its clock. */
  const playFor = (t: TaskItem) => {
    if (!focusing) return { label: "Start focusing", pauses: false, run: () => onStartTask(t.id) };
    if (t.id !== activeTaskId) {
      return {
        label: "Switch to this task",
        pauses: false,
        run: () => {
          setActiveTask(t.id);
          if (phase === "paused") resumeTimer();
        },
      };
    }
    return phase === "paused" ? { label: "Resume", pauses: false, run: resumeTimer } : { label: "Pause", pauses: true, run: pauseTimer };
  };
  const actionsPlay = actionsFor && playFor(actionsFor);

  const planForToday = (t: TaskItem) => {
    // The row may not have redrawn yet when a second tap lands
    if (useLocusStore.getState().tasks.find((x) => x.id === t.id)?.status !== "backlog") return;
    setPlannedIds((ids) => [...ids, t.id]);
    editTask(t.id, { status: "today" });
    useToastStore.getState().show(`Moved “${t.title}” to Today`, {
      actionLabel: "Undo",
      onAction: () => {
        editTask(t.id, { status: "backlog" });
        setPlannedIds((ids) => ids.filter((id) => id !== t.id));
      },
    });
  };

  const setStatus = (t: TaskItem, status: Filter) => {
    const prev = t.status;
    editTask(t.id, { status });
    if (status === "done") {
      useToastStore.getState().show(`Completed “${t.title}”`, {
        actionLabel: "Undo",
        onAction: () => editTask(t.id, { status: prev }),
      });
    }
  };

  const stageDelete = (deleted: TaskItem[]) => {
    const deletedIds = deleted.map((t) => t.id);
    const unhide = () => setHiddenIds((ids) => ids.filter((id) => !deletedIds.includes(id)));
    setHiddenIds((ids) => [...ids, ...deletedIds]);
    let undone = false;
    const timer = setTimeout(() => {
      if (!undone) {
        removeTasks(deletedIds);
        unhide();
      }
    }, 4500);
    useToastStore.getState().show(`Deleted ${describeTasks(deleted)}`, {
      durationMs: 4500,
      actionLabel: "Undo",
      onAction: () => {
        undone = true;
        clearTimeout(timer);
        unhide();
      },
    });
  };

  const emptyCopy: Record<Filter, { title: string; description?: string }> = {
    today: { title: "Nothing planned for today", description: "Add what you want to finish today." },
    backlog: { title: "Backlog is empty", description: "Park tasks here for another day." },
    done: { title: "No completed tasks" },
  };

  return (
    <Screen
      className="gap-4"
      footer={
        selecting && (
          <>
            {FILTERS.filter((f) => f.value !== filter).map((f) => (
              <Button
                key={f.value}
                variant="secondary"
                className={BATCH_BUTTON}
                disabled={selected.length === 0}
                accessibilityLabel={f.value === "done" ? "Mark selected as done" : `Move selected to ${f.label}`}
                onPress={() => moveSelected(f.value)}
              >
                <Icon as={FILTER_ICON[f.value]} className="size-4" />
                <Text>{f.label}</Text>
              </Button>
            ))}
            <Button
              variant="secondary"
              className={BATCH_BUTTON}
              disabled={selected.length === 0}
              accessibilityLabel="Delete selected"
              onPress={() => {
                setSelectedIds(null);
                stageDelete(selected);
              }}
            >
              <Icon as={Trash2} className="size-4 text-distract" />
              <Text>Delete</Text>
            </Button>
          </>
        )
      }
    >
      <PageHeader
        title="Tasks"
        right={
          !selecting && selectable.length > 0 ? (
            <Button variant="ghost" size="icon-sm" accessibilityLabel="Select tasks" onPress={() => startSelecting([])}>
              <Icon as={ListChecks} className="size-5 text-muted-foreground" />
            </Button>
          ) : null
        }
      />

      {selecting && (
        <View className="h-[46px] flex-row items-center gap-1">
          <Button variant="ghost" size="icon-sm" className="-ml-2" accessibilityLabel="Stop selecting" onPress={() => setSelectedIds(null)}>
            <Icon as={X} className="size-5" />
          </Button>
          <Text className="flex-1 text-[15px] tabular-nums" accessibilityLiveRegion="polite">
            {selected.length === 0 ? "Select tasks" : `${selected.length} selected`}
          </Text>
          <Button variant="ghost" size="sm" onPress={() => setSelectedIds(allSelected ? [] : selectable.map((t) => t.id))}>
            <Text className="text-muted-foreground">{allSelected ? "Select none" : "Select all"}</Text>
          </Button>
        </View>
      )}
      {/* Hidden rather than removed, so a half-typed task is still there afterwards */}
      <View className={selecting ? "hidden" : undefined}>
        <TaskComposer filter={filter} onShowList={showList} />
      </View>

      {/* Filter */}
      <View className="flex-row items-center gap-1.5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={filter}
          onValueChange={(v) => v && showList(v as Filter)}
          className="flex-1"
        >
          {FILTERS.map((f, i) => (
            <ToggleGroupItem
              key={f.value}
              value={f.value}
              isFirst={i === 0}
              isLast={i === FILTERS.length - 1}
              className="flex-1 shrink"
            >
              <View className="flex-row items-baseline gap-1.5">
                <Text>{f.label}</Text>
                <Text className="text-xs text-muted-foreground tabular-nums">{count(f.value)}</Text>
              </View>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {filter !== "done" && (
          <Button
            variant={autoSort ? "secondary" : "outline"}
            size="icon-sm"
            accessibilityLabel={autoSort ? "Sorted by deadline. Switch to manual order" : "Sort by deadline"}
            onPress={() => updateSettings({ autoSortByDeadline: !autoSort })}
          >
            <Icon as={ArrowUpDown} className={cn("size-4", autoSort ? "text-foreground" : "text-muted-foreground")} />
          </Button>
        )}
      </View>

      {/* List */}
      {visible.length === 0 ? (
        <StateEmpty compact {...emptyCopy[filter]} />
      ) : (
        <View className="-mx-2">
          {groups.map((group, i) => (
            <Fragment key={group.label ?? filter}>
              {group.label && (
                <Animated.View layout={LinearTransition.duration(180)} exiting={FadeOut.duration(140)}>
                  <Text className={cn("px-2 pb-1 text-xs text-muted-foreground", i > 0 && "pt-4")} accessibilityRole="header">
                    {group.label}
                  </Text>
                </Animated.View>
              )}
              {group.tasks.map((t) => {
                const done = t.status === "done";
                const planned = filter === "backlog" && t.status === "today";
                const picked = selectedIds?.includes(t.id) ?? false;
                const inFocus = t.id === activeTaskId && focusing;
                const play = playFor(t);
                const deadline = t.dueAtUtc != null && !done ? formatDeadlineChip(t.dueAtUtc, nowUtc) : null;
                const metaParts: { text: string; cls?: string }[] = [];
                if (t.actualSec > 0 && !done) {
                  metaParts.push({ text: formatDuration(t.actualSec) });
                }
                if (deadline) {
                  metaParts.push({
                    text: deadline.label,
                    cls: deadline.urgency === "overdue" ? "text-distract" : deadline.urgency === "soon" ? "text-overtime" : undefined,
                  });
                }
                if (inFocus && !done) metaParts.push({ text: "In focus", cls: "text-focus" });

                return (
                  <Animated.View key={t.id} layout={LinearTransition.duration(180)} exiting={FadeOut.duration(140)}>
                    <Pressable
                      className={cn(
                        "min-h-14 flex-row items-center gap-3 rounded-lg px-2 py-2.5 active:bg-accent/50",
                            done && "min-h-12 py-2",
                        picked && "bg-accent/60",
                      )}
                      disabled={selecting && planned}
                      onPress={() => (selecting ? toggleSelected(t.id) : setActionsFor(t))}
                      // Always set: without it, letting go after a long press would count as a tap too
                      onLongPress={() => {
                        if (planned) return;
                        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        if (selecting) toggleSelected(t.id);
                        else startSelecting([t.id]);
                      }}
                      accessibilityRole={selecting ? "checkbox" : undefined}
                      accessibilityState={selecting ? { checked: picked } : undefined}
                      accessibilityHint={selecting ? undefined : "Opens actions for this task. Long press to select it"}
                    >
                      {/* Round completes a task, square selects it */}
                      {selecting ? (
                        <View
                          className={cn(
                            "size-[22px] items-center justify-center rounded-[6px] border-[1.5px]",
                            picked ? "border-primary bg-primary" : "border-muted-foreground/60",
                            planned && "opacity-0",
                          )}
                        >
                          {picked && <Icon as={Check} className="size-3.5 text-primary-foreground" strokeWidth={3} />}
                        </View>
                      ) : (
                        <Pressable
                          hitSlop={10}
                          onPress={() => setStatus(t, done ? "today" : "done")}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: done }}
                          accessibilityLabel={done ? "Mark as not done" : "Mark as done"}
                          className={cn(
                            "size-[22px] items-center justify-center rounded-full border-[1.5px]",
                            done ? "border-primary bg-primary" : "border-muted-foreground/60",
                            planned && "opacity-50",
                          )}
                        >
                          {done && <Icon as={Check} className="size-3.5 text-primary-foreground" strokeWidth={3} />}
                        </Pressable>
                      )}
                      <View className={cn("min-w-0 flex-1 gap-0.5", planned && "opacity-50")}>
                        <Text
                          className={cn("text-[15px]", done && "text-foreground/80")}
                          numberOfLines={2}
                        >
                          {t.title}
                        </Text>
                        {metaParts.length > 0 && (
                          <Text className="text-xs text-muted-foreground tabular-nums" numberOfLines={1}>
                            {metaParts.map((m, i) => (
                              <Text key={i} className={cn("text-xs", m.cls ?? "text-muted-foreground")}>
                                {i > 0 ? " · " : ""}
                                {m.text}
                              </Text>
                            ))}
                          </Text>
                        )}
                      </View>
                      {planned ? (
                        <View className="h-8 flex-row items-center gap-1 px-1">
                          <Icon as={Check} className="size-3.5 text-muted-foreground" />
                          <Text className="text-xs font-medium text-muted-foreground">In Today</Text>
                        </View>
                      ) : selecting && !done ? null : t.status === "backlog" ? (
                        <Button
                          variant="secondary"
                          size="xs"
                          className="h-8 gap-0.5 rounded-full pr-3 pl-2.5"
                          accessibilityLabel={`Add ${t.title} to Today`}
                          onPress={() => planForToday(t)}
                        >
                          <Icon as={Plus} className="size-3.5" />
                          <Text>Today</Text>
                        </Button>
                      ) : !done ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="rounded-full"
                          disabled={away}
                          accessibilityLabel={`${play.label}: ${t.title}`}
                          onPress={play.run}
                        >
                          <Icon as={play.pauses ? Pause : Play} className="size-4" fill="currentColor" />
                        </Button>
                      ) : t.actualSec > 0 ? (
                        <Text className="text-xs text-muted-foreground tabular-nums">{formatDuration(t.actualSec)}</Text>
                      ) : null}
                    </Pressable>
                  </Animated.View>
                );
              })}
            </Fragment>
          ))}
        </View>
      )}

      {/* Task actions (desktop context menu) */}
      <Sheet open={actionsFor != null} onClose={() => setActionsFor(null)} title={actionsFor?.title ?? ""}>
        {actionsFor && (
          <View>
            {/* Away asks what to do with the time first */}
            {actionsFor.status !== "done" && actionsPlay && !away && (
              <SheetOption
                label={actionsPlay.label}
                leading={<Icon as={actionsPlay.pauses ? Pause : Play} className="size-4" fill="currentColor" />}
                onPress={() => {
                  actionsPlay.run();
                  setActionsFor(null);
                }}
              />
            )}
            <SheetOption
              label="Rename"
              leading={<Icon as={Pencil} className="size-4" />}
              onPress={() => {
                setRenameFor(actionsFor);
                setRenameOpen(true);
                setActionsFor(null);
              }}
            />
            {actionsFor.status !== "done" && (
              <SheetOption
                label={actionsFor.dueAtUtc != null ? "Edit deadline" : "Set deadline"}
                leading={<Icon as={CalendarClock} className="size-4" />}
                onPress={() => {
                  const task = actionsFor;
                  setActionsFor(null);
                  setDeadlineFor(task);
                }}
              />
            )}
            <SheetOption
              label={actionsFor.status === "done" ? "Mark as not done" : "Mark as done"}
              leading={<Icon as={CheckCheck} className="size-4" />}
              onPress={() => {
                setStatus(actionsFor, actionsFor.status === "done" ? "today" : "done");
                setActionsFor(null);
              }}
            />
            {actionsFor.status !== "today" && (
              <SheetOption
                label="Move to Today"
                leading={<Icon as={Sun} className="size-4" />}
                onPress={() => {
                  setStatus(actionsFor, "today");
                  setActionsFor(null);
                }}
              />
            )}
            {actionsFor.status !== "backlog" && (
              <SheetOption
                label="Move to Backlog"
                leading={<Icon as={Inbox} className="size-4" />}
                onPress={() => {
                  setStatus(actionsFor, "backlog");
                  setActionsFor(null);
                }}
              />
            )}
            <View className="my-2 h-px bg-border" />
            <SheetOption
              label="Delete"
              leading={<Icon as={Trash2} className="size-4 text-distract" />}
              onPress={() => {
                stageDelete([actionsFor]);
                setActionsFor(null);
              }}
            />
          </View>
        )}
      </Sheet>

      {renameFor && (
        <RenameSheet
          key={renameFor.id}
          open={renameOpen}
          title={renameFor.title}
          onClose={() => setRenameOpen(false)}
          onSave={(title) => editTask(renameFor.id, { title })}
        />
      )}

      {deadlineFor && (
        <DeadlineSheet
          title={deadlineFor.title}
          initial={taskToDeadlineDraft(deadlineFor, settings)}
          hasExisting={deadlineFor.dueAtUtc != null}
          onClose={() => setDeadlineFor(null)}
          onClear={() => {
            setTaskDeadline(deadlineFor.id, {
              dueAtUtc: null,
              reminderMode: "none",
              reminderCount: 0,
              reminderSpacingSec: settings.defaultReminderSpacingSec,
              remindAtDue: true,
              reminderOffsetsSec: [],
            });
            setDeadlineFor(null);
          }}
          onSave={(d) => {
            setTaskDeadline(deadlineFor.id, d);
            setDeadlineFor(null);
          }}
        />
      )}
    </Screen>
  );
}
