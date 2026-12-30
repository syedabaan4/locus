import { useCallback, useEffect, useRef, useState } from "react";
import { api, onCaptureOpen } from "@/lib/api";

const SAVED_MS = 1500;
/** Longer when there is a shortcut to read. */
const SAVED_WITH_HINT_MS = 2600;

const HINT_KEY = "locus:capture-hint";
const HINT_TIMES = 3;

/** Mentions the shortcut after the first few saves, and never again once it has been used. */
function takeHint(): boolean {
  const shown = Number(localStorage.getItem(HINT_KEY) ?? 0);
  if (shown >= HINT_TIMES) return false;
  localStorage.setItem(HINT_KEY, String(shown + 1));
  return true;
}

export interface SavedNote {
  hint: boolean;
  /** performance.now() when it was saved. */
  at: number;
}

/** Fades the edges where a long thought runs on out of sight. */
function fadeEdges(e: React.UIEvent<HTMLInputElement>) {
  const { scrollLeft, scrollWidth, clientWidth, style } = e.currentTarget;
  const left = scrollLeft > 1 ? "transparent, black 14px" : "black";
  const right = scrollWidth - clientWidth - scrollLeft > 1 ? "black calc(100% - 14px), transparent" : "black";
  style.maskImage = `linear-gradient(to right, ${left}, ${right})`;
}

/**
 * The pill's one-line box for a stray thought. Rust gives the pill keyboard focus and then sends the
 * event that opens it, whichever way it was asked for; closing hands focus back to the app before.
 */
export function useThoughtCapture() {
  const [open, setOpen] = useState(false);
  // Kept when the box closes, so an unfinished thought is still there next time.
  const [text, setText] = useState("");
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState<SavedNote | null>(null);
  /** Shown while the box stays open for another one. */
  const [added, setAdded] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const savingRef = useRef(false);

  const close = useCallback(() => {
    setOpen(false);
    void api.closeCapture();
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void onCaptureOpen(({ viaShortcut }) => {
      if (viaShortcut) localStorage.setItem(HINT_KEY, String(HINT_TIMES));
      // The shortcut also closes the box.
      if (openRef.current) {
        if (viaShortcut) close();
        return;
      }
      setSaved(null);
      setFailed(false);
      setAdded(0);
      setOpen(true);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [close]);

  useEffect(() => {
    if (!open) return;
    const input = inputRef.current;
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(input.value.length, input.value.length);
    if (input) input.scrollLeft = input.scrollWidth;

    // Clicking another window closes the box, and that window keeps the focus. Focus may still be
    // on its way when the box opens, so only a blur after having it counts.
    let hadFocus = document.hasFocus();
    const onFocus = () => {
      hadFocus = true;
      inputRef.current?.focus({ preventScroll: true });
    };
    const onBlur = () => {
      if (hadFocus) setOpen(false);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [open]);

  // "Not saved" takes some of the box's room, so bring the end of the text back into view.
  useEffect(() => {
    const input = inputRef.current;
    if (failed && input) input.scrollLeft = input.scrollWidth;
  }, [failed]);

  useEffect(() => {
    if (!saved) return;
    const id = window.setTimeout(() => setSaved(null), saved.hint ? SAVED_WITH_HINT_MS : SAVED_MS);
    return () => window.clearTimeout(id);
  }, [saved]);

  const save = async (stay: boolean) => {
    if (savingRef.current) return;
    const title = text.trim();
    if (!title) {
      if (!stay) close();
      return;
    }
    savingRef.current = true;
    try {
      await api.addTask(title, null, "backlog");
      setText("");
      setFailed(false);
      if (stay) {
        setAdded((n) => n + 1);
      } else {
        setSaved({ hint: takeHint(), at: performance.now() });
        close();
      }
    } catch {
      setFailed(true);
    } finally {
      savingRef.current = false;
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Enter also confirms a word in Chinese, Japanese and Korean input.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void save(e.shiftKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      // Nothing else to move to, and the box would lose the cursor
      e.preventDefault();
    }
  };

  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setText(e.target.value);
    setFailed(false);
  };

  return { open, text, failed, saved, added, inputRef, onKeyDown, onChange, onScroll: fadeEdges };
}
