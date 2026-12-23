import { useCallback, useEffect, useState } from "react";
import { Play, Trash2 } from "lucide-react";
import { AppIcon, ClassificationBadge } from "@/components/locus/classification";
import { Hint } from "@/components/locus/hint";
import { PageHeader } from "@/components/locus/page-header";
import { PeriodNav } from "@/components/locus/period-nav";
import { ShareRow } from "@/components/locus/share-row";
import { SplitBar } from "@/components/locus/split-bar";
import { StatCard, StatGrid } from "@/components/locus/stat-card";
import { StateEmpty } from "@/components/locus/state-empty";
import { ViewSkeleton } from "@/components/locus/view-skeleton";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useUndoableDelete } from "@/hooks/use-undoable-delete";
import { api, onSessionsChanged } from "@/lib/api";
import {
  formatDuration,
  formatHumanDate,
  formatMinutesOfDay,
  shiftDateStr,
  todayDateStr,
} from "@/lib/format";
import type { DailyAnalytics, RibbonBlock } from "@/lib/types";
import { cn } from "@/lib/utils";

function weekdayTitle(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(new Date(y, m - 1, d));
}

function sessionLabel(b: RibbonBlock) {
  return b.taskTitle ?? (b.kind === "focus" ? "Focus session" : b.kind === "long_break" ? "Long break" : "Break");
}

function describeSession(b: RibbonBlock) {
  const range = `${formatMinutesOfDay(b.startMinute)}–${formatMinutesOfDay(b.endMinute)}`;
  return b.taskTitle ? `“${b.taskTitle}” (${range})` : `${sessionLabel(b).toLowerCase()} (${range})`;
}

/** Null for none. "Phone" already precedes it for sessions run there. */
function pickupsLabel(b: RibbonBlock) {
  if (b.kind !== "focus" || !b.pickupCount) return null;
  const noun = b.pickupCount === 1 ? "pickup" : "pickups";
  return b.sourcePlatform === "android" ? `${b.pickupCount} ${noun}` : `${b.pickupCount} phone ${noun}`;
}

