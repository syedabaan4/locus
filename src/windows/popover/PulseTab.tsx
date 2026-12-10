import { useEffect, useState } from "react";
import { ArrowUpRight, BarChart3, Sparkles } from "lucide-react";
import { EmptyState } from "../../components/ui/EmptyState";
import { api } from "../../lib/api";
import { formatDuration, todayDateStr } from "../../lib/format";
import type { DailyAnalytics, PatternAnalytics } from "../../lib/types";

interface PulseTabProps {
  onStartFocus: () => void;
}

export function PulseTab({ onStartFocus }: PulseTabProps) {
  const [daily, setDaily] = useState<DailyAnalytics | null>(null);
  const [patterns, setPatterns] = useState<PatternAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([api.getDailyView(todayDateStr()), api.getPatternsView()])
      .then(([d, p]) => {
        if (!active) return;
        setDaily(d);
        setPatterns(p);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div aria-busy="true" className="space-y-3 skeleton-shimmer">
        <span className="sr-only">Loading today&rsquo;s analytics</span>
        <div className="grid grid-cols-2 gap-2.5">
          <div className="h-20 rounded-2xl bg-white/[0.05]" />
          <div className="h-20 rounded-2xl bg-white/[0.05]" />
        </div>
        <div className="h-16 rounded-2xl bg-white/[0.05]" />
        <div className="h-10 rounded-xl bg-white/[0.05]" />
      </div>
    );
  }

  const total = daily?.totalFocusSec ?? 0;
  const deep = daily?.deepSec ?? 0;
  const totalHistorical = patterns?.totalFocusSessions ?? 0;

  if (total === 0 && totalHistorical === 0) {
    return (
      <EmptyState
        compact
        icon={<BarChart3 strokeWidth={1.75} className="w-4 h-4" />}
        title="No analytics data yet"
        description="Complete your first focus session to unlock Focus quality scores, deep work ratios, and personal patterns."
        actionLabel="Start focus"
        onAction={onStartFocus}
        secondaryLabel="Open dashboard"
        onSecondary={() => void api.openDashboard("daily")}
      />
    );
  }

  const deepPct = total > 0 ? Math.round((deep / total) * 100) : 0;

  const qualityDelta =
    daily?.avgQuality !== null &&
    daily?.avgQuality !== undefined &&
    daily?.weekdayBaselineQuality !== null &&
    daily?.weekdayBaselineQuality !== undefined
      ? Math.round((daily.avgQuality - daily.weekdayBaselineQuality) * 10) / 10
      : null;

  const topInsight = patterns?.insights[0];

  return (
    <div className="space-y-3">
      {/* Focus Quality + Deep Ratio */}
      <div className="grid grid-cols-2 gap-2.5">
        <div className="p-3.5 rounded-2xl bg-white/[0.05] border border-[var(--color-border-subtle)]">
          <div className="text-[11.5px] text-[var(--color-text-secondary)]">Focus quality</div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-2xl font-semibold text-white tabular-nums">
              {daily?.avgQuality !== null && daily?.avgQuality !== undefined
                ? Math.round(daily.avgQuality)
                : "—"}
            </span>
            <span className="text-xs text-[var(--color-text-muted)]">/100</span>
          </div>
          {qualityDelta !== null && (
            <div
              className={`mt-1 text-[11px] tabular-nums ${
                qualityDelta >= 0
                  ? "text-[var(--color-status-focus)]"
                  : "text-[var(--color-status-overtime)]"
              }`}
            >
              {qualityDelta >= 0 ? "+" : ""}
              {qualityDelta} vs weekday
            </div>
          )}
        </div>

        <div className="p-3.5 rounded-2xl bg-white/[0.05] border border-[var(--color-border-subtle)]">
          <div className="text-[11.5px] text-[var(--color-text-secondary)]">Deep work ratio</div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-2xl font-semibold text-white tabular-nums">
              {total > 0 ? `${deepPct}%` : "—"}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[var(--color-text-muted)] tabular-nums">
            {formatDuration(deep)} deep / {formatDuration(total)}
          </div>
        </div>
      </div>

      {/* Peak Window */}
      {patterns?.peakWindowLabel && (
        <div className="px-3.5 py-2.5 rounded-xl bg-white/[0.05] border border-[var(--color-border-subtle)] flex items-center justify-between text-xs">
          <span className="text-[var(--color-text-secondary)]">Peak circadian window</span>
          <span className="font-semibold text-white tabular-nums">
            {patterns.peakWindowLabel}
          </span>
        </div>
      )}

      {/* Top Actionable Insight */}
      {topInsight && (
        <div className="p-3.5 rounded-2xl bg-white/[0.04] border border-[var(--color-border-subtle)] space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-white">
              <Sparkles aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 text-white/80" />
              <span>{topInsight.title}</span>
            </span>
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-white/[0.08] text-white/80 tabular-nums">
              {topInsight.sampleSize} {topInsight.sampleSize === 1 ? "session" : "sessions"}
            </span>
          </div>
          <p className="text-[11.5px] text-[var(--color-text-secondary)] leading-relaxed">
            {topInsight.body}
          </p>
        </div>
      )}

      {/* Open Full Analytics */}
      <button
        type="button"
        onClick={() => void api.openDashboard("patterns")}
        className="btn-press w-full py-2.5 rounded-xl bg-white hover:bg-zinc-200 text-[#141416] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <span>Open analytics &amp; patterns</span>
        <ArrowUpRight aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
      </button>
    </div>
  );
}
