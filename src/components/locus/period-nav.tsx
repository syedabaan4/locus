import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { isTypingTarget } from "@/lib/keyboard";
import { Hint } from "./hint";

interface PeriodNavProps {
  label: string;
  unit: "day" | "week" | "month";
  onPrev: () => void;
  onNext: () => void;
  isCurrent: boolean;
  onReset: () => void;
}

/** Previous / current / next control for date-ranged views, with [ and ] shortcuts. */
export function PeriodNav({ label, unit, onPrev, onNext, isCurrent, onReset }: PeriodNavProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "[") {
        e.preventDefault();
        onPrev();
      } else if (e.key === "]" && !isCurrent) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onPrev, onNext, isCurrent]);

  const currentLabel = unit === "day" ? "Today" : unit === "week" ? "This week" : "This month";

  return (
    <div className="flex items-center gap-2">
      {!isCurrent && (
        <Button variant="ghost" size="sm" onClick={onReset} className="text-muted-foreground">
          {currentLabel}
        </Button>
      )}
      <div className="flex items-center rounded-lg border bg-card p-0.5 shadow-xs">
        <Hint label={`Previous ${unit}`} shortcut="[" side="bottom">
          <Button variant="ghost" size="icon-sm" aria-label={`Previous ${unit}`} onClick={onPrev}>
            <ChevronLeft />
          </Button>
        </Hint>
        <span className="min-w-36 px-2 text-center text-sm font-medium tabular">{label}</span>
        <Hint label={`Next ${unit}`} shortcut="]" side="bottom">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Next ${unit}`}
            onClick={onNext}
            disabled={isCurrent}
          >
            <ChevronRight />
          </Button>
        </Hint>
      </div>
    </div>
  );
}
