import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "@/components/locus/error-boundary";
import "@/styles/theme.css";
import { PillApp } from "./PillApp";

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  await import("@/dev/mockTauri");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary surface="hud">
      <PillApp />
    </ErrorBoundary>
  </StrictMode>,
);
