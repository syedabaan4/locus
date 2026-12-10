import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "../../components/ui/ErrorBoundary";
import "../../styles/theme.css";
import { PopoverApp } from "./PopoverApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary surface="hud">
      <PopoverApp />
    </ErrorBoundary>
  </StrictMode>,
);
