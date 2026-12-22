import { Component, type ErrorInfo, type ReactNode } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface Props {
  children: ReactNode;
  surface?: "dashboard" | "hud";
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Locus UI boundary caught:", error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const hud = this.props.surface === "hud";
    return (
      <div
        role="alert"
        className={cn(
          "flex flex-col items-center justify-center p-6 text-center",
          hud ? "hud-surface mx-auto size-full max-w-[448px] rounded-2xl" : "min-h-screen bg-background",
        )}
      >
        <div className="flex max-w-sm flex-col items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
            <TriangleAlert className="size-5" />
          </div>
          <h2 className="text-sm font-semibold">Something went wrong</h2>
          <p className="text-sm text-muted-foreground">
            Your focus data is safe. Reload to restore this view.
            {this.state.error.message && (
              <span className="mt-1 block font-mono text-xs opacity-70">{this.state.error.message}</span>
            )}
          </p>
          <Button size="sm" onClick={() => window.location.reload()}>
            <RotateCcw />
            Reload
          </Button>
        </div>
      </div>
    );
  }
}
