/**
 * The desktop's analysis on the phone: a port of `src-tauri/src/engine/analytics.rs` and
 * `insights.rs`. Thresholds, minimum counts, rounding and wording match, so the same synced
 * data gives the same numbers on both. Change them together.
 *
 * The calculations are pure functions; the `get…` functions at the bottom only run the SQL.
 */
import { shiftDateStr } from "@/format";
import type { SessionKind, SessionSummaryRow, WeeklyDayPoint } from "@/types";
import { getDb } from "./schema";

export const MIN_SESSIONS_PATTERN = 10;
/** Answers to "How did that session feel?" before any card uses them, and in each group compared. */
const MIN_FEEL_ANSWERS = 10;
const MIN_FEEL_GROUP = 3;
const FEEL_SCATTERED = 1;
const FEEL_LOCKED_IN = 3;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// --- Types ---

export interface DaySummary {
  totalFocusSec: number;
  deepSec: number;
  breakSec: number;
  avgQuality: number | null;
  /** Null when no session of the day was measured, which is not the same as zero. */
  pickups: number | null;
}

export interface DayRollup {
  date: string;
  focusSec: number;
  deepSec: number;
  avgQuality: number | null;
  firstSessionMinute: number;
}

export interface BreakImpact {
  afterBreakAvgQuality: number | null;
  afterBreakCount: number;
  skippedBreakAvgQuality: number | null;
  skippedBreakCount: number;
  deltaPoints: number | null;
}

export interface WeeklyInsights {
  totalFocusSec: number;
  totalDeepSec: number;
  avgQuality: number | null;
  days: WeeklyDayPoint[];
  breakImpact: BreakImpact;
}

export interface MonthDay {
  date: string;
  dayNum: number;
  focusSec: number;
  deepSec: number;
  avgQuality: number | null;
}

export interface MonthlyInsights {
  totalFocusSec: number;
  totalDeepSec: number;
  activeDays: number;
  avgQuality: number | null;
  days: MonthDay[];
}

export interface HourCell {
  /** Monday is 0. */
  dow: number;
  hour: number;
  sessionCount: number;
  totalFocusSec: number;
  avgQuality: number | null;
}

export interface EndurancePoint {
  minute: number;
  /** Share of sessions still unbroken, 0 to 1. */
  survival: number;
  atRisk: number;
}

export interface WeekdayAverage {
  dayName: string;
  avgDeepSec: number;
}

export interface DistractionTrigger {
  appExe: string;
  appName: string;
  triggerCount: number;
  peakHour: number | null;
}

export interface InsightCard {
  id: string;
  title: string;
  body: string;
  metric: string;
  sampleSize: number;
  confidence: "high" | "medium";
}

export interface Patterns {
  totalFocusSessions: number;
  medianSessionSec: number;
  p75SessionSec: number;
  peakWindowLabel: string | null;
  slumpWindowLabel: string | null;
  recommendedFocusMin: number | null;
  recommendedBreakMin: number | null;
  naturalCliffMin: number | null;
  earlyStartAvgDeepSec: number | null;
  lateStartAvgDeepSec: number | null;
  hourCells: HourCell[];
  endurance: EndurancePoint[];
  weekdays: WeekdayAverage[];
  triggers: DistractionTrigger[];
  insights: InsightCard[];
}

export interface TopDistraction {
  appExe: string;
  appName: string;
  count: number;
  totalSec: number;
}

interface PatternSessionRow {
  activeSec: number;
  overtimeSec: number;
  outcome: string;
  qualityScore: number | null;
  localHour: number;
  localDow: number;
}

interface FeltRow {
  feel: number;
  hour: number;
  workSec: number;
  switches: number;
  tracked: number;
}

interface TriggerRow {
  appExe: string;
  appName: string;
  hour: number;
  count: number;
}

interface ChainRow {
  kind: SessionKind;
  outcome: string;
  qualityScore: number | null;
  startedAtUtc: number;
  endedAtUtc: number;
}

// --- Rounding, as Rust does it ---

