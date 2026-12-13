/**
 * Hex equivalents of the oklch tokens in global.css, for places that take a colour prop
 * instead of a className (SVG fills, native Switch, status bar). Keep the two in sync.
 */
export const COLORS = {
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
} as const;

export const RADIUS = {
  sm: 8,
  md: 10,
  lg: 12,
  xl: 16,
  full: 9999,
} as const;
