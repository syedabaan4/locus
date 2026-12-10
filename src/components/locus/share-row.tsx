import { Progress } from "@/components/ui/progress";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

interface ShareRowProps {
  label: string;
  durationSec: number;
  percentage: number;
  indicatorClassName?: string;
  muted?: boolean;
}

/** A labelled share-of-total row: name, duration, percent and a thin bar. */
export function ShareRow({ label, durationSec, percentage, indicatorClassName, muted }: ShareRowProps) {
  const pct = Math.max(0, Math.min(100, percentage));
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className={cn("min-w-0 truncate", muted ? "text-muted-foreground" : "text-foreground")} title={label}>
          {label}
        </span>
        <span className="shrink-0 text-muted-foreground tabular">
          {formatDuration(durationSec)}
          <span className="ml-2 inline-block w-9 text-right text-foreground">{Math.round(pct)}%</span>
        </span>
      </div>
      <Progress
        value={pct}
        aria-label={`${label}: ${Math.round(pct)}%`}
        className="h-1.5"
        indicatorClassName={indicatorClassName}
      />
    </div>
  );
}
