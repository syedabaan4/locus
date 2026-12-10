import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

export function SplitBar({
  summary,
}: {
  summary: { totalTrackedSec: number; focusedSec: number; neutralSec: number; distractingSec: number };
}) {
  const t = Math.max(1, summary.totalTrackedSec);
  const parts = [
    { key: "Focused", sec: summary.focusedSec, cls: "bg-focus" },
    { key: "Neutral", sec: summary.neutralSec, cls: "bg-muted-foreground/45" },
    { key: "Distracting", sec: summary.distractingSec, cls: "bg-distract" },
  ];
  return (
    <div className="space-y-2">
      <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={parts.map((p) => `${p.key} ${formatDuration(p.sec)}`).join(", ")}>
        {parts.map((p) =>
          p.sec > 0 ? (
            <div key={p.key} className={cn("h-full first:rounded-l-full last:rounded-r-full", p.cls)} style={{ width: `${(p.sec / t) * 100}%` }} />
          ) : null,
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {parts.map((p) => (
          <span key={p.key} className="inline-flex items-center gap-1.5">
            <span className={cn("size-2 rounded-full", p.cls)} />
            {p.key}
            <span className="text-foreground tabular">{formatDuration(p.sec)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
