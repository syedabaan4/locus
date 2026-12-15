// User-facing wording for phone ↔ computer sync. Keep in step with the desktop
// Sync settings (src/windows/dashboard/SettingsView.tsx) and popover status line.
//
// Vocabulary: the phone calls the paired PC "your computer", or its name in
// status lines. Watching this phone during a computer focus session is
// "tracking" (setting: "Track phone during focus").

import type { SyncStatus } from "@/types";

/** The paired computer's name, or a generic fallback. */
export function computerName(status: Pick<SyncStatus, "pairedDevice">, fallback = "your computer"): string {
  return status.pairedDevice?.name?.trim() || fallback;
}

/** "Synced just now", "Synced 5m ago", "Synced 3h ago", "Synced 12 Dec". Matches desktop. */
export function formatLastSynced(utcSec: number | null | undefined, nowSec = Math.floor(Date.now() / 1000)): string {
  if (!utcSec || utcSec <= 0) return "Never synced";
  const diff = Math.max(0, nowSec - utcSec);
  if (diff < 60) return "Synced just now";
  if (diff < 3600) return `Synced ${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `Synced ${Math.floor(diff / 3600)}h ago`;
  return `Synced ${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(new Date(utcSec * 1000))}`;
}

/** One line under the computer's name in Settings. */
export function syncSummary(status: SyncStatus): string {
  const synced = formatLastSynced(status.lastSyncedAtUtc ?? status.pairedDevice?.lastSyncedAtUtc);
  if (status.syncing) return "Syncing…";
  return `${status.connected ? "Connected" : "Not connected"} · ${synced}`;
}

/** What to do when the computer isn't reachable, or null when connected. */
export function offlineHint(status: SyncStatus): string | null {
  if (status.connected) return null;
  if (!status.onWifi) return "Connect this phone to Wi-Fi to sync.";
  return `Open Locus on ${computerName(status)} and keep both on the same Wi-Fi.`;
}

const UNREACHABLE =
  "Couldn't reach your computer. Check that Locus is open on it and both devices are on the same Wi-Fi.";

/** Turn a raw sync or pairing error into something a person can act on. */
export function friendlySyncError(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.toLowerCase();
  if (m.includes("invalid pairing qr")) return "That isn't a Locus pairing code.";
  if (m.includes("expired") || m.includes("no active pairing") || m.includes("qr pairing proof") || m.includes("token mismatch")) {
    return "This code has expired. Choose Pair phone on your computer to get a new one.";
  }
  if (m.includes("invalid pairing code")) return "That code didn't match. Check the code on your computer.";
  if (m.includes("unpaired") || m.includes("revoked") || m.includes("authentication")) {
    return "Your computer no longer knows this phone. Unpair here, then pair again.";
  }
  if (m.includes("ip address or hostname") || m.includes("valid port")) return "Enter the address shown on your computer.";
  if (m.includes("cancelled")) return "Pairing was cancelled on your computer.";
  if (
    m.includes("timed out") ||
    m.includes("could not reach") ||
    m.includes("could not find") ||
    m.includes("failed connecting") ||
    m.includes("connection closed") ||
    m.includes("no desktop ip") ||
    m.includes("offline")
  ) {
    return UNREACHABLE;
  }
  return "Sync didn't finish. Try again.";
}
