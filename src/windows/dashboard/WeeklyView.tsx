import { useEffect, useMemo, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, Target } from "lucide-react";
import type * as echarts from "echarts";
import { CHART_TOOLTIP_BASE, EChart } from "../../components/charts/EChart";
import { EmptyState } from "../../components/ui/EmptyState";
import { Tooltip } from "../../components/ui/Tooltip";
import { api } from "../../lib/api";
import {
  currentWeekStartStr,
  formatDuration,
  formatHumanWeekRange,
  shiftDateStr,
} from "../../lib/format";
import type { WeeklyAnalytics } from "../../lib/types";

export function WeeklyView() {
  const [weekStart, setWeekStart] = useState(() => currentWeekStartStr());
  const [data, setData] = useState<WeeklyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void api
      .getWeeklyView(weekStart)
      .then((res) => {
        if (active) setData(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [weekStart]);

  const stackOption = useMemo<echarts.EChartsOption>(() => {
    const days = data?.days ?? [];
    return {
      backgroundColor: "transparent",
      tooltip: {
        ...CHART_TOOLTIP_BASE,
        trigger: "axis",
      },
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: "#a6a6b0", fontSize: 11 },
      },
      grid: { left: 42, right: 42, top: 34, bottom: 26 },
      xAxis: {
        type: "category",
        data: days.map((d) => d.dayLabel),
        axisLine: { lineStyle: { color: "rgba(255,255,255,0.1)" } },
        axisLabel: { color: "#a6a6b0" },
      },
      yAxis: [
        {
          type: "value",
          name: "Minutes",
          nameTextStyle: { color: "#a6a6b0", fontSize: 11 },
          splitLine: { lineStyle: { color: "rgba(255,255,255,0.06)" } },
          axisLabel: { color: "#a6a6b0" },
        },
        {
          type: "value",
          name: "Quality",
          min: 0,
          max: 100,
          nameTextStyle: { color: "#a6a6b0", fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: "#a6a6b0" },
        },
      ],
      series: [
        {
          name: "Deep work (m)",
          type: "bar",
          stack: "focus",
          barWidth: 26,
          itemStyle: {
            color: "#34d399",
            borderColor: "#161618",
            borderWidth: 1.5,
            borderRadius: [0, 0, 4, 4],
          },
          data: days.map((d) => Math.round(d.deepSec / 60)),
        },
        {
          name: "Fragmented (m)",
          type: "bar",
          stack: "focus",
          barWidth: 26,
          itemStyle: {
            color: "rgba(255,255,255,0.22)",
            borderColor: "#161618",
            borderWidth: 1.5,
            borderRadius: [4, 4, 0, 0],
          },
          data: days.map((d) => Math.round(d.fragmentedSec / 60)),
        },
        {
          name: "Quality score",
          type: "line",
          yAxisIndex: 1,
          smooth: true,
          symbol: "circle",
          symbolSize: 7,
          itemStyle: { color: "#f5b942" },
          lineStyle: { width: 2, color: "#f5b942" },
          data: days.map((d) => d.avgQuality),
        },
      ],
    };
  }, [data]);

  const calibrationOption = useMemo<echarts.EChartsOption>(() => {
    const items = (data?.calibration ?? []).slice(0, 8);
    return {
      backgroundColor: "transparent",
      tooltip: {
        ...CHART_TOOLTIP_BASE,
        trigger: "axis",
      },
      legend: { top: 0, right: 0, textStyle: { color: "#a6a6b0", fontSize: 11 } },
      grid: { left: 110, right: 20, top: 30, bottom: 24 },
      xAxis: {
        type: "value",
        splitLine: { lineStyle: { color: "rgba(255,255,255,0.06)" } },
        axisLabel: { color: "#a6a6b0", formatter: "{value}m" },
      },
      yAxis: {
        type: "category",
        data: items.map((t) => (t.title.length > 18 ? `${t.title.slice(0, 17)}…` : t.title)),
        axisLabel: { color: "#d4d4d8", fontSize: 11 },
      },
      series: [
        {
          name: "Estimated",
          type: "bar",
          itemStyle: { color: "rgba(255,255,255,0.22)", borderRadius: 4 },
          data: items.map((t) => Math.round(t.estimatedSec / 60)),
        },
        {
          name: "Actual",
          type: "bar",
          itemStyle: { color: "#f4f4f5", borderRadius: 4 },
          data: items.map((t) => Math.round(t.actualSec / 60)),
        },
      ],
    };
  }, [data]);

  const bi = data?.breakImpact;
  const isEmpty = !loading && data !== null && data.totalFocusSec === 0;
  const isCurrentWeek = weekStart >= currentWeekStartStr();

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
        setWeekStart((w) => shiftDateStr(w, -7));
      } else if (e.key === "]" && !isCurrentWeek) {
        e.preventDefault();
        setWeekStart((w) => shiftDateStr(w, 7));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isCurrentWeek]);

  const peakDay = useMemo(() => {
    if (!data?.days.length) return null;
    return data.days.reduce((best, cur) =>
      cur.deepSec + cur.fragmentedSec > best.deepSec + best.fragmentedSec ? cur : best,
    );
  }, [data]);

  const stackChartSummary = data
    ? `Weekly focus bar chart: ${formatDuration(data.totalFocusSec)} total, ${formatDuration(data.totalDeepSec)} deep work${
        data.avgQuality !== null ? `, average quality ${Math.round(data.avgQuality)} out of 100` : ""
      }${peakDay && peakDay.deepSec + peakDay.fragmentedSec > 0 ? `, peak day ${peakDay.dayLabel}` : ""}.`
    : "Weekly deep versus fragmented focus chart";

  const calibrationChartSummary = data
    ? `Task estimation bar chart comparing ${data.calibration.length} estimated tasks${
        data.avgEstimationRatio !== null
          ? `, average actual-to-estimated ratio ${data.avgEstimationRatio.toFixed(2)} times`
          : ""
      }.`
    : "Estimated versus actual task effort chart";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Weekly review</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)]">
            Deep vs. fragmented hours, task estimation accuracy, and break recovery impact
          </p>
        </div>

        <div className="flex items-center gap-1.5 bg-white/[0.04] border border-[var(--color-border-subtle)] rounded-xl p-1">
          <Tooltip content="Previous week" shortcut="[" side="bottom">
            <button
              type="button"
              aria-label="Previous week"
              onClick={() => setWeekStart((w) => shiftDateStr(w, -7))}
              className="btn-press-icon w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/[0.07] text-zinc-300 cursor-pointer"
            >
              <ChevronLeft aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
            </button>
          </Tooltip>
          <span className="px-2.5 text-xs font-medium text-zinc-200 tabular-nums">
            {data ? formatHumanWeekRange(data.weekStart, data.weekEnd) : formatHumanWeekRange(weekStart, shiftDateStr(weekStart, 6))}
          </span>
          <Tooltip content="Next week" shortcut="]" side="bottom" align="right">
            <button
              type="button"
              aria-label="Next week"
              onClick={() => setWeekStart((w) => shiftDateStr(w, 7))}
              disabled={isCurrentWeek}
              className="btn-press-icon w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/[0.07] text-zinc-300 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>
      </div>

      {loading ? (
        <div aria-busy="true" className="space-y-4 skeleton-shimmer">
          <span className="sr-only">Loading weekly analytics</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-24 rounded-[20px] bg-white/[0.04]" />
            ))}
          </div>
          <div className="h-64 rounded-[20px] bg-white/[0.04]" />
        </div>
      ) : isEmpty ? (
        <EmptyState
          icon={<Calendar strokeWidth={1.75} className="w-5 h-5" />}
          title="No focus sessions this week"
          description="Weekly analytics breaks down unbroken deep work (≥20m) vs. fragmented blocks, measures task estimate accuracy, and compares quality after taking vs. skipping breaks."
          actionLabel="Start a focus session"
          onAction={() => void api.startFocus()}
          secondaryLabel={weekStart !== currentWeekStartStr() ? "Current week" : undefined}
          onSecondary={
            weekStart !== currentWeekStartStr()
              ? () => setWeekStart(currentWeekStartStr())
              : undefined
          }
        />
      ) : (
        <>
          {/* Summary Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Weekly focus</div>
              <div className="mt-1 text-2xl font-semibold text-white tabular-nums">
                {formatDuration(data?.totalFocusSec ?? 0)}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-status-focus)] tabular-nums">
                {formatDuration(data?.totalDeepSec ?? 0)} deep work
              </div>
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Avg quality</div>
              <div className="mt-1 text-2xl font-semibold text-white tabular-nums">
                {data?.avgQuality !== null && data?.avgQuality !== undefined
                  ? `${Math.round(data.avgQuality)} / 100`
                  : "—"}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">Across active days</div>
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">
                Estimation calibration
              </div>
              <div className="mt-1 text-2xl font-semibold text-white tabular-nums">
                {data?.avgEstimationRatio !== null && data?.avgEstimationRatio !== undefined
                  ? `${data.avgEstimationRatio.toFixed(2)}×`
                  : "—"}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                {data?.avgEstimationRatio
                  ? data.avgEstimationRatio > 1.1
                    ? "Tasks take longer than planned"
                    : "Well calibrated"
                  : "Add ~estimates to tasks"}
              </div>
            </div>

            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Break recovery effect</div>
              <div className="mt-1 text-2xl font-semibold text-[var(--color-status-overtime)] tabular-nums">
                {bi?.deltaPoints !== null && bi?.deltaPoints !== undefined
                  ? `${bi.deltaPoints >= 0 ? "+" : ""}${bi.deltaPoints} pts`
                  : "—"}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                {bi && bi.afterBreakCount > 0 && bi.skippedBreakCount > 0
                  ? `${Math.round(bi.afterBreakAvgQuality ?? 0)} after break vs. ${Math.round(
                      bi.skippedBreakAvgQuality ?? 0,
                    )} skipped`
                  : "Need break & skip samples"}
              </div>
            </div>
          </div>

          {/* Main Stacked Chart */}
          <div className="p-4 rounded-[20px] card-neutral">
            <h2 className="text-sm font-medium text-white mb-2">
              Deep vs. fragmented focus &amp; quality trend
            </h2>
            <EChart
              option={stackOption}
              height={270}
              ariaLabel={stackChartSummary}
            />
          </div>

          {/* Calibration */}
          <div className="p-4 rounded-[20px] card-neutral space-y-3">
            <h2 className="text-sm font-medium text-white">Estimated vs. actual task effort</h2>
            {!data || data.calibration.length === 0 ? (
              <EmptyState
                compact
                icon={<Target strokeWidth={1.75} className="w-4 h-4" />}
                title="No estimated tasks tracked yet"
                description="Add estimates like 'Design schema ~2' or '~45m' in Tasks to see estimation accuracy."
              />
            ) : (
              <EChart
                option={calibrationOption}
                height={220}
                ariaLabel={calibrationChartSummary}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
