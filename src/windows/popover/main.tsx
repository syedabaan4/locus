import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "@/components/locus/error-boundary";
import { initWindowTheme } from "@/lib/theme";
import "@/styles/theme.css";
import { PopoverApp } from "./PopoverApp";

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  await import("@/dev/mockTauri");
}

initWindowTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary surface="hud">
      <PopoverApp />
    </ErrorBoundary>
  </StrictMode>,
);
