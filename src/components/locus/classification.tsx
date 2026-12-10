import { cn } from "@/lib/utils";

export type Classification = "focused" | "neutral" | "distracting";

export const CLASSIFICATIONS: Classification[] = ["focused", "neutral", "distracting"];

export const CLASSIFICATION_LABEL: Record<Classification, string> = {
  focused: "Focused",
  neutral: "Neutral",
  distracting: "Distracting",
};

export const CLASSIFICATION_DOT: Record<Classification, string> = {
  focused: "bg-focus",
  neutral: "bg-muted-foreground/60",
  distracting: "bg-distract",
};

/** Category as a coloured dot and plain label. */
export function ClassificationBadge({ value, className }: { value: Classification; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs text-muted-foreground", className)}>
      <span className={cn("size-1.5 shrink-0 rounded-full", CLASSIFICATION_DOT[value])} aria-hidden="true" />
      {CLASSIFICATION_LABEL[value]}
    </span>
  );
}

export function AppIcon({ name, src, className }: { name: string; src: string | null; className?: string }) {
  if (src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        className={cn("size-5 shrink-0 rounded-[5px] object-contain", className)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-[5px] border bg-muted text-[10px] font-semibold text-muted-foreground",
        className,
      )}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
