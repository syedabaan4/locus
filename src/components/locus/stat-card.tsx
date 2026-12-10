import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type Tone = "default" | "focus" | "overtime" | "break" | "distract";

const TONE_TEXT: Record<Tone, string> = {
  default: "text-foreground",
  focus: "text-focus",
  overtime: "text-overtime",
  break: "text-break",
  distract: "text-distract",
};

interface StatProps {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  hint?: ReactNode;
  delta?: { label: string; direction: "up" | "down" } | null;
  tone?: Tone;
  className?: string;
}

/** One figure in a StatGrid: label, value and an optional one-line note. */
export function StatCard({ label, value, unit, hint, delta, tone = "default", className }: StatProps) {
  return (
    <div className={cn("-ml-px min-w-0 border-l px-5 py-1", className)}>
      <div className="text-[13px] text-muted-foreground">{label}</div>
      <div className={cn("mt-1 flex items-baseline gap-1 text-[1.65rem] leading-tight font-semibold tracking-tight tabular", TONE_TEXT[tone])}>
        {value}
        {unit && <span className="text-sm font-normal text-muted-foreground">{unit}</span>}
        {delta && (
          <span
            className={cn(
              "ml-1.5 text-xs font-medium tracking-normal tabular",
              delta.direction === "up" ? "text-focus" : "text-overtime",
            )}
          >
            {delta.label}
          </span>
        )}
      </div>
      {hint && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** A row of figures separated by hairlines; wraps on narrow widths. The first column's rule is clipped. */
export function StatGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("-ml-5 grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-y-6 overflow-hidden", className)}>
      {children}
    </div>
  );
}
