import { useCallback, useEffect, useMemo, useState } from "react";
import { Play } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { PageHeader } from "@/components/locus/page-header";
import { PeriodNav } from "@/components/locus/period-nav";
import { ShareRow } from "@/components/locus/share-row";
import { StatCard, StatGrid } from "@/components/locus/stat-card";
import { StateEmpty } from "@/components/locus/state-empty";
import { ViewSkeleton } from "@/components/locus/view-skeleton";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, onSessionsChanged } from "@/lib/api";
import {
  currentYearMonth,
  formatDuration,
  formatHumanDate,
  formatHumanMonth,
  getMonthLeadingBlankCount,
  minuteAxis,
  shiftYearMonth,
  todayDateStr,
} from "@/lib/format";
import type { MonthlyAnalytics } from "@/lib/types";
import { cn } from "@/lib/utils";

type Metric = "total" | "deep" | "quality";

const trendConfig = {
  focus: { label: "Daily focus", color: "var(--chart-2)" },
  rolling: { label: "7-day average", color: "var(--chart-1)" },
  quality: { label: "7-day quality", color: "var(--chart-3)" },
} satisfies ChartConfig;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function MonthlyView() {
  const [yearMonth, setYearMonth] = useState(currentYearMonth);
  const [metric, setMetric] = useState<Metric>("total");
  const [data, setData] = useState<MonthlyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    setLoading(true);
    void api
      .getMonthlyView(yearMonth)
      .then((res) => active && setData(res))
      .finally(() => active && setLoading(false));
    void onSessionsChanged(() => {
      if (active) void api.getMonthlyView(yearMonth).then((res) => active && setData(res));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [yearMonth]);

  const isCurrent = yearMonth >= currentYearMonth();
  const prev = useCallback(() => setYearMonth((ym) => shiftYearMonth(ym, -1)), []);
  const next = useCallback(() => setYearMonth((ym) => shiftYearMonth(ym, 1)), []);
  const reset = useCallback(() => setYearMonth(currentYearMonth()), []);

  const human = formatHumanMonth(yearMonth);
  const leading = getMonthLeadingBlankCount(yearMonth);
  const today = todayDateStr();

  const maxMetric = useMemo(() => {
    if (!data) return 1;
    if (metric === "quality") return 100;
    return Math.max(1, ...data.days.map((d) => (metric === "deep" ? d.deepSec : d.focusSec)));
  }, [data, metric]);

  const trendData = useMemo(
    () =>
      (data?.days ?? []).map((d) => {
        const future = d.date > today;
        return {
          day: Number(d.date.slice(8)),
          focus: future ? null : Math.round(d.focusSec / 60),
          rolling: future ? null : Math.round(d.rolling7dFocusSec / 60),
          quality: future ? null : d.rolling7dQuality,
        };
      }),
    [data, today],
  );

  const isEmpty = !loading && data !== null && data.totalFocusSec === 0;
  const avgPerActive = data && data.activeDays > 0 ? data.totalFocusSec / data.activeDays : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title={human}
        description={isCurrent ? "Month to date" : undefined}
        actions={<PeriodNav unit="month" label={human} onPrev={prev} onNext={next} onReset={reset} isCurrent={isCurrent} />}
      />

      {loading ? (
        <ViewSkeleton label="Loading monthly analytics" />
      ) : isEmpty ? (
        <StateEmpty
          title={`No sessions in ${human}`}
        >
          {isCurrent ? (
            <Button onClick={() => void api.startFocus()}>
              <Play className="fill-current" />
              Start a session
            </Button>
          ) : (
            <Button variant="outline" onClick={reset}>
              Go to this month
            </Button>
          )}
        </StateEmpty>
      ) : data ? (
        <>
          <StatGrid>
            <StatCard label="Focus time" value={formatDuration(data.totalFocusSec)} hint={`${formatDuration(avgPerActive)} per active day`} />
            <StatCard
              label="Deep work"
              value={formatDuration(data.totalDeepSec)}
              tone="focus"
              hint={data.totalFocusSec > 0 ? `${Math.round((data.totalDeepSec / data.totalFocusSec) * 100)}% of all focus time` : undefined}
            />
            <StatCard
              label="Active days"
              value={data.activeDays}
              unit={`/ ${data.days.length}`}
              hint="Days with at least one session"
            />
            <StatCard
              label="Average quality"
              value={data.avgQuality != null ? Math.round(data.avgQuality) : "—"}
              unit={data.avgQuality != null ? "/ 100" : undefined}
            />
          </StatGrid>

          <Card>
            <CardHeader>
              <CardTitle>Calendar</CardTitle>
              <CardDescription>Brighter days had more {metric === "quality" ? "quality" : metric === "deep" ? "deep work" : "focus"}</CardDescription>
              <CardAction>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={metric}
                  onValueChange={(v) => v && setMetric(v as Metric)}
                  aria-label="Calendar metric"
                >
                  <ToggleGroupItem value="total" className="px-3">Total</ToggleGroupItem>
                  <ToggleGroupItem value="deep" className="px-3">Deep</ToggleGroupItem>
                  <ToggleGroupItem value="quality" className="px-3">Quality</ToggleGroupItem>
                </ToggleGroup>
              </CardAction>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="grid grid-cols-7 gap-1.5 text-center text-xs text-muted-foreground">
                {WEEKDAYS.map((d) => (
                  <div key={d}>{d}</div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1.5">
                {Array.from({ length: leading }).map((_, i) => (
                  <div key={`b-${i}`} aria-hidden="true" />
                ))}
                {data.days.map((d) => {
                  const val = metric === "quality" ? (d.avgQuality ?? 0) : metric === "deep" ? d.deepSec : d.focusSec;
                  const intensity = val > 0 ? Math.max(0.12, Math.min(1, val / maxMetric)) : 0;
                  const isFuture = d.date > today;
                  const tip =
                    d.focusSec > 0
                      ? `${formatDuration(d.focusSec)} focus · ${formatDuration(d.deepSec)} deep${d.avgQuality != null ? ` · quality ${Math.round(d.avgQuality)}` : ""}`
                      : isFuture
                        ? "Upcoming"
                        : "No sessions";
                  return (
                    <Tooltip key={d.date}>
                      <TooltipTrigger asChild>
                        <div
                          tabIndex={0}
                          aria-label={`${formatHumanDate(d.date)}: ${tip}`}
                          className={cn(
                            "relative flex h-16 flex-col justify-between overflow-hidden rounded-lg border p-2 outline-none transition-colors hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring",
                            isFuture && "border-dashed opacity-40",
                            d.date === today && "ring-1 ring-foreground/40",
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className="absolute inset-0 bg-focus"
                            style={{ opacity: intensity * 0.55 }}
                          />
                          <span className="relative text-xs text-muted-foreground tabular">{Number(d.date.slice(8))}</span>
                          <span className="relative text-xs font-medium tabular">
                            {val > 0 ? (metric === "quality" ? Math.round(val) : formatDuration(val)) : ""}
                          </span>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent className="flex-col items-start gap-0.5">
                        <span className="font-medium">{formatHumanDate(d.date)}</span>
                        <span className="text-muted-foreground">{tip}</span>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
              <div className="flex items-center justify-end gap-1.5 pt-2 text-xs text-muted-foreground">
                <span>Less</span>
                {[0.08, 0.2, 0.34, 0.55].map((o) => (
                  <span key={o} className="relative size-3 overflow-hidden rounded-[3px] border">
                    <span className="absolute inset-0 bg-focus" style={{ opacity: o }} />
                  </span>
                ))}
                <span>More</span>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Trend</CardTitle>
                <CardDescription>Daily focus with a rolling 7-day average</CardDescription>
              </CardHeader>
              <CardContent>
                <ChartContainer config={trendConfig} className="aspect-auto h-64 w-full">
                  <ComposedChart data={trendData} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                    <CartesianGrid vertical={false} />
                    <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" minTickGap={16} />
                    <YAxis
                      yAxisId="min"
                      tickLine={false}
                      axisLine={false}
                      width={40}
                      {...minuteAxis(Math.max(0, ...trendData.map((d) => Math.max(d.focus ?? 0, d.rolling ?? 0))))}
                    />
                    <YAxis yAxisId="q" orientation="right" domain={[0, 100]} hide />
                    <ChartTooltip
                      cursor={{ fill: "var(--muted)", opacity: 0.4 }}
                      content={
                        <ChartTooltipContent
                          labelFormatter={(_, p) => {
                            const day = p?.[0]?.payload?.day as number | undefined;
                            return day ? formatHumanDate(`${yearMonth}-${String(day).padStart(2, "0")}`) : "";
                          }}
                          valueFormatter={(v, k) => (k === "quality" ? `${v} / 100` : formatDuration(v * 60))}
                        />
                      }
                    />
                    <ChartLegend content={<ChartLegendContent />} />
                    <Bar yAxisId="min" dataKey="focus" fill="var(--color-focus)" radius={[3, 3, 0, 0]} maxBarSize={14} />
                    <Line yAxisId="min" dataKey="rolling" type="monotone" stroke="var(--color-rolling)" strokeWidth={2} dot={false} />
                    <Line yAxisId="q" dataKey="quality" type="monotone" stroke="var(--color-quality)" strokeWidth={1.5} strokeDasharray="4 4" dot={false} />
                  </ComposedChart>
                </ChartContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>By tag</CardTitle>
                <CardDescription>Share of focus time</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {data.tagShares.length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">No tagged tasks yet.</p>
                ) : (
                  data.tagShares.map((s) => (
                    <ShareRow key={s.label} label={s.label} durationSec={s.durationSec} percentage={s.percentage} />
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