export function DailyView() {
  const [date, setDate] = useState(todayDateStr);
  const [data, setData] = useState<DailyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(() => {
    void api.getDailyView(date).then(setData);
  }, [date]);

  const del = useUndoableDelete<RibbonBlock>({
    getId: (b) => b.sessionId,
    describe: describeSession,
    commit: (b) => api.removeSession(b.sessionId),
    onCommitted: reload,
  });

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    setLoading(true);
    void api
      .getDailyView(date)
      .then((res) => active && setData(res))
      .finally(() => active && setLoading(false));
    void onSessionsChanged(() => {
      if (active) void api.getDailyView(date).then((res) => active && setData(res));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [date]);

  const isToday = date === todayDateStr();
  const prev = useCallback(() => setDate((d) => shiftDateStr(d, -1)), []);
  const next = useCallback(() => setDate((d) => shiftDateStr(d, 1)), []);
  const reset = useCallback(() => setDate(todayDateStr()), []);

  const visibleRibbon = (data?.ribbon ?? []).filter((b) => !del.isPending(b));
  const total = data?.totalFocusSec ?? 0;
  const deep = data?.deepSec ?? 0;
  const deepPct = total > 0 ? Math.round((deep / total) * 100) : 0;
  const sessions = visibleRibbon.filter((r) => r.kind === "focus").length;
  const isEmpty = !loading && data !== null && visibleRibbon.length === 0 && total === 0;

  const baselineDelta =
    data?.weekdayBaselineFocusSec != null ? total - data.weekdayBaselineFocusSec : null;
  const qualityDelta =
    data?.avgQuality != null && data.weekdayBaselineQuality != null
      ? Math.round(data.avgQuality - data.weekdayBaselineQuality)
      : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={isToday ? "Today" : weekdayTitle(date)}
        description={
          total > 0
            ? `${formatDuration(total)} focused across ${sessions} ${sessions === 1 ? "session" : "sessions"}`
            : undefined
        }
        actions={
          <PeriodNav
            unit="day"
            label={formatHumanDate(date)}
            onPrev={prev}
            onNext={next}
            onReset={reset}
            isCurrent={isToday}
          />
        }
      />

      {loading ? (
        <ViewSkeleton label="Loading daily analytics" tall={false} />
      ) : isEmpty ? (
        <StateEmpty
          title={isToday ? "No sessions yet today" : `No sessions on ${formatHumanDate(date)}`}
        >
          <div className="flex gap-2">
            {isToday ? (
              <Button onClick={() => void api.startFocus()}>
                <Play className="fill-current" />
                Start a session
              </Button>
            ) : (
              <Button variant="outline" onClick={reset}>
                Jump to today
              </Button>
            )}
          </div>
        </StateEmpty>
      ) : data ? (
        <>
          <StatGrid>
            <StatCard
              label="Focus time"
              value={formatDuration(total)}
              delta={
                baselineDelta !== null && baselineDelta !== 0
                  ? {
                      label: `${baselineDelta > 0 ? "+" : "−"}${formatDuration(Math.abs(baselineDelta))}`,
                      direction: baselineDelta > 0 ? "up" : "down",
                    }
                  : null
              }
              hint={
                baselineDelta !== null
                  ? `Compared with your typical ${weekdayTitle(date)}`
                  : `${data.completedCount} completed · ${data.abandonedCount} abandoned`
              }
            />
            <StatCard
              label="Deep work"
              value={total > 0 ? deepPct : "—"}
              unit={total > 0 ? "%" : undefined}
              tone="focus"
              hint={`${formatDuration(deep)} in unbroken blocks of 20m or more`}
            />
            <StatCard
              label="Focus quality"
              value={data.avgQuality != null ? Math.round(data.avgQuality) : "—"}
              unit={data.avgQuality != null ? "/ 100" : undefined}
              delta={
                qualityDelta !== null && qualityDelta !== 0
                  ? { label: `${qualityDelta > 0 ? "+" : "−"}${Math.abs(qualityDelta)} pts`, direction: qualityDelta > 0 ? "up" : "down" }
                  : null
              }
              hint={qualityDelta !== null ? `Compared with your typical ${weekdayTitle(date)}` : undefined}
            />
            <StatCard
              label="Breaks"
              value={formatDuration(data.breakSec)}
              tone="break"
              hint={
                data.extendedCount > 0
                  ? `${data.extendedCount} ${data.extendedCount === 1 ? "session" : "sessions"} ran into overtime`
                  : "No sessions ran into overtime"
              }
            />
          </StatGrid>

          <Timeline ribbon={visibleRibbon} onDelete={(b) => void del.stage(b)} />

          {visibleRibbon.length > 0 && (
            <SessionsCard ribbon={visibleRibbon} onDelete={(b) => void del.stage(b)} />
          )}

          {data.qualityBreakdown && (
            <Card>
              <CardHeader>
                <CardTitle>Quality breakdown</CardTitle>
                <CardDescription>{data.qualityBreakdown.summaryLine}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-4">
                {(
                  [
                    ["Completion", data.qualityBreakdown.completionScore, "Sessions you saw through"],
                    ["Purity", data.qualityBreakdown.purityScore, "Time spent in focused apps"],
                    ["Continuity", data.qualityBreakdown.continuityScore, "Unbroken stretches"],
                    ["Switching", data.qualityBreakdown.switchingScore, "Few context switches"],
                  ] as const
                ).map(([label, score, help]) => (
                  <div key={label} className="space-y-2">
                    <div className="flex items-baseline justify-between">
                      <span className="text-sm font-medium">{label}</span>
                      <span className="text-sm tabular">{Math.round(score)}</span>
                    </div>
                    <Progress
                      value={score}
                      aria-label={`${label}: ${Math.round(score)} of 100`}
                      className="h-1.5"
                      indicatorClassName={score >= 75 ? "bg-focus" : score >= 55 ? "bg-overtime" : "bg-distract"}
                    />
                    <p className="text-xs text-muted-foreground">{help}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Time by task</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {data.taskAllocations.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    No sessions were linked to a task.
                  </p>
                ) : (
                  data.taskAllocations.map((t, i) => (
                    <ShareRow
                      key={t.taskId ?? `none-${i}`}
                      label={t.title}
                      durationSec={t.durationSec}
                      percentage={t.percentage}
                      muted={t.taskId === null}
                      indicatorClassName={t.taskId === null ? "bg-muted-foreground/40" : undefined}
                    />
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Apps</CardTitle>
                {data.appBreakdown.totalTrackedSec > 0 && (
                  <CardDescription>{Math.round(data.appBreakdown.focusedPct)}% of tracked time in focused apps</CardDescription>
                )}
              </CardHeader>
              <CardContent>
                {data.appBreakdown.apps.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">No app activity.</p>
                ) : (
                  <div className="space-y-4">
                    <SplitBar summary={data.appBreakdown} />
                    <ul className="-mx-2">
                      {data.appBreakdown.apps.slice(0, 7).map((app) => (
                        <li
                          key={`${app.appExe}:${app.appName}:${app.classification}`}
                          className="flex items-center gap-3 rounded-md px-2 py-2 text-sm hover:bg-accent/40"
                        >
                          <AppIcon name={app.appName} src={app.iconDataUri} />
                          <span className="min-w-0 flex-1 truncate">{app.appName}</span>
                          <ClassificationBadge value={app.classification} />
                          <span className="w-14 text-right text-muted-foreground tabular">
                            {formatDuration(app.durationSec)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}

function blockStyle(b: RibbonBlock) {
  if (b.kind !== "focus") return "bg-break/15 border border-dashed border-break/50";
  if (b.outcome === "abandoned") return "bg-muted-foreground/25 border border-muted-foreground/30";
  return "bg-focus";
}

function Timeline({ ribbon, onDelete }: { ribbon: RibbonBlock[]; onDelete: (b: RibbonBlock) => void }) {
  const startMin = ribbon.length
    ? Math.max(0, Math.floor(Math.min(...ribbon.map((r) => r.startMinute)) / 60) * 60 - 60)
    : 480;
  const endMin = ribbon.length
    ? Math.min(1440, Math.ceil(Math.max(...ribbon.map((r) => r.endMinute)) / 60) * 60 + 60)
    : 1200;
  const span = Math.max(120, endMin - startMin);
  const hours = Array.from({ length: Math.floor(span / 60) + 1 }, (_, i) => startMin + i * 60);
  const labelEvery = hours.length > 12 ? 2 : 1;
  const pct = (m: number) => ((m - startMin) / span) * 100;

  const focusCount = ribbon.filter((r) => r.kind === "focus").length;
  const switches = ribbon.reduce((s, r) => s + r.distractionTicks.length, 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Timeline</CardTitle>
        <CardDescription className="tabular">
          {focusCount} focus {focusCount === 1 ? "session" : "sessions"} · {ribbon.length - focusCount} breaks ·{" "}
          {switches} distracting {switches === 1 ? "switch" : "switches"}
        </CardDescription>
        <CardAction className="hidden flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground md:flex">
          <Legend className="bg-focus">Focus</Legend>
          <Legend className="stripes bg-overtime">Overtime</Legend>
          <Legend className="border border-dashed border-break/60 bg-break/15">Break</Legend>
          <Legend className="w-0.5 rounded-full bg-distract">Switch</Legend>
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="relative h-16 rounded-lg border bg-muted/30" role="list" aria-label="Session timeline">
          {hours.map((m) => (
            <div key={m} aria-hidden="true" className="absolute inset-y-0 border-l border-border/70" style={{ left: `${pct(m)}%` }} />
          ))}
          {ribbon.map((b) => {
            const left = Math.max(0, pct(b.startMinute));
            const width = Math.max(0.5, (Math.max(1, b.endMinute - b.startMinute) / span) * 100);
            const label = sessionLabel(b);
            const pickups = pickupsLabel(b);
            return (
              <ContextMenu key={b.sessionId}>
                <Tooltip>
                  <ContextMenuTrigger asChild>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        role="listitem"
                        aria-label={`${label}, ${formatMinutesOfDay(b.startMinute)} to ${formatMinutesOfDay(b.endMinute)}`}
                        className={cn(
                          "absolute inset-y-2.5 overflow-hidden rounded-[5px] outline-none transition-[filter] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring",
                          blockStyle(b),
                        )}
                        style={{ left: `${left}%`, width: `${width}%` }}
                      >
                        {b.kind === "focus" && b.overtimeSec > 0 && b.outcome !== "abandoned" && (
                          <span
                            aria-hidden="true"
                            className="stripes absolute inset-y-0 right-0 rounded-r-[5px] bg-overtime"
                            style={{ width: `${(b.overtimeSec / (b.activeSec + b.overtimeSec)) * 100}%` }}
                          />
                        )}
                      </button>
                    </TooltipTrigger>
                  </ContextMenuTrigger>
                  <TooltipContent className="flex-col items-start gap-1 py-2">
                    <span className="font-medium">{label}</span>
                    <span className="text-muted-foreground tabular">
                      {formatMinutesOfDay(b.startMinute)}–{formatMinutesOfDay(b.endMinute)} ·{" "}
                      {formatDuration(b.activeSec + b.overtimeSec)}
                      {b.overtimeSec > 0 && ` (${formatDuration(b.overtimeSec)} overtime)`}
                    </span>
                    {b.kind === "focus" && (
                      <span className="text-muted-foreground tabular">
                        {b.outcome === "abandoned" ? "Abandoned" : "Completed"}
                        {b.qualityScore != null && ` · Quality ${Math.round(b.qualityScore)}`}
                        {b.sourcePlatform === "android" && " · Phone"}
                        {pickups && ` · ${pickups}`}
                      </span>
                    )}
                    {b.kind !== "focus" && b.sourcePlatform === "android" && (
                      <span className="text-muted-foreground">Phone</span>
                    )}
                  </TooltipContent>
                </Tooltip>
                <ContextMenuContent className="w-44">
                  <ContextMenuItem variant="destructive" onSelect={() => onDelete(b)}>
                    <Trash2 />
                    Delete session
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
          {ribbon.flatMap((b) =>
            b.distractionTicks.map((tick, i) => (
              <span
                key={`${b.sessionId}-${i}`}
                aria-hidden="true"
                title={`Distracting switch at ${formatMinutesOfDay(tick)}`}
                className="pointer-events-none absolute inset-y-1.5 w-0.5 -translate-x-1/2 rounded-full bg-distract shadow-[0_0_0_2px_var(--card)]"
                style={{ left: `${pct(tick)}%` }}
              />
            )),
          )}
        </div>
        <div className="relative mt-2 h-4 text-[11px] text-muted-foreground tabular" aria-hidden="true">
          {hours.map((m, i) =>
            i % labelEvery === 0 ? (
              <span key={m} className="absolute -translate-x-1/2 first:translate-x-0" style={{ left: `${pct(m)}%` }}>
                {formatMinutesOfDay(m)}
              </span>
            ) : null,
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function SessionsCard({ ribbon, onDelete }: { ribbon: RibbonBlock[]; onDelete: (b: RibbonBlock) => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sessions</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="-mx-2 divide-y divide-border/50" aria-label="Recorded sessions">
          {ribbon.map((b) => {
            const label = sessionLabel(b);
            const dotClass =
              b.kind !== "focus"
                ? "bg-break"
                : b.outcome === "abandoned"
                  ? "bg-muted-foreground/50"
                  : b.overtimeSec > 0
                    ? "bg-overtime"
                    : "bg-focus";
            const metaParts: string[] = [];
            if (b.kind === "focus") {
              if (b.outcome === "abandoned") metaParts.push("Abandoned");
              else if (b.overtimeSec > 0) metaParts.push(`+${formatDuration(b.overtimeSec)} overtime`);
              if (b.qualityScore != null) metaParts.push(`Quality ${Math.round(b.qualityScore)}`);
            } else if (b.outcome === "skipped") {
              metaParts.push("Skipped");
            }
            if (b.sourcePlatform === "android") {
              metaParts.push("Phone");
            }
            const pickups = pickupsLabel(b);
            if (pickups) metaParts.push(pickups);
            return (
              <ContextMenu key={b.sessionId}>
                <ContextMenuTrigger asChild>
                  <li className="group flex items-center gap-3 rounded-md px-2 py-2 text-sm transition-colors hover:bg-accent/40 data-[state=open]:bg-accent/40">
                    <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} aria-hidden="true" />
                    <span className="w-24 shrink-0 text-xs text-muted-foreground tabular">
                      {formatMinutesOfDay(b.startMinute)}–{formatMinutesOfDay(b.endMinute)}
                    </span>
                    <span className="min-w-0 flex-1 truncate" title={label}>
                      {label}
                    </span>
                    {metaParts.length > 0 && (
                      <span className="hidden shrink-0 text-xs text-muted-foreground tabular sm:inline">
                        {metaParts.join(" · ")}
                      </span>
                    )}
                    <span className="w-14 shrink-0 text-right text-muted-foreground tabular">
                      {formatDuration(b.activeSec + b.overtimeSec)}
                    </span>
                    <Hint label="Delete session" side="left">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete ${describeSession(b)}`}
                        className="touch-reveal text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100"
                        onClick={() => onDelete(b)}
                      >
                        <Trash2 />
                      </Button>
                    </Hint>
                  </li>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-44">
                  <ContextMenuItem variant="destructive" onSelect={() => onDelete(b)}>
                    <Trash2 />
                    Delete session
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function Legend({ className, children }: { className: string; children: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("h-2.5 w-3 rounded-[3px]", className)} />
      {children}
    </span>
  );
}
