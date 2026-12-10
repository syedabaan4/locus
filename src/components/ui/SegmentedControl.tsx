import { useCallback, useLayoutEffect, useRef, useState } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  fullWidth?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "sm",
  fullWidth = false,
  ariaLabel,
  className = "",
}: SegmentedControlProps<T>) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [clip, setClip] = useState<{
    left: number;
    right: number;
    ready: boolean;
  }>({ left: 0, right: 0, ready: false });

  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );

  const measure = useCallback(() => {
    const row = rowRef.current;
    const activeBtn = buttonRefs.current[activeIdx];
    if (!row || !activeBtn) return;
    const rowWidth = row.clientWidth;
    if (rowWidth <= 0) return;
    const left = activeBtn.offsetLeft;
    const right = Math.max(0, rowWidth - (left + activeBtn.offsetWidth));
    setClip({ left, right, ready: true });
  }, [activeIdx]);

  useLayoutEffect(() => {
    measure();
    const row = rowRef.current;
    if (!row) return;
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, [measure, options.length]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const len = options.length;
    if (len === 0) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % len;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + len) % len;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = len - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      onChange(options[nextIdx].value);
      buttonRefs.current[nextIdx]?.focus();
    }
  };

  const padCls =
    size === "sm" ? "px-2.5 py-1 text-[11.5px]" : "px-3 py-1.5 text-[12px]";
  const layoutCls = fullWidth ? "flex w-full" : "inline-flex";

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`relative rounded-[10px] bg-white/[0.045] border border-[var(--color-border-subtle)] p-[3px] select-none ${layoutCls} ${className}`}
    >
      {/* Base interactive row */}
      <div
        ref={rowRef}
        className={`relative z-10 flex items-center gap-0.5 ${fullWidth ? "w-full" : ""}`}
      >
        {options.map((opt, idx) => {
          const isActive = opt.value === value;
          return (
            <button
              key={opt.value}
              ref={(el) => {
                buttonRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              onClick={() => onChange(opt.value)}
              className={`btn-press rounded-[7px] font-medium whitespace-nowrap cursor-pointer ${padCls} ${
                fullWidth ? "flex-1 text-center" : ""
              } ${
                isActive && !clip.ready
                  ? "bg-white/[0.13] text-white border border-transparent"
                  : isActive
                    ? "text-white"
                    : "text-[var(--color-text-secondary)] hover:text-white"
              }`}
            >
              {opt.label}
              {opt.count !== undefined ? ` (${opt.count})` : ""}
            </button>
          );
        })}
      </div>

      {/* Duplicate active layer clipped by inset for seamless color transition */}
      {clip.ready && (
        <div
          aria-hidden="true"
          style={{
            clipPath: `inset(0px ${clip.right.toFixed(1)}px 0px ${clip.left.toFixed(1)}px round 7px)`,
          }}
          className="segmented-clip-layer pointer-events-none absolute inset-[3px] z-20 flex items-center gap-0.5"
        >
          {options.map((opt) => (
            <span
              key={opt.value}
              className={`rounded-[7px] border border-transparent bg-white/[0.14] text-white font-medium whitespace-nowrap shadow-[inset_0_1px_0_rgba(255,255,255,0.16)] ${padCls} ${
                fullWidth ? "flex-1 text-center" : ""
              }`}
            >
              {opt.label}
              {opt.count !== undefined ? ` (${opt.count})` : ""}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
