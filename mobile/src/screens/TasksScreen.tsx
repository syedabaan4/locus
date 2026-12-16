import DateTimePicker from "@react-native-community/datetimepicker";
import {
  ArrowUpDown,
  CalendarClock,
  Check,
  CheckCheck,
  CornerDownLeft,
  Inbox,
  Minus,
  Play,
  Plus,
  Sun,
  Trash2,
  X,
} from "lucide-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { PageHeader, Screen } from "@/components/locus/screen";
import { Sheet, SheetLabel, SheetOption } from "@/components/locus/sheet";
import { StateEmpty } from "@/components/locus/state-empty";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  defaultDeadlineDraft,
  formatDateShort,
  formatDeadlineChip,
  formatDuration,
  formatTimeOfDay,
  spacingToUnitParts,
  taskToDeadlineDraft,
  unitPartsToSec,
} from "@/format";
import { cn } from "@/lib/utils";
import { useNowSec } from "@/lib/use-now";
import { useShallow } from "zustand/react/shallow";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import { useResolvedTheme } from "@/theme";
import type { DeadlineDraft, ReminderMode, TaskItem } from "@/types";

type Filter = "today" | "backlog" | "done";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "backlog", label: "Backlog" },
  { value: "done", label: "Done" },
];

const CUSTOM_OFFSETS = [
  { label: "15m", sec: 900 },
  { label: "30m", sec: 1800 },
  { label: "1h", sec: 3600 },
  { label: "3h", sec: 10800 },
  { label: "1d", sec: 86400 },
];

