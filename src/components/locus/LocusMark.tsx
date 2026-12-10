import { cn } from "@/lib/utils";

/** The Locus mark: an open focus ring around a centered point. */
export function LocusMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn("size-4", className)}>
      <path
        d="M19.5 12a7.5 7.5 0 1 1-7.5-7.5"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
    </svg>
  );
}
