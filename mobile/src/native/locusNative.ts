import { Platform } from "react-native";
import { requireOptionalNativeModule, type EventSubscription } from "expo-modules-core";
import type { AndroidPermissionsStatus } from "../types";

/** What the bot on a notification is doing: awake in focus, dozing on a break, red at a distracting app. */
export type BotMood = "awake" | "resting" | "angry";

export interface TimerNotificationPayload {
  active: boolean;
  title: string;
  subtitle: string;
  chronometerBaseMs: number | null;
  countDown: boolean;
  monitorUsage?: boolean;
  /** The whole cycle, drawn as a bar on Android 16 and up. Null for Flow, which has no end. */
  cycle?: TimerCycle | null;
  /** Short text for the status bar chip while no clock is running. */
  chipText?: string | null;
  mood?: BotMood;
  /** What the lock screen shows. Null while no timer is open. */
  lock?: LockState | null;
}

export type TimerAction =
  | "tick"
  | "pause"
  | "resume"
  | "stop"
  | "start_break"
  | "skip_break"
  | "start_round"
  | "away_leave_out"
  | "away_count";

export type LockKind =
  | "focus"
  | "flow"
  | "overtime"
  | "paused"
  | "break"
  | "breakPaused"
  | "breakOver"
  | "away"
  | "ended";

/**
 * Everything the lock screen shows, mirrored by `LockState.kt`. JS is asleep while the phone is
 * locked, so a countdown has to say what comes after it in `next`.
 */
export interface LockState {
  kind: LockKind;
  /** Times are this phone's clock, in milliseconds. */
  clock: { mode: "down" | "up"; atMs: number } | { mode: "still"; sec: number };
  /** The task, or the kind of break. */
  label: string;
  /** Null while counting down: the phone then writes "Until 16:33" itself. */
  meta: string | null;
  /** The rounds, or one bar for a break. `index` counts from 0. Null in Flow. */
  bar: { total: number; index: number; lengthSec: number; doneSec: number } | null;
  primary: { action: TimerAction; label: string } | null;
  secondary: { action: TimerAction; label: string } | null;
  mood: BotMood;
  /** When to stop showing it by itself. Null while a session is open. */
  expiresAtMs: number | null;
  next: LockState | null;
}

export interface TimerCycle {
  segments: { kind: "focus" | "break"; sec: number }[];
  /** Index of the segment the timer is in. */
  current: number;
  /** Time spent in it. While the countdown runs, the native side works it out from the end time. */
  elapsedSec: number;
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
  isGame?: boolean;
  iconBase64?: string | null;
}

/** One time the phone was picked up. `isPickupInFocus` decides whether it counts for a session. */
export interface PickupResult {
  unlockedAtMs: number;
  /** When another app than Locus came to the front, once it has stayed there for a few seconds. */
  otherAppAtMs: number | null;
  /** Locked again without using any app. */
  glanced: boolean;
}

export interface InstalledAppInfo {
  packageName: string;
  appName: string;
  isGame: boolean;
}

export interface BackgroundUsageTickEvent {
  packageName: string | null;
  appName: string | null;
  isGame: boolean;
  nowMs: number;
}

/** The timer that covers the lock screen, off by default. `allowed` is whether Android lets it open. */
export interface LockScreenViewStatus {
  enabled: boolean;
  allowed: boolean;
}

export interface NativeActionEvent {
  action: "snooze_reminder";
  taskId?: string;
}

export interface DesktopDiscoveredEvent {
  /** A computer can still list the address of a network it has left, so any of these may not answer. */
  hosts: string[];
  port: number;
  deviceId: string;
  name: string;
}

export interface NativeAppVersion {
  versionName: string;
  versionCode: number;
}

export type UpdateStage =
  | "downloading"
  | "downloaded"
  | "installing"
  | "confirming"
  | "installed"
  | "cancelled"
  | "failed";

export interface UpdateProgressEvent {
  stage: UpdateStage;
  downloadedBytes: number;
  totalBytes: number | null;
  message: string | null;
}