/** `f64::round`: halves go away from zero. */
function round(v: number): number {
  return Math.sign(v) * Math.round(Math.abs(v));
}

function round1(v: number): number {
  return round(v * 10) / 10;
}

/** Rust's `{:.0}`: halves go to the even number. */
function fixed0(v: number): string {
  const floor = Math.floor(v);
  if (v - floor === 0.5) return String(floor % 2 === 0 ? floor : floor + 1);
  return String(Math.round(v));
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function mean(values: number[]): number | null {
  return values.length > 0 ? sum(values) / values.length : null;
}

/** Average to one decimal, leaving out days and sessions without a score. */
function avgScore(values: (number | null)[]): number | null {
  const avg = mean(values.filter((v) => v != null));
  return avg != null ? round1(avg) : null;
}

/** Whole-second average, dropping the fraction like Rust's integer division. */
function avgSec(values: number[]): number {
  return values.length > 0 ? Math.trunc(sum(values) / values.length) : 0;
}

const hh = (h: number) => String(h).padStart(2, "0");

// --- Day ---

export function summarizeDay(sessions: SessionSummaryRow[]): DaySummary {
  const focus = sessions.filter((s) => s.kind === "focus");
  const measured = focus.map((s) => s.pickupCount).filter((n) => n != null);
  return {
    totalFocusSec: sum(focus.map((s) => s.activeSec + s.overtimeSec)),
    deepSec: sum(focus.map((s) => s.deepSec)),
    breakSec: sum(sessions.filter((s) => s.kind !== "focus").map((s) => s.activeSec)),
    avgQuality: avgScore(focus.map((s) => s.qualityScore)),
    pickups: measured.length > 0 ? sum(measured) : null,
  };
}

/** Minutes since local midnight of `date`. A session that runs past midnight stops at 1440. */
export function minuteOfDay(utcSec: number, date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const midnight = new Date(y, m - 1, d).getTime() / 1000;
  return Math.min(1440, Math.max(0, (utcSec - midnight) / 60));
}

// --- Week ---

/** Quality after a break against quality after skipping one. `rows` are all sessions, oldest first. */
export function computeBreakImpact(rows: ChainRow[]): BreakImpact {
  const after: number[] = [];
  const skipped: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    const cur = rows[i];
    const prev = rows[i - 1];
    if (cur.kind !== "focus" || cur.qualityScore == null) continue;
    const gap = cur.startedAtUtc - prev.endedAtUtc;
    // Only sessions within 45 minutes of each other are a chain
    if (gap < 0 || gap > 2700) continue;
    if (prev.kind !== "focus" && prev.outcome !== "skipped") after.push(cur.qualityScore);
    else if (prev.kind !== "focus" || gap < 90) skipped.push(cur.qualityScore);
  }
  const afterAvg = avgScore(after);
  const skippedAvg = avgScore(skipped);
  return {
    afterBreakAvgQuality: afterAvg,
    afterBreakCount: after.length,
    skippedBreakAvgQuality: skippedAvg,
    skippedBreakCount: skipped.length,
    deltaPoints: afterAvg != null && skippedAvg != null ? round1(afterAvg - skippedAvg) : null,
  };
}

// --- Patterns ---

/** Best and worst two-hour windows by average quality, from hours with at least 2 sessions between them. */
export function findPeakAndSlump(hours: Map<number, { count: number; qualitySum: number; qualityCount: number }>) {
  const none = { count: 0, qualitySum: 0, qualityCount: 0 };
  let best: { hour: number; quality: number } | null = null;
  let worst: { hour: number; quality: number } | null = null;
  for (let hour = 0; hour < 23; hour++) {
    const a = hours.get(hour) ?? none;
    const b = hours.get(hour + 1) ?? none;
    const scored = a.qualityCount + b.qualityCount;
    if (a.count + b.count < 2 || scored === 0) continue;
    const quality = (a.qualitySum + b.qualitySum) / scored;
    if (best == null || quality > best.quality) best = { hour, quality };
    if (worst == null || quality < worst.quality) worst = { hour, quality };
  }
  const window = (w: typeof best) =>
    w != null ? { label: `${hh(w.hour)}:00–${hh(w.hour + 2)}:00`, quality: round1(w.quality) } : null;
  return { peak: window(best), slump: window(worst) };
}

