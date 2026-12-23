import { Trash2 } from "lucide-react-native";
import { useMemo, useState } from "react";
import { View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { BestDaysCard } from "@/components/locus/insights/best-days-card";
import { Legend } from "@/components/locus/insights/chart";
import { EnduranceCard } from "@/components/locus/insights/endurance-card";
import { EstimatesCard } from "@/components/locus/insights/estimates-card";
import { HourHeatmap } from "@/components/locus/insights/hour-heatmap";
import { MonthCalendar } from "@/components/locus/insights/month-calendar";
import { describeSession, sessionMeta } from "@/components/locus/insights/session-text";
import { TimelineCard } from "@/components/locus/insights/timeline-card";
import { PeriodNav } from "@/components/locus/period-nav";
import { PageHeader, Screen } from "@/components/locus/screen";
import { SplitBar } from "@/components/locus/split-bar";
import { StatCard, StatGrid } from "@/components/locus/stat";
import { StateEmpty } from "@/components/locus/state-empty";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Text } from "@/components/ui/text";
import {
  type BreakImpact,
  getDistractionStarts,
  getMonthlyInsights,
  getPatterns,
  getTopDistractions,
  getWeeklyInsights,
  type InsightCard,
  MIN_SESSIONS_PATTERN,
  RAN_OVER_RATIO,
  summarizeDay,
} from "@/db/insights";
import { getDailyAnalytics } from "@/db/queries";
import {
  currentWeekStartStr,
  currentYearMonthStr,
  formatDuration,
  formatHumanDate,
  formatHumanMonth,
  formatHumanWeekRange,
  localDateStr,
  shiftDateStr,
  shiftYearMonth,
} from "@/format";
import { cn } from "@/lib/utils";
import { useShallow } from "zustand/react/shallow";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import type { SessionSummaryRow, WeeklyDayPoint } from "@/types";

type View_ = "daily" | "weekly" | "monthly" | "patterns";

const VIEWS: { value: View_; label: string }[] = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "patterns", label: "Patterns" },
];

const pct = (v: number | null) => (v != null ? String(Math.round(v)) : "—");

