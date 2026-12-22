import { useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import { api } from "@/lib/api";
import type { PopoverSize } from "@/lib/types";
import { cn } from "@/lib/utils";
import { POPOVER_MIN_HEIGHT } from "./PopoverResizeHandle";

/** Space above the panel at 100%, and what the window adds around it in total. Mirrors Rust. */
const TOP_GUTTER = 14;
const WINDOW_EXTRA_HEIGHT = 64;
const KEY_STEP = 0.05;
/** How long to wait for the webview to take on a new zoom. */
const SETTLE_MS = 500;

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

const subscribeResize = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};

interface Live {
  /** devicePixelRatio when the popover's scale is 1. */
  baseDpr: number;
  /** The scale the panel should appear at. */
  target: number;
}

/**
 * Scales the whole panel. At rest the webview's zoom does it, so text stays sharp and menus are
 * placed correctly. Zooming on every pointer move would flicker, so while a corner is dragged the
 * panel is scaled in CSS, by whatever the webview's zoom doesn't cover yet. That also hides the
 * moment on release when the zoom takes over.
 */
export function usePopoverScale(size: PopoverSize, onSize: (size: PopoverSize) => void) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<Live | null>(null);
  const dpr = useSyncExternalStore(subscribeResize, () => window.devicePixelRatio);

  const pageScale = live ? dpr / live.baseDpr : size.scale;
  const scale = live?.target ?? size.scale;
  // A bigger scale leaves less room for a panel that was dragged taller.
  const fits = ((size.maxHeight + WINDOW_EXTRA_HEIGHT) * size.scale) / scale - WINDOW_EXTRA_HEIGHT;

  const baseDpr = () => window.devicePixelRatio / size.scale;

  const commit = async (target: number, base = baseDpr()) => {
    setLive({ baseDpr: base, target });
    try {
      const next = await api.setPopoverScale(target);
      onSize(next);
      setLive({ baseDpr: base, target: next.scale });
      const deadline = performance.now() + SETTLE_MS;
      while (
        Math.abs(window.devicePixelRatio / base - next.scale) > 0.005 &&
        performance.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 16));
      }
    } finally {
      setLive(null);
    }
  };

  return {
    panelRef,
    active: live !== null,
    scale,
    /** CSS scale for the panel, on top of the webview's zoom. */
    panelScale: live ? live.target / pageScale : undefined,
    /** Kept the same size on screen at any scale, so the panel's top edge stays put. */
    topGutter: TOP_GUTTER / pageScale,
    height: live ? Math.max(POPOVER_MIN_HEIGHT, Math.min(size.preferredHeight, fits)) : size.height,
    preview: (target: number, base: number) => setLive({ baseDpr: base, target }),
    baseDpr,
    commit,
  };
}

interface Drag {
  side: 1 | -1;
  /** The panel when the drag began, and where in the corner it was grabbed. */
  halfWidth: number;
  height: number;
  grabX: number;
  grabY: number;
  startX: number;
  startY: number;
  baseDpr: number;
  scale: number;
  /** Set on the first real movement, so a click or double-click leaves the window alone. */
  opened: Promise<unknown> | null;
  ready: boolean;
}

/** The popover's bottom corners. Dragging one scales the panel; double-click or Home resets it. */
export function PopoverScaleHandles({
  size,
  scaling,
}: {
  size: PopoverSize;
  scaling: ReturnType<typeof usePopoverScale>;
}) {
  const drag = useRef<Drag | null>(null);
  const [draggingSide, setDraggingSide] = useState<1 | -1 | null>(null);

  const onPointerDown = (side: 1 | -1) => (e: PointerEvent<HTMLDivElement>) => {
    const rect = scaling.panelRef.current?.getBoundingClientRect();
    if (e.button !== 0 || !rect || scaling.active) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const halfWidth = rect.width / 2;
    drag.current = {
      side,
      halfWidth,
      height: rect.height,
      grabX: side * (e.clientX - rect.left - halfWidth) - halfWidth,
      grabY: e.clientY - rect.bottom,
      startX: e.clientX,
      startY: e.clientY,
      baseDpr: scaling.baseDpr(),
      scale: size.scale,
      opened: null,
      ready: false,
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const rect = scaling.panelRef.current?.getBoundingClientRect();
    if (!d || !rect) return;
    if (!d.opened) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 3) return;
      setDraggingSide(d.side);
      d.opened = api
        .beginPopoverScale()
        .then(() => {
          d.ready = true;
        })
        .catch(() => undefined);
    }
    // The panel grows from its top centre. Averaging both directions keeps the corner under the
    // pointer along the diagonal, and still responds to a purely sideways or vertical drag.
    const x = (d.side * (e.clientX - (rect.left + rect.width / 2)) - d.grabX) / d.halfWidth;
    const y = (e.clientY - rect.top - d.grabY) / d.height;
    // Until the window has grown, the panel can't either.
    d.scale = clamp((size.scale * (x + y)) / 2, size.minScale, d.ready ? size.maxScale : size.scale);
    scaling.preview(d.scale, d.baseDpr);
  };

  const endDrag = async () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (!d.opened) return;
    await d.opened;
    setDraggingSide(null);
    await scaling.commit(d.scale, d.baseDpr);
  };

  const step = (target: number) => {
    const next = clamp(target, size.minScale, size.maxScale);
    if (!scaling.active && Math.abs(next - size.scale) > 0.001) void scaling.commit(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target =
      e.key === "ArrowUp" || e.key === "ArrowRight"
        ? size.scale + KEY_STEP
        : e.key === "ArrowDown" || e.key === "ArrowLeft"
          ? size.scale - KEY_STEP
          : e.key === "Home"
            ? 1
            : null;
    if (target === null) return;
    e.preventDefault();
    step(target);
  };

  if (size.maxScale - size.minScale < 0.01) return null;

  return ([-1, 1] as const).map((side) => (
    <div
      key={side}
      // One corner is enough for the keyboard and screen readers.
      {...(side === 1
        ? {
            role: "slider",
            tabIndex: 0,
            "aria-label": "Popover size",
            "aria-valuemin": Math.round(size.minScale * 100),
            "aria-valuemax": Math.round(size.maxScale * 100),
            "aria-valuenow": Math.round(scaling.scale * 100),
            "aria-valuetext": `${Math.round(scaling.scale * 100)}%`,
            onKeyDown,
          }
        : { "aria-hidden": true })}
      onPointerDown={onPointerDown(side)}
      onPointerMove={onPointerMove}
      onPointerUp={() => void endDrag()}
      onLostPointerCapture={() => void endDrag()}
      onDoubleClick={() => step(1)}
      className={cn(
        "group absolute -bottom-1 z-20 size-5 touch-none outline-none select-none",
        side === 1 ? "-right-1 cursor-nwse-resize" : "-left-1 cursor-nesw-resize",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute bottom-1 size-[22px] border-b-2 border-transparent transition-colors group-hover:border-muted-foreground/60 group-focus-visible:border-ring",
          side === 1 ? "right-1 rounded-br-[22px] border-r-2" : "left-1 rounded-bl-[22px] border-l-2",
          draggingSide === side && "border-muted-foreground/60",
        )}
      />
    </div>
  ));
}