/** Kaplan–Meier estimate of how many sessions are still unbroken at each minute. */
export function computeEndurance(samples: { minutes: number; abandoned: boolean }[]): EndurancePoint[] {
  if (samples.length === 0) return [];
  const last = Math.min(90, Math.max(15, ...samples.map((s) => s.minutes)));
  const curve: EndurancePoint[] = [];
  let survival = 1;
  for (let minute = 1; minute <= last; minute++) {
    const atRisk = samples.filter((s) => s.minutes >= minute).length;
    const ended = samples.filter((s) => s.abandoned && s.minutes === minute).length;
    if (atRisk > 0 && ended > 0) survival *= 1 - ended / atRisk;
    curve.push({ minute, survival: round(survival * 1000) / 1000, atRisk });
  }
  return curve;
}

/** `rows` count distracting switches per app and hour, most frequent first. */
export function computeTriggers(rows: TriggerRow[]): DistractionTrigger[] {
  const apps = new Map<string, DistractionTrigger & { peakCount: number }>();
  for (const r of rows) {
    const key = `${r.appExe}\n${r.appName}`;
    const app = apps.get(key) ?? { appExe: r.appExe, appName: r.appName, triggerCount: 0, peakHour: null, peakCount: 0 };
    app.triggerCount += r.count;
    if (r.count > app.peakCount) {
      app.peakHour = r.hour;
      app.peakCount = r.count;
    }
    apps.set(key, app);
  }
  return [...apps.values()]
    .sort((a, b) => b.triggerCount - a.triggerCount)
    .slice(0, 8)
    .map(({ appExe, appName, triggerCount, peakHour }) => ({ appExe, appName, triggerCount, peakHour }));
}

/** Cards from how sessions felt, worked out like `feel_insights` in the desktop's `insights.rs`. */
export function feelInsights(felt: FeltRow[]): InsightCard[] {
  const cards: InsightCard[] = [];
  if (felt.length < MIN_FEEL_ANSWERS) return cards;

  const morning = felt.filter((s) => s.hour < 12);
  const later = felt.filter((s) => s.hour >= 12);
  if (morning.length >= MIN_FEEL_GROUP && later.length >= MIN_FEEL_GROUP) {
    const share = (list: FeltRow[]) => (list.filter((s) => s.feel === FEEL_LOCKED_IN).length / list.length) * 100;
    const am = share(morning);
    const pm = share(later);
    if (Math.abs(am - pm) >= 15) {
      cards.push({
        id: "feel_time",
        title: am > pm ? "Mornings feel better" : "Later sessions feel better",
        body:
          am > pm
            ? `You felt locked in for ${fixed0(am)}% of sessions before noon, and ${fixed0(pm)}% after.`
            : `You felt locked in for ${fixed0(pm)}% of sessions after noon, and ${fixed0(am)}% before.`,
        metric: `${fixed0(Math.max(am, pm))}%`,
        sampleSize: felt.length,
        confidence: felt.length >= 25 ? "high" : "medium",
      });
    }
  }

  // Per half hour of focus, so long sessions don't look more scattered
  const switching = (feel: number) => {
    const list = felt.filter((s) => s.feel === feel && s.tracked && s.workSec > 0);
    if (list.length < MIN_FEEL_GROUP) return null;
    return { rate: (sum(list.map((s) => s.switches)) * 1800) / sum(list.map((s) => s.workSec)), count: list.length };
  };
  const scattered = switching(FEEL_SCATTERED);
  const locked = switching(FEEL_LOCKED_IN);
  if (scattered && locked && scattered.rate >= locked.rate * 1.5 && scattered.rate - locked.rate >= 2) {
    cards.push({
      id: "feel_switching",
      title: "What scattered looks like",
      body: `Sessions that felt scattered had ${fixed0(scattered.rate)} app switches every 30 minutes. Locked in ones had ${fixed0(locked.rate)}.`,
      metric: `${fixed0(scattered.rate)} switches`,
      sampleSize: scattered.count + locked.count,
      confidence: "medium",
    });
  }
  return cards;
}

