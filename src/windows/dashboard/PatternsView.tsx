import { useEffect, useMemo, useState } from "react";
import { Play } from "lucide-react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { AppIcon } from "@/components/locus/classification";
import { PageHeader } from "@/components/locus/page-header";
import { StatCard, StatGrid } from "@/components/locus/stat-card";
import { StateEmpty } from "@/components/locus/state-empty";
import { ViewSkeleton } from "@/components/locus/view-skeleton";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, onSessionsChanged } from "@/lib/api";
import { formatDuration, minuteAxis } from "@/lib/format";
import type { CircadianCell, InsightCard, PatternAnalytics } from "@/lib/types";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const survivalConfig = { survival: { label: "Still focused", color: "var(--chart-1)" } } satisfies ChartConfig;
const weekdayConfig = { deep: { label: "Avg deep work", color: "var(--chart-1)" } } satisfies ChartConfig;

export function PatternsView() {
  const [data, setData] = useState<PatternAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void api
      .getPatternsView()
      .then((res) => active && setData(res))
      .finally(() => active && setLoading(false));
    void onSessionsChanged(() => {
      if (active) void api.getPatternsView().then((res) => active && setData(res));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const survivalData = useMemo(
    () => (data?.survivalCurve ?? []).map((p) => ({ minute: p.minute, survival: Math.round(p.survivalProb * 100), n: p.atRiskCount })),
    [data],
  );
  const weekdayData = useMemo(
    () => (data?.dayFingerprints ?? []).map((f) => ({ day: f.dayName, deep: Math.round(f.avgDeepSec / 60) })),
    [data],
  );

  const sessions = data?.totalFocusSessions ?? 0;
  const required = data?.minSessionsRequired ?? 10;
  const calibrating = !loading && data !== null && sessions < required;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Patterns"
        description={
          data && sessions > 0
            ? `From ${sessions} focus ${sessions === 1 ? "session" : "sessions"}`
            : undefined
        }
      />

      {loading ? (
        <ViewSkeleton label="Loading focus patterns" />
      ) : calibrating ? (
        <StateEmpty
          title="Not enough sessions yet"
          description={`Patterns appear after ${required} focus sessions.`}
        >
          <div className="w-full space-y-2">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>Sessions logged</span>
              <span className="tabular">
                {sessions} / {required}
              </span>
            </div>
            <Progress value={(sessions / required) * 100} className="h-1.5" indicatorClassName="bg-focus" />
          </div>
          <Button onClick={() => void api.startFocus()}>
            <Play className="fill-current" />
            Start a session
          </Button>
        </StateEmpty>
      ) : data ? (
        <>
          {data.insights.length > 0 && (
            <div className="grid gap-x-10 gap-y-6 md:grid-cols-2">
              {data.insights.map((card) => (
                <Insight key={card.id} card={card} />
              ))}
            </div>
          )}

          <StatGrid>
            <StatCard
              label="Peak hours"
              value={data.peakWindowLabel ?? "—"}
              hint={data.slumpWindowLabel ? `Slump around ${data.slumpWindowLabel}` : "Needs more sessions"}
            />
            <StatCard
              label="Typical session"
              value={formatDuration(data.medianSessionSec)}
              hint={`Strong sessions reach ${formatDuration(data.p75SessionSec)}`}
            />
            <StatCard
              label="Suggested cadence"
              value={data.recommendedFocusMin ? `${data.recommendedFocusMin} / ${data.recommendedBreakMin}` : "—"}
              unit={data.recommendedFocusMin ? "min" : undefined}
              hint={data.naturalCliffMin ? `Focus tends to fade near minute ${data.naturalCliffMin}` : undefined}
            />
            <StatCard
              label="Early starts"
              value={data.earlyStartAvgDeepSec ? formatDuration(data.earlyStartAvgDeepSec) : "—"}
              hint={
                data.lateStartAvgDeepSec
                  ? `Deep work when you start by 9:30, vs ${formatDuration(data.lateStartAvgDeepSec)} after 11:00`
                  : "Deep work on days you start by 9:30"
              }
            />
          </StatGrid>

          <Card>
            <CardHeader>
              <CardTitle>Focus by hour</CardTitle>
              <CardDescription>Average session quality for each hour of the week</CardDescription>
              <CardAction className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
                <span>Lower</span>
                {[0.15, 0.35, 0.6, 0.9].map((o) => (
                  <span key={o} className="relative size-3 overflow-hidden rounded-[3px] bg-muted">
                    <span className="absolute inset-0 bg-focus" style={{ opacity: o }} />
                  </span>
                ))}
                <span>Higher</span>
              </CardAction>
            </CardHeader>
            <CardContent>
              <Heatmap cells={data.circadianMatrix} />
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Focus endurance</CardTitle>
                <CardDescription>Share of sessions still unbroken at each minute</CardDescription>
              </CardHeader>
              <CardContent>
                {survivalData.length === 0 ? (
                  <p className="py-14 text-center text-sm text-muted-foreground">Not enough sessions yet.</p>
                ) : (
                  <ChartContainer config={survivalConfig} className="aspect-auto h-56 w-full">
                    <AreaChart data={survivalData} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} />
                      <XAxis dataKey="minute" tickLine={false} axisLine={false} tickMargin={8} tickFormatter={(v: number) => `${v}m`} minTickGap={20} />
                      <YAxis domain={[0, 100]} tickLine={false} axisLine={false} width={40} tickFormatter={(v: number) => `${v}%`} />
                      <ChartTooltip
                        content={
                          <ChartTooltipContent
                            labelFormatter={(_, p) => `Minute ${p?.[0]?.payload?.minute ?? ""}`}
                            valueFormatter={(v) => `${v}%`}
                          />
                        }
                      />
                      {data.naturalCliffMin != null && (
                        <ReferenceLine
                          x={survivalData.reduce((best, p) => (Math.abs(p.minute - data.naturalCliffMin!) < Math.abs(best - data.naturalCliffMin!) ? p.minute : best), survivalData[0].minute)}
                          stroke="var(--overtime)"
                          strokeDasharray="4 4"
                          label={{ value: `Drop-off ~${data.naturalCliffMin}m`, position: "insideTopRight", fill: "var(--overtime)", fontSize: 11 }}
                        />
                      )}
                      <Area dataKey="survival" type="stepAfter" stroke="var(--color-survival)" strokeWidth={2} fill="var(--color-survival)" fillOpacity={0.1} />
                    </AreaChart>
                  </ChartContainer>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Best days</CardTitle>
                <CardDescription>Average deep work by weekday</CardDescription>
              </CardHeader>
              <CardContent>
                <ChartContainer config={weekdayConfig} className="aspect-auto h-56 w-full">
                  <BarChart data={weekdayData} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid vertical={false} />
                    <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      width={40}
                      {...minuteAxis(Math.max(0, ...weekdayData.map((d) => d.deep)))}
                    />
                    <ChartTooltip
                      cursor={{ fill: "var(--muted)", opacity: 0.5 }}
                      content={<ChartTooltipContent valueFormatter={(v) => formatDuration(v * 60)} />}
                    />
                    <Bar dataKey="deep" fill="var(--color-deep)" radius={[6, 6, 0, 0]} maxBarSize={36} />
                  </BarChart>
                </ChartContainer>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Distraction triggers</CardTitle>
              <CardDescription>Apps that most often preceded a pause or an abandoned session</CardDescription>
            </CardHeader>
            <CardContent>
              {data.distractionTriggers.length === 0 ? (
                <p className="text-sm text-muted-foreground">None found.</p>
              ) : (
                <ul className="divide-y">
                  {data.distractionTriggers.map((t) => (
                    <li key={t.appExe + t.appName} className="flex items-center gap-3 py-2.5 text-sm first:pt-0 last:pb-0">
                      <AppIcon name={t.appName} src={null} />
                      <span className="min-w-0 flex-1 truncate">{t.appName}</span>
                      <span className="text-muted-foreground tabular">
                        {t.peakHour !== null ? `Usually around ${String(t.peakHour).padStart(2, "0")}:00` : "Mid-session"}
                      </span>
                      <span className="w-10 text-right tabular">{t.triggerCount}×</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}

function Insight({ card }: { card: InsightCard }) {
  const confidence =
    card.confidence === "high" ? "High confidence" : card.confidence === "medium" ? "Likely" : "Early signal";
  return (
    <div className="space-y-1.5">
      <h3 className="flex items-baseline justify-between gap-4 text-base font-medium leading-snug">
        {card.title}
        <span className="shrink-0 text-sm font-normal text-muted-foreground tabular">{card.metricBadge}</span>
      </h3>
      <p className="text-sm/relaxed text-muted-foreground">{card.body}</p>
      <p className="text-xs text-muted-foreground/80 tabular">
        {confidence} · {card.sampleSize} {card.sampleSize === 1 ? "session" : "sessions"}
      </p>
    </div>
  );
}

function Heatmap({ cells }: { cells: CircadianCell[] }) {
  const byKey = new Map(cells.map((c) => [`${c.dow}-${c.hour}`, c]));
  const qualities = cells.filter((c) => c.sessionCount > 0 && c.avgQuality != null).map((c) => c.avgQuality!);
  const lo = qualities.length ? Math.min(...qualities) : 0;
  const hi = qualities.length ? Math.max(...qualities) : 100;

  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[640px] grid-cols-[2.5rem_repeat(24,minmax(0,1fr))] gap-1">
        {DAYS.map((day, dow) => (
          <div key={day} className="contents">
            <div className="flex items-center text-xs text-muted-foreground">{day}</div>
            {Array.from({ length: 24 }, (_, hour) => {
              const c = byKey.get(`${dow}-${hour}`);
              const has = c && c.sessionCount > 0;
              const q = c?.avgQuality ?? 0;
              const t = has ? (hi > lo ? (q - lo) / (hi - lo) : 1) : 0;
              const label = `${day} ${String(hour).padStart(2, "0")}:00`;
              return (
                <Tooltip key={hour}>
                  <TooltipTrigger asChild>
                    <div
                      tabIndex={has ? 0 : -1}
                      aria-label={has ? `${label}: ${c!.sessionCount} sessions, quality ${Math.round(q)}` : `${label}: no sessions`}
                      className="relative aspect-square overflow-hidden rounded-[4px] bg-muted/50 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {has && <span className="absolute inset-0 bg-focus" style={{ opacity: 0.15 + t * 0.8 }} />}
                    </div>
                  </TooltipTrigger>
                  <TooltipContent className="flex-col items-start gap-0.5">
                    <span className="font-medium">{label}</span>
                    <span className="text-muted-foreground">
                      {has
                        ? `${c!.sessionCount} ${c!.sessionCount === 1 ? "session" : "sessions"} · ${formatDuration(c!.totalFocusSec)} · quality ${Math.round(q)}`
                        : "No sessions"}
                    </span>
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        ))}
        <div />
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} className="pt-1 text-center text-[10px] text-muted-foreground tabular">
            {h % 3 === 0 ? String(h).padStart(2, "0") : ""}
          </div>
        ))}
      </div>
    </div>
  );
}