interface LocusNativeSpec {
  getAppVersion(): Promise<NativeAppVersion>;
  canInstallPackages(): Promise<boolean>;
  openInstallPermissionSettings(): Promise<void>;
  downloadUpdate(url: string, sha256: string, allowHttp: boolean): Promise<string>;
  installUpdate(path: string): Promise<void>;
  getPermissions(): Promise<AndroidPermissionsStatus>;
  requestNotificationPermission(): Promise<AndroidPermissionsStatus>;
  openUsageAccessSettings(): Promise<void>;
  openExactAlarmSettings(): Promise<void>;
  updateTimerNotification(payloadJson: string): Promise<void>;
  setBackgroundConnection(enabled: boolean, connected: boolean, title: string): Promise<void>;
  requestBatteryExemption(): Promise<void>;
  notifyAlert(payloadJson: string): Promise<void>;
  cancelNotification(notifId: number): Promise<void>;
  setLockScreenView(enabled: boolean): Promise<void>;
  getLockScreenView(): Promise<LockScreenViewStatus>;
  openLockScreenViewSettings(): Promise<void>;
  closedAtMs(sinceMs: number): number | null;
  queryUsageIntervals(startMs: number, endMs: number, cachedPackagesJson: string): Promise<string>;
  queryPickups(startMs: number, endMs: number): Promise<string | null>;
  listInstalledApps(): Promise<string>;
  syncDeadlineAlarms(alarmsJson: string): Promise<number>;
  getDeviceName(): Promise<string>;
  isOnWifi(): Promise<boolean>;
  startNsdDiscovery(): Promise<void>;
  stopNsdDiscovery(): Promise<void>;
  randomHex(byteLen: number): Promise<string>;
  computeHmacSha256(keyB64: string, message: string): Promise<string>;
  encryptSyncFrame(keyB64: string, plaintextUtf8: string): Promise<string>;
  decryptSyncFrame(keyB64: string, ivB64: string, ctB64: string): Promise<string>;
  unwrapPairingKey(
    code: string,
    clientNonce: string,
    ivB64: string,
    wrappedKeyB64: string,
  ): Promise<string>;
  addListener(
    eventName: "onNotificationAction",
    listener: (ev: NativeActionEvent) => void,
  ): EventSubscription;
  addListener(eventName: "onUpdateProgress", listener: (ev: UpdateProgressEvent) => void): EventSubscription;
  addListener(
    eventName: "onDesktopDiscovered",
    listener: (ev: DesktopDiscoveredEvent) => void,
  ): EventSubscription;
  addListener(
    eventName: "onBackgroundUsageTick",
    listener: (ev: { packageName?: string; appName?: string; isGame?: boolean; nowMs?: number }) => void,
  ): EventSubscription;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = globalThis.atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return globalThis.btoa(bin);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

const nativeMod =
  Platform.OS === "android"
    ? requireOptionalNativeModule<LocusNativeSpec>("LocusNative")
    : null;

export const locusNative = {
  isAvailable: nativeMod != null,
  hasInstalledAppsApi: Boolean(nativeMod && typeof nativeMod.listInstalledApps === "function"),

  async getPermissions(): Promise<AndroidPermissionsStatus> {
    if (!nativeMod) return { usageAccess: false, notifications: true, exactAlarms: true, batteryExempt: true };
    return nativeMod.getPermissions();
  },

  async requestNotificationPermission(): Promise<AndroidPermissionsStatus> {
    if (!nativeMod) return { usageAccess: false, notifications: true, exactAlarms: true, batteryExempt: true };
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

  /** Keeps the app running for the paired computer while no screen is open. `title` is the notification's text. */
  async setBackgroundConnection(enabled: boolean, connected: boolean, title: string): Promise<void> {
    if (!nativeMod || typeof nativeMod.setBackgroundConnection !== "function") return;
    await nativeMod.setBackgroundConnection(enabled, connected, title);
  },

  /** Opens Android's own dialog for running without battery limits. */
  async requestBatteryExemption(): Promise<void> {
    if (!nativeMod || typeof nativeMod.requestBatteryExemption !== "function") return;
    await nativeMod.requestBatteryExemption();
  },

  async notifyAlert(payload: {
    id: number;
    title: string;
    body: string;
    taskId?: string | null;
    vibrate: boolean;
    /** Shows the bot in place of the Locus mark. */
    mood?: BotMood;
    /** The timer shows the same, so the alert leaves the lock screen after a few seconds. */
    timerSays?: boolean;
  }): Promise<void> {
    if (!nativeMod) return;
    await nativeMod.notifyAlert(JSON.stringify(payload));
  },

  async cancelNotification(notifId: number): Promise<void> {
    if (!nativeMod || typeof nativeMod.cancelNotification !== "function") return;
    await nativeMod.cancelNotification(notifId);
  },

  async setLockScreenView(enabled: boolean): Promise<void> {
    if (!nativeMod || typeof nativeMod.setLockScreenView !== "function") return;
    await nativeMod.setLockScreenView(enabled);
  },

  /** Null in a build without the full-screen timer. */
  async getLockScreenView(): Promise<LockScreenViewStatus | null> {
    if (!nativeMod || typeof nativeMod.getLockScreenView !== "function") return null;
    return nativeMod.getLockScreenView();
  },

  async openLockScreenViewSettings(): Promise<void> {
    if (!nativeMod || typeof nativeMod.openLockScreenViewSettings !== "function") return;
    await nativeMod.openLockScreenViewSettings();
  },

  /** When Locus was first closed after `sinceMs`, by Android or by turning the phone off. Null if nobody knows. */
  closedAtMs(sinceMs: number): number | null {
    if (!nativeMod || typeof nativeMod.closedAtMs !== "function") return null;
    try {
      return nativeMod.closedAtMs(sinceMs);
    } catch {
      return null;
    }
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

  /** Null when it can't be known: no usage access, an old Android version or an old native build. */
  async queryPickups(startMs: number, endMs: number): Promise<PickupResult[] | null> {
    if (!nativeMod || typeof nativeMod.queryPickups !== "function") return null;
    try {
      const raw = await nativeMod.queryPickups(startMs, endMs);
      const parsed: unknown = raw == null ? null : JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as PickupResult[]) : null;
    } catch {
      return null;
    }
  },

  async listInstalledApps(): Promise<InstalledAppInfo[]> {
    if (!nativeMod || typeof nativeMod.listInstalledApps !== "function") return [];
    const raw = await nativeMod.listInstalledApps();
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as InstalledAppInfo[]) : [];
    } catch {
      return [];
    }
  },