export function computePatterns(input: {
  sessions: PatternSessionRow[];
  rollups: DayRollup[];
  triggerRows: TriggerRow[];
  breakImpact: BreakImpact;
  felt: FeltRow[];
}): Patterns {
  const { sessions, breakImpact } = input;
  const total = sessions.length;

  const durations = sessions
    .map((s) => s.activeSec + s.overtimeSec)
    .filter((d) => d > 0)
    .sort((a, b) => a - b);
  const medianSessionSec = durations.length > 0 ? durations[Math.floor(durations.length / 2)] : 0;
  const p75SessionSec = durations.length > 0 ? durations[Math.floor(((durations.length - 1) * 3) / 4)] : 0;

  // Weekday and hour
  const byCell = new Map<number, PatternSessionRow[]>();
  const byHour = new Map<number, { count: number; qualitySum: number; qualityCount: number }>();
  for (const s of sessions) {
    const key = s.localDow * 24 + s.localHour;
    byCell.set(key, [...(byCell.get(key) ?? []), s]);
    const hour = byHour.get(s.localHour) ?? { count: 0, qualitySum: 0, qualityCount: 0 };
    hour.count += 1;
    if (s.qualityScore != null) {
      hour.qualitySum += s.qualityScore;
      hour.qualityCount += 1;
    }
    byHour.set(s.localHour, hour);
  }
  const hourCells: HourCell[] = Array.from({ length: 7 * 24 }, (_, key) => {
    const list = byCell.get(key) ?? [];
    return {
      dow: Math.floor(key / 24),
      hour: key % 24,
      sessionCount: list.length,
      totalFocusSec: sum(list.map((s) => s.activeSec + s.overtimeSec)),
      avgQuality: avgScore(list.map((s) => s.qualityScore)),
    };
  });
  const { peak, slump } = findPeakAndSlump(byHour);

  // Endurance and the cadence it suggests
  const endurance = computeEndurance(
    sessions.map((s) => ({
      minutes: Math.min(90, Math.max(1, Math.trunc((s.activeSec + s.overtimeSec) / 60))),
      abandoned: s.outcome === "abandoned",
    })),
  );
  const naturalCliffMin = endurance.find((p) => p.atRisk >= 3 && p.survival <= 0.72)?.minute ?? null;
  let recommendedFocusMin: number | null = null;
  let recommendedBreakMin: number | null = null;
  if (total >= 5) {
    const base = naturalCliffMin ?? Math.min(60, Math.max(25, Math.trunc(p75SessionSec / 60)));
    recommendedFocusMin = Math.min(90, Math.max(20, round(base / 5) * 5));
    recommendedBreakMin = recommendedFocusMin >= 75 ? 15 : recommendedFocusMin >= 45 ? 10 : 5;
  }

  // Weekdays, and starting by 9:30 against starting after 11:00
  const days = input.rollups.filter((r) => r.focusSec > 0);
  const weekdays = WEEKDAYS.map((dayName, dow) => ({
    dayName,
    avgDeepSec: avgSec(days.filter((r) => weekdayOf(r.date) === dow).map((r) => r.deepSec)),
  }));
  const early = days.filter((r) => r.firstSessionMinute <= 570).map((r) => r.deepSec);
  const late = days.filter((r) => r.firstSessionMinute >= 660).map((r) => r.deepSec);
  const earlyStartAvgDeepSec = early.length >= 2 ? avgSec(early) : null;
  const lateStartAvgDeepSec = late.length >= 2 ? avgSec(late) : null;

  const triggers = computeTriggers(input.triggerRows);

  // Below the minimum the screen shows an empty state, so the desktop's "calibrating" card isn't built
  const insights: InsightCard[] = [];
  if (total >= MIN_SESSIONS_PATTERN) {
    if (peak) {
      const slumpNote =
        slump && peak.quality - slump.quality >= 5 ? ` vs ${slump.label} (${fixed0(slump.quality)}/100)` : "";
      insights.push({
        id: "peak_window",
        title: `Peak focus window: ${peak.label}`,
        body: `Your Focus Quality averages ${fixed0(peak.quality)}/100 during ${peak.label}${slumpNote}. Protect this window for your hardest analytical work.`,
        metric: `${fixed0(peak.quality)}/100`,
        sampleSize: total,
        confidence: total >= 25 ? "high" : "medium",
      });
    }
    if (recommendedFocusMin != null && recommendedBreakMin != null) {
      const cliff =
        naturalCliffMin != null ? `Your unbroken attention tends to dip around minute ${naturalCliffMin}. ` : "";
      insights.push({
        id: "optimal_cycle",
        title: `Recommended rhythm: ${recommendedFocusMin}m focus / ${recommendedBreakMin}m break`,
        body: `${cliff}With a median session of ${Math.trunc(medianSessionSec / 60)}m and P75 of ${Math.trunc(p75SessionSec / 60)}m, a ${recommendedFocusMin}/${recommendedBreakMin} cadence fits your natural endurance.`,
        metric: `${recommendedFocusMin}m / ${recommendedBreakMin}m`,
        sampleSize: total,
        confidence: total >= 20 ? "high" : "medium",
      });
    }
    if (earlyStartAvgDeepSec != null && lateStartAvgDeepSec != null && earlyStartAvgDeepSec > lateStartAvgDeepSec + 600) {
      insights.push({
        id: "start_time",
        title: "Starting before 09:30 multiplies deep work",
        body: `Days when your first session begins by 09:30 average ${Math.trunc(earlyStartAvgDeepSec / 60)}m of deep focus, compared to ${Math.trunc(lateStartAvgDeepSec / 60)}m when starting at 11:00 or later.`,
        metric: `+${Math.trunc((earlyStartAvgDeepSec - lateStartAvgDeepSec) / 60)}m deep`,
        sampleSize: early.length + late.length,
        confidence: "medium",
      });
    }
    const delta = breakImpact.deltaPoints;
    if (delta != null && breakImpact.afterBreakCount >= 3 && breakImpact.skippedBreakCount >= 3) {
      const points = `${delta >= 0 ? "+" : ""}${delta.toFixed(1)} pts`;
      insights.push({
        id: "break_impact",
        title:
          delta >= 3 ? "Taking breaks measurably boosts your next session" : "Break impact on back-to-back sessions",
        body: `Sessions following a completed break average ${fixed0(breakImpact.afterBreakAvgQuality ?? 0)}/100 vs ${fixed0(breakImpact.skippedBreakAvgQuality ?? 0)}/100 when skipping breaks (${points}).`,
        metric: points,
        sampleSize: breakImpact.afterBreakCount + breakImpact.skippedBreakCount,
        confidence: "medium",
      });
    }
    const top = triggers[0];
    if (top) {
      const hour = top.peakHour != null ? ` (most often around ${hh(top.peakHour)}:00)` : "";
      insights.push({
        id: "top_distraction",
        title: `Top focus breaker: ${top.appName}`,
        body: `${top.appName} appeared in ${top.triggerCount} interrupted or abandoned sessions${hour}.`,
        metric: `${top.triggerCount}×`,
        sampleSize: top.triggerCount,
        confidence: "medium",
      });
    }
    insights.push(...feelInsights(input.felt));
  }

  return {
    totalFocusSessions: total,
    medianSessionSec,
    p75SessionSec,
    peakWindowLabel: peak?.label ?? null,
    slumpWindowLabel: slump?.label ?? null,
    recommendedFocusMin,
    recommendedBreakMin,
    naturalCliffMin,
    earlyStartAvgDeepSec,
    lateStartAvgDeepSec,
    hourCells,
    endurance,
    weekdays,
    triggers,
    insights,
  };
}

