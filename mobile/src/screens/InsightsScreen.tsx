import { Trash2 } from "lucide-react-native";
import { useMemo, useState } from "react";
import { View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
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
import { getDailyAnalytics, getMonthlyAnalytics, getPatternAnalytics, getWeeklyAnalytics } from "@/db/queries";
import {
  currentWeekStartStr,
  currentYearMonthStr,
  formatDuration,
  formatHumanDate,
  formatHumanMonth,
  formatHumanWeekRange,
  formatTimeOfDay,
  localDateStr,
  shiftDateStr,
  shiftYearMonth,
} from "@/format";
import { cn } from "@/lib/utils";
import { useShallow } from "zustand/react/shallow";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import type { MonthlyDayPoint, SessionSummaryRow, WeeklyDayPoint } from "@/types";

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
  const sessions = daily.sessions.filter((s) => !hidden.includes(s.id));
  const focusCount = sessions.filter((s) => s.kind === "focus").length;

  const stageDelete = (s: SessionSummaryRow) => {
    setHidden((h) => [...h, s.id]);
    let undone = false;
    const timer = setTimeout(() => {
      if (!undone) removeSession(s.id);
    }, 4500);
    useToastStore.getState().show(`Deleted ${describe(s).toLowerCase()}`, {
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
                value={formatDuration(daily.totalFocusSec)}
                hint={`${focusCount} ${focusCount === 1 ? "session" : "sessions"}`}
              />
              <StatCard label="Deep work" value={formatDuration(daily.deepSec)} />
            </StatGrid>
            <StatGrid>
              <StatCard first label="Focus quality" value={pct(daily.avgQuality)} unit={daily.avgQuality != null ? "/ 100" : undefined} />
              <StatCard label="Breaks" value={formatDuration(daily.breakSec)} />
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
                      {describe(s)}
                    </Text>
                    <Text className="text-xs text-muted-foreground tabular-nums">
                      {formatTimeOfDay(s.startedAtUtc)} – {formatTimeOfDay(s.endedAtUtc)}
                      {sessionMeta(s)}
                    </Text>
                  </View>
                  <Text className="text-[13px] text-muted-foreground tabular-nums">{formatDuration(s.activeSec + s.overtimeSec)}</Text>
                  <Button variant="ghost" size="icon-sm" accessibilityLabel={`Delete ${describe(s)}`} onPress={() => stageDelete(s)}>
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

function sessionMeta(s: SessionSummaryRow) {
  const parts: string[] = [];
  if (s.kind === "focus") {
    if (s.outcome === "abandoned") parts.push("Abandoned");
    else if (s.overtimeSec > 0) parts.push(`+${formatDuration(s.overtimeSec)} overtime`);
    if (s.qualityScore != null) parts.push(`Quality ${Math.round(s.qualityScore)}`);
  } else if (s.outcome === "skipped") {
    parts.push("Skipped");
  }
  if (s.sourcePlatform === "windows") parts.push("Computer");
  return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
}

function describe(s: SessionSummaryRow) {
  if (s.kind !== "focus") return s.kind === "long_break" ? "Long break" : "Break";
  return s.taskTitle ?? (s.mode === "free" ? "Flow session" : "Focus session");
}

function WeeklyView() {
  const sessionsRevision = useLocusStore((s) => s.sessionsRevision);
  const thisWeek = currentWeekStartStr();
  const [weekStart, setWeekStart] = useState(thisWeek);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-query when sessions change
  const weekly = useMemo(() => getWeeklyAnalytics(weekStart), [weekStart, sessionsRevision]);
  const isCurrent = weekStart === thisWeek;
  const activeDays = weekly.days.filter((d) => d.focusSec > 0).length;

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
          </View>
          <Card>
            <CardHeader>
              <CardTitle>Focus by day</CardTitle>
              <View className="mt-1 flex-row gap-4">
                <Legend cls="bg-focus" label="Deep work" />
                <Legend cls="bg-muted-foreground/45" label="Fragmented" />
              </View>
            </CardHeader>
            <CardContent>
              <WeekBars days={weekly.days} />
            </CardContent>
          </Card>
        </>
      )}
    </>
  );
}

function Legend({ cls, label }: { cls: string; label: string }) {
  return (
    <View className="flex-row items-center gap-1.5">
      <View className={cn("size-2 rounded-full", cls)} />
      <Text className="text-xs text-muted-foreground">{label}</Text>
    </View>
  );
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
          <View key={d.date} className="flex-1 items-center gap-2">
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
  const monthly = useMemo(() => getMonthlyAnalytics(ym), [ym, sessionsRevision]);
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
          <Card>
            <CardHeader>
              <CardTitle>Calendar</CardTitle>
              <CardDescription>Focus time per day</CardDescription>
            </CardHeader>
            <CardContent>
              <Calendar ym={ym} days={monthly.days} />
            </CardContent>
          </Card>
        </>
      )}
    </>
  );
}

