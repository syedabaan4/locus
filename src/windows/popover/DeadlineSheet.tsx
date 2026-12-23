import { useMemo, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  computeReminderOffsetsSec,
  formatFireTimestamp,
  formatOffsetShort,
  localDateTimeInputsToUtc,
  spacingToUnitParts,
  unitPartsToSec,
  utcToLocalDateTimeInputs,
  type DeadlineDraft,
} from "@/lib/deadlines";
import type { ReminderMode } from "@/lib/types";
import { cn } from "@/lib/utils";
import { DatePickerField, TimePickerField } from "./DateTimePickers";

interface DeadlineSheetProps {
  title: string;
  initial: DeadlineDraft;
  hasExistingDeadline: boolean;
  onSave: (draft: DeadlineDraft) => void;
  onClear?: () => void;
  onClose: () => void;
}

const CUSTOM_PRESET_OFFSETS = [
  { label: "15m", sec: 900 },
  { label: "30m", sec: 1800 },
  { label: "1h", sec: 3600 },
  { label: "3h", sec: 10800 },
  { label: "1d", sec: 86400 },
];

function quickDateUtc(kind: "in1h" | "today5" | "tomorrow9" | "nextMon9"): number {
  const now = new Date();
  if (kind === "in1h") {
    const d = new Date(now.getTime() + 3600_000);
    d.setSeconds(0, 0);
    return Math.floor(d.getTime() / 1000);
  }
  if (kind === "today5") {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 17, 0, 0, 0);
    if (d.getTime() <= now.getTime() + 5 * 60_000) {
      d.setHours(Math.min(23, now.getHours() + 2), 0, 0, 0);
    }
    return Math.floor(d.getTime() / 1000);
  }
  if (kind === "tomorrow9") {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  }
  // Next Monday 09:00
  const day = now.getDay();
  const daysUntilMon = day === 0 ? 1 : 8 - day;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilMon, 9, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

