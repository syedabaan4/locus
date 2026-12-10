import type { ReactNode } from "react";

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  compact?: boolean;
  children?: ReactNode;
}

export function EmptyState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  compact = false,
  children,
}: EmptyStateProps) {
  return (
    <div
      className={`rounded-[20px] border border-[var(--color-border-subtle)] bg-[#161618]/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] flex flex-col items-center justify-center text-center ${
        compact ? "px-4 py-6" : "px-8 py-12"
      }`}
    >
      <div className="stagger-in stagger-1 flex flex-col items-center">
        <div
          aria-hidden="true"
          className={`rounded-2xl bg-white/[0.06] border border-[var(--color-border-subtle)] flex items-center justify-center text-[var(--color-text-secondary)] ${
            compact ? "w-9 h-9 mb-2.5" : "w-11 h-11 mb-3.5"
          }`}
        >
          {icon}
        </div>

        <h3
          className={`font-semibold text-[var(--color-text-primary)] tracking-[-0.01em] ${
            compact ? "text-[13px]" : "text-[15px]"
          }`}
        >
          {title}
        </h3>

        <p
          className={`text-[var(--color-text-secondary)] leading-relaxed max-w-md ${
            compact ? "mt-1 text-[11.5px]" : "mt-1.5 text-xs"
          }`}
        >
          {description}
        </p>
      </div>

      {children && <div className="stagger-in stagger-2 w-full mt-4">{children}</div>}

      {(actionLabel || secondaryLabel) && (
        <div
          className={`stagger-in stagger-2 flex items-center justify-center gap-2 ${
            compact ? "mt-3.5" : "mt-5"
          }`}
        >
          {actionLabel && onAction && (
            <button
              type="button"
              onClick={onAction}
              className={`btn-press rounded-full bg-white hover:bg-zinc-200 text-[#141416] font-semibold cursor-pointer ${
                compact ? "px-3.5 py-1.5 text-[11.5px]" : "px-4 py-2 text-xs"
              }`}
            >
              {actionLabel}
            </button>
          )}
          {secondaryLabel && onSecondary && (
            <button
              type="button"
              onClick={onSecondary}
              className={`btn-press rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.14] text-white/90 font-medium cursor-pointer ${
                compact ? "px-3.5 py-1.5 text-[11.5px]" : "px-4 py-2 text-xs"
              }`}
            >
              {secondaryLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
