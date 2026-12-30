import { AppRegistry } from "react-native";
import { useLocusStore } from "@/store/useLocusStore";
import type { TimerAction } from "@/native/locusNative";
import { locusSyncClient } from "@/sync/client";

/**
 * Run by `BackgroundConnection.kt` when the computer's connection may need attention. It can be the
 * first code to run after Android closed Locus or the phone restarted, so it loads the store itself.
 */
AppRegistry.registerHeadlessTask("KeepConnected", () => async (data: { reason?: string }) => {
  useLocusStore.getState().init();
  await locusSyncClient.keepConnected(data?.reason === "network");
});

/**
 * Run by `TimerActions.kt` for the buttons of the notification and lock screen, and with "tick" when
 * a countdown has ended. JS timers stand still behind a locked screen, except during a task like this.
 */
AppRegistry.registerHeadlessTask("TimerAction", () => async (data: { action?: TimerAction }) => {
  useLocusStore.getState().init();
  await useLocusStore.getState().runTimerAction(data?.action ?? "tick");
});
