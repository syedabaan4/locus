import { create } from "zustand";
import { api, onTimerState } from "../lib/api";
import type { TimerSnapshot } from "../lib/types";

interface TimerStore {
  snapshot: TimerSnapshot | null;
  initialized: boolean;
  init: () => Promise<() => void>;
  setSnapshot: (snap: TimerSnapshot) => void;
}

export const useTimerStore = create<TimerStore>((set) => ({
  snapshot: null,
  initialized: false,
  setSnapshot: (snapshot) => set({ snapshot, initialized: true }),
  init: async () => {
    try {
      const initial = await api.getTimerState();
      set({ snapshot: initial, initialized: true });
    } catch {
      set({ initialized: true });
    }
    const unlisten = await onTimerState((snap) => {
      set({ snapshot: snap, initialized: true });
    });
    return unlisten;
  },
}));
