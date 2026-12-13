import { Platform } from "react-native";
import { requireOptionalNativeModule, type EventSubscription } from "expo-modules-core";
import type { AndroidPermissionsStatus } from "../types";

export interface TimerNotificationPayload {
  active: boolean;
  title: string;
  subtitle: string;
  chronometerBaseMs: number | null;
  countDown: boolean;
  showPause: boolean;
  showResume: boolean;
  showStartBreak: boolean;
  showSkipBreak: boolean;
  showStop: boolean;
}

export interface DeadlineAlarmPayload {
  id: number;
  taskId: string;
  taskTitle: string;
  fireAtMs: number;
  dueAtMs: number;
  isAtDue: boolean;
  remainingSec: number;
}

export interface UsageIntervalResult {
  packageName: string;
  appName: string;
  startedAtUtc: number;
  durationSec: number;
  iconBase64?: string | null;
}

export interface NativeActionEvent {
  action: "pause" | "resume" | "stop" | "start_break" | "skip_break" | "snooze_reminder";
  taskId?: string;
}

interface LocusNativeSpec {
  getPermissions(): Promise<AndroidPermissionsStatus>;
  requestNotificationPermission(): Promise<AndroidPermissionsStatus>;
  openUsageAccessSettings(): Promise<void>;
  openExactAlarmSettings(): Promise<void>;
  updateTimerNotification(payloadJson: string): Promise<void>;
  notifyAlert(payloadJson: string): Promise<void>;
  queryUsageIntervals(startMs: number, endMs: number, cachedPackagesJson: string): Promise<string>;
  syncDeadlineAlarms(alarmsJson: string): Promise<number>;
  addListener(
    eventName: "onNotificationAction",
    listener: (ev: NativeActionEvent) => void,
  ): EventSubscription;
}

const nativeMod =
  Platform.OS === "android"
    ? requireOptionalNativeModule<LocusNativeSpec>("LocusNative")
    : null;

export const locusNative = {
  isAvailable: nativeMod != null,

  async getPermissions(): Promise<AndroidPermissionsStatus> {
    if (!nativeMod) return { usageAccess: false, notifications: true, exactAlarms: true };
    return nativeMod.getPermissions();
  },

  async requestNotificationPermission(): Promise<AndroidPermissionsStatus> {
    if (!nativeMod) return { usageAccess: false, notifications: true, exactAlarms: true };
    return nativeMod.requestNotificationPermission();
  },

  async openUsageAccessSettings(): Promise<void> {
    if (!nativeMod) return;
    await nativeMod.openUsageAccessSettings();
  },

  async openExactAlarmSettings(): Promise<void> {
    if (!nativeMod) return;
    await nativeMod.openExactAlarmSettings();
  },

  async updateTimerNotification(payload: TimerNotificationPayload): Promise<void> {
    if (!nativeMod) return;
    await nativeMod.updateTimerNotification(JSON.stringify(payload));
  },

  async notifyAlert(payload: {
    id: number;
    title: string;
    body: string;
    taskId?: string | null;
    vibrate: boolean;
  }): Promise<void> {
    if (!nativeMod) return;
    await nativeMod.notifyAlert(JSON.stringify(payload));
  },

  async queryUsageIntervals(
    startMs: number,
    endMs: number,
    cachedPackages: string[],
  ): Promise<UsageIntervalResult[]> {
    if (!nativeMod) return [];
    const raw = await nativeMod.queryUsageIntervals(startMs, endMs, JSON.stringify(cachedPackages));
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as UsageIntervalResult[]) : [];
    } catch {
      return [];
    }
  },

  async syncDeadlineAlarms(alarms: DeadlineAlarmPayload[]): Promise<number> {
    if (!nativeMod) return 0;
    return nativeMod.syncDeadlineAlarms(JSON.stringify(alarms));
  },

  onNotificationAction(cb: (ev: NativeActionEvent) => void): () => void {
    if (!nativeMod) return () => undefined;
    const sub = nativeMod.addListener("onNotificationAction", cb);
    return () => sub.remove();
  },
};