export function TasksScreen({ onStartTask }: { onStartTask: (taskId: string) => void }) {
  const { tasks, activeTaskId, phase, settings, addTask, editTask, setTaskDeadline, removeTask, updateSettings } = useLocusStore(
    useShallow((s) => ({ tasks: s.tasks, activeTaskId: s.activeTaskId, phase: s.phase, settings: s.settings, addTask: s.addTask, editTask: s.editTask, setTaskDeadline: s.setTaskDeadline, removeTask: s.removeTask, updateSettings: s.updateSettings })),
  );

  const [filter, setFilter] = useState<Filter>("today");
  const [draft, setDraft] = useState("");
  const [draftDeadline, setDraftDeadline] = useState<DeadlineDraft | null>(null);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [actionsFor, setActionsFor] = useState<TaskItem | null>(null);
  const [deadlineFor, setDeadlineFor] = useState<{ kind: "draft" } | { kind: "task"; task: TaskItem } | null>(null);

  const nowUtc = useNowSec();
  const autoSort = settings.autoSortByDeadline;

  const live = useMemo(() => tasks.filter((t) => !hiddenIds.includes(t.id)), [tasks, hiddenIds]);
  const count = (f: Filter) => live.filter((t) => t.status === f).length;
  const visible = useMemo(() => {
    const list = live.filter((t) => t.status === filter);
    if (filter === "done" || !autoSort) return list;
    return [...list].sort((a, b) => {
      if (a.dueAtUtc != null && b.dueAtUtc != null) return a.dueAtUtc - b.dueAtUtc;
      if (a.dueAtUtc != null) return -1;
      if (b.dueAtUtc != null) return 1;
      return a.sortOrder - b.sortOrder;
    });
  }, [live, filter, autoSort]);

  const add = () => {
    const title = draft.trim();
    if (!title) return;
    addTask(title, filter === "done" ? "today" : filter, draftDeadline);
    setDraft("");
    setDraftDeadline(null);
    if (filter === "done") setFilter("today");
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

  const stageDelete = (t: TaskItem) => {
    setHiddenIds((ids) => [...ids, t.id]);
    let undone = false;
    const timer = setTimeout(() => {
      if (!undone) {
        removeTask(t.id);
        setHiddenIds((ids) => ids.filter((id) => id !== t.id));
      }
    }, 4500);
    useToastStore.getState().show(`Deleted “${t.title}”`, {
      durationMs: 4500,
      actionLabel: "Undo",
      onAction: () => {
        undone = true;
        clearTimeout(timer);
        setHiddenIds((ids) => ids.filter((id) => id !== t.id));
      },
    });
  };

  const emptyCopy: Record<Filter, { title: string; description?: string }> = {
    today: { title: "Nothing planned for today", description: "Add what you want to finish today." },
    backlog: { title: "Backlog is empty", description: "Park tasks here for another day." },
    done: { title: "No completed tasks" },
  };

  return (
    <Screen className="gap-4">
      <PageHeader title="Tasks" />

      {/* Add field (desktop InputGroup) */}
      <View className="flex-row items-center rounded-md border border-input bg-input/30 pr-1.5">
        <Input
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={add}
          returnKeyType="done"
          submitBehavior="submit"
          placeholder={filter === "backlog" ? "Add to backlog…" : "Add a task…"}
          className="flex-1 border-0 bg-transparent"
          accessibilityLabel="New task"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          accessibilityLabel="Set deadline and reminders for new task"
          onPress={() => setDeadlineFor({ kind: "draft" })}
        >
          <Icon
            as={CalendarClock}
            className={cn("size-4", draftDeadline?.dueAtUtc != null ? "text-overtime" : "text-muted-foreground")}
          />
        </Button>
        {draft.trim() ? (
          <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(100)}>
            <Button size="xs" onPress={add} accessibilityLabel="Add task">
              <Text>Add</Text>
              <Icon as={CornerDownLeft} className="size-3" />
            </Button>
          </Animated.View>
        ) : null}
      </View>

      {draftDeadline?.dueAtUtc != null && (
        <View className="-mt-1 flex-row items-center gap-1.5 px-1">
          <Icon as={CalendarClock} className="size-3.5 text-overtime" />
          <Text className="flex-1 text-xs text-overtime tabular-nums">
            Due {formatDateShort(draftDeadline.dueAtUtc)} {formatTimeOfDay(draftDeadline.dueAtUtc)}
          </Text>
          <Button variant="ghost" size="icon-xs" accessibilityLabel="Remove deadline" onPress={() => setDraftDeadline(null)}>
            <Icon as={X} className="size-3.5 text-muted-foreground" />
          </Button>
        </View>
      )}

      {/* Filter */}
      <View className="flex-row items-center gap-1.5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={filter}
          onValueChange={(v) => v && setFilter(v as Filter)}
          className="flex-1"
        >
          {FILTERS.map((f, i) => (
            <ToggleGroupItem
              key={f.value}
              value={f.value}
              isFirst={i === 0}
              isLast={i === FILTERS.length - 1}
              className={cn("flex-1 shrink gap-1.5", i > 0 && "border-l-0")}
            >
              <Text>{f.label}</Text>
              <Text className="text-xs text-muted-foreground tabular-nums">{count(f.value)}</Text>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Button
          variant={autoSort ? "secondary" : "outline"}
          size="icon-sm"
          accessibilityLabel={autoSort ? "Sorted by deadline. Switch to manual order" : "Sort by deadline"}
          onPress={() => updateSettings({ autoSortByDeadline: !autoSort })}
        >
          <Icon as={ArrowUpDown} className={cn("size-4", autoSort ? "text-foreground" : "text-muted-foreground")} />
        </Button>
      </View>

      {/* List */}
      {visible.length === 0 ? (
        <StateEmpty compact {...emptyCopy[filter]} />
      ) : (
        <View className="-mx-2">
          {visible.map((t) => {
            const done = t.status === "done";
            const inFocus = t.id === activeTaskId && phase !== "idle";
            const deadline = t.dueAtUtc != null && !done ? formatDeadlineChip(t.dueAtUtc, nowUtc) : null;
            const metaParts: { text: string; cls?: string }[] = [];
            if (t.actualSec > 0) {
              metaParts.push({
                text: t.estimatedSec ? `${formatDuration(t.actualSec)} of ${formatDuration(t.estimatedSec)}` : formatDuration(t.actualSec),
              });
            }
            if (deadline) {
              metaParts.push({
                text: deadline.label,
                cls: deadline.urgency === "overdue" ? "text-distract" : deadline.urgency === "soon" ? "text-overtime" : undefined,
              });
            }
            if (inFocus) metaParts.push({ text: "In focus", cls: "text-focus" });

            return (
              <Animated.View key={t.id} layout={LinearTransition.duration(180)} exiting={FadeOut.duration(140)}>
                <Pressable
                  className="min-h-14 flex-row items-center gap-3 rounded-lg px-2 py-2.5 active:bg-accent/50"
                  onPress={() => setActionsFor(t)}
                  onLongPress={() => setActionsFor(t)}
                  accessibilityHint="Opens actions for this task"
                >
                  <Pressable
                    hitSlop={10}
                    onPress={() => setStatus(t, done ? "today" : "done")}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: done }}
                    accessibilityLabel={done ? "Mark as not done" : "Mark as done"}
                    className={cn(
                      "size-[22px] items-center justify-center rounded-full border-[1.5px]",
                      done ? "border-primary bg-primary" : "border-muted-foreground/60",
                    )}
                  >
                    {done && <Icon as={Check} className="size-3.5 text-primary-foreground" strokeWidth={3} />}
                  </Pressable>
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text
                      className={cn("text-[15px]", done && "text-muted-foreground line-through")}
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
                  {!done && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="rounded-full"
                      accessibilityLabel={`Start focusing on ${t.title}`}
                      onPress={() => onStartTask(t.id)}
                    >
                      <Icon as={Play} className="size-4" fill="currentColor" />
                    </Button>
                  )}
                </Pressable>
              </Animated.View>
            );
          })}
        </View>
      )}

      {/* Task actions (desktop context menu) */}
      <Sheet open={actionsFor != null} onClose={() => setActionsFor(null)} title={actionsFor?.title ?? ""}>
        {actionsFor && (
          <View>
            {actionsFor.status !== "done" && (
              <SheetOption
                label="Start focusing"
                leading={<Icon as={Play} className="size-4" fill="currentColor" />}
                onPress={() => {
                  onStartTask(actionsFor.id);
                  setActionsFor(null);
                }}
              />
            )}
            {actionsFor.status !== "done" && (
              <SheetOption
                label={actionsFor.dueAtUtc != null ? "Edit deadline" : "Set deadline"}
                leading={<Icon as={CalendarClock} className="size-4" />}
                onPress={() => {
                  const task = actionsFor;
                  setActionsFor(null);
                  setDeadlineFor({ kind: "task", task });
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
                stageDelete(actionsFor);
                setActionsFor(null);
              }}
            />
          </View>
        )}
      </Sheet>

      {deadlineFor && (
        <DeadlineSheet
          title={deadlineFor.kind === "task" ? deadlineFor.task.title : draft.trim() || "New task"}
          initial={
            deadlineFor.kind === "task"
              ? taskToDeadlineDraft(deadlineFor.task, settings)
              : (draftDeadline ?? defaultDeadlineDraft(settings))
          }
          hasExisting={deadlineFor.kind === "task" ? deadlineFor.task.dueAtUtc != null : draftDeadline?.dueAtUtc != null}
          onClose={() => setDeadlineFor(null)}
          onClear={() => {
            if (deadlineFor.kind === "task") {
              setTaskDeadline(deadlineFor.task.id, {
                dueAtUtc: null,
                reminderMode: "none",
                reminderCount: 0,
                reminderSpacingSec: settings.defaultReminderSpacingSec,
                remindAtDue: true,
                reminderOffsetsSec: [],
              });
            } else {
              setDraftDeadline(null);
            }
            setDeadlineFor(null);
          }}
          onSave={(d) => {
            if (deadlineFor.kind === "task") setTaskDeadline(deadlineFor.task.id, d);
            else setDraftDeadline(d);
            setDeadlineFor(null);
          }}
        />
      )}
    </Screen>
  );
}

function DeadlineSheet({
  title,
  initial,
  hasExisting,
  onClose,
  onClear,
  onSave,
}: {
  title: string;
  initial: DeadlineDraft;
  hasExisting: boolean;
  onClose: () => void;
  onClear: () => void;
  onSave: (draft: DeadlineDraft) => void;
}) {
  const [open, setOpen] = useState(true);
  const resolvedTheme = useResolvedTheme();
  const [dueDate, setDueDate] = useState<Date>(() => {
    if (initial.dueAtUtc) return new Date(initial.dueAtUtc * 1000);
    const d = new Date(Date.now() + 3600_000);
    d.setSeconds(0, 0);
    return d;
  });
  const [pickerMode, setPickerMode] = useState<"date" | "time" | null>(null);
  const [mode, setMode] = useState<ReminderMode>(
    initial.dueAtUtc == null && initial.reminderMode === "none" ? "custom" : initial.reminderMode,
  );
  const [count, setCount] = useState(Math.max(0, Math.min(10, initial.reminderCount || 2)));
  const initSpacing = spacingToUnitParts(initial.reminderSpacingSec);
  const [spacingVal, setSpacingVal] = useState(String(initSpacing.value));
  const [spacingUnit, setSpacingUnit] = useState<"min" | "hr" | "day">(initSpacing.unit);
  const [remindAtDue, setRemindAtDue] = useState(initial.remindAtDue);
  const [customOffsets, setCustomOffsets] = useState<number[]>(initial.reminderOffsetsSec);

  // Let the sheet animate out before the parent unmounts it
  const finish = (fn: () => void) => {
    setOpen(false);
    setTimeout(fn, 200);
  };

  const setQuick = (kind: "1h" | "today5" | "tom9") => {
    const now = new Date();
    if (kind === "1h") {
      const d = new Date(now.getTime() + 3600_000);
      d.setSeconds(0, 0);
      setDueDate(d);
    } else if (kind === "today5") {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 17, 0, 0);
      if (d.getTime() <= now.getTime() + 300_000) d.setHours(Math.min(23, now.getHours() + 2), 0, 0);
      setDueDate(d);
    } else {
      setDueDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0));
    }
  };

  return (
    <Sheet
      open={open}
      onClose={() => finish(onClose)}
      title="Deadline"
      description={title}
      footer={
        <>
          {hasExisting && (
            <Button variant="ghost" className="active:bg-destructive/15" onPress={() => finish(onClear)}>
              <Text className="text-distract">Clear</Text>
            </Button>
          )}
          <Button
            className="flex-1"
            onPress={() =>
              finish(() =>
                onSave({
                  dueAtUtc: Math.floor(dueDate.getTime() / 1000),
                  reminderMode: mode,
                  reminderCount: count,
                  reminderSpacingSec: unitPartsToSec(parseInt(spacingVal, 10) || 1, spacingUnit),
                  remindAtDue,
                  reminderOffsetsSec: customOffsets,
                }),
              )
            }
          >
            <Text>Save deadline</Text>
          </Button>
        </>
      }
    >
      <View className="gap-4">
        <View className="flex-row flex-wrap gap-2">
          {(
            [
              ["1h", "In 1 hour"],
              ["today5", "Today 5 pm"],
              ["tom9", "Tomorrow 9 am"],
            ] as const
          ).map(([k, label]) => (
            <Button key={k} variant="secondary" size="xs" className="rounded-full px-3" onPress={() => setQuick(k)}>
              <Text>{label}</Text>
            </Button>
          ))}
        </View>

        <View className="flex-row gap-3">
          {(["date", "time"] as const).map((m) => (
            <Pressable
              key={m}
              onPress={() => setPickerMode(m)}
              className="flex-1 gap-0.5 rounded-md border border-input bg-input/30 px-3 py-2.5 active:bg-input/60"
            >
              <Text className="text-xs text-muted-foreground">{m === "date" ? "Date" : "Time"}</Text>
              <Text className="text-[15px] font-medium tabular-nums">
                {m === "date"
                  ? dueDate.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })
                  : dueDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </Text>
            </Pressable>
          ))}
        </View>

        {pickerMode && (
          <DateTimePicker
            value={dueDate}
            mode={pickerMode}
            themeVariant={resolvedTheme}
            onChange={(_, selected) => {
              setPickerMode(null);
              if (!selected) return;
              const next = new Date(dueDate);
              if (pickerMode === "date") next.setFullYear(selected.getFullYear(), selected.getMonth(), selected.getDate());
              else next.setHours(selected.getHours(), selected.getMinutes(), 0, 0);
              setDueDate(next);
            }}
          />
        )}

        <View className="gap-2">
          <SheetLabel>Reminders</SheetLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={mode}
            onValueChange={(v) => v && setMode(v as ReminderMode)}
          >
            {(
              [
                ["spaced", "Spaced"],
                ["custom", "Custom"],
                ["none", "Off"],
              ] as const
            ).map(([m, label], i) => (
              <ToggleGroupItem
                key={m}
                value={m}
                isFirst={i === 0}
                isLast={i === 2}
                className={cn("flex-1 shrink", i > 0 && "border-l-0")}
              >
                <Text>{label}</Text>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </View>

        {mode === "spaced" && (
          <View className="flex-row items-center gap-2">
            <View className="flex-row items-center rounded-md border border-input">
              <Button variant="ghost" size="icon-sm" accessibilityLabel="Fewer reminders" onPress={() => setCount((c) => Math.max(0, c - 1))}>
                <Icon as={Minus} className="size-3.5" />
              </Button>
              <Text className="min-w-6 text-center text-sm tabular-nums">{count}</Text>
              <Button variant="ghost" size="icon-sm" accessibilityLabel="More reminders" onPress={() => setCount((c) => Math.min(10, c + 1))}>
                <Icon as={Plus} className="size-3.5" />
              </Button>
            </View>
            {count > 0 && (
              <>
                <Text className="text-sm text-muted-foreground">every</Text>
                <Input
                  keyboardType="number-pad"
                  value={spacingVal}
                  onChangeText={setSpacingVal}
                  className="h-9 w-14 text-center tabular-nums"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() => setSpacingUnit((u) => (u === "min" ? "hr" : u === "hr" ? "day" : "min"))}
                >
                  <Text>{spacingUnit === "min" ? "minutes" : spacingUnit === "hr" ? "hours" : "days"}</Text>
                </Button>
              </>
            )}
          </View>
        )}

        {mode === "custom" && (
          <View className="flex-row flex-wrap gap-2">
            {CUSTOM_OFFSETS.map((o) => {
              const active = customOffsets.includes(o.sec);
              return (
                <Button
                  key={o.sec}
                  size="xs"
                  variant={active ? "default" : "secondary"}
                  className="rounded-full px-3"
                  onPress={() =>
                    setCustomOffsets((prev) =>
                      active ? prev.filter((x) => x !== o.sec) : [...prev, o.sec].sort((a, b) => b - a),
                    )
                  }
                >
                  <Text>{o.label} before</Text>
                </Button>
              );
            })}
          </View>
        )}

        {mode !== "none" && (
          <View className="flex-row items-center justify-between">
            <Text className="text-[15px]">Notify at deadline</Text>
            <Switch checked={remindAtDue} onCheckedChange={setRemindAtDue} />
          </View>
        )}
      </View>
    </Sheet>
  );
}