export function InsightsScreen() {
  const [view, setView] = useState<View_>("daily");

  return (
    <Screen className="gap-5">
      <PageHeader title="Insights" />
      <Tabs value={view} onValueChange={(v) => setView(v as View_)}>
        <TabsList className="mr-0 h-10 w-full">
          {VIEWS.map((v) => (
            <TabsTrigger key={v.value} value={v.value} className="h-full flex-1">
              <Text>{v.label}</Text>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Animated.View key={view} entering={FadeIn.duration(180)} className="gap-5">
        {view === "daily" && <DailyView />}
        {view === "weekly" && <WeeklyView />}
        {view === "monthly" && <MonthlyView />}
        {view === "patterns" && <PatternsView />}
      </Animated.View>
    </Screen>
  );
}

function DailyView() {
  const { activities, rules, sessionOverrides, sessionsRevision, removeSession } = useLocusStore(
    useShallow((s) => ({ activities: s.activities, rules: s.rules, sessionOverrides: s.sessionOverrides, sessionsRevision: s.sessionsRevision, removeSession: s.removeSession })),
  );
  const [date, setDate] = useState(() => localDateStr());
  const [hidden, setHidden] = useState<string[]>([]);
  const today = localDateStr();
  const isToday = date === today;

  const daily = useMemo(
    () => getDailyAnalytics(date, isToday ? activities : [], rules, sessionOverrides),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-query when sessions change
    [date, isToday, activities, rules, sessionOverrides, sessionsRevision],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-query when sessions change
  const distractionStarts = useMemo(() => getDistractionStarts(date), [date, sessionsRevision]);
  const totals = summarizeDay(daily.sessions);
  const sessions = daily.sessions.filter((s) => !hidden.includes(s.id));
  const focusCount = sessions.filter((s) => s.kind === "focus").length;

  const stageDelete = (s: SessionSummaryRow) => {
    setHidden((h) => [...h, s.id]);
    let undone = false;
    const timer = setTimeout(() => {
      if (!undone) removeSession(s.id);
    }, 4500);
    useToastStore.getState().show(`Deleted ${describeSession(s).toLowerCase()}`, {
      durationMs: 4500,
      actionLabel: "Undo",
      onAction: () => {
        undone = true;
        clearTimeout(timer);
        setHidden((h) => h.filter((id) => id !== s.id));
      },
    });
  };

  return (
    <>
      <PeriodNav
        unit="day"
        label={isToday ? "Today" : formatHumanDate(date)}
        isCurrent={isToday}
        onPrev={() => setDate((d) => shiftDateStr(d, -1))}
        onNext={() => setDate((d) => shiftDateStr(d, 1))}
        onReset={() => setDate(today)}
      />

      {sessions.length === 0 ? (
        <StateEmpty
          title={isToday ? "No sessions yet today" : `No sessions on ${formatHumanDate(date)}`}
          description={isToday ? "Finished focus sessions show up here." : undefined}
        />
      ) : (
        <>
          <View className="gap-5">
            <StatGrid>
              <StatCard
                first
                label="Focus time"
                value={formatDuration(totals.totalFocusSec)}
                hint={`${focusCount} ${focusCount === 1 ? "session" : "sessions"}`}
              />
              <StatCard label="Deep work" value={formatDuration(totals.deepSec)} />
            </StatGrid>
            <StatGrid>
              <StatCard first label="Focus quality" value={pct(totals.avgQuality)} unit={totals.avgQuality != null ? "/ 100" : undefined} />
              <StatCard label="Breaks" value={formatDuration(totals.breakSec)} />
              <StatCard label="Pickups" value={totals.pickups != null ? String(totals.pickups) : "—"} />
            </StatGrid>
          </View>

          {daily.activity.totalTrackedSec > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Apps</CardTitle>
                <CardDescription className="tabular-nums">
                  {Math.round(daily.activity.focusedPct)}% focused across {formatDuration(daily.activity.totalTrackedSec)}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <SplitBar summary={daily.activity} />
              </CardContent>
            </Card>
          )}

          <TimelineCard key={date} date={date} sessions={[...sessions].reverse()} distractionStarts={distractionStarts} />

          <Card className="gap-2 pb-2">
            <CardHeader>
              <CardTitle>Sessions</CardTitle>
            </CardHeader>
            <View>
              {sessions.map((s, i) => (
                <View
                  key={s.id}
                  className={cn("min-h-14 flex-row items-center gap-3 py-2 pr-2 pl-4", i > 0 && "border-t border-border/60")}
                >
                  <View className={cn("size-1.5 rounded-full", sessionDot(s))} />
                  <View className="min-w-0 flex-1">
                    <Text className="text-sm" numberOfLines={1}>
                      {describeSession(s)}
                    </Text>
                    <Text className="text-xs text-muted-foreground tabular-nums">{sessionMeta(s)}</Text>
                  </View>
                  <Text className="text-[13px] text-muted-foreground tabular-nums">{formatDuration(s.activeSec + s.overtimeSec)}</Text>
                  <Button variant="ghost" size="icon-sm" accessibilityLabel={`Delete ${describeSession(s)}`} onPress={() => stageDelete(s)}>
                    <Icon as={Trash2} className="size-4 text-muted-foreground" />
                  </Button>
                </View>
              ))}
            </View>
          </Card>
        </>
      )}
    </>
  );
}

/** Same colour rules as the desktop Sessions card. */
function sessionDot(s: SessionSummaryRow) {
  if (s.kind !== "focus") return "bg-break";
  if (s.outcome === "abandoned") return "bg-muted-foreground/50";
  return s.overtimeSec > 0 ? "bg-overtime" : "bg-focus";
}

function WeeklyView() {
  const sessionsRevision = useLocusStore((s) => s.sessionsRevision);
  const thisWeek = currentWeekStartStr();
  const [weekStart, setWeekStart] = useState(thisWeek);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-query when sessions change
  const weekly = useMemo(() => getWeeklyInsights(weekStart), [weekStart, sessionsRevision]);
  const isCurrent = weekStart === thisWeek;
  const activeDays = weekly.days.filter((d) => d.focusSec > 0).length;
  const ratio = weekly.avgEstimationRatio;
  const delta = weekly.breakImpact.deltaPoints;

  return (
    <>
      <PeriodNav
        unit="week"
        label={formatHumanWeekRange(weekStart)}
        isCurrent={isCurrent}
        onPrev={() => setWeekStart((w) => shiftDateStr(w, -7))}
        onNext={() => setWeekStart((w) => shiftDateStr(w, 7))}
        onReset={() => setWeekStart(thisWeek)}
      />
      {weekly.totalFocusSec === 0 ? (
        <StateEmpty title="No focus sessions this week" />
      ) : (
        <>
          <View className="gap-5">
            <StatGrid>
              <StatCard
                first
                label="Focus time"
                value={formatDuration(weekly.totalFocusSec)}
                hint={`${activeDays} active ${activeDays === 1 ? "day" : "days"}`}
              />
              <StatCard
                label="Deep work"
                value={formatDuration(weekly.totalDeepSec)}
                hint={`${Math.round((weekly.totalDeepSec / Math.max(1, weekly.totalFocusSec)) * 100)}% of focus`}
              />
            </StatGrid>
            <StatGrid>
              <StatCard first label="Average quality" value={pct(weekly.avgQuality)} unit={weekly.avgQuality != null ? "/ 100" : undefined} />
              <StatCard label="Daily average" value={formatDuration(Math.round(weekly.totalFocusSec / Math.max(1, activeDays)))} hint="On active days" />
            </StatGrid>
            <StatGrid>
              <StatCard
                first
                label="Estimate accuracy"
                value={ratio != null ? ratio.toFixed(2) : "—"}
                unit={ratio != null ? "×" : undefined}
                tone={ratio != null && ratio > RAN_OVER_RATIO ? "overtime" : "default"}
                hint={estimateHint(ratio)}
              />
              <StatCard
                label="Break effect"
                value={delta != null ? `${delta >= 0 ? "+" : "−"}${Math.abs(delta)}` : "—"}
                unit={delta != null ? "pts" : undefined}
                tone={delta != null && delta > 0 ? "focus" : "default"}
                hint={breakHint(weekly.breakImpact)}
              />
            </StatGrid>
          </View>
          <Card>
            <CardHeader>
              <CardTitle>Focus by day</CardTitle>
              <View className="mt-1 flex-row gap-4">
                <Legend swatch="bg-focus" label="Deep work" />
                <Legend swatch="bg-muted-foreground/45" label="Fragmented" />
              </View>
            </CardHeader>
            <CardContent>
              <WeekBars days={weekly.days} />
            </CardContent>
          </Card>
          <EstimatesCard estimates={weekly.estimates} />
        </>
      )}
    </>
  );
}

function estimateHint(ratio: number | null): string {
  if (ratio == null) return "Needs tasks with an estimate";
  if (ratio > 1.1) return `Tasks take ${Math.round((ratio - 1) * 100)}% longer than planned`;
  return ratio < 0.9 ? "You tend to overestimate" : "Your estimates are well calibrated";
}

function breakHint(b: BreakImpact): string {
  return b.afterBreakAvgQuality != null && b.skippedBreakAvgQuality != null
    ? `Quality ${Math.round(b.afterBreakAvgQuality)} after a break vs ${Math.round(b.skippedBreakAvgQuality)} when skipped`
    : "Needs sessions both with and without breaks";
}

function WeekBars({ days }: { days: WeeklyDayPoint[] }) {
  const max = Math.max(1800, ...days.map((d) => d.focusSec));
  const H = 140;
  const today = localDateStr();
  return (
    <View className="flex-row items-end">
      {days.map((d) => {
        const deepH = (d.deepSec / max) * H;
        const fragH = (Math.max(0, d.focusSec - d.deepSec) / max) * H;
        return (
          <View
            key={d.date}
            accessible
            accessibilityLabel={`${d.dayLabel}: ${d.focusSec > 0 ? `${formatDuration(d.focusSec)} focus, ${formatDuration(d.deepSec)} deep` : "no sessions"}`}
            className="flex-1 items-center gap-2"
          >
            <View className="w-full items-center justify-end border-b border-border px-1" style={{ height: H + 18 }}>
              {d.focusSec > 0 && (
                <Text className="mb-1 text-[11px] text-muted-foreground tabular-nums" numberOfLines={1}>
                  {formatDuration(d.focusSec)}
                </Text>
              )}
              <View className="w-full overflow-hidden rounded-t-[5px]">
                {fragH > 0 && <View className="w-full bg-muted-foreground/45" style={{ height: fragH }} />}
                {deepH > 0 && <View className="w-full bg-focus" style={{ height: deepH }} />}
              </View>
            </View>
            <Text className={cn("text-xs", d.date === today ? "font-medium text-foreground" : "text-muted-foreground")}>
              {d.dayLabel}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function MonthlyView() {
  const sessionsRevision = useLocusStore((s) => s.sessionsRevision);
  const thisMonth = currentYearMonthStr();
  const [ym, setYm] = useState(thisMonth);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-query when sessions change
  const monthly = useMemo(() => getMonthlyInsights(ym), [ym, sessionsRevision]);
  const isCurrent = ym === thisMonth;
  const human = formatHumanMonth(ym);

  return (
    <>
      <PeriodNav
        unit="month"
        label={human}
        isCurrent={isCurrent}
        onPrev={() => setYm((m) => shiftYearMonth(m, -1))}
        onNext={() => setYm((m) => shiftYearMonth(m, 1))}
        onReset={() => setYm(thisMonth)}
      />
      {monthly.totalFocusSec === 0 ? (
        <StateEmpty title={`No sessions in ${human}`} />
      ) : (
        <>
          <View className="gap-5">
            <StatGrid>
              <StatCard
                first
                label="Focus time"
                value={formatDuration(monthly.totalFocusSec)}
                hint={`${formatDuration(Math.round(monthly.totalFocusSec / Math.max(1, monthly.activeDays)))} per active day`}
              />
              <StatCard label="Deep work" value={formatDuration(monthly.totalDeepSec)} />
            </StatGrid>
            <StatGrid>
              <StatCard first label="Active days" value={String(monthly.activeDays)} unit={`/ ${monthly.days.length}`} />
              <StatCard label="Average quality" value={pct(monthly.avgQuality)} unit={monthly.avgQuality != null ? "/ 100" : undefined} />
            </StatGrid>
          </View>
          <MonthCalendar key={ym} ym={ym} days={monthly.days} />
        </>
      )}
    </>
  );
}

function PatternsView() {
  const sessionsRevision = useLocusStore((s) => s.sessionsRevision);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-query when sessions change
  const p = useMemo(() => getPatterns(), [sessionsRevision]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-query when sessions change
  const topDistractions = useMemo(() => getTopDistractions(), [sessionsRevision]);

  if (p.totalFocusSessions < MIN_SESSIONS_PATTERN) {
    return (
      <StateEmpty
        title="Not enough sessions yet"
        description={`Patterns appear after ${MIN_SESSIONS_PATTERN} focus sessions. You have ${p.totalFocusSessions}.`}
      />
    );
  }

  return (
    <>
      <View className="gap-5">
        <StatGrid>
          <StatCard first label="Sessions" value={String(p.totalFocusSessions)} />
          <StatCard
            label="Typical length"
            value={formatDuration(p.medianSessionSec)}
            hint={`Strong sessions reach ${formatDuration(p.p75SessionSec)}`}
          />
        </StatGrid>
        <StatGrid>
          <StatCard
            first
            label="Peak hours"
            value={p.peakWindowLabel ?? "—"}
            hint={p.slumpWindowLabel ? `Slump around ${p.slumpWindowLabel}` : "Needs more sessions"}
          />
          <StatCard
            label="Suggested cadence"
            value={p.recommendedFocusMin != null ? `${p.recommendedFocusMin} / ${p.recommendedBreakMin}` : "—"}
            unit={p.recommendedFocusMin != null ? "min" : undefined}
            hint={p.naturalCliffMin != null ? `Focus tends to fade near minute ${p.naturalCliffMin}` : undefined}
          />
        </StatGrid>
        <StatGrid>
          <StatCard
            first
            label="Early starts"
            value={p.earlyStartAvgDeepSec ? formatDuration(p.earlyStartAvgDeepSec) : "—"}
            hint={
              p.lateStartAvgDeepSec
                ? `Deep work when you start by 9:30, vs ${formatDuration(p.lateStartAvgDeepSec)} after 11:00`
                : "Deep work on days you start by 9:30"
            }
          />
        </StatGrid>
      </View>

      {p.insights.length > 0 && (
        <Card className="gap-0 py-0">
          {p.insights.map((ins, i) => (
            <InsightRow key={ins.id} card={ins} divided={i > 0} />
          ))}
        </Card>
      )}

      <HourHeatmap cells={p.hourCells} />
      <EnduranceCard points={p.endurance} dropOffMin={p.naturalCliffMin} />
      <BestDaysCard weekdays={p.weekdays} />

      <Card className="gap-2 pb-2">
        <CardHeader>
          <CardTitle>Distraction triggers</CardTitle>
          <CardDescription>Apps that most often preceded a pause or an abandoned session</CardDescription>
        </CardHeader>
        {p.triggers.length === 0 ? (
          <Text className="px-4 pb-2 text-sm text-muted-foreground">None found.</Text>
        ) : (
          <View>
            {p.triggers.map((t, i) => (
              <View
                key={`${t.appExe}:${t.appName}`}
                className={cn("min-h-12 flex-row items-center gap-3 px-4 py-2", i > 0 && "border-t border-border/60")}
              >
                <Text className="flex-1 text-sm" numberOfLines={1}>
                  {t.appName}
                </Text>
                <Text className="text-xs text-muted-foreground tabular-nums">
                  {t.peakHour != null ? `Usually around ${String(t.peakHour).padStart(2, "0")}:00` : "Mid-session"}
                </Text>
                <Text className="w-10 text-right text-[13px] tabular-nums">{t.triggerCount}×</Text>
              </View>
            ))}
          </View>
        )}
      </Card>

      {topDistractions.length > 0 && (
        <Card className="gap-2 pb-2">
          <CardHeader>
            <CardTitle>Top distractions</CardTitle>
          </CardHeader>
          <View>
            {topDistractions.map((d, i) => (
              <View key={d.appExe} className={cn("min-h-12 flex-row items-center gap-3 px-4 py-2", i > 0 && "border-t border-border/60")}>
                <View className="size-1.5 rounded-full bg-distract" />
                <Text className="flex-1 text-sm" numberOfLines={1}>
                  {d.appName}
                </Text>
                <Text className="text-xs text-muted-foreground tabular-nums">{d.count}×</Text>
                <Text className="w-14 text-right text-[13px] tabular-nums">{formatDuration(d.totalSec)}</Text>
              </View>
            ))}
          </View>
        </Card>
      )}
    </>
  );
}

function InsightRow({ card, divided }: { card: InsightCard; divided: boolean }) {
  return (
    <View className={cn("gap-1 px-4 py-3.5", divided && "border-t border-border/60")}>
      <View className="flex-row items-baseline justify-between gap-3">
        <Text className="flex-1 text-sm font-medium">{card.title}</Text>
        <Text className="text-xs text-muted-foreground tabular-nums">{card.metric}</Text>
      </View>
      <Text className="text-[13px] leading-5 text-muted-foreground">{card.body}</Text>
      <Text className="text-xs text-muted-foreground tabular-nums">
        {card.confidence === "high" ? "High confidence" : "Likely"} · {card.sampleSize} {card.sampleSize === 1 ? "session" : "sessions"}
      </Text>
    </View>
  );
}
