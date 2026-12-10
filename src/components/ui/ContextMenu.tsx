import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Check } from "lucide-react";
import { createPortal } from "react-dom";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  ariaLabel: string;
  items: ReadonlyArray<ContextMenuItem>;
  onClose: () => void;
}

export function ContextMenu({
  open,
  x,
  y,
  ariaLabel,
  items,
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const prevFocusedRef = useRef<HTMLElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number; ready: boolean }>({
    left: x,
    top: y,
    ready: false,
  });

  // Save previous focus & move focus to the first enabled item on open
  useEffect(() => {
    if (!open) return;
    prevFocusedRef.current = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      const firstEnabled = items.findIndex((it) => !it.disabled);
      if (firstEnabled >= 0) {
        itemRefs.current[firstEnabled]?.focus();
      } else {
        menuRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open, items]);

  // Clamp coordinates cleanly inside the current viewport
  useLayoutEffect(() => {
    if (!open || !menuRef.current) return;
    const w = menuRef.current.offsetWidth;
    const h = menuRef.current.offsetHeight;
    const margin = 8;
    const clampedX = Math.max(margin, Math.min(window.innerWidth - w - margin, x));
    const clampedY = Math.max(margin, Math.min(window.innerHeight - h - margin, y));
    setCoords({ left: Math.round(clampedX), top: Math.round(clampedY), ready: true });
  }, [open, x, y, items]);

  // Close on Escape, outside click, window blur, or scroll
  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        requestAnimationFrame(() => {
          if (prevFocusedRef.current?.isConnected) {
            prevFocusedRef.current.focus();
          }
        });
      }
    };

    const handleDismiss = () => onClose();

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener("scroll", handleDismiss, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener("scroll", handleDismiss, true);
    };
  }, [open, onClose]);

  if (!open || items.length === 0) return null;

  const hasAnyIcons = items.some((it) => it.icon !== undefined || it.checked !== undefined);

  const moveFocus = (fromIdx: number, step: 1 | -1 | "home" | "end") => {
    const enabledIndices = items
      .map((it, idx) => (!it.disabled ? idx : -1))
      .filter((idx) => idx !== -1);
    if (enabledIndices.length === 0) return;

    let nextIdx: number;
    if (step === "home") {
      nextIdx = enabledIndices[0];
    } else if (step === "end") {
      nextIdx = enabledIndices[enabledIndices.length - 1];
    } else {
      const pos = enabledIndices.indexOf(fromIdx);
      const nextPos =
        pos === -1
          ? 0
          : (pos + step + enabledIndices.length) % enabledIndices.length;
      nextIdx = enabledIndices[nextPos];
    }
    itemRefs.current[nextIdx]?.focus();
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      style={{
        position: "fixed",
        left: coords.left,
        top: coords.top,
        visibility: coords.ready ? "visible" : "hidden",
        ["--menu-offset-y" as string]: "-4px",
      }}
      className="menu-surface dropdown-glass rounded-[14px] p-1 min-w-[176px] z-[130] outline-none"
    >
      {items.map((item, idx) => (
        <div key={item.id}>
          {item.separatorBefore && idx > 0 && (
            <div role="separator" className="my-1 border-t border-white/[0.09]" />
          )}
          <button
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role={item.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
            aria-checked={item.checked !== undefined ? item.checked : undefined}
            disabled={item.disabled}
            onClick={() => {
              if (item.disabled) return;
              item.onSelect();
              onClose();
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                moveFocus(idx, 1);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                moveFocus(idx, -1);
              } else if (e.key === "Home") {
                e.preventDefault();
                moveFocus(idx, "home");
              } else if (e.key === "End") {
                e.preventDefault();
                moveFocus(idx, "end");
              }
            }}
            className={`btn-press w-full px-2.5 py-1.5 rounded-[9px] text-left text-[12.5px] flex items-center justify-between gap-2 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed outline-none focus-visible:bg-white/[0.1] ${
              item.destructive
                ? "text-[var(--color-status-distracting)] hover:bg-[#f87171]/12"
                : "text-white/90 hover:bg-white/[0.08]"
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              {hasAnyIcons && (
                <span
                  aria-hidden="true"
                  className="w-4 h-4 inline-flex items-center justify-center shrink-0"
                >
                  {item.checked ? (
                    <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
                  ) : (
                    item.icon ?? null
                  )}
                </span>
              )}
              <span className="truncate">{item.label}</span>
            </span>
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