function Calendar({ ym, days }: { ym: string; days: MonthlyDayPoint[] }) {
  const [y, m] = ym.split("-").map(Number);
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7; // Monday-first
  const max = Math.max(3600, ...days.map((d) => d.focusSec));
  const today = localDateStr();
  const cells: (MonthlyDayPoint | null)[] = [...Array(lead).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  const rows = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));

  return (
    <View className="gap-1.5">
      <View className="flex-row gap-1.5">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <Text key={i} className="flex-1 text-center text-[11px] text-muted-foreground">
            {d}
          </Text>
        ))}
      </View>
      {rows.map((row, ri) => (
        <View key={ri} className="flex-row gap-1.5">
          {row.map((d, ci) => {
            if (!d) return <View key={ci} className="aspect-square flex-1" />;
            const ratio = d.focusSec / max;
            const isToday = d.date === today;
            return (
              <View
                key={ci}
                className={cn(
                  "aspect-square flex-1 items-center justify-center overflow-hidden rounded-md",
                  d.focusSec === 0 && "bg-foreground/[0.05]",
                  isToday && "border border-foreground/40",
                )}
              >
                {d.focusSec > 0 && (
                  <View className="absolute inset-0 bg-focus" style={{ opacity: 0.18 + ratio * 0.72 }} />
                )}
                <Text
                  className={cn(
                    "text-[11px] tabular-nums",
                    ratio > 0.55 ? "font-medium text-white dark:text-black/80" : d.focusSec > 0 ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {d.dayNum}
                </Text>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function PatternsView() {
  const sessionsRevision = useLocusStore((s) => s.sessionsRevision);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-query when sessions change
  const p = useMemo(() => getPatternAnalytics(), [sessionsRevision]);

  if (p.totalFocusSessions < p.minSessionsRequired) {
    return (
      <StateEmpty
        title="Not enough sessions yet"
        description={`Patterns appear after ${p.minSessionsRequired} focus sessions. You have ${p.totalFocusSessions}.`}
      />
    );
  }

  return (
    <>
      <StatGrid>
        <StatCard first label="Sessions" value={String(p.totalFocusSessions)} />
        <StatCard label="Typical length" value={p.medianSessionSec > 0 ? formatDuration(p.medianSessionSec) : "—"} />
        <StatCard label="Peak hours" value={p.peakHourLabel?.split("–")[0] ?? "—"} />
      </StatGrid>

      {p.insights.length > 0 && (
        <Card className="gap-0 py-0">
          {p.insights.map((ins, i) => (
            <View key={ins.id} className={cn("gap-1 px-4 py-3.5", i > 0 && "border-t border-border/60")}>
              <View className="flex-row items-baseline justify-between gap-3">
                <Text className="flex-1 text-sm font-medium">{ins.title}</Text>
                <Text className="text-xs text-muted-foreground tabular-nums">{ins.metric}</Text>
              </View>
              <Text className="text-[13px] leading-5 text-muted-foreground">{ins.body}</Text>
            </View>
          ))}
        </Card>
      )}

      {p.topDistractions.length > 0 && (
        <Card className="gap-2 pb-2">
          <CardHeader>
            <CardTitle>Top distractions</CardTitle>
          </CardHeader>
          <View>
            {p.topDistractions.map((d, i) => (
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
