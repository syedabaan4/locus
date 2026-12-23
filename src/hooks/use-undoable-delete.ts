import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { isTypingTarget } from "@/lib/keyboard";

interface Options<T> {
  getId: (item: T) => string | number;
  describe: (item: T) => string;
  commit: (item: T) => Promise<unknown>;
  /** May return a promise; the item stays hidden until the refreshed list is in. */
  onCommitted?: () => unknown;
  onUndo?: (item: T) => void;
}

/**
 * Optimistic delete with an Undo toast and Ctrl+Z.
 * The item is hidden immediately and only removed from the backend once the
 * toast closes, another delete is staged, or the component unmounts.
 */
export function useUndoableDelete<T>({ getId, describe, commit, onCommitted, onUndo }: Options<T>) {
  const [pending, setPending] = useState<T | null>(null);
  const pendingRef = useRef<T | null>(null);
  const toastIdRef = useRef<string | number | null>(null);
  const opts = useRef({ getId, describe, commit, onCommitted, onUndo });
  opts.current = { getId, describe, commit, onCommitted, onUndo };

  const finalize = useCallback(async (item: T) => {
    const current = pendingRef.current;
    if (!current || opts.current.getId(current) !== opts.current.getId(item)) return;
    pendingRef.current = null;
    try {
      await opts.current.commit(item);
      await opts.current.onCommitted?.();
    } finally {
      setPending((cur) => (cur === item ? null : cur));
    }
  }, []);

  const undo = useCallback(() => {
    const item = pendingRef.current;
    if (!item) return;
    pendingRef.current = null;
    setPending(null);
    if (toastIdRef.current !== null) toast.dismiss(toastIdRef.current);
    opts.current.onUndo?.(item);
    toast.success(`Restored ${opts.current.describe(item)}`, { duration: 2000 });
  }, []);

  const stage = useCallback(
    async (item: T) => {
      const previous = pendingRef.current;
      if (previous && opts.current.getId(previous) !== opts.current.getId(item)) {
        pendingRef.current = null;
        if (toastIdRef.current !== null) toast.dismiss(toastIdRef.current);
        await opts.current.commit(previous);
        opts.current.onCommitted?.();
      }
      pendingRef.current = item;
      setPending(item);
      toastIdRef.current = toast(`Deleted ${opts.current.describe(item)}`, {
        duration: 6000,
        action: { label: "Undo", onClick: () => undo() },
        onAutoClose: () => void finalize(item),
        onDismiss: () => void finalize(item),
      });
    },
    [finalize, undo],
  );

  // Ctrl+Z restores the staged item when not typing.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "z") return;
      if (isTypingTarget() || !pendingRef.current) return;
      e.preventDefault();
      undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo]);

  // Never lose a staged delete on unmount.
  useEffect(
    () => () => {
      const item = pendingRef.current;
      if (!item) return;
      pendingRef.current = null;
      void opts.current.commit(item);
      if (toastIdRef.current !== null) toast.dismiss(toastIdRef.current);
    },
    [],
  );

  return { pending, stage, undo, isPending: (item: T) => pending !== null && getId(pending) === getId(item) };
}
