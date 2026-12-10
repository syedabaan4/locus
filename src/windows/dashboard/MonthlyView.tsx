import { useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import type * as echarts from "echarts";
import { CHART_TOOLTIP_BASE, EChart } from "../../components/charts/EChart";
import { EmptyState } from "../../components/ui/EmptyState";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Tooltip } from "../../components/ui/Tooltip";
import { api } from "../../lib/api";
import {
  currentYearMonth,
  formatDuration,
  formatHumanDate,
  formatHumanMonth,
  getMonthLeadingBlankCount,
  shiftYearMonth,
} from "../../lib/format";
import type { MonthlyAnalytics } from "../../lib/types";

export function MonthlyView() {
  const [yearMonth, setYearMonth] = useState(currentYearMonth);
  const [metric, setMetric] = useState<"deep" | "total" | "quality">("deep");
  const [data, setData] = useState<MonthlyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void api
      .getMonthlyView(yearMonth)
      .then((res) => {
        if (active) setData(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [yearMonth]);

  const trendOption = useMemo<echarts.EChartsOption>(() => {
    const days = data?.days ?? [];
    return {
      backgroundColor: "transparent",
      tooltip: {
        ...CHART_TOOLTIP_BASE,
        trigger: "axis",
      },
      legend: { top: 0, right: 0, textStyle: { color: "#a6a6b0", fontSize: 11 } },
      grid: { left: 42, right: 42, top: 32, bottom: 26 },
      xAxis: {
        type: "category",
        data: days.map((d) => d.date.slice(8)),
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
          name: "7d Quality",
          min: 0,
          max: 100,
          nameTextStyle: { color: "#a6a6b0", fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: "#a6a6b0" },
        },
      ],
      series: [
        {
          name: "Daily focus (m)",
          type: "bar",
          itemStyle: { color: "rgba(255,255,255,0.2)", borderRadius: [3, 3, 0, 0] },
          data: days.map((d) => Math.round(d.focusSec / 60)),
        },
        {
          name: "7-day avg (m)",
          type: "line",
          smooth: true,
          symbol: "none",
          lineStyle: { width: 2.5, color: "#34d399" },
          data: days.map((d) => Math.round(d.rolling7dFocusSec / 60)),
        },
        {
          name: "7-day quality",
          type: "line",
          yAxisIndex: 1,
          smooth: true,
          symbol: "none",
          lineStyle: { width: 2, type: "dashed", color: "#f5b942" },
          data: days.map((d) => d.rolling7dQuality),
        },
      ],
    };
  }, [data]);

  const maxDayMetric = useMemo(() => {
    if (!data) return 1;
    if (metric === "quality") return 100;
    return Math.max(
      1,
      ...data.days.map((d) => (metric === "deep" ? d.deepSec : d.focusSec)),
    );
  }, [data, metric]);

  const isEmpty = !loading && data !== null && data.totalFocusSec === 0;
  const isCurrentMonth = yearMonth >= currentYearMonth();

  const humanMonth = formatHumanMonth(yearMonth);
  const leadingBlanks = getMonthLeadingBlankCount(yearMonth);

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
        setYearMonth((ym) => shiftYearMonth(ym, -1));
      } else if (e.key === "]" && !isCurrentMonth) {
        e.preventDefault();
        setYearMonth((ym) => shiftYearMonth(ym, 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isCurrentMonth]);

  const trendSummary = data
    ? `${humanMonth} focus trajectory chart: ${formatDuration(data.totalFocusSec)} total across ${data.activeDays} of ${data.days.length} days, ${formatDuration(data.totalDeepSec)} deep work${
        data.avgQuality !== null ? `, average quality ${Math.round(data.avgQuality)} out of 100` : ""
      }.`
    : "Monthly focus volume and quality trend chart";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Monthly trajectory</h1>
          <p className="text-[13px] text-[var(--color-text-secondary)]">
            Intensity heatmap, 7-day rolling trajectory, and focus allocation
          </p>
        </div>

        <div className="flex items-center gap-1.5 bg-white/[0.04] border border-[var(--color-border-subtle)] rounded-xl p-1">
          <Tooltip content="Previous month" shortcut="[" side="bottom">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => setYearMonth((ym) => shiftYearMonth(ym, -1))}
              className="btn-press-icon w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/[0.07] text-zinc-300 cursor-pointer"
            >
              <ChevronLeft aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
            </button>
          </Tooltip>
          <span className="px-2.5 text-xs font-medium text-zinc-200 tabular-nums">
            {humanMonth}
          </span>
          <Tooltip content="Next month" shortcut="]" side="bottom" align="right">
            <button
              type="button"
              aria-label="Next month"
              onClick={() => setYearMonth((ym) => shiftYearMonth(ym, 1))}
              disabled={isCurrentMonth}
              className="btn-press-icon w-7 h-7 flex items-center justify-center rounded-lg hover:bg-white/[0.07] text-zinc-300 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>
      </div>

      {loading ? (
        <div aria-busy="true" className="space-y-4 skeleton-shimmer">
          <span className="sr-only">Loading monthly analytics</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-24 rounded-[20px] bg-white/[0.04]" />
            ))}
          </div>
          <div className="h-64 rounded-[20px] bg-white/[0.04]" />
        </div>
      ) : isEmpty ? (
        <EmptyState
          icon={<CalendarDays strokeWidth={1.75} className="w-5 h-5" />}
          title={`No sessions recorded in ${humanMonth}`}
          description="Monthly view maps the daily focus intensity heatmap alongside a 7-day rolling trajectory for volume and Focus quality."
          actionLabel="Start a focus session"
          onAction={() => void api.startFocus()}
          secondaryLabel={yearMonth !== currentYearMonth() ? "Current month" : undefined}
          onSecondary={
            yearMonth !== currentYearMonth() ? () => setYearMonth(currentYearMonth()) : undefined
          }
        />
      ) : (
        <>
          {/* KPI Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Monthly focus</div>
              <div className="mt-1 text-2xl font-semibold text-white tabular-nums">
                {formatDuration(data?.totalFocusSec ?? 0)}
              </div>
            </div>
            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Deep work total</div>
              <div className="mt-1 text-2xl font-semibold text-[var(--color-status-focus)] tabular-nums">
                {formatDuration(data?.totalDeepSec ?? 0)}
              </div>
            </div>
            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Active days</div>
              <div className="mt-1 text-2xl font-semibold text-white tabular-nums">
                {data?.activeDays ?? 0} / {data?.days.length ?? 30}
              </div>
            </div>
            <div className="p-4 rounded-[20px] card-neutral">
              <div className="text-xs text-[var(--color-text-secondary)]">Avg quality</div>
              <div className="mt-1 text-2xl font-semibold text-[var(--color-status-overtime)] tabular-nums">
                {data?.avgQuality !== null && data?.avgQuality !== undefined
                  ? `${Math.round(data.avgQuality)} / 100`
                  : "—"}
              </div>
            </div>
          </div>

          {/* Calendar Grid */}
          <div className="p-4 rounded-[20px] card-neutral space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <h2 className="text-sm font-medium text-zinc-100">Daily intensity calendar</h2>
                <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-muted)]">
                  <span>Less</span>
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-sm border border-white/[0.08]"
                    style={{ backgroundColor: "rgba(255,255,255,0.02)" }}
                  />
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-sm border border-white/[0.08]"
                    style={{ backgroundColor: "rgba(52, 211, 153, 0.12)" }}
                  />
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-sm border border-white/[0.08]"
                    style={{ backgroundColor: "rgba(52, 211, 153, 0.22)" }}
                  />
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-sm border border-white/[0.08]"
                    style={{ backgroundColor: "rgba(52, 211, 153, 0.34)" }}
                  />
                  <span>More</span>
                </div>
              </div>
              <SegmentedControl
                ariaLabel="Calendar intensity metric"
                size="sm"
                value={metric}
                onChange={setMetric}
                options={[
                  { value: "deep", label: "Deep time" },
                  { value: "total", label: "Total time" },
                  { value: "quality", label: "Quality" },
                ]}
              />
            </div>

            <div className="grid grid-cols-7 gap-2 text-[11px] font-medium text-[var(--color-text-muted)] text-center">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((dayName) => (
                <div key={dayName}>{dayName}</div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-2">
              {Array.from({ length: leadingBlanks }).map((_, idx) => (
                <div key={`blank-${idx}`} aria-hidden="true" />
              ))}
              {data?.days.map((d) => {
                const val =
                  metric === "quality"
                    ? (d.avgQuality ?? 0)
                    : metric === "deep"
                      ? d.deepSec
                      : d.focusSec;
                const intensity = val > 0 ? Math.max(0.18, Math.min(1, val / maxDayMetric)) : 0;
                const labelDate = formatHumanDate(d.date);
                const dayTip =
                  d.focusSec > 0
                    ? `${labelDate}: ${formatDuration(d.focusSec)} total, ${formatDuration(d.deepSec)} deep${
                        d.avgQuality !== null ? `, Quality ${Math.round(d.avgQuality)}` : ""
                      }`
                    : `${labelDate}: No focus sessions`;

                return (
                  <Tooltip key={d.date} content={dayTip} side="top" wrapperClassName="block">
                    <div
                      tabIndex={0}
                      aria-label={dayTip}
                      className="hover-lift-subtle p-2 rounded-xl border border-white/[0.08] hover:border-white/[0.2] flex flex-col justify-between h-14 outline-none"
                      style={{
                        backgroundColor:
                          intensity > 0
                            ? `rgba(52, 211, 153, ${(intensity * 0.34).toFixed(2)})`
                            : "rgba(255,255,255,0.02)",
                      }}
                    >
                      <span className="text-[11px] text-[var(--color-text-secondary)] tabular-nums">
                        {d.date.slice(8)}
                      </span>
                      <span className="text-[11px] font-medium text-zinc-100 tabular-nums">
                        {val > 0
                          ? metric === "quality"
                            ? `${Math.round(val)}`
                            : formatDuration(val)
                          : ""}
                      </span>
                    </div>
                  </Tooltip>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 p-4 rounded-[20px] card-neutral">
              <h2 className="text-sm font-medium text-white mb-2">
                7-day rolling volume &amp; quality trend
              </h2>
              <EChart
                option={trendOption}
                height={240}
                ariaLabel={trendSummary}
              />
            </div>

            <div className="p-4 rounded-[20px] card-neutral space-y-3">
              <h2 className="text-sm font-medium text-white">Focus distribution</h2>
              {!data || data.tagShares.length === 0 ? (
                <p className="text-xs text-[var(--color-text-muted)] py-8 text-center">
                  No task activity yet.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {data.tagShares.map((s) => {
                    const ratio = Math.max(0, Math.min(1, s.percentage / 100));
                    return (
                      <div key={s.label} className="space-y-1">
                        <div className="flex items-center justify-between text-xs gap-2">
                          <Tooltip content={s.label} side="top" wrapperClassName="min-w-0 flex-1">
                            <span className="block text-white/90 truncate">{s.label}</span>
                          </Tooltip>
                          <span className="text-[var(--color-text-secondary)] tabular-nums shrink-0">
                            {formatDuration(s.durationSec)} ({Math.round(s.percentage)}%)
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(s.percentage)}
                          aria-label={`${s.label}: ${Math.round(s.percentage)}%`}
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
          </div>
        </>
      )}
    </div>
  );
}
