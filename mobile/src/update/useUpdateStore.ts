import { create } from "zustand";
import { locusNative, type UpdateProgressEvent } from "@/native/locusNative";

// Self-update for the sideloaded Android app. Mirrors the desktop updater: the release
// workflow publishes latest-android.json next to the APK on GitHub Releases; Locus checks
// it on launch (when allowed) or on demand, downloads the APK, verifies it natively and
// opens the system installer.
const DEFAULT_MANIFEST_URL = "https://github.com/locus-timer/locus/releases/latest/download/latest-android.json";
// EXPO_PUBLIC_LOCUS_UPDATE_URL points a test build at a local server. Plain HTTP is
// accepted only in such a build; release builds don't set it and require HTTPS.
const MANIFEST_URL = process.env.EXPO_PUBLIC_LOCUS_UPDATE_URL || DEFAULT_MANIFEST_URL;
const ALLOW_HTTP = MANIFEST_URL.startsWith("http://");
const RECHECK_AFTER_MS = 12 * 60 * 60 * 1000;

interface ReleaseManifest {
  version: string;
  versionCode: number;
  url: string;
  sha256: string;
  notes?: string | null;
}

export interface AvailableUpdate {
  version: string;
  versionCode: number;
  url: string;
  sha256: string;
}

type Phase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "needsPermission" }
  | { kind: "downloading"; downloadedBytes: number; totalBytes: number | null }
  | { kind: "installing" }
  | { kind: "failed"; message: string };

interface UpdateState {
  currentVersion: string | null;
  currentVersionCode: number | null;
  available: AvailableUpdate | null;
  upToDate: boolean;
  phase: Phase;
  lastCheckedMs: number;
  supported: boolean;
  /** Loads the installed version and listens for installer progress. Call once at startup. */
  start: () => void;
  check: (opts?: { quiet?: boolean }) => Promise<void>;
  /** Re-checks on launch or resume when the last check is old enough. */
  checkIfDue: () => void;
  install: () => Promise<void>;
  openInstallPermission: () => void;
  /** After the user returns from Android's install permission screen, carry on with the update. */
  onForeground: () => void;
}

let started = false;

function isManifest(v: unknown): v is ReleaseManifest {
  const m = v as Partial<ReleaseManifest> | null;
  return (
    !!m &&
    typeof m.version === "string" &&
    typeof m.versionCode === "number" &&
    typeof m.url === "string" &&
    (m.url.startsWith("https://") || (ALLOW_HTTP && m.url.startsWith("http://"))) &&
    typeof m.sha256 === "string" &&
    /^[0-9a-f]{64}$/i.test(m.sha256)
  );
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  currentVersion: null,
  currentVersionCode: null,
  available: null,
  upToDate: false,
  phase: { kind: "idle" },
  lastCheckedMs: 0,
  supported: locusNative.hasUpdaterApi,

  start: () => {
    if (started || !locusNative.hasUpdaterApi) return;
    started = true;
    void locusNative.getAppVersion().then((v) => {
      if (v) set({ currentVersion: v.versionName, currentVersionCode: v.versionCode });
    });
    locusNative.onUpdateProgress((ev: UpdateProgressEvent) => {
      switch (ev.stage) {
        case "downloading":
          set({ phase: { kind: "downloading", downloadedBytes: ev.downloadedBytes, totalBytes: ev.totalBytes } });
          break;
        case "downloaded":
        case "installing":
        case "confirming":
          set({ phase: { kind: "installing" } });
          break;
        case "cancelled":
          set({ phase: { kind: "idle" } });
          break;
        case "failed":
          set({ phase: { kind: "failed", message: ev.message ?? "The update didn't install." } });
          break;
        case "installed":
          set({ phase: { kind: "idle" } });
          break;
      }
    });
  },

  check: async ({ quiet = false } = {}) => {
    const busy = get().phase.kind;
    if (!locusNative.hasUpdaterApi || busy === "checking" || busy === "downloading" || busy === "installing") return;
    set({ phase: { kind: "checking" }, upToDate: false });
    try {
      let code = get().currentVersionCode;
      if (code == null) {
        const v = await locusNative.getAppVersion();
        if (v) {
          code = v.versionCode;
          set({ currentVersion: v.versionName, currentVersionCode: v.versionCode });
        }
      }
      const res = await fetch(`${MANIFEST_URL}?t=${Date.now()}`, { headers: { Accept: "application/json" } });
      if (res.status === 404) throw new Error("No Android release has been published yet.");
      if (!res.ok) throw new Error(`Update check failed (HTTP ${res.status}).`);
      const manifest: unknown = await res.json();
      if (!isManifest(manifest)) throw new Error("The release information is incomplete.");
      const newer = code != null && manifest.versionCode > code;
      set({
        available: newer
          ? { version: manifest.version, versionCode: manifest.versionCode, url: manifest.url, sha256: manifest.sha256 }
          : null,
        upToDate: !newer,
        phase: { kind: "idle" },
        lastCheckedMs: Date.now(),
      });
    } catch (err) {
      const message =
        err instanceof TypeError
          ? "Couldn't reach GitHub. Check your connection."
          : err instanceof Error
            ? err.message
            : "Update check failed.";
      set({ phase: quiet ? { kind: "idle" } : { kind: "failed", message }, lastCheckedMs: Date.now() });
    }
  },

  checkIfDue: () => {
    if (Date.now() - get().lastCheckedMs < RECHECK_AFTER_MS) return;
    void get().check({ quiet: true });
  },

  install: async () => {
    const update = get().available;
    const busy = get().phase.kind;
    if (!update || busy === "downloading" || busy === "installing") return;
    if (!(await locusNative.canInstallPackages())) {
      set({ phase: { kind: "needsPermission" } });
      return;
    }
    set({ phase: { kind: "downloading", downloadedBytes: 0, totalBytes: null } });
    try {
      const path = await locusNative.downloadUpdate(update.url, update.sha256, ALLOW_HTTP);
      set({ phase: { kind: "installing" } });
      await locusNative.installUpdate(path);
    } catch (err) {
      set({ phase: { kind: "failed", message: err instanceof Error ? err.message : "The update didn't install." } });
    }
  },

  openInstallPermission: () => {
    void locusNative.openInstallPermissionSettings();
  },

  onForeground: () => {
    if (get().phase.kind !== "needsPermission") return;
    void locusNative.canInstallPackages().then((ok) => {
      if (ok && get().phase.kind === "needsPermission") {
        set({ phase: { kind: "idle" } });
        void get().install();
      }
    });
  },
}));

/** One line describing where the update stands, matching the desktop Updates row. */
export function updateStatusText(s: Pick<UpdateState, "currentVersion" | "available" | "upToDate" | "phase">): string {
  const current = s.currentVersion ?? "";
  switch (s.phase.kind) {
    case "checking":
      return "Checking for updates…";
    case "downloading": {
      const { downloadedBytes, totalBytes } = s.phase;
      const pct = totalBytes ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null;
      return pct != null ? `Downloading update (${pct}%)…` : "Downloading update…";
    }
    case "installing":
      return "Confirm the update in the Android installer.";
    case "needsPermission":
      return "Android needs your permission for Locus to install updates.";
    case "failed":
      return s.phase.message;
    case "idle":
      if (s.available) return `Version ${s.available.version} is available.`;
      if (s.upToDate) return `Version ${current} is up to date.`;
      return `Currently running version ${current}.`;
  }
}