export function DeadlineSheet({
  title,
  initial,
  hasExistingDeadline,
  onSave,
  onClear,
  onClose,
}: DeadlineSheetProps) {
  const defaultDue = initial.dueAtUtc ?? quickDateUtc("in1h");
  const initialInputs = utcToLocalDateTimeInputs(defaultDue);
  const initialSpacing = spacingToUnitParts(initial.reminderSpacingSec);

  const [dateStr, setDateStr] = useState(initialInputs.date);
  const [timeStr, setTimeStr] = useState(initialInputs.time);
  const [mode, setMode] = useState<ReminderMode>(
    initial.dueAtUtc == null && initial.reminderMode === "none" ? "custom" : initial.reminderMode,
  );
  const [count, setCount] = useState(Math.max(0, Math.min(10, initial.reminderCount || 2)));
  const [spacingVal, setSpacingVal] = useState(initialSpacing.value);
  const [spacingUnit, setSpacingUnit] = useState<"min" | "hr" | "day">(initialSpacing.unit);
  const [remindAtDue, setRemindAtDue] = useState(initial.remindAtDue);
  const [customOffsets, setCustomOffsets] = useState<number[]>(
    initial.reminderOffsetsSec.filter((v) => v > 0),
  );
  const [addVal, setAddVal] = useState("2");
  const [addUnit, setAddUnit] = useState<"min" | "hr" | "day">("hr");

  const dueAtUtc = localDateTimeInputsToUtc(dateStr, timeStr);
  const spacingSec = unitPartsToSec(spacingVal, spacingUnit);

  const offsets = useMemo(
    () => computeReminderOffsetsSec(mode, count, spacingSec, remindAtDue, customOffsets),
    [mode, count, spacingSec, remindAtDue, customOffsets],
  );

  const preview = useMemo(() => {
    if (!dueAtUtc || mode === "none" || offsets.length === 0) {
      return { text: "No reminders scheduled", skippedPast: 0 };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const future: number[] = [];
    let skippedPast = 0;
    for (const off of offsets) {
      const fireAt = dueAtUtc - off;
      if (fireAt <= nowSec - 30) {
        skippedPast++;
      } else {
        future.push(fireAt);
      }
    }
    if (future.length === 0) {
      return { text: "All reminder times are in the past", skippedPast };
    }
    const shown = future.slice(0, 4).map((t) => formatFireTimestamp(t, dueAtUtc));
    const extra = future.length > 4 ? ` +${future.length - 4} more` : "";
    return { text: `Notifies at ${shown.join(", ")}${extra}`, skippedPast };
  }, [dueAtUtc, mode, offsets]);

  const applyQuick = (kind: "in1h" | "today5" | "tomorrow9" | "nextMon9") => {
    const next = utcToLocalDateTimeInputs(quickDateUtc(kind));
    setDateStr(next.date);
    setTimeStr(next.time);
  };

  const toggleCustomOffset = (sec: number) => {
    setCustomOffsets((prev) =>
      prev.includes(sec)
        ? prev.filter((v) => v !== sec)
        : [...prev, sec].sort((a, b) => b - a).slice(0, 10),
    );
  };

  const addCustomOffset = () => {
    const num = Number(addVal);
    if (!Number.isFinite(num) || num <= 0) return;
    const sec = unitPartsToSec(num, addUnit);
    setCustomOffsets((prev) =>
      prev.includes(sec) ? prev : [...prev, sec].sort((a, b) => b - a).slice(0, 10),
    );
  };

  const handleSave = () => {
    if (!dueAtUtc) return;
    onSave({
      dueAtUtc,
      reminderMode: mode,
      reminderCount: count,
      reminderSpacingSec: spacingSec,
      remindAtDue,
      reminderOffsetsSec: mode === "custom" ? customOffsets : offsets,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Deadline and reminders"
      className="absolute inset-0 z-30 flex flex-col bg-background/95"
    >
      <header className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium leading-tight">Deadline & reminders</h2>
          <p className="truncate text-xs text-muted-foreground">{title}</p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </header>

      <div className="scroll-fade min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
        {/* Deadline picker */}
        <section className="space-y-2.5">
          <div className="text-xs font-medium text-muted-foreground">Due date and time</div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["in1h", "In 1h"],
                ["today5", "Today 17:00"],
                ["tomorrow9", "Tomorrow 09:00"],
                ["nextMon9", "Next Mon"],
              ] as const
            ).map(([k, label]) => (
              <Button key={k} type="button" size="xs" variant="secondary" onClick={() => applyQuick(k)}>
                {label}
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <DatePickerField value={dateStr} onChange={setDateStr} />
            <TimePickerField value={timeStr} onChange={setTimeStr} />
          </div>
        </section>

        {/* Reminders config */}
        <section className="space-y-3 border-t pt-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">Reminders</span>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              className="h-7"
              value={mode}
              onValueChange={(v) => {
                if (v === "spaced" || v === "custom" || v === "none") setMode(v);
              }}
              aria-label="Reminder schedule mode"
            >
              <ToggleGroupItem value="spaced" className="px-2.5 text-xs">Spaced</ToggleGroupItem>
              <ToggleGroupItem value="custom" className="px-2.5 text-xs">Custom</ToggleGroupItem>
              <ToggleGroupItem value="none" className="px-2.5 text-xs">Off</ToggleGroupItem>
            </ToggleGroup>
          </div>

          {mode === "spaced" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">Before deadline</span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-xs"
                    aria-label="Fewer reminders"
                    disabled={count <= 0}
                    onClick={() => setCount((c) => Math.max(0, c - 1))}
                  >
                    <Minus />
                  </Button>
                  <span className="w-7 text-center text-sm font-medium tabular">{count}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-xs"
                    aria-label="More reminders"
                    disabled={count >= 10}
                    onClick={() => setCount((c) => Math.min(10, c + 1))}
                  >
                    <Plus />
                  </Button>
                </div>
              </div>

              {count > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">Spaced every</span>
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="number"
                      min={1}
                      max={spacingUnit === "day" ? 7 : spacingUnit === "hr" ? 168 : 1440}
                      value={spacingVal}
                      onChange={(e) => setSpacingVal(Math.max(1, Number(e.target.value) || 1))}
                      aria-label="Reminder spacing value"
                      className="h-8 w-16 text-center tabular"
                    />
                    <Select
                      value={spacingUnit}
                      onValueChange={(v) => setSpacingUnit(v as "min" | "hr" | "day")}
                    >
                      <SelectTrigger className="h-8 w-20" aria-label="Reminder spacing unit">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align="end">
                        <SelectItem value="min">min</SelectItem>
                        <SelectItem value="hr">hr</SelectItem>
                        <SelectItem value="day">day</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === "custom" && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap gap-1.5">
                {CUSTOM_PRESET_OFFSETS.map((preset) => {
                  const active = customOffsets.includes(preset.sec);
                  return (
                    <Button
                      key={preset.sec}
                      type="button"
                      size="xs"
                      variant={active ? "default" : "outline"}
                      onClick={() => toggleCustomOffset(preset.sec)}
                    >
                      {preset.label} before
                    </Button>
                  );
                })}
              </div>

              {customOffsets.some((s) => !CUSTOM_PRESET_OFFSETS.some((p) => p.sec === s)) && (
                <div className="flex flex-wrap gap-1.5">
                  {customOffsets
                    .filter((s) => !CUSTOM_PRESET_OFFSETS.some((p) => p.sec === s))
                    .map((sec) => (
                      <Button
                        key={sec}
                        type="button"
                        size="xs"
                        variant="secondary"
                        className="gap-1"
                        onClick={() => toggleCustomOffset(sec)}
                      >
                        {formatOffsetShort(sec)} before
                        <X className="size-3" />
                      </Button>
                    ))}
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <Input
                  type="number"
                  min={1}
                  max={addUnit === "day" ? 30 : addUnit === "hr" ? 720 : 1440}
                  value={addVal}
                  onChange={(e) => setAddVal(e.target.value)}
                  aria-label="Custom reminder lead value"
                  className="h-8 w-16 text-center tabular"
                />
                <Select value={addUnit} onValueChange={(v) => setAddUnit(v as "min" | "hr" | "day")}>
                  <SelectTrigger className="h-8 w-20" aria-label="Custom reminder lead unit">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end">
                    <SelectItem value="min">min</SelectItem>
                    <SelectItem value="hr">hr</SelectItem>
                    <SelectItem value="day">day</SelectItem>
                  </SelectContent>
                </Select>
                <Button type="button" size="sm" variant="secondary" className="h-8" onClick={addCustomOffset}>
                  Add
                </Button>
              </div>
            </div>
          )}

          {mode !== "none" && (
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-xs text-muted-foreground">Notify at deadline</span>
              <Switch
                checked={remindAtDue}
                onCheckedChange={setRemindAtDue}
                aria-label="Notify at deadline"
              />
            </div>
          )}

          {/* Live schedule preview */}
          <div className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground tabular">
            <div className={cn(preview.text.startsWith("Notifies") && "text-foreground/90")}>
              {preview.text}
            </div>
            {preview.skippedPast > 0 && preview.text.startsWith("Notifies") && (
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {preview.skippedPast} earlier {preview.skippedPast === 1 ? "reminder" : "reminders"} already passed
              </div>
            )}
          </div>
        </section>
      </div>

      <footer className="flex items-center justify-between gap-2 border-t px-4 py-3">
        <div>
          {hasExistingDeadline && onClear && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              onClick={onClear}
            >
              Clear
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={!dueAtUtc} onClick={handleSave}>
            Save
          </Button>
        </div>
      </footer>
    </div>
  );
}