/** Monday is 0. */
function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return (new Date(y, m - 1, d).getDay() + 6) % 7;
}

// --- Queries ---

/** When each distracting switch of 5 seconds or more started, by session. */
export function getDistractionStarts(date: string): Map<string, number[]> {
  const rows = getDb().getAllSync<{ sessionId: string; startedAtUtc: number }>(
    `SELECT a.session_id AS sessionId, a.started_at_utc AS startedAtUtc
     FROM activity_events a
     JOIN sessions s ON s.id = a.session_id
     WHERE s.local_date = ? AND a.classification = 'distracting' AND a.duration_sec >= 5
     ORDER BY a.started_at_utc`,
    [date],
  );
  const bySession = new Map<string, number[]>();
  for (const r of rows) bySession.set(r.sessionId, [...(bySession.get(r.sessionId) ?? []), r.startedAtUtc]);
  return bySession;
}

/**
 * Day totals worked out as the desktop does (`recompute_daily_rollup_tx`): time covered by two
 * overlapping sessions counts once, and deep work can't exceed focus time. The phone's own
 * `daily_rollups` table splits overlaps differently, so it isn't used here.
 */
function getRollups(from: string, to: string): DayRollup[] {
  const rows = getDb().getAllSync<Omit<DayRollup, "firstSessionMinute"> & { firstStartUtc: number }>(
    `WITH focus AS (
       SELECT id, local_date, started_at_utc, active_sec + overtime_sec AS work
       FROM sessions
       WHERE kind = 'focus' AND local_date BETWEEN ? AND ?
     ),
     segs AS (
       SELECT f.id, f.local_date, g.started_at_utc AS s, g.ended_at_utc AS e
       FROM focus f
       JOIN session_segments g ON g.session_id = f.id
       WHERE g.segment_type IN ('active', 'overtime') AND g.ended_at_utc > g.started_at_utc
     ),
     spans AS (
       SELECT local_date, s, e FROM segs
       UNION ALL
       SELECT local_date, started_at_utc, started_at_utc + work
       FROM focus
       WHERE work > 0 AND id NOT IN (SELECT id FROM segs)
     ),
     covered AS (
       SELECT local_date, s, e,
              MAX(e) OVER (PARTITION BY local_date ORDER BY s, e ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS reached
       FROM spans
     ),
     unions AS (
       SELECT local_date, SUM(MAX(0, e - MAX(s, COALESCE(reached, s)))) AS sec
       FROM covered
       GROUP BY local_date
     ),
     days AS (
       SELECT local_date,
              SUM(active_sec + overtime_sec) AS work,
              SUM(deep_sec) AS deep,
              AVG(quality_score) AS quality,
              MIN(started_at_utc) AS first_start
       FROM sessions
       WHERE kind = 'focus' AND local_date BETWEEN ? AND ?
       GROUP BY local_date
     )
     SELECT d.local_date AS date,
            MIN(d.work, COALESCE(u.sec, 0)) AS focusSec,
            MIN(d.deep, d.work, COALESCE(u.sec, 0)) AS deepSec,
            d.quality AS avgQuality,
            d.first_start AS firstStartUtc
     FROM days d
     LEFT JOIN unions u ON u.local_date = d.local_date
     ORDER BY d.local_date`,
    [from, to, from, to],
  );
  return rows.map(({ firstStartUtc, ...day }) => {
    const start = new Date(firstStartUtc * 1000);
    return { ...day, firstSessionMinute: start.getHours() * 60 + start.getMinutes() };
  });
}

