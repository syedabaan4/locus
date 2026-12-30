import { useMemo, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { Segmented } from "@/components/locus/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  computeReminderOffsetsSec,
  formatFireTimestamp,
  formatLocalTime,
  formatOffsetShort,
  laterTodaySlot,
  localDateTimeInputsToUtc,
  spacingToUnitParts,
  unitPartsToSec,
  utcToLocalDateTimeInputs,
  type DeadlineDraft,
} from "@/lib/deadlines";
import type { ReminderMode } from "@/lib/types";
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

function quickDateUtc(kind: "in1h" | "tomorrow9" | "nextMon9"): number {
  const now = new Date();
  if (kind === "in1h") {
    const d = new Date(now.getTime() + 3600_000);
    d.setSeconds(0, 0);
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
  const [addOpen, setAddOpen] = useState(false);
  const [addVal, setAddVal] = useState("2");
  const [addUnit, setAddUnit] = useState<"min" | "hr" | "day">("hr");

  const dueAtUtc = localDateTimeInputsToUtc(dateStr, timeStr);
  const spacingSec = unitPartsToSec(spacingVal, spacingUnit);

  const offsets = useMemo(
    () => computeReminderOffsetsSec(mode, count, spacingSec, remindAtDue, customOffsets),
    [mode, count, spacingSec, remindAtDue, customOffsets],
  );

  const preview = useMemo(() => {
    if (!dueAtUtc || offsets.length === 0) {
      return { text: "No reminders", skippedPast: 0 };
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
    const times = future.map((t) => formatFireTimestamp(t, dueAtUtc));
    const shown = times.length > 5 ? [...times.slice(0, 4), `${times.length - 4} more`] : times;
    const list = shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : shown[0];
    return { text: `Reminds you at ${list}`, skippedPast };
  }, [dueAtUtc, offsets]);

  // The button sets exactly the time it shows
  const laterToday = laterTodaySlot();
  const quickDates: Array<{ label: string; utc: () => number }> = [
    { label: "In 1h", utc: () => quickDateUtc("in1h") },
    ...(laterToday
      ? [{ label: `Today ${formatLocalTime(laterToday)}`, utc: () => Math.floor(laterToday.getTime() / 1000) }]
      : []),
    { label: "Tomorrow 09:00", utc: () => quickDateUtc("tomorrow9") },
    { label: "Next Mon", utc: () => quickDateUtc("nextMon9") },
  ];

  const applyQuick = (utc: number) => {
    const next = utcToLocalDateTimeInputs(utc);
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
    setAddOpen(false);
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
      aria-label="Deadline"
      className="absolute inset-0 z-30 flex flex-col bg-(--hud-surface)"
    >
      <header className="flex items-center justify-between gap-2 border-b py-3 pr-2 pl-4">
        <div className="min-w-0">
          <h2 className="text-sm font-medium leading-tight">Deadline</h2>
          <p className="truncate text-xs text-muted-foreground">{title}</p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </header>

      <div className="scroll-fade min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
        {/* Deadline picker */}
        <section className="space-y-2.5">
          <div className="text-[13px] text-muted-foreground">Due</div>
          <div className="flex flex-wrap gap-1.5">
            {quickDates.map(({ label, utc }) => (
              <Button key={label} type="button" size="xs" variant="secondary" onClick={() => applyQuick(utc())}>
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
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] text-muted-foreground">Reminders</span>
            <Segmented
              label="Reminder schedule"
              value={mode}
              onChange={setMode}
              options={[
                ["spaced", "Spaced"],
                ["custom", "Custom"],
                ["none", "Off"],
              ]}
            />
          </div>

          {mode === "spaced" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm">Before the deadline</span>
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
                  <span className="text-sm">Spaced every</span>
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
            <div className="space-y-2">
              <div className="text-[13px] text-muted-foreground">Before the deadline</div>
              <div className="flex flex-wrap gap-1.5">
                {CUSTOM_PRESET_OFFSETS.map((preset) => {
                  const active = customOffsets.includes(preset.sec);
                  return (
                    <Button
                      key={preset.sec}
                      type="button"
                      size="xs"
                      variant={active ? "default" : "secondary"}
                      aria-pressed={active}
                      aria-label={`${preset.label} before`}
                      className="min-w-11"
                      onClick={() => toggleCustomOffset(preset.sec)}
                    >
                      {preset.label}
                    </Button>
                  );
                })}
                {customOffsets
                  .filter((s) => !CUSTOM_PRESET_OFFSETS.some((p) => p.sec === s))
                  .map((sec) => (
                    <Button
                      key={sec}
                      type="button"
                      size="xs"
                      aria-label={`Remove ${formatOffsetShort(sec)} before`}
                      onClick={() => toggleCustomOffset(sec)}
                    >
                      {formatOffsetShort(sec)}
                      <X />
                    </Button>
                  ))}
                {!addOpen && (
                  <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setAddOpen(true)}>
                    <Plus />
                    Other
                  </Button>
                )}
              </div>

              {addOpen && (
                <div className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    min={1}
                    max={addUnit === "day" ? 30 : addUnit === "hr" ? 720 : 1440}
                    value={addVal}
                    onChange={(e) => setAddVal(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addCustomOffset()}
                    autoFocus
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
              )}
            </div>
          )}

          {mode !== "none" && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm">At the deadline</span>
              <Switch
                checked={remindAtDue}
                onCheckedChange={setRemindAtDue}
                aria-label="Remind at the deadline"
              />
            </div>
          )}

          {mode !== "none" && (
            <div className="text-[13px] text-muted-foreground tabular">
              <p>{preview.text}</p>
              {preview.skippedPast > 0 && preview.text.startsWith("Reminds") && (
                <p>
                  {preview.skippedPast} earlier {preview.skippedPast === 1 ? "reminder has" : "reminders have"} already passed
                </p>
              )}
            </div>
          )}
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
