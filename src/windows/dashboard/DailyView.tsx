import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Info, Sun } from "lucide-react";
import { EmptyState } from "../../components/ui/EmptyState";
import { Tooltip } from "../../components/ui/Tooltip";
import { api } from "../../lib/api";
import {
  formatDuration,
  formatHumanDate,
  formatMinutesOfDay,
  shiftDateStr,
  todayDateStr,
} from "../../lib/format";
import type { DailyAnalytics } from "../../lib/types";

export function DailyView() {
  const [date, setDate] = useState(todayDateStr);
  const [data, setData] = useState<DailyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void api
      .getDailyView(date)
      .then((res) => {
        if (active) setData(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [date]);

  const total = data?.totalFocusSec ?? 0;
  const deep = data?.deepSec ?? 0;
  const deepPct = total > 0 ? Math.round((deep / total) * 100) : 0;

  const baselineDeltaSec =
    data && data.weekdayBaselineFocusSec !== null
      ? total - data.weekdayBaselineFocusSec
      : null;

  const ribbonStartMin =
    data && data.ribbon.length > 0
      ? Math.max(0, Math.floor(Math.min(420, ...data.ribbon.map((r) => r.startMinute)) / 60) * 60)
      : 420;
  const ribbonEndMin =
    data && data.ribbon.length > 0
      ? Math.min(
          1440,
          Math.ceil(Math.max(1320, ...data.ribbon.map((r) => r.endMinute)) / 60) * 60,
        )
      : 1320;
  const ribbonSpan = Math.max(60, ribbonEndMin - ribbonStartMin);

  const isEmpty = !loading && data !== null && data.ribbon.length === 0 && total === 0;
  const isToday = date === todayDateStr();

  const focusCount = data?.ribbon.filter((r) => r.kind === "focus").length ?? 0;
  const breakCount = data?.ribbon.filter((r) => r.kind !== "focus").length ?? 0;
  const switchCount =
    data?.ribbon.reduce((sum, r) => sum + r.distractionTicks.length, 0) ?? 0;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = document.activeElement as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "[") {
        e.preventDefault();
        setDate((d) => shiftDateStr(d, -1));
      } else if (e.key === "]" && !isToday) {
        e.preventDefault();
        setDate((d) => shiftDateStr(d, 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isToday]);

  return (
    <div className="space-y-5">
      {/* Header & Date Navigator */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Daily focus log</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)]">
            Session continuity, quality breakdown, and weekday baseline comparison
          </p>
        </div>

        <div className="flex items-center gap-1.5 bg-white/[0.04] border border-[var(--color-border-subtle)] rounded-xl p-1">
          <Tooltip content="Previous day" shortcut="[" side="bottom">
            <button
              type="button"
              aria-label="Previous day"
              onClick={() => setDate((d) => shiftDateStr(d, -1))}
              className="btn-press-icon w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/[0.07] text-zinc-300 cursor-pointer"
            >
              <ChevronLeft aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
            </button>
          </Tooltip>
          <span className="px-2.5 text-xs font-medium text-zinc-200 tabular-nums">
            {isToday ? `Today · ${formatHumanDate(date)}` : formatHumanDate(date)}
          </span>
          <Tooltip content="Next day" shortcut="]" side="bottom" align="right">
            <button
              type="button"
              aria-label="Next day"
              onClick={() => setDate((d) => shiftDateStr(d, 1))}
              disabled={isToday}
              className="btn-press-icon w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/[0.07] text-zinc-300 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>
      </div>

      {loading ? (
        <div aria-busy="true" className="space-y-4 skeleton-shimmer">
          <span className="sr-only">Loading daily analytics</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-24 rounded-[20px] bg-white/[0.04]" />
            ))}
          </div>
          <div className="h-32 rounded-[20px] bg-white/[0.04]" />
        </div>
      ) : isEmpty ? (
        <EmptyState
          icon={<Sun strokeWidth={1.75} className="w-5 h-5" />}
          title={
            isToday
              ? "No focus sessions recorded today"
              : `No focus sessions on ${formatHumanDate(date)}`
          }
          description="Once you complete or stop a session, Locus renders the chronological session ribbon, Focus quality breakdown, weekday baseline delta, and app allocation here."
          actionLabel="Start a focus session"
          onAction={() => void api.startFocus()}
          secondaryLabel={!isToday ? "Jump to today" : undefined}
          onSecondary={!isToday ? () => setDate(todayDateStr()) : undefined}
        />
      ) : (
        <>
          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Total focused</div>
              <div className="mt-1.5 text-2xl font-semibold text-white tabular-nums">
                {formatDuration(total)}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)] tabular-nums">
                {baselineDeltaSec !== null ? (
                  <span
                    className={
                      baselineDeltaSec >= 0
                        ? "text-[var(--color-status-focus)]"
                        : "text-[var(--color-status-overtime)]"
                    }
                  >
                    {baselineDeltaSec >= 0 ? "+" : "-"}
                    {formatDuration(Math.abs(baselineDeltaSec))} vs weekday median
                  </span>
                ) : (
                  `${data?.completedCount ?? 0} completed · ${data?.abandonedCount ?? 0} abandoned`
                )}
              </div>
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">
                Deep vs. fragmented
              </div>
              <div className="mt-1.5 text-2xl font-semibold text-[var(--color-status-focus)] tabular-nums">
                {total > 0 ? `${deepPct}% deep` : "—"}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)] tabular-nums">
                {formatDuration(deep)} unbroken (≥20m)
              </div>
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)] flex items-center gap-1">
                <span>Focus quality</span>
                {data?.qualityBreakdown && (
                  <Tooltip content={data.qualityBreakdown.summaryLine} side="top">
                    <button
                      type="button"
                      aria-label="Focus quality calculation details"
                      className="inline-flex items-center justify-center rounded text-[var(--color-text-muted)] hover:text-white cursor-help"
                    >
                      <Info aria-hidden="true" className="w-3.5 h-3.5" />
                    </button>
                  </Tooltip>
                )}
              </div>
              <div className="mt-1.5 text-2xl font-semibold text-white tabular-nums">
                {data?.avgQuality !== null && data?.avgQuality !== undefined
                  ? `${Math.round(data.avgQuality)} / 100`
                  : "—"}
              </div>
              {data?.qualityBreakdown?.summaryLine ? (
                <Tooltip
                  content={data.qualityBreakdown.summaryLine}
                  side="top"
                  wrapperClassName="block mt-1"
                >
                  <p className="text-[11px] text-[var(--color-text-muted)] line-clamp-2 leading-snug">
                    {data.qualityBreakdown.summaryLine}
                  </p>
                </Tooltip>
              ) : (
                <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                  No focus sessions yet
                </p>
              )}
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Overtime & recovery</div>
              <div className="mt-1.5 text-2xl font-semibold text-[var(--color-status-overtime)] tabular-nums">
                {data?.extendedCount ?? 0} extended
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)] tabular-nums">
                {formatDuration(data?.breakSec ?? 0)} break time taken
              </div>
            </div>
          </div>

          {/* Chronological Session Ribbon */}
          <div className="p-4 rounded-[20px] card-neutral space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h2 className="text-sm font-medium text-white">Chronological session ribbon</h2>
                  <span className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                    {focusCount} focus · {breakCount} break · {switchCount} distraction{" "}
                    {switchCount === 1 ? "switch" : "switches"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--color-text-secondary)]">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-sm bg-[#34d399]/85 border border-[#34d399]"
                    />
                    <span>Focus</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-sm ribbon-overtime-stripes bg-[#f5b942]/80 border border-[#f5b942]"
                    />
                    <span>Flow overtime</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-sm bg-white/20 border border-dashed border-white/50"
                    />
                    <span>Break</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="w-[3px] h-2.5 rounded-full bg-[var(--color-status-distracting)]"
                    />
                    <span>Distraction switch</span>
                  </span>
                </div>
              </div>
              <span className="text-[11px] text-[var(--color-text-secondary)] tabular-nums">
                {formatMinutesOfDay(ribbonStartMin)} – {formatMinutesOfDay(ribbonEndMin)}
              </span>
            </div>

            <div
              role="region"
              aria-label="Chronological session timeline"
              className="relative h-14 rounded-xl bg-black/40 border border-white/[0.08] overflow-hidden"
            >
              {Array.from({ length: Math.floor(ribbonSpan / 60) + 1 }).map((_, idx) => {
                const min = ribbonStartMin + idx * 60;
                const leftPct = ((min - ribbonStartMin) / ribbonSpan) * 100;
                return (
                  <div
                    key={min}
                    className="absolute top-0 bottom-0 border-l border-white/[0.06]"
                    style={{ left: `${leftPct}%` }}
                  >
                    {idx % 2 === 0 && (
                      <span className="text-[11px] text-[var(--color-text-muted)] pl-1 pt-0.5 block tabular-nums">
                        {formatMinutesOfDay(min)}
                      </span>
                    )}
                  </div>
                );
              })}

              {data?.ribbon.map((blk) => {
                const left = Math.max(0, ((blk.startMinute - ribbonStartMin) / ribbonSpan) * 100);
                const width = Math.max(
                  0.6,
                  ((blk.endMinute - blk.startMinute) / ribbonSpan) * 100,
                );
                const isFocus = blk.kind === "focus";
                const bg = !isFocus
                  ? "bg-white/20 border-dashed border-white/45"
                  : blk.outcome === "abandoned"
                    ? "bg-white/15 border-white/25"
                    : blk.overtimeSec > 0
                      ? "bg-gradient-to-r from-[#34d399]/85 to-[#f5b942]/85 ribbon-overtime-stripes border-[#f5b942]/55"
                      : "bg-[#34d399]/80 border-[#34d399]/50";

                const tip = `${blk.taskTitle ?? blk.kind} · ${formatDuration(blk.activeSec + blk.overtimeSec)} (${blk.outcome})${
                  blk.qualityScore !== null ? ` · Quality ${Math.round(blk.qualityScore)}` : ""
                }`;

                return (
                  <Tooltip
                    key={blk.sessionId}
                    content={tip}
                    side="top"
                    wrapperClassName="absolute top-5 bottom-2"
                    wrapperStyle={{ left: `${left}%`, width: `${width}%` }}
                  >
                    <div
                      tabIndex={0}
                      aria-label={tip}
                      className={`w-full h-full rounded-md border transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-white/80 outline-none ${bg}`}
                    />
                  </Tooltip>
                );
              })}

              {data?.ribbon.flatMap((blk) =>
                blk.distractionTicks.map((tickMin, i) => {
                  const left = ((tickMin - ribbonStartMin) / ribbonSpan) * 100;
                  if (left < 0 || left > 100) return null;
                  const tip = `Distraction switch at ${formatMinutesOfDay(tickMin)}`;
                  return (
                    <Tooltip
                      key={`${blk.sessionId}-${i}`}
                      content={tip}
                      side="top"
                      wrapperClassName="absolute top-3.5 bottom-1.5 w-[6px] -ml-[2px] flex justify-center"
                      wrapperStyle={{ left: `${left}%` }}
                    >
                      <span
                        tabIndex={0}
                        aria-label={tip}
                        className="w-[2px] h-full bg-[var(--color-status-distracting)] outline-none"
                      />
                    </Tooltip>
                  );
                }),
              )}
            </div>
          </div>

          {/* Task Allocation + App Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-[20px] card-neutral space-y-3">
              <h2 className="text-sm font-medium text-white">Time by task</h2>
              {!data || data.taskAllocations.length === 0 ? (
                <p className="text-xs text-[var(--color-text-muted)] py-6 text-center">
                  No task segments recorded on this date.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {data.taskAllocations.map((t, i) => {
                    const ratio = Math.max(0, Math.min(1, t.percentage / 100));
                    return (
                      <div key={t.taskId ?? `unassigned-${i}`} className="space-y-1">
                        <div className="flex items-center justify-between text-xs gap-2">
                          <Tooltip content={t.title} side="top" wrapperClassName="min-w-0 flex-1">
                            <span className="block text-white/90 truncate">{t.title}</span>
                          </Tooltip>
                          <span className="text-[var(--color-text-secondary)] tabular-nums shrink-0">
                            {formatDuration(t.durationSec)} ({Math.round(t.percentage)}%)
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(t.percentage)}
                          aria-label={`${t.title}: ${Math.round(t.percentage)}%`}
                          className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden"
                        >
                          <div
                            className="w-full h-full bg-white rounded-full"
                            style={{
                              transform: `scaleX(${ratio.toFixed(4)})`,
                              transformOrigin: "left center",
                              transition: "transform 240ms var(--ease-out)",
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="p-4 rounded-[20px] card-neutral space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium text-white">App activity</h2>
                <span className="text-xs text-[var(--color-status-focus)] tabular-nums">
                  {data?.appBreakdown.totalTrackedSec
                    ? `${Math.round(data.appBreakdown.focusedPct)}% focused`
                    : "No app events"}
                </span>
              </div>
              {!data || data.appBreakdown.apps.length === 0 ? (
                <p className="text-xs text-[var(--color-text-muted)] py-6 text-center">
                  No foreground app activity logged.
                </p>
              ) : (
                <div className="space-y-2">
                  {data.appBreakdown.apps.slice(0, 7).map((app) => (
                    <div
                      key={`${app.appExe}:${app.appName}`}
                      className="flex items-center justify-between text-xs py-1 gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        {app.iconDataUri ? (
                          <img
                            src={app.iconDataUri}
                            alt=""
                            aria-hidden="true"
                            className="w-4 h-4 rounded-sm bg-white/[0.04] shrink-0 outline outline-1 -outline-offset-1 outline-white/12"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="w-4 h-4 rounded bg-white/10 text-[11px] flex items-center justify-center text-white/75 shrink-0"
                          >
                            {app.appName.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <Tooltip content={app.appName} side="top" wrapperClassName="min-w-0 flex-1">
                          <span className="block text-white/90 truncate">{app.appName}</span>
                        </Tooltip>
                        <span
                          className={`text-[11px] px-1.5 py-0.5 rounded capitalize shrink-0 ${
                            app.classification === "focused"
                              ? "text-[var(--color-status-focus)] bg-[#34d399]/10"
                              : app.classification === "distracting"
                                ? "text-[var(--color-status-distracting)] bg-[#f87171]/10"
                                : "text-[var(--color-text-secondary)] bg-white/[0.06]"
                          }`}
                        >
                          {app.classification}
                        </span>
                      </div>
                      <span className="text-[var(--color-text-secondary)] tabular-nums shrink-0">
                        {formatDuration(app.durationSec)} ({Math.round(app.percentage)}%)
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
