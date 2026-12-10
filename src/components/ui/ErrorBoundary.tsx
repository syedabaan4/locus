import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
  surface?: "dashboard" | "hud";
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Locus UI boundary caught:", error, info);
  }

  render() {
    if (this.state.error) {
      const isHud = this.props.surface === "hud";
      return (
        <div
          role="alert"
          className={`flex flex-col items-center justify-center p-6 text-center ${
            isHud
              ? "w-full h-full bg-[#161618] text-zinc-100 rounded-2xl border border-white/10"
              : "min-h-screen bg-[#0c0c0d] text-zinc-100"
          }`}
        >
          <div className="max-w-sm space-y-3">
            <h2 className="text-sm font-semibold text-white">Unable to render this view</h2>
            <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed break-words">
              Reload Locus to restore the interface. Your local focus data is safe.
              {this.state.error.message ? ` (${this.state.error.message})` : ""}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-press px-3.5 py-1.5 rounded-full bg-white hover:bg-zinc-200 text-[#141416] text-xs font-semibold cursor-pointer"
            >
              Reload view
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
