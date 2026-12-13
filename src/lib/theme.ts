import { useSyncExternalStore } from "react";
import { api, onSettingsChanged } from "@/lib/api";
import type { ThemeMode } from "@/lib/types";

const STORAGE_KEY = "locus.theme";

type ResolvedTheme = "dark" | "light";

let currentMode: ThemeMode = readStoredTheme();
let resolvedTheme: ResolvedTheme = resolveTheme(currentMode);
let mediaQuery: MediaQueryList | null = null;
const listeners = new Set<() => void>();

function normalizeTheme(value: unknown): ThemeMode {
  if (value === "light" || value === "system" || value === "dark") {
    return value;
  }
  return "dark";
}

function readStoredTheme(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  if (import.meta.env.DEV) {
    const fromUrl = new URLSearchParams(window.location.search).get("theme");
    if (fromUrl === "light" || fromUrl === "dark" || fromUrl === "system") {
      return fromUrl;
    }
  }
  try {
    return normalizeTheme(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return "dark";
  }
}

function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "light") return "light";
  if (mode === "dark") return "dark";
  return systemPrefersDark() ? "dark" : "light";
}

function syncDom(next: ResolvedTheme) {
  resolvedTheme = next;
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.classList.toggle("dark", next === "dark");
    root.classList.toggle("light", next === "light");
    root.style.colorScheme = next;
  }
  for (const fn of listeners) {
    fn();
  }
}

function ensureSystemListener() {
  if (mediaQuery || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return;
  }
  mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  mediaQuery.addEventListener("change", () => {
    if (currentMode === "system") {
      syncDom(resolveTheme("system"));
    }
  });
}

export function applyTheme(mode: ThemeMode) {
  const next = normalizeTheme(mode);
  currentMode = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  ensureSystemListener();
  syncDom(resolveTheme(next));
}

export function initWindowTheme() {
  ensureSystemListener();
  syncDom(resolveTheme(currentMode));

  void api
    .fetchSettings()
    .then((s) => applyTheme(s.theme))
    .catch(() => undefined);

  void onSettingsChanged((s) => applyTheme(s.theme)).catch(() => undefined);
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribe, () => resolvedTheme, () => "dark");
}
