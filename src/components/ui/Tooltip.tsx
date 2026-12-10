import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

interface TooltipProps {
  content: ReactNode;
  shortcut?: string;
  side?: "top" | "bottom";
  align?: "center" | "left" | "right";
  disabled?: boolean;
  className?: string;
  wrapperClassName?: string;
  wrapperStyle?: CSSProperties;
  children: ReactNode;
}

const INITIAL_DELAY_MS = 380;
const WARM_WINDOW_MS = 350;

let openTooltipCount = 0;
let lastTooltipClosedAt = 0;

function isWarmGroup(): boolean {
  return openTooltipCount > 0 || Date.now() - lastTooltipClosedAt < WARM_WINDOW_MS;
}

export function Tooltip({
  content,
  shortcut,
  side = "top",
  align = "center",
  disabled = false,
  className = "",
  wrapperClassName = "inline-flex",
  wrapperStyle,
  children,
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    origin: string;
    offsetY: string;
    ready: boolean;
  }>({ left: 0, top: 0, origin: "bottom center", offsetY: "3px", ready: false });

  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const ttRef = useRef<HTMLDivElement | null>(null);
  const delayTimerRef = useRef<number | null>(null);
  const countedOpenRef = useRef(false);

  const clearTimer = () => {
    if (delayTimerRef.current !== null) {
      window.clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    }
  };

  const markClosed = useCallback(() => {
    if (countedOpenRef.current) {
      countedOpenRef.current = false;
      openTooltipCount = Math.max(0, openTooltipCount - 1);
      lastTooltipClosedAt = Date.now();
    }
  }, []);

  const showNow = useCallback((isInstant: boolean) => {
    setInstant(isInstant);
    setCoords((prev) => ({ ...prev, ready: false }));
    setOpen(true);
    if (!countedOpenRef.current) {
      countedOpenRef.current = true;
      openTooltipCount += 1;
    }
  }, []);

  const hideNow = useCallback(() => {
    clearTimer();
    setOpen(false);
    markClosed();
  }, [markClosed]);

  useEffect(() => {
    if (disabled && open) {
      hideNow();
    }
  }, [disabled, open, hideNow]);

  useEffect(() => {
    return () => {
      clearTimer();
      markClosed();
    };
  }, [markClosed]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        hideNow();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, hideNow]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !ttRef.current) return;
    const r = triggerRef.current.getBoundingClientRect();
    const tw = ttRef.current.offsetWidth;
    const th = ttRef.current.offsetHeight;
    const margin = 8;
    const gap = 6;

    let desiredX = r.left + r.width / 2 - tw / 2;
    if (align === "left") desiredX = r.left;
    else if (align === "right") desiredX = r.right - tw;

    const clampedX = Math.max(margin, Math.min(window.innerWidth - tw - margin, desiredX));

    let resolvedSide = side;
    if (side === "top" && r.top - th - gap < margin) {
      resolvedSide = "bottom";
    } else if (side === "bottom" && r.bottom + th + gap > window.innerHeight - margin) {
      resolvedSide = "top";
    }

    const rawY = resolvedSide === "top" ? r.top - th - gap : r.bottom + gap;
    const clampedY = Math.max(margin, Math.min(window.innerHeight - th - margin, rawY));
    const originX = Math.max(4, Math.min(tw - 4, r.left + r.width / 2 - clampedX));
    const originY = resolvedSide === "top" ? "100%" : "0%";

    setCoords({
      left: Math.round(clampedX),
      top: Math.round(clampedY),
      origin: `${Math.round(originX)}px ${originY}`,
      offsetY: resolvedSide === "top" ? "3px" : "-3px",
      ready: true,
    });
  }, [open, side, align, content]);

  const handlePointerEnter = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (disabled || !content || e.pointerType === "touch") return;
    clearTimer();
    if (isWarmGroup()) {
      showNow(true);
    } else {
      delayTimerRef.current = window.setTimeout(() => {
        showNow(false);
      }, INITIAL_DELAY_MS);
    }
  };

  const handleFocus = () => {
    if (disabled || !content) return;
    clearTimer();
    showNow(isWarmGroup());
  };

  return (
    <>
      <span
        ref={triggerRef}
        style={wrapperStyle}
        className={wrapperClassName}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={hideNow}
        onFocus={handleFocus}
        onBlur={hideNow}
      >
        {children}
      </span>

      {open &&
        content &&
        !disabled &&
        createPortal(
          <div
            ref={ttRef}
            role="tooltip"
            data-instant={instant ? "true" : "false"}
            style={{
              position: "fixed",
              left: coords.left,
              top: coords.top,
              transformOrigin: coords.origin,
              visibility: coords.ready ? "visible" : "hidden",
              ["--tt-offset-y" as string]: coords.offsetY,
            }}
            className={`tooltip-surface pointer-events-none z-[120] max-w-[260px] rounded-lg border border-solid border-white/[0.16] bg-[#0d0d10]/96 px-2.5 py-1.5 text-[11px] leading-snug text-zinc-100 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.78)] ${className}`}
          >
            {shortcut ? (
              <span className="flex items-center gap-2">
                <span>{content}</span>
                <kbd className="kbd-chip shrink-0">{shortcut}</kbd>
              </span>
            ) : (
              content
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
