import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "../../components/ui/ErrorBoundary";
import "../../styles/theme.css";
import { PillApp } from "./PillApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary surface="hud">
      <PillApp />
    </ErrorBoundary>
  </StrictMode>,
);
