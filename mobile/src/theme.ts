import { useUniwind } from "uniwind";

/**
 * Hex equivalents of the oklch tokens in global.css, for places that take a colour prop
 * instead of a className (SVG fills, native Switch, status bar). Keep the two in sync.
 */
export type ThemePalette = {
  background: string;
  sidebar: string;
  card: string;
  popover: string;
  secondary: string;
  muted: string;
  accent: string;
  border: string;
  input: string;
  foreground: string;
  mutedForeground: string;
  primary: string;
  primaryForeground: string;
  destructive: string;
  focus: string;
  break: string;
  overtime: string;
  distract: string;
};

export const DARK_COLORS: ThemePalette = {
  background: "#0a0a0c",
  sidebar: "#0d0e10",
  card: "#111113",
  popover: "#151618",
  secondary: "#202023",
  muted: "#1d1e20",
  accent: "#222326",
  border: "rgba(255, 255, 255, 0.08)",
  input: "rgba(255, 255, 255, 0.11)",
  foreground: "#f5f5f6",
  mutedForeground: "#9c9ea5",
  primary: "#f5f5f6",
  primaryForeground: "#111113",
  destructive: "#fb5f64",

  // Semantic hues, reserved for meaning
  focus: "#44d89f",
  break: "#68c8f4",
  overtime: "#fac053",
  distract: "#f96f70",
};

export const LIGHT_COLORS: ThemePalette = {
  background: "#f9f9fa",
  sidebar: "#f0f1f3",
  card: "#ffffff",
  popover: "#ffffff",
  secondary: "#e9eaed",
  muted: "#ecedef",
  accent: "#e8e9ed",
  border: "rgba(0, 0, 0, 0.08)",
  input: "rgba(0, 0, 0, 0.11)",
  foreground: "#0e0e11",
  mutedForeground: "#5f6065",
  primary: "#0e0e11",
  primaryForeground: "#fafafb",
  destructive: "#d0363b",

  // Semantic hues, reserved for meaning
  focus: "#008755",
  break: "#0078af",
  overtime: "#b87600",
  distract: "#d0363b",
};

export const COLORS = DARK_COLORS;

export function getThemeColors(theme: string): ThemePalette {
  return theme === "light" ? LIGHT_COLORS : DARK_COLORS;
}

export function useResolvedTheme(): "dark" | "light" {
  const { theme } = useUniwind();
  return theme === "light" ? "light" : "dark";
}

export function useThemeColors(): ThemePalette {
  return getThemeColors(useResolvedTheme());
}

export const RADIUS = {
  sm: 8,
  md: 10,
  lg: 12,
  xl: 16,
  full: 9999,
} as const;
