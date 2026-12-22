import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { api } from "@/lib/api";
import type { PopoverSize } from "@/lib/types";
import { cn } from "@/lib/utils";

/** The default panel height, and the shortest it can be dragged to. Mirrors Rust. */
export const POPOVER_MIN_HEIGHT = 528;
const KEY_STEP = 24;
/** More than any screen fits: while dragging, the window opens to its tallest. */
const DRAG_REQUEST = 10_000;

interface Drag {
  startY: number;
  startHeight: number;
  height: number;
  maxHeight: number;
  /** The request that opened the window to its tallest. */
  opened: Promise<unknown>;
}

/**
 * The popover's bottom edge. Dragging it makes the panel taller, up to what fits on the screen,
 * and the height is kept for next time. Double-click or Home goes back to the default. The corners
 * scale the whole panel instead (PopoverScaleHandles).
 */
export function PopoverResizeHandle({
  size,
  onSize,
}: {
  size: PopoverSize;
  onSize: (size: PopoverSize) => void;
}) {
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);

  const commit = async (height: number) => {
    const next = Math.round(Math.min(Math.max(height, POPOVER_MIN_HEIGHT), size.maxHeight));
    if (next === size.height) return;
    onSize({ ...size, height: next });
    onSize(await api.setPopoverHeight(next, true));
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const d: Drag = {
      startY: e.clientY,
      startHeight: size.height,
      height: size.height,
      // Until the window has grown, the panel can't either.
      maxHeight: size.height,
      opened: Promise.resolve(),
    };
    d.opened = api
      .setPopoverHeight(DRAG_REQUEST, false)
      .then((r) => {
        d.maxHeight = r.maxHeight;
      })
      .catch(() => undefined);
    drag.current = d;
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.height = Math.min(Math.max(d.startHeight + e.clientY - d.startY, POPOVER_MIN_HEIGHT), d.maxHeight);
    onSize({ ...size, height: d.height, maxHeight: d.maxHeight });
  };

  const endDrag = async () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    await d.opened;
    try {
      // Shrinks the window back around the panel and saves the height.
      onSize(await api.setPopoverHeight(Math.round(d.height), true));
    } finally {
      setDragging(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target =
      e.key === "ArrowDown"
        ? size.height + KEY_STEP
        : e.key === "ArrowUp"
          ? size.height - KEY_STEP
          : e.key === "Home"
            ? POPOVER_MIN_HEIGHT
            : e.key === "End"
              ? size.maxHeight
              : null;
    if (target === null) return;
    e.preventDefault();
    void commit(target);
  };

  if (size.maxHeight <= POPOVER_MIN_HEIGHT) return null;

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Popover height"
      aria-valuemin={POPOVER_MIN_HEIGHT}
      aria-valuemax={size.maxHeight}
      aria-valuenow={Math.round(size.height)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => void endDrag()}
      onLostPointerCapture={() => void endDrag()}
      onDoubleClick={() => void commit(POPOVER_MIN_HEIGHT)}
      onKeyDown={onKeyDown}
      className="group absolute inset-x-0 bottom-0 z-10 flex h-3 cursor-ns-resize touch-none items-end justify-center pb-1 outline-none select-none"
    >
      <span
        aria-hidden="true"
        className={cn(
          "h-1 w-8 rounded-full bg-muted-foreground/25 transition-colors group-hover:bg-muted-foreground/60 group-focus-visible:bg-ring",
          dragging && "bg-muted-foreground/60",
        )}
      />
    </div>
  );
}
