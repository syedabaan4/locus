import { useCallback, useEffect, useRef } from "react";
import { flushSync } from "react-dom";

const START_PX = 4;
const SETTLE_MS = 140;
const EDGE_PX = 28;

interface RowDragOptions {
  enabled: boolean;
  /** The ids in their new order. Must show that order at once, before it is saved. */
  onReorder: (ids: string[]) => void;
}

/**
 * Drag a row up or down with the mouse. Rows are the `li[data-task-id]` in one list. The move is drawn on the
 * elements themselves, so the list only renders again when the row is dropped. Styles: `.task-list` in theme.css.
 */
export function useRowDrag({ enabled, onReorder }: RowDragOptions) {
  const latest = useRef(onReorder);
  latest.current = onReorder;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  return useCallback(
    (e: React.PointerEvent<HTMLLIElement>) => {
      if (!enabled || stop.current || e.button !== 0 || e.pointerType !== "mouse" || e.ctrlKey || e.metaKey) return;
      if ((e.target as Element).closest("button, input")) return;
      const row = e.currentTarget;
      const list = row.parentElement;
      const scroller = list?.closest<HTMLElement>("[data-task-scroll]");
      if (!list || !scroller) return;

      const rows = [...list.querySelectorAll<HTMLElement>(":scope > li")];
      const from = rows.indexOf(row);
      const boxes = rows.map((r) => ({ top: r.offsetTop, height: r.offsetHeight }));
      const own = boxes[from];
      const last = boxes[boxes.length - 1];
      const gap = boxes.length > 1 ? boxes[1].top - boxes[0].top - boxes[0].height : 0;
      const startY = e.clientY;
      const startScroll = scroller.scrollTop;
      const pointerId = e.pointerId;
      let y = startY;
      let to = from;
      let dragging = false;
      let frame = 0;
      let settle = 0;

      const place = () => {
        const wanted = y - startY + scroller.scrollTop - startScroll;
        const offset = Math.max(boxes[0].top - own.top, Math.min(last.top + last.height - own.top - own.height, wanted));
        const top = own.top + offset;
        const bottom = top + own.height;
        // A row gives way once the dragged one covers half of it
        to = from;
        boxes.forEach((b, i) => {
          const middle = b.top + b.height / 2;
          if (i < from && top < middle) to = Math.min(to, i);
          if (i > from && bottom > middle) to = Math.max(to, i);
        });
        row.style.transform = `translateY(${offset}px)`;
        rows.forEach((r, i) => {
          if (i === from) return;
          const shift = i > from && i <= to ? -1 : i < from && i >= to ? 1 : 0;
          r.style.transform = shift ? `translateY(${shift * (own.height + gap)}px)` : "";
        });
      };

      const loop = () => {
        const box = scroller.getBoundingClientRect();
        const past = y > box.bottom - EDGE_PX ? y - box.bottom + EDGE_PX : y < box.top + EDGE_PX ? y - box.top - EDGE_PX : 0;
        if (past) {
          const before = scroller.scrollTop;
          scroller.scrollTop += Math.max(-10, Math.min(10, past / 4));
          if (scroller.scrollTop !== before) place();
        }
        frame = requestAnimationFrame(loop);
      };

      const unlisten = () => {
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", onKey, true);
      };
      const clear = () => {
        window.clearTimeout(settle);
        unlisten();
        delete list.dataset.sorting;
        delete row.dataset.dragging;
        rows.forEach((r) => (r.style.transform = ""));
        stop.current = null;
      };
      const cancel = () => clear();
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        y = ev.clientY;
        if (!dragging) {
          if (Math.abs(y - startY) < START_PX) return;
          dragging = true;
          row.setPointerCapture(pointerId);
          list.dataset.sorting = "";
          row.dataset.dragging = "move";
          frame = requestAnimationFrame(loop);
        }
        place();
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (!dragging) return clear();
        unlisten();
        // Glide into the free slot, then let the list draw the new order
        const slot = to > from ? boxes[to].top + boxes[to].height - own.top - own.height : boxes[to].top - own.top;
        row.dataset.dragging = "drop";
        row.style.transform = `translateY(${slot}px)`;
        settle = window.setTimeout(() => {
          if (to !== from) {
            const ids = rows.map((r) => r.dataset.taskId ?? "");
            const [moved] = ids.splice(from, 1);
            ids.splice(to, 0, moved);
            flushSync(() => latest.current(ids));
          }
          clear();
        }, SETTLE_MS);
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !dragging) return;
        ev.preventDefault();
        ev.stopPropagation();
        clear();
      };

      stop.current = clear;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", onKey, true);
    },
    [enabled],
  );
}
