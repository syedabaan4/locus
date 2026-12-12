import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const HOURS_12 = Array.from({ length: 12 }, (_, i) => i + 1); // 1..12
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => i); // 0..59

function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d);
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDateButtonLabel(iso: string): string {
  const dt = parseIsoDate(iso);
  const now = new Date();
  const todayIso = toIsoDate(now);
  const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (iso === todayIso) return "Today";
  if (iso === toIsoDate(tmr)) return "Tomorrow";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(dt);
}

function parse24h(timeStr: string): { hour12: number; minute: number; period: "am" | "pm" } {
  const [hhRaw, mmRaw] = timeStr.split(":").map(Number);
  const hh = Number.isFinite(hhRaw) ? Math.max(0, Math.min(23, hhRaw)) : 17;
  const minute = Number.isFinite(mmRaw) ? Math.max(0, Math.min(59, mmRaw)) : 0;
  const period: "am" | "pm" = hh >= 12 ? "pm" : "am";
  const hour12 = hh % 12 === 0 ? 12 : hh % 12;
  return { hour12, minute, period };
}

function to24h(hour12: number, minute: number, period: "am" | "pm"): string {
  let hh = hour12 % 12;
  if (period === "pm") hh += 12;
  return `${String(hh).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function DatePickerField({
  value,
  onChange,
}: {
  value: string;
  onChange: (nextIso: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = useMemo(() => parseIsoDate(value), [value]);
  const [viewYear, setViewYear] = useState(selected.getFullYear());
  const [viewMonth, setViewMonth] = useState(selected.getMonth());

  useEffect(() => {
    if (open) {
      setViewYear(selected.getFullYear());
      setViewMonth(selected.getMonth());
    }
  }, [open, selected]);

  const todayIso = toIsoDate(new Date());

  const monthLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(
        new Date(viewYear, viewMonth, 1),
      ),
    [viewYear, viewMonth],
  );

  const cells = useMemo(() => {
    const first = new Date(viewYear, viewMonth, 1);
    const leading = (first.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const out: Array<{ iso: string; day: number; inMonth: boolean }> = [];
    for (let i = leading - 1; i >= 0; i--) {
      const d = new Date(viewYear, viewMonth, -i);
      out.push({ iso: toIsoDate(d), day: d.getDate(), inMonth: false });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(viewYear, viewMonth, day);
      out.push({ iso: toIsoDate(d), day, inMonth: true });
    }
    while (out.length < 42) {
      const nextDay = out.length - (leading + daysInMonth) + 1;
      const d = new Date(viewYear, viewMonth + 1, nextDay);
      out.push({ iso: toIsoDate(d), day: d.getDate(), inMonth: false });
    }
    return out;
  }, [viewYear, viewMonth]);

  const shiftMonth = (delta: number) => {
    const d = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label="Due date"
          className="h-9 w-full justify-between bg-transparent px-2.5 font-normal text-foreground hover:bg-accent/50"
        >
          <span className="truncate tabular">{formatDateButtonLabel(value)}</span>
          <CalendarIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} collisionPadding={12} className="w-[248px] p-2.5">
        <div className="mb-2 flex items-center justify-between">
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Previous month" onClick={() => shiftMonth(-1)}>
            <ChevronLeft />
          </Button>
          <span className="text-xs font-medium">{monthLabel}</span>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Next month" onClick={() => shiftMonth(1)}>
            <ChevronRight />
          </Button>
        </div>

        <div className="mb-1 grid grid-cols-7 gap-0.5 text-center text-[11px] text-muted-foreground">
          {WEEKDAYS.map((w) => (
            <div key={w} className="py-1">
              {w}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-0.5">
          {cells.map((cell) => {
            const isSelected = cell.iso === value;
            const isToday = cell.iso === todayIso;
            return (
              <button
                key={cell.iso}
                type="button"
                onClick={() => {
                  onChange(cell.iso);
                  setOpen(false);
                }}
                className={cn(
                  "flex h-7 w-full items-center justify-center rounded-md text-xs tabular transition-colors",
                  isSelected
                    ? "bg-primary font-medium text-primary-foreground"
                    : isToday
                      ? "bg-accent text-foreground ring-1 ring-border"
                      : cell.inMonth
                        ? "text-foreground hover:bg-accent/70"
                        : "text-muted-foreground/40 hover:bg-accent/40",
                )}
              >
                {cell.day}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function TimePickerField({
  value,
  onChange,
}: {
  value: string;
  onChange: (next24h: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { hour12, minute, period } = parse24h(value);
  const hourListRef = useRef<HTMLDivElement | null>(null);
  const minListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      hourListRef.current
        ?.querySelector<HTMLElement>("[data-selected='true']")
        ?.scrollIntoView({ block: "center" });
      minListRef.current
        ?.querySelector<HTMLElement>("[data-selected='true']")
        ?.scrollIntoView({ block: "center" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const displayLabel = `${String(hour12).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${period.toUpperCase()}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label="Due time"
          className="h-9 w-full justify-between bg-transparent px-2.5 font-normal text-foreground hover:bg-accent/50"
        >
          <span className="truncate tabular">{displayLabel}</span>
          <Clock className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} collisionPadding={12} className="w-[184px] p-2">
        <div className="mb-1.5 grid grid-cols-[1fr_1fr_52px] gap-1 px-1 text-center text-[11px] text-muted-foreground">
          <span>Hr</span>
          <span>Min</span>
          <span>AM/PM</span>
        </div>
        <div className="grid h-[184px] grid-cols-[1fr_1fr_52px] gap-1">
          <div ref={hourListRef} className="overflow-y-auto pr-0.5 space-y-0.5">
            {HOURS_12.map((h) => {
              const active = h === hour12;
              return (
                <button
                  key={h}
                  type="button"
                  data-selected={active || undefined}
                  onClick={() => onChange(to24h(h, minute, period))}
                  className={cn(
                    "flex h-7 w-full items-center justify-center rounded-md text-xs tabular transition-colors",
                    active
                      ? "bg-primary font-medium text-primary-foreground"
                      : "text-foreground/85 hover:bg-accent/70",
                  )}
                >
                  {String(h).padStart(2, "0")}
                </button>
              );
            })}
          </div>

          <div ref={minListRef} className="overflow-y-auto pr-0.5 space-y-0.5">
            {MINUTES_60.map((m) => {
              const active = m === minute;
              return (
                <button
                  key={m}
                  type="button"
                  data-selected={active || undefined}
                  onClick={() => onChange(to24h(hour12, m, period))}
                  className={cn(
                    "flex h-7 w-full items-center justify-center rounded-md text-xs tabular transition-colors",
                    active
                      ? "bg-primary font-medium text-primary-foreground"
                      : "text-foreground/85 hover:bg-accent/70",
                  )}
                >
                  {String(m).padStart(2, "0")}
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-1">
            {(["am", "pm"] as const).map((p) => {
              const active = p === period;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => onChange(to24h(hour12, minute, p))}
                  className={cn(
                    "flex h-7 w-full items-center justify-center rounded-md text-xs font-medium uppercase transition-colors",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-foreground/85 hover:bg-accent/70",
                  )}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