function getBreakImpact(): BreakImpact {
  return computeBreakImpact(
    getDb().getAllSync<ChainRow>(
      `SELECT kind, outcome, quality_score AS qualityScore, started_at_utc AS startedAtUtc, ended_at_utc AS endedAtUtc
       FROM sessions
       ORDER BY started_at_utc`,
    ),
  );
}

export function getWeeklyInsights(weekStart: string): WeeklyInsights {
  const byDate = new Map(getRollups(weekStart, shiftDateStr(weekStart, 6)).map((r) => [r.date, r]));
  const days: WeeklyDayPoint[] = WEEKDAYS.map((dayLabel, i) => {
    const date = shiftDateStr(weekStart, i);
    const r = byDate.get(date);
    const focusSec = r?.focusSec ?? 0;
    const deepSec = r?.deepSec ?? 0;
    return { date, dayLabel, focusSec, deepSec, fragmentedSec: Math.max(0, focusSec - deepSec), avgQuality: r?.avgQuality ?? null };
  });
  return {
    totalFocusSec: sum(days.map((d) => d.focusSec)),
    totalDeepSec: sum(days.map((d) => d.deepSec)),
    avgQuality: avgScore(days.map((d) => d.avgQuality)),
    days,
    breakImpact: getBreakImpact(),
  };
}

