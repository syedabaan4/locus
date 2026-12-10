/** Idle state: a plain dot. Brightens when the pill is hovered or the panel is open. */
export function IdleDot({ active = false }: { active?: boolean }) {
  return (
    <span className="inline-flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
      <span
        className={`size-[7px] rounded-full transition-colors duration-200 ${active ? "bg-foreground" : "bg-foreground/60"}`}
      />
    </span>
  );
}

const RING_RADIUS = 6.6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** Progress ring for a timed focus round. Turns red while a distracting app is in front. */
export function FocusRingGlyph({ progress, distracted = false }: { progress: number; distracted?: boolean }) {
  const clamped = Math.max(0.03, Math.min(1, progress));
  const color = distracted ? "var(--distract)" : "var(--focus)";

  return (
    <svg viewBox="0 0 18 18" className="size-[18px] shrink-0" aria-hidden="true">
      <circle cx="9" cy="9" r={RING_RADIUS} fill="none" stroke="currentColor" strokeOpacity={0.14} strokeWidth="2" />
      <circle
        cx="9"
        cy="9"
        r={RING_RADIUS}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={RING_CIRCUMFERENCE * (1 - clamped)}
        transform="rotate(-90 9 9)"
        className="transition-[stroke-dashoffset,stroke] duration-300 ease-(--ease-out)"
      />
    </svg>
  );
}

/** Open-ended focus (no planned length): a full ring, since there is no progress to show. */
export function FreeFocusGlyph({ distracted = false }: { distracted?: boolean }) {
  return (
    <svg viewBox="0 0 18 18" className="size-[18px] shrink-0" aria-hidden="true">
      <circle
        cx="9"
        cy="9"
        r={RING_RADIUS}
        fill="none"
        stroke={distracted ? "var(--distract)" : "var(--focus)"}
        strokeWidth="2"
        strokeDasharray="2.6 2.6"
      />
    </svg>
  );
}

const glyphClass = "size-[15px] shrink-0";

export function OvertimeGlyph() {
  return (
    <svg viewBox="0 0 18 18" className={glyphClass} aria-hidden="true">
      <path
        d="M10.1 1.8 4.4 9.6a.45.45 0 0 0 .36.72h3.4l-1.15 5.42a.45.45 0 0 0 .8.37l5.75-7.75a.45.45 0 0 0-.36-.72H9.8l1.1-5.48a.45.45 0 0 0-.8-.36Z"
        fill="var(--overtime)"
      />
    </svg>
  );
}

export function BreakGlyph() {
  return (
    <svg viewBox="0 0 18 18" fill="none" stroke="var(--break)" strokeWidth="1.45" className={glyphClass} aria-hidden="true">
      <path d="M3.6 7.3h8.8v4.2a4.1 4.1 0 0 1-4.1 4.1h-.6a4.1 4.1 0 0 1-4.1-4.1V7.3Z" strokeLinejoin="round" />
      <path d="M12.4 8.6h1.3a1.65 1.65 0 0 1 0 3.3h-1.3" strokeLinecap="round" />
      <path d="M6.4 2.6v2.2M9.6 2.6v2.2" strokeLinecap="round" />
    </svg>
  );
}

export function PausedGlyph() {
  return (
    <svg viewBox="0 0 18 18" className={glyphClass} aria-hidden="true">
      <rect x="5.4" y="4" width="2.4" height="10" rx="1" fill="currentColor" fillOpacity={0.7} />
      <rect x="10.2" y="4" width="2.4" height="10" rx="1" fill="currentColor" fillOpacity={0.7} />
    </svg>
  );
}

export function AwayGlyph() {
  return (
    <span className="inline-flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
      <span className="size-[7px] rounded-full bg-overtime" />
    </span>
  );
}
