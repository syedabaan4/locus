import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Clock, Compass, Flame, Info, Sparkles, Sun } from "lucide-react";
import type * as echarts from "echarts";
import { CHART_TOOLTIP_BASE, EChart } from "../../components/charts/EChart";
import { EmptyState } from "../../components/ui/EmptyState";
import { Tooltip } from "../../components/ui/Tooltip";
import { api } from "../../lib/api";
import { formatDuration } from "../../lib/format";
import type { PatternAnalytics } from "../../lib/types";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function PatternsView() {
  const [data, setData] = useState<PatternAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void api
      .getPatternsView()
      .then((res) => {
        if (active) setData(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const circadianOption = useMemo<echarts.EChartsOption>(() => {
    const cells = data?.circadianMatrix ?? [];
    const points = cells.map((c) => [
      c.hour,
      c.dow,
      c.avgQuality !== null ? Math.round(c.avgQuality) : c.sessionCount > 0 ? 75 : 0,
      c.sessionCount,
      Math.round(c.totalFocusSec / 60),
    ]);

    return {
      backgroundColor: "transparent",
      tooltip: {
        ...CHART_TOOLTIP_BASE,
        position: "top",
        formatter: (params: unknown) => {
          const p = params as { value: [number, number, number, number, number] };
          const [hr, dow, q, cnt, mins] = p.value;
          if (cnt === 0) return `${DAY_NAMES[dow]} ${String(hr).padStart(2, "0")}:00 — No sessions`;
          return `${DAY_NAMES[dow]} ${String(hr).padStart(2, "0")}:00<br/>Sessions: ${cnt} (${mins}m)<br/>Avg Quality: ${q}/100`;
        },
      },
      grid: { left: 44, right: 16, top: 14, bottom: 28 },
      xAxis: {
        type: "category",
        data: Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}`),
        axisLabel: { color: "#a6a6b0", fontSize: 11 },
        splitArea: { show: false },
      },
      yAxis: {
        type: "category",
        data: DAY_NAMES,
        inverse: true,
        axisLabel: { color: "#d4d4d8", fontSize: 11 },
      },
      visualMap: {
        min: 0,
        max: 100,
        show: false,
        inRange: {
          color: ["#1e1e21", "#16503a", "#269b6c", "#34d399"],
        },
      },
      series: [
        {
          name: "Focus Quality",
          type: "heatmap",
          data: points,
          itemStyle: {
            borderRadius: 4,
            borderColor: "#161618",
            borderWidth: 3,
          },
        },
      ],
    };
  }, [data]);

  const survivalOption = useMemo<echarts.EChartsOption>(() => {
    const curve = data?.survivalCurve ?? [];
    const cliffMin = data?.naturalCliffMin ?? null;
    const hasCliffPoint = cliffMin !== null && curve.some((c) => c.minute === cliffMin);
    return {
      backgroundColor: "transparent",
      tooltip: {
        ...CHART_TOOLTIP_BASE,
        trigger: "axis",
        formatter: (params: unknown) => {
          const arr = params as Array<{ dataIndex: number }>;
          const pt = curve[arr[0]?.dataIndex ?? 0];
          if (!pt) return "";
          return `Minute ${pt.minute}<br/>Unbroken survival: ${Math.round(pt.survivalProb * 100)}%<br/>Sessions reaching min ${pt.minute}: ${pt.atRiskCount}`;
        },
      },
      grid: { left: 44, right: 16, top: 24, bottom: 28 },
      xAxis: {
        type: "category",
        data: curve.map((c) => `${c.minute}m`),
        axisLabel: { color: "#a6a6b0", fontSize: 11 },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: { color: "#a6a6b0", fontSize: 11, formatter: "{value}%" },
        splitLine: { lineStyle: { color: "rgba(255,255,255,0.06)" } },
      },
      series: [
        {
          name: "Focus Survival",
          type: "line",
          step: "end",
          symbol: "none",
          lineStyle: { color: "#f4f4f5", width: 2.5 },
          areaStyle: { color: "rgba(255,255,255,0.09)" },
          data: curve.map((c) => Math.round(c.survivalProb * 100)),
          markLine: hasCliffPoint
            ? {
                symbol: "none",
                silent: true,
                lineStyle: { color: "#f5b942", type: "dashed", width: 1.5 },
                label: {
                  show: true,
                  position: "insideEndTop",
                  formatter: `Drop-off · ${cliffMin}m`,
                  color: "#f5b942",
                  fontSize: 11,
                },
                data: [{ xAxis: `${cliffMin}m` }],
              }
            : undefined,
        },
      ],
    };
  }, [data]);

  const weekdayOption = useMemo<echarts.EChartsOption>(() => {
    const fps = data?.dayFingerprints ?? [];
    return {
      backgroundColor: "transparent",
      tooltip: {
        ...CHART_TOOLTIP_BASE,
        trigger: "axis",
      },
      grid: { left: 42, right: 16, top: 20, bottom: 26 },
      xAxis: {
        type: "category",
        data: fps.map((f) => f.dayName),
        axisLabel: { color: "#d4d4d8" },
      },
      yAxis: {
        type: "value",
        name: "Avg deep (m)",
        nameTextStyle: { color: "#a6a6b0", fontSize: 11 },
        splitLine: { lineStyle: { color: "rgba(255,255,255,0.06)" } },
        axisLabel: { color: "#a6a6b0" },
      },
      series: [
        {
          name: "Avg deep minutes",
          type: "bar",
          barWidth: 26,
          itemStyle: { color: "#34d399", borderRadius: [6, 6, 0, 0] },
          data: fps.map((f) => Math.round(f.avgDeepSec / 60)),
        },
      ],
    };
  }, [data]);

  const isEmpty = !loading && data !== null && data.totalFocusSessions === 0;

  const strongestDay = useMemo(() => {
    if (!data?.dayFingerprints.length) return null;
    return data.dayFingerprints.reduce((best, cur) =>
      cur.avgDeepSec > best.avgDeepSec ? cur : best,
    );
  }, [data]);

  const circadianAriaLabel = data
    ? `Circadian focus heatmap across 7 days and 24 hours.${
        data.peakWindowLabel ? ` Peak window ${data.peakWindowLabel}.` : ""
      }${data.slumpWindowLabel ? ` Slump window ${data.slumpWindowLabel}.` : ""}`
    : "Circadian focus heatmap showing average Focus quality by day of week and hour";

  const survivalAriaLabel = data
    ? `Session survival step curve from minute 1 to 90. Median session ${formatDuration(
        data.medianSessionSec,
      )}.${data.naturalCliffMin ? ` Natural focus drop-off near minute ${data.naturalCliffMin}.` : ""}`
    : "Step chart showing probability of unbroken focus across minutes 1 to 90";

  const weekdayAriaLabel =
    strongestDay && strongestDay.avgDeepSec > 0
      ? `Bar chart of average deep work by weekday. Strongest weekday is ${strongestDay.dayName} averaging ${formatDuration(
          strongestDay.avgDeepSec,
        )}.`
      : "Bar chart of average deep work minutes by weekday";

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-zinc-100">Personal focus patterns</h1>
        <p className="text-[13px] text-[var(--color-text-secondary)]">
          Circadian peak windows, natural endurance curve, productive days, and distraction triggers
        </p>
      </div>

      {loading ? (
        <div aria-busy="true" className="space-y-4 skeleton-shimmer">
          <span className="sr-only">Loading personal focus patterns</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-24 rounded-[20px] bg-white/[0.04]" />
            ))}
          </div>
          <div className="h-64 rounded-[20px] bg-white/[0.04]" />
        </div>
      ) : isEmpty ? (
        <EmptyState
          icon={<Compass strokeWidth={1.75} className="w-5 h-5" />}
          title={`Building your focus profile (0 / ${data?.minSessionsRequired ?? 10} sessions)`}
          description="Locus waits until it observes real sessions before claiming peak hours, optimal cadence, or distraction triggers — no vanity charts or guesswork."
          actionLabel="Start first session"
          onAction={() => void api.startFocus()}
        >
          <div className="max-w-xl mx-auto space-y-4">
            <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
              <div className="h-full w-0 bg-white rounded-full" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left">
              {[
                ["Circadian focus matrix", "Pinpoints your highest-quality 2-hour windows across the week."],
                ["Session survival curve", "Finds the exact minute your unbroken focus naturally drops off."],
                ["Productive days fingerprint", "Compares deep output by weekday and early vs. late start times."],
                ["Distraction trigger map", "Identifies which apps precede pauses and session abandonments."],
              ].map(([title, desc]) => (
                <div
                  key={title}
                  className="p-3 rounded-xl bg-white/[0.03] border border-[var(--color-border-subtle)]"
                >
                  <div className="text-xs font-medium text-white/90">{title}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--color-text-secondary)] leading-relaxed">
                    {desc}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </EmptyState>
      ) : (
        <>
          {/* Insight Digest Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {data?.insights.map((card) => (
              <div
                key={card.id}
                className={`p-4 rounded-[20px] border space-y-1.5 ${
                  card.confidence === "calibrating"
                    ? "bg-[#f5b942]/[0.06] border-[#f5b942]/30"
                    : "card-neutral"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Sparkles aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 text-white/80 shrink-0" />
                    <span>{card.title}</span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] font-medium text-white/85 tabular-nums shrink-0">
                    {card.metricBadge} · {card.sampleSize}{" "}
                    {card.sampleSize === 1 ? "session" : "sessions"}
                  </span>
                </div>
                <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed">
                  {card.body}
                </p>
              </div>
            ))}
          </div>

          {/* Core Metric Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)] flex items-center gap-1.5">
                <Sun aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 text-[var(--color-status-focus)]" />
                <span>Peak hours</span>
              </div>
              <div className="mt-1 text-xl font-semibold text-[var(--color-status-focus)] tabular-nums">
                {data?.peakWindowLabel ?? "Calibrating"}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                {data?.slumpWindowLabel ? `Slump: ${data.slumpWindowLabel}` : "Need ≥10 sessions"}
              </div>
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)] flex items-center gap-1.5">
                <Clock aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 text-white/75" />
                <span>Typical / strong session</span>
                <Tooltip
                  content="Median (50%) and upper-quartile (75%) focus session durations"
                  side="top"
                >
                  <button
                    type="button"
                    aria-label="Session duration percentiles explanation"
                    className="inline-flex items-center justify-center rounded text-[var(--color-text-muted)] hover:text-white cursor-help"
                  >
                    <Info aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                  </button>
                </Tooltip>
              </div>
              <div className="mt-1 text-xl font-semibold text-white tabular-nums">
                {data ? `${formatDuration(data.medianSessionSec)} / ${formatDuration(data.p75SessionSec)}` : "—"}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                Avg {formatDuration(data?.avgSessionSec ?? 0)}
              </div>
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)] flex items-center gap-1.5">
                <Flame aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 text-[var(--color-status-overtime)]" />
                <span>Optimal cadence</span>
              </div>
              <div className="mt-1 text-xl font-semibold text-[var(--color-status-overtime)] tabular-nums">
                {data?.recommendedFocusMin
                  ? `${data.recommendedFocusMin}m / ${data.recommendedBreakMin}m`
                  : "Calibrating"}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                {data?.naturalCliffMin
                  ? `Focus cliff near min ${data.naturalCliffMin}`
                  : "Derived from survival curve"}
              </div>
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Start-time leverage</div>
              <div className="mt-1 text-xl font-semibold text-white tabular-nums">
                {data?.earlyStartAvgDeepSec ? formatDuration(data.earlyStartAvgDeepSec) : "—"}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                {data?.lateStartAvgDeepSec
                  ? `vs. ${formatDuration(data.lateStartAvgDeepSec)} when starting ≥11:00`
                  : "Deep work when starting ≤09:30"}
              </div>
            </div>
          </div>

          {/* Circadian Heatmap */}
          <div className="p-4 rounded-[20px] card-neutral">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="text-sm font-medium text-white mb-0.5">
                  Circadian focus matrix (day × hour)
                </h2>
                <p className="text-[11px] text-[var(--color-text-secondary)]">
                  Higher-intensity cells show hours with stronger average Focus quality and completion consistency.
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-muted)] shrink-0">
                <span>Low</span>
                <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-[#1e1e21] border border-white/[0.08]" />
                <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-[#16503a] border border-white/[0.08]" />
                <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-[#269b6c] border border-white/[0.08]" />
                <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-[#34d399] border border-white/[0.08]" />
                <span>High quality</span>
              </div>
            </div>
            <EChart
              option={circadianOption}
              height={240}
              ariaLabel={circadianAriaLabel}
            />
          </div>

          {/* Survival Curve + Productive Days */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-[20px] card-neutral">
              <h2 className="text-sm font-medium text-white mb-1">
                Session survival curve (drop-off probability)
              </h2>
              <p className="text-[11px] text-[var(--color-text-secondary)] mb-2 flex items-center gap-1.5">
                <span>How often focus stays unbroken from minute 1 to 90</span>
                <Tooltip
                  content="Uses survival analysis (Kaplan–Meier) so short sessions do not skew the curve"
                  side="top"
                >
                  <button
                    type="button"
                    aria-label="Session survival calculation method"
                    className="inline-flex items-center justify-center rounded text-[var(--color-text-muted)] hover:text-white cursor-help"
                  >
                    <Info aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                  </button>
                </Tooltip>
              </p>
              {!data || data.survivalCurve.length === 0 ? (
                <p className="text-xs text-[var(--color-text-muted)] py-14 text-center">
                  No focus sessions yet.
                </p>
              ) : (
                <EChart
                  option={survivalOption}
                  height={220}
                  ariaLabel={survivalAriaLabel}
                />
              )}
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <h2 className="text-sm font-medium text-white mb-1">
                Productive days fingerprint
              </h2>
              <p className="text-[11px] text-[var(--color-text-secondary)] mb-2">
                Average deep work minutes logged per active weekday
              </p>
              <EChart
                option={weekdayOption}
                height={220}
                ariaLabel={weekdayAriaLabel}
              />
            </div>
          </div>

          {/* Distraction Triggers */}
          <div className="p-4 rounded-[20px] card-neutral space-y-3">
            <div className="flex items-center gap-2">
              <AlertTriangle aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-[var(--color-status-distracting)]" />
              <h2 className="text-sm font-medium text-white">Distraction trigger map</h2>
            </div>
            {!data || data.distractionTriggers.length === 0 ? (
              <p className="text-xs text-[var(--color-text-muted)]">
                No distraction triggers observed in interrupted or paused sessions.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {data.distractionTriggers.map((tr) => (
                  <div
                    key={tr.appExe}
                    className="p-3 rounded-xl bg-[#f87171]/[0.07] border border-[#f87171]/25 flex items-center justify-between"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="text-xs font-medium text-white truncate">{tr.appName}</div>
                      <div className="text-[11px] text-[var(--color-text-secondary)]">
                        {tr.peakHour !== null
                          ? `Peak around ${String(tr.peakHour).padStart(2, "0")}:00`
                          : "Observed mid-session"}
                      </div>
                    </div>
                    <span className="text-sm font-semibold text-[var(--color-status-distracting)] tabular-nums shrink-0">
                      {tr.triggerCount}×
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
