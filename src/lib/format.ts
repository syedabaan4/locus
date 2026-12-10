export function formatClock(totalSeconds: number): { mins: string; secs: string } {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return {
    mins: String(m).padStart(2, "0"),
    secs: String(s).padStart(2, "0"),
  };
}

export function formatClockFlat(totalSeconds: number): string {
  const { mins, secs } = formatClock(totalSeconds);
  return `${mins}:${secs}`;
}

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (m > 0) {
    return `${m}m`;
  }
  return `${s}s`;
}

export function todayDateStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + deltaDays);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, "0");
  const nd = String(dt.getDate()).padStart(2, "0");
  return `${ny}-${nm}-${nd}`;
}

export function currentWeekStartStr(anchorDateStr?: string): string {
  const base = anchorDateStr ?? todayDateStr();
  const [y, m, d] = base.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const jsDay = dt.getDay(); // 0=Sun..6=Sat
  const diffToMon = jsDay === 0 ? -6 : 1 - jsDay;
  dt.setDate(dt.getDate() + diffToMon);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, "0");
  const nd = String(dt.getDate()).padStart(2, "0");
  return `${ny}-${nm}-${nd}`;
}

export function currentYearMonth(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(y, m - 1 + deltaMonths, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
}

export function formatMinutesOfDay(minOfDay: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.round(minOfDay)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function formatHumanDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(y, m - 1, d);
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(dt);
}

export function formatHumanMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split("-").map(Number);
  if (!y || !m) return yearMonth;
  const dt = new Date(y, m - 1, 1);
  return new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
  }).format(dt);
}

export function formatHumanWeekRange(startIso: string, endIso: string): string {
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  if (!sy || !sm || !sd || !ey || !em || !ed) return `${startIso} – ${endIso}`;
  const startDt = new Date(sy, sm - 1, sd);
  const endDt = new Date(ey, em - 1, ed);
  if (startDt.getFullYear() === endDt.getFullYear()) {
    const startFmt = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
    }).format(startDt);
    const endFmt = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(endDt);
    return `${startFmt} – ${endFmt}`;
  }
  const full = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `${full.format(startDt)} – ${full.format(endDt)}`;
}

export function getMonthLeadingBlankCount(yearMonth: string): number {
  const [y, m] = yearMonth.split("-").map(Number);
  if (!y || !m) return 0;
  const jsDay = new Date(y, m - 1, 1).getDay(); // 0=Sun..6=Sat
  return (jsDay + 6) % 7; // Monday-first: Mon=0..Sun=6
}

/** Evenly spaced axis ticks for a minutes scale, landing on readable boundaries. */
export function minuteTicks(maxMinutes: number): number[] {
  const max = Math.max(1, maxMinutes);
  const step = max <= 60 ? 15 : max <= 180 ? 30 : max <= 480 ? 60 : max <= 960 ? 120 : 240;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: top / step + 1 }, (_, i) => i * step);
}

export function formatMinuteTick(v: number): string {
  if (v === 0) return "0";
  if (v % 60 === 0) return `${v / 60}h`;
  return v > 60 ? `${Math.floor(v / 60)}h${v % 60}` : `${v}m`;
}

/** Props for a Recharts minutes axis: hour-aligned ticks and a matching domain. */
export function minuteAxis(maxMinutes: number) {
  const ticks = minuteTicks(maxMinutes);
  return { ticks, domain: [0, ticks[ticks.length - 1]] as [number, number], tickFormatter: formatMinuteTick };
}
