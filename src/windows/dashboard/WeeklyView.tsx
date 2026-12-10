import { useCallback, useEffect, useMemo, useState } from "react";
import { Play } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { PageHeader } from "@/components/locus/page-header";
import { PeriodNav } from "@/components/locus/period-nav";
import { StatCard, StatGrid } from "@/components/locus/stat-card";
import { StateEmpty } from "@/components/locus/state-empty";
import { ViewSkeleton } from "@/components/locus/view-skeleton";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { api, onSessionsChanged } from "@/lib/api";
import { currentWeekStartStr, formatDuration, formatHumanWeekRange, minuteAxis, shiftDateStr } from "@/lib/format";
import type { WeeklyAnalytics } from "@/lib/types";

const weekConfig = {
  deep: { label: "Deep work", color: "var(--chart-1)" },
  fragmented: { label: "Fragmented", color: "var(--chart-2)" },
  quality: { label: "Quality", color: "var(--chart-3)" },
} satisfies ChartConfig;

const calibrationConfig = {
  estimated: { label: "Estimated", color: "var(--chart-2)" },
  actual: { label: "Actual", color: "var(--foreground)" },
} satisfies ChartConfig;

const minutes = (m: number) => formatDuration(m * 60);

export function WeeklyView() {
  const [weekStart, setWeekStart] = useState(() => currentWeekStartStr());
  const [data, setData] = useState<WeeklyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    setLoading(true);
    void api
      .getWeeklyView(weekStart)
      .then((res) => active && setData(res))
      .finally(() => active && setLoading(false));
    void onSessionsChanged(() => {
      if (active) void api.getWeeklyView(weekStart).then((res) => active && setData(res));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [weekStart]);

  const isCurrent = weekStart >= currentWeekStartStr();
  const prev = useCallback(() => setWeekStart((w) => shiftDateStr(w, -7)), []);
  const next = useCallback(() => setWeekStart((w) => shiftDateStr(w, 7)), []);
  const reset = useCallback(() => setWeekStart(currentWeekStartStr()), []);

  const chartData = useMemo(
    () =>
      (data?.days ?? []).map((d) => ({
        day: d.dayLabel,
        deep: Math.round(d.deepSec / 60),
        fragmented: Math.round(d.fragmentedSec / 60),
        quality: d.avgQuality != null ? Math.round(d.avgQuality) : null,
      })),
    [data],
  );

  const calibrationData = useMemo(
    () =>
      (data?.calibration ?? []).slice(0, 8).map((t) => ({
        task: t.title,
        estimated: Math.round(t.estimatedSec / 60),
        actual: Math.round(t.actualSec / 60),
      })),
    [data],
  );

  const peakDay = useMemo(() => {
    if (!data?.days.length) return null;
    const best = data.days.reduce((a, b) => (b.deepSec + b.fragmentedSec > a.deepSec + a.fragmentedSec ? b : a));
    return best.deepSec + best.fragmentedSec > 0 ? best : null;
  }, [data]);

  const range = data
    ? formatHumanWeekRange(data.weekStart, data.weekEnd)
    : formatHumanWeekRange(weekStart, shiftDateStr(weekStart, 6));
  const isEmpty = !loading && data !== null && data.totalFocusSec === 0;
  const bi = data?.breakImpact;
  const ratio = data?.avgEstimationRatio ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={isCurrent ? "This week" : "Weekly review"}
        actions={<PeriodNav unit="week" label={range} onPrev={prev} onNext={next} onReset={reset} isCurrent={isCurrent} />}
      />

      {loading ? (
        <ViewSkeleton label="Loading weekly analytics" />
      ) : isEmpty ? (
        <StateEmpty
          title="No focus sessions this week"
        >
          {isCurrent ? (
            <Button onClick={() => void api.startFocus()}>
              <Play className="fill-current" />
              Start a session
            </Button>
          ) : (
            <Button variant="outline" onClick={reset}>
              Go to this week
            </Button>
          )}
        </StateEmpty>
      ) : data ? (
        <>
          <StatGrid>
            <StatCard
              label="Focus time"
              value={formatDuration(data.totalFocusSec)}
              hint={`${formatDuration(data.totalDeepSec)} of it deep work${peakDay ? ` · best day ${peakDay.dayLabel}` : ""}`}
            />
            <StatCard
              label="Average quality"
              value={data.avgQuality != null ? Math.round(data.avgQuality) : "—"}
              unit={data.avgQuality != null ? "/ 100" : undefined}
            />
            <StatCard
              label="Estimate accuracy"
              value={ratio != null ? ratio.toFixed(2) : "—"}
              unit={ratio != null ? "×" : undefined}
              tone={ratio != null && ratio > 1.15 ? "overtime" : "default"}
              hint={
                ratio == null
                  ? "Add estimates like “~45m” to tasks"
                  : ratio > 1.1
                    ? `Tasks take ${Math.round((ratio - 1) * 100)}% longer than planned`
                    : ratio < 0.9
                      ? "You tend to overestimate"
                      : "Your estimates are well calibrated"
              }
            />
            <StatCard
              label="Break effect"
              value={bi?.deltaPoints != null ? `${bi.deltaPoints >= 0 ? "+" : "−"}${Math.abs(bi.deltaPoints)}` : "—"}
              unit={bi?.deltaPoints != null ? "pts" : undefined}
              tone={bi?.deltaPoints != null && bi.deltaPoints > 0 ? "focus" : "default"}
              hint={
                bi && bi.afterBreakCount > 0 && bi.skippedBreakCount > 0
                  ? `Quality ${Math.round(bi.afterBreakAvgQuality ?? 0)} after a break vs ${Math.round(bi.skippedBreakAvgQuality ?? 0)} when skipped`
                  : "Needs sessions both with and without breaks"
              }
            />
          </StatGrid>

          <Card>
            <CardHeader>
              <CardTitle>Focus by day</CardTitle>
            </CardHeader>
            <CardContent>
              <ChartContainer config={weekConfig} className="aspect-auto h-72 w-full">
                <ComposedChart data={chartData} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={10} />
                  <YAxis
                    yAxisId="min"
                    tickLine={false}
                    axisLine={false}
                    width={44}
                    {...minuteAxis(Math.max(0, ...chartData.map((d) => d.deep + d.fragmented)))}
                  />
                  <YAxis yAxisId="q" orientation="right" domain={[0, 100]} tickLine={false} axisLine={false} width={28} />
                  <ChartTooltip
                    cursor={{ fill: "var(--muted)", opacity: 0.5 }}
                    content={<ChartTooltipContent valueFormatter={(v, k) => (k === "quality" ? `${v} / 100` : minutes(v))} />}
                  />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar yAxisId="min" dataKey="deep" stackId="a" fill="var(--color-deep)" radius={[0, 0, 4, 4]} maxBarSize={40} />
                  <Bar yAxisId="min" dataKey="fragmented" stackId="a" fill="var(--color-fragmented)" radius={[4, 4, 0, 0]} maxBarSize={40} />
                  <Line
                    yAxisId="q"
                    dataKey="quality"
                    type="monotone"
                    stroke="var(--color-quality)"
                    strokeWidth={2}
                    dot={{ r: 3, fill: "var(--color-quality)", strokeWidth: 0 }}
                    activeDot={{ r: 4 }}
                    connectNulls
                  />
                </ComposedChart>
              </ChartContainer>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Estimated vs. actual</CardTitle>
            </CardHeader>
            <CardContent>
              {calibrationData.length === 0 ? (
                <StateEmpty
                  compact
                  title="No estimated tasks yet"
                  description="End a task’s name with an estimate, like “Reply to reviews ~45m”."
                />
              ) : (
                <ChartContainer
                  config={calibrationConfig}
                  className="aspect-auto w-full"
                  style={{ height: Math.max(160, calibrationData.length * 44 + 40) }}
                >
                  <BarChart data={calibrationData} layout="vertical" margin={{ left: 0, right: 12 }} barGap={3}>
                    <CartesianGrid horizontal={false} />
                    <XAxis
                      type="number"
                      tickLine={false}
                      axisLine={false}
                      {...minuteAxis(Math.max(0, ...calibrationData.flatMap((d) => [d.estimated, d.actual])))}
                    />
                    <YAxis
                      type="category"
                      dataKey="task"
                      tickLine={false}
                      axisLine={false}
                      width={150}
                      tickFormatter={(v: string) => (v.length > 22 ? `${v.slice(0, 21)}…` : v)}
                    />
                    <ChartTooltip
                      cursor={{ fill: "var(--muted)", opacity: 0.5 }}
                      content={<ChartTooltipContent valueFormatter={(v) => minutes(v)} />}
                    />
                    <ChartLegend content={<ChartLegendContent />} />
                    <Bar dataKey="estimated" fill="var(--color-estimated)" radius={4} barSize={10} />
                    <Bar dataKey="actual" fill="var(--color-actual)" radius={4} barSize={10} />
                  </BarChart>
                </ChartContainer>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
