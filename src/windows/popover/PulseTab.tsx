import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, Play } from "lucide-react";
import { StateEmpty } from "@/components/locus/state-empty";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, onSessionsChanged } from "@/lib/api";
import { formatDuration, todayDateStr } from "@/lib/format";
import type { DailyAnalytics, PatternAnalytics } from "@/lib/types";

export function PulseTab({ onStartFocus }: { onStartFocus: () => void }) {
  const [daily, setDaily] = useState<DailyAnalytics | null>(null);
  const [patterns, setPatterns] = useState<PatternAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(() => {
    return Promise.all([api.getDailyView(todayDateStr()), api.getPatternsView()]).then(([d, p]) => {
      setDaily(d);
      setPatterns(p);
    });
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    Promise.all([api.getDailyView(todayDateStr()), api.getPatternsView()])
      .then(([d, p]) => {
        if (!active) return;
        setDaily(d);
        setPatterns(p);
      })
      .finally(() => active && setLoading(false));
    void onSessionsChanged(() => {
      if (active) void reload();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [reload]);

  if (loading) {
    return (
      <div aria-busy="true" className="space-y-3">
        <span className="sr-only">Loading insights</span>
        <div className="grid grid-cols-2 gap-4">
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
        <Skeleton className="h-20" />
      </div>
    );
  }

  const total = daily?.totalFocusSec ?? 0;
  const deep = daily?.deepSec ?? 0;
  if (total === 0 && (patterns?.totalFocusSessions ?? 0) === 0) {
    return (
      <StateEmpty
        compact
        title="No sessions yet"
        description="Insights appear after your first focus session."
      >
        <Button size="sm" onClick={onStartFocus}>
          <Play className="fill-current" />
          Start focus
        </Button>
      </StateEmpty>
    );
  }

  const deepPct = total > 0 ? Math.round((deep / total) * 100) : 0;
  const quality = daily?.avgQuality != null ? Math.round(daily.avgQuality) : null;
  const delta =
    daily?.avgQuality != null && daily.weekdayBaselineQuality != null
      ? Math.round(daily.avgQuality - daily.weekdayBaselineQuality)
      : null;
  const insight = patterns?.insights[0];

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 divide-x">
        <div className="space-y-1 pr-4">
          <dt className="text-xs text-muted-foreground">Focus quality</dt>
          <dd className="flex items-baseline gap-1">
            <span className="text-2xl font-semibold tracking-tight tabular">{quality ?? "—"}</span>
            <span className="text-xs text-muted-foreground">/ 100</span>
          </dd>
          {delta !== null && delta !== 0 && (
            <dd className={delta > 0 ? "text-xs text-focus tabular" : "text-xs text-overtime tabular"}>
              {delta > 0 ? "+" : "−"}
              {Math.abs(delta)} vs a typical day
            </dd>
          )}
        </div>
        <div className="space-y-1 pl-4">
          <dt className="text-xs text-muted-foreground">Deep work</dt>
          <dd className="flex items-baseline gap-1">
            <span className="text-2xl font-semibold tracking-tight tabular">{total > 0 ? deepPct : "—"}</span>
            {total > 0 && <span className="text-xs text-muted-foreground">%</span>}
          </dd>
          <dd className="text-xs text-muted-foreground tabular">
            {formatDuration(deep)} of {formatDuration(total)}
          </dd>
        </div>
      </dl>

      {(patterns?.peakWindowLabel || insight) && (
        <div className="space-y-3 border-t pt-4">
          {patterns?.peakWindowLabel && (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Peak hours</span>
              <span className="font-medium tabular">{patterns.peakWindowLabel}</span>
            </div>
          )}
          {insight && (
            <div className="space-y-1">
              <p className="flex items-baseline justify-between gap-3 text-sm font-medium">
                {insight.title}
                <span className="shrink-0 text-xs font-normal text-muted-foreground tabular">{insight.metricBadge}</span>
              </p>
              <p className="text-xs/relaxed text-muted-foreground">{insight.body}</p>
            </div>
          )}
        </div>
      )}

      <Button variant="secondary" className="w-full" onClick={() => void api.openDashboard("patterns")}>
        Open dashboard
        <ArrowUpRight />
      </Button>
    </div>
  );
}
