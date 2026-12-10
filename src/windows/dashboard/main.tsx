import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "../../components/ui/ErrorBoundary";
import "../../styles/theme.css";
import { DashboardApp } from "./DashboardApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary surface="dashboard">
      <DashboardApp />
    </ErrorBoundary>
  </StrictMode>,
);
