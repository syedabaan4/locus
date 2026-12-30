import type { useLocusStore } from "@/store/useLocusStore";
import type { TimerAction } from "@/native/locusNative";
import { clock, installClock } from "./clock";
import { computer } from "./computer";
import { NOW_MS } from "./lock-cases";
import { phone } from "./phone";
import { wipeDatabase } from "./stubs/expo-sqlite";

/** The app itself: the real store on a fresh database, with a phone and a computer around it. */
let runs = 0;
let store: typeof useLocusStore;

export const app = {
  get: () => store.getState(),

  /** Loads the code anew. Nothing is set up until a screen or a background task calls `init`. */
  async load() {
    const run = `?run=${++runs}`;
    ({ useLocusStore: store } = await import(`../../src/store/useLocusStore.ts${run}`));
    await import(`../../src/background.ts${run}`);
  },

  /** A new phone, with the app open. */
  async fresh(startMs = NOW_MS) {
    installClock(startMs);
    phone.reset();
    phone.serviceStays = () => computer.paired;
    computer.reset();
    wipeDatabase();
    await app.load();
    await app.open();
    store.setState({ welcomeStep: null });
  },

  async open() {
    if (phone.screenOpen) return;
    phone.screenOpen = true;
    const s = store.getState();
    if (s.ready) {
      s.tick();
      s.onAppForeground();
    } else {
      s.init();
    }
    await clock.advance(20);
  },

  async lock() {
    if (!phone.screenOpen) return;
    store.getState().onAppBackground();
    phone.screenOpen = false;
    await clock.advance(20);
  },

  press: (action: TimerAction) => phone.runTask("TimerAction", { action }),

  /** Android closes the app and it comes back. */
  async restart() {
    phone.close();
    computer.phone = {};
    computer.connected = false;
    await app.load();
  },
};
