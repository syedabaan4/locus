import { create } from "zustand";

export interface ToastItem {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: "default" | "error";
}

interface ToastState {
  current: ToastItem | null;
  /** True while a screen shows a bar of buttons above the tab bar, so the toast sits above it. */
  raised: boolean;
  show: (
    message: string,
    opts?: { actionLabel?: string; onAction?: () => void; durationMs?: number; tone?: "default" | "error" },
  ) => number;
  dismiss: (id?: number) => void;
}

let nextId = 1;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

export const useToastStore = create<ToastState>((set, get) => ({
  current: null,
  raised: false,
  show: (message, opts) => {
    if (hideTimer) clearTimeout(hideTimer);
    const id = nextId++;
    set({
      current: {
        id,
        message,
        actionLabel: opts?.actionLabel,
        onAction: opts?.onAction,
        tone: opts?.tone ?? "default",
      },
    });
    hideTimer = setTimeout(() => {
      if (get().current?.id === id) {
        set({ current: null });
      }
    }, opts?.durationMs ?? 4500);
    return id;
  },
  dismiss: (id) => {
    if (id != null && get().current?.id !== id) return;
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
    set({ current: null });
  },
}));