export function getMonthlyInsights(yearMonth: string): MonthlyInsights {
  const [y, m] = yearMonth.split("-").map(Number);
  const dayCount = new Date(y, m, 0).getDate();
  const dateOf = (dayNum: number) => `${yearMonth}-${String(dayNum).padStart(2, "0")}`;
  const byDate = new Map(getRollups(dateOf(1), dateOf(dayCount)).map((r) => [r.date, r]));
  const days: MonthDay[] = Array.from({ length: dayCount }, (_, i) => {
    const date = dateOf(i + 1);
    const r = byDate.get(date);
    return {
      date,
      dayNum: i + 1,
      focusSec: r?.focusSec ?? 0,
      deepSec: r?.deepSec ?? 0,
      avgQuality: r?.avgQuality != null ? round1(r.avgQuality) : null,
    };
  });
  return {
    totalFocusSec: sum(days.map((d) => d.focusSec)),
    totalDeepSec: sum(days.map((d) => d.deepSec)),
    activeDays: days.filter((d) => d.focusSec > 0).length,
    // From the unrounded day averages, as on the desktop
    avgQuality: avgScore([...byDate.values()].map((r) => r.avgQuality)),
    days,
  };
}

export function getPatterns(): Patterns {
  const db = getDb();
  return computePatterns({
    sessions: db.getAllSync<PatternSessionRow>(
      `SELECT active_sec AS activeSec, overtime_sec AS overtimeSec, outcome, quality_score AS qualityScore,
              local_hour AS localHour, local_dow AS localDow
       FROM sessions
       WHERE kind = 'focus'
       ORDER BY started_at_utc`,
    ),
    rollups: getRollups("0000-00-00", "9999-99-99"),
    triggerRows: db.getAllSync<TriggerRow>(
      `SELECT a.app_exe AS appExe, a.app_name AS appName, s.local_hour AS hour, COUNT(*) AS count
       FROM activity_events a
       JOIN sessions s ON s.id = a.session_id
       WHERE a.classification = 'distracting'
         AND a.duration_sec >= 5
         AND (s.outcome = 'abandoned' OR s.pause_count > 0)
       GROUP BY a.app_exe, a.app_name, s.local_hour
       ORDER BY count DESC`,
    ),
    breakImpact: getBreakImpact(),
    felt: db.getAllSync<FeltRow>(
      `SELECT subjective_feel AS feel, local_hour AS hour, active_sec + overtime_sec AS workSec,
              context_switches AS switches,
              EXISTS (SELECT 1 FROM activity_events a WHERE a.session_id = s.id) AS tracked
       FROM sessions s
       WHERE kind = 'focus' AND subjective_feel IS NOT NULL`,
    ),
  });
}

/** Distracting apps by total time, across every session. Phone only. */
export function getTopDistractions(): TopDistraction[] {
  return getDb().getAllSync<TopDistraction>(
    `SELECT app_exe AS appExe, app_name AS appName, COUNT(*) AS count, SUM(duration_sec) AS totalSec
     FROM activity_events
     WHERE classification = 'distracting'
     GROUP BY app_exe, app_name
     ORDER BY totalSec DESC
     LIMIT 5`,
  );
}
