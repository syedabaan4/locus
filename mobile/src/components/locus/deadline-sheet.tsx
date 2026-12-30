import DateTimePicker from "@react-native-community/datetimepicker";
import { Minus, Plus } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { Sheet, SheetLabel } from "@/components/locus/sheet";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { laterTodaySlot, spacingToUnitParts, unitPartsToSec } from "@/format";
import { useResolvedTheme } from "@/theme";
import type { DeadlineDraft, ReminderMode } from "@/types";

const CUSTOM_OFFSETS = [
  { label: "15m", sec: 900 },
  { label: "30m", sec: 1800 },
  { label: "1h", sec: 3600 },
  { label: "3h", sec: 10800 },
  { label: "1d", sec: 86400 },
];

/** Date, time and reminders for a task, or for one that is still being typed. */
export function DeadlineSheet({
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

  // The button sets exactly the time it shows
  const laterToday = laterTodaySlot();

  const setQuick = (kind: "1h" | "today" | "tom9") => {
    const now = new Date();
    if (kind === "1h") {
      const d = new Date(now.getTime() + 3600_000);
      d.setSeconds(0, 0);
      setDueDate(d);
    } else if (kind === "today") {
      if (laterToday) setDueDate(laterToday);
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
              // Always after noon
              ...(laterToday ? [["today", `Today ${laterToday.getHours() - 12} pm`] as const] : []),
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
                className="flex-1 shrink"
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
          <View className="gap-1">
            <SheetLabel>Before the deadline</SheetLabel>
            <View className="flex-row flex-wrap gap-2">
              {CUSTOM_OFFSETS.map((o) => {
                const active = customOffsets.includes(o.sec);
                return (
                  <Button
                    key={o.sec}
                    size="xs"
                    variant={active ? "default" : "secondary"}
                    className="min-w-12 rounded-full px-3"
                    accessibilityLabel={`${o.label} before`}
                    onPress={() =>
                      setCustomOffsets((prev) =>
                        active ? prev.filter((x) => x !== o.sec) : [...prev, o.sec].sort((a, b) => b - a),
                      )
                    }
                  >
                    <Text>{o.label}</Text>
                  </Button>
                );
              })}
            </View>
          </View>
        )}

        {mode !== "none" && (
          <View className="flex-row items-center justify-between">
            <Text className="text-[15px]">At the deadline</Text>
            <Switch checked={remindAtDue} onCheckedChange={setRemindAtDue} />
          </View>
        )}
      </View>
    </Sheet>
  );
}
