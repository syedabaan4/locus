import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "@/components/locus/error-boundary";
import { initWindowTheme } from "@/lib/theme";
import "@/styles/theme.css";
import { DashboardApp } from "./DashboardApp";

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  await import("@/dev/mockTauri");
}

initWindowTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary surface="dashboard">
      <DashboardApp />
    </ErrorBoundary>
  </StrictMode>,
);
