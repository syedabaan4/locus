import { useCallback, useEffect, useMemo, useState } from "react";
import { Play } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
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
import { WeekRecap } from "./recap/WeekRecap";

const weekConfig = {
  deep: { label: "Deep work", color: "var(--chart-1)" },
  fragmented: { label: "Fragmented", color: "var(--chart-2)" },
  quality: { label: "Quality", color: "var(--chart-3)" },
} satisfies ChartConfig;

const minutes = (m: number) => formatDuration(m * 60);

export function WeeklyView() {
  const [weekStart, setWeekStart] = useState(() => currentWeekStartStr());
  const [data, setData] = useState<WeeklyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [recapFrom, setRecapFrom] = useState<{ x: number; y: number } | null>(null);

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

  return (
    <div className="space-y-6">
      <PageHeader
        title={isCurrent ? "This week" : "Weekly review"}
        actions={
          <>
            {data && !loading && !isEmpty && (
              <Button
                variant="outline"
                size="sm"
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  setRecapFrom({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
                }}
              >
                <Play className="fill-current" />
                Play the week
              </Button>
            )}
            <PeriodNav unit="week" label={range} onPrev={prev} onNext={next} onReset={reset} isCurrent={isCurrent} />
          </>
        }
      />
      {data && recapFrom && <WeekRecap week={data} origin={recapFrom} onClose={() => setRecapFrom(null)} />}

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
        </>
      ) : null}
    </div>
  );
}