  onBackgroundUsageTick(cb: (ev: BackgroundUsageTickEvent) => void): () => void {
    if (!nativeMod || typeof nativeMod.addListener !== "function") return () => undefined;
    try {
      const sub = nativeMod.addListener("onBackgroundUsageTick", (raw) => {
        const pkg =
          typeof raw.packageName === "string" && raw.packageName.trim().length > 0
            ? raw.packageName.trim()
            : null;
        const appName =
          typeof raw.appName === "string" && raw.appName.trim().length > 0
            ? raw.appName.trim()
            : null;
        cb({
          packageName: pkg,
          appName,
          isGame: Boolean(raw.isGame),
          nowMs: typeof raw.nowMs === "number" ? raw.nowMs : Date.now(),
        });
      });
      return () => sub.remove();
    } catch {
      return () => undefined;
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

  async getDeviceName(): Promise<string> {
    if (!nativeMod) return Platform.OS === "web" ? "Web" : "Android";
    return nativeMod.getDeviceName();
  },

  async isOnWifi(): Promise<boolean> {
    if (!nativeMod) return false;
    return nativeMod.isOnWifi();
  },

  async startNsdDiscovery(): Promise<void> {
    if (!nativeMod) return;
    await nativeMod.startNsdDiscovery();
  },

  async stopNsdDiscovery(): Promise<void> {
    if (!nativeMod) return;
    await nativeMod.stopNsdDiscovery();
  },

  /** Self-update. Present only in builds that include the native updater. */
  hasUpdaterApi: Boolean(nativeMod && typeof nativeMod.downloadUpdate === "function"),

  async getAppVersion(): Promise<NativeAppVersion | null> {
    if (!nativeMod || typeof nativeMod.getAppVersion !== "function") return null;
    return nativeMod.getAppVersion();
  },

  async canInstallPackages(): Promise<boolean> {
    if (!nativeMod) return false;
    return nativeMod.canInstallPackages();
  },

  async openInstallPermissionSettings(): Promise<void> {
    if (!nativeMod) return;
    await nativeMod.openInstallPermissionSettings();
  },

  async downloadUpdate(url: string, sha256: string, allowHttp = false): Promise<string> {
    if (!nativeMod) throw new Error("Updates aren't available in this build.");
    return nativeMod.downloadUpdate(url, sha256, allowHttp);
  },

  async installUpdate(path: string): Promise<void> {
    if (!nativeMod) throw new Error("Updates aren't available in this build.");
    await nativeMod.installUpdate(path);
  },

  onUpdateProgress(cb: (ev: UpdateProgressEvent) => void): () => void {
    if (!nativeMod) return () => undefined;
    const sub = nativeMod.addListener("onUpdateProgress", cb);
    return () => sub.remove();
  },

  onDesktopDiscovered(cb: (ev: DesktopDiscoveredEvent) => void): () => void {
    if (!nativeMod) return () => undefined;
    const sub = nativeMod.addListener("onDesktopDiscovered", cb);
    return () => sub.remove();
  },

  async randomHex(byteLen: number): Promise<string> {
    if (nativeMod) return nativeMod.randomHex(byteLen);
    const len = Math.max(1, Math.min(64, Math.floor(byteLen)));
    const bytes = new Uint8Array(len);
    if (globalThis.crypto?.getRandomValues) {
      globalThis.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < len; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return bytesToHex(bytes);
  },

  async computeHmacSha256(keyB64: string, message: string): Promise<string> {
    if (nativeMod) return nativeMod.computeHmacSha256(keyB64, message);
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      throw new Error("WebCrypto unavailable for computeHmacSha256");
    }
    const keyBytes = base64ToBytes(keyB64);
    const key = await subtle.importKey(
      "raw",
      toArrayBuffer(keyBytes),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await subtle.sign("HMAC", key, new TextEncoder().encode(message));
    return bytesToHex(new Uint8Array(sig));
  },

  async encryptSyncFrame(keyB64: string, plaintextUtf8: string): Promise<string> {
    if (nativeMod) return nativeMod.encryptSyncFrame(keyB64, plaintextUtf8);
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || !globalThis.crypto?.getRandomValues) {
      throw new Error("WebCrypto unavailable for encryptSyncFrame");
    }
    const keyBytes = base64ToBytes(keyB64);
    const iv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(iv);
    const key = await subtle.importKey("raw", toArrayBuffer(keyBytes), "AES-GCM", false, [
      "encrypt",
    ]);
    const ctBuf = await subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv), tagLength: 128 },
      key,
      new TextEncoder().encode(plaintextUtf8),
    );
    return JSON.stringify({
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(ctBuf)),
    });
  },

  async decryptSyncFrame(keyB64: string, ivB64: string, ctB64: string): Promise<string> {
    if (nativeMod) return nativeMod.decryptSyncFrame(keyB64, ivB64, ctB64);
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      throw new Error("WebCrypto unavailable for decryptSyncFrame");
    }
    const keyBytes = base64ToBytes(keyB64);
    const iv = base64ToBytes(ivB64);
    const ct = base64ToBytes(ctB64);
    const key = await subtle.importKey("raw", toArrayBuffer(keyBytes), "AES-GCM", false, [
      "decrypt",
    ]);
    const ptBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv), tagLength: 128 },
      key,
      toArrayBuffer(ct),
    );
    return new TextDecoder().decode(ptBuf);
  },

  async unwrapPairingKey(
    code: string,
    clientNonce: string,
    ivB64: string,
    wrappedKeyB64: string,
  ): Promise<string> {
    if (nativeMod) {
      return nativeMod.unwrapPairingKey(code, clientNonce, ivB64, wrappedKeyB64);
    }
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      throw new Error("WebCrypto unavailable for unwrapPairingKey");
    }
    const wrapKeyBytes = await subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`locus-pair:${code}:${clientNonce}`),
    );
    const iv = base64ToBytes(ivB64);
    const wrapped = base64ToBytes(wrappedKeyB64);
    const key = await subtle.importKey("raw", wrapKeyBytes, "AES-GCM", false, ["decrypt"]);
    const rawKeyBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv), tagLength: 128 },
      key,
      toArrayBuffer(wrapped),
    );
    return bytesToBase64(new Uint8Array(rawKeyBuf));
  },
};
