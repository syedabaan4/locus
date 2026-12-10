interface DormantOrbCoreProps {
  active?: boolean;
}

/** Luminous periwinkle-white core inspired by the reference idle orb; calmly stationary until hovered or open. */
export function DormantOrbCore({ active = false }: DormantOrbCoreProps) {
  return (
    <span className="relative inline-flex items-center justify-center w-[16px] h-[16px] shrink-0">
      <span
        className={`absolute inset-0 rounded-full pointer-events-none ${active ? "locus-motion-loop" : ""}`}
        style={{
          background:
            "radial-gradient(circle, rgba(129, 140, 248, 0.72) 0%, rgba(129, 140, 248, 0.22) 52%, rgba(129, 140, 248, 0) 76%)",
          animation: active ? "locus-orb-breathe 3.2s ease-in-out infinite" : undefined,
          opacity: active ? 1 : 0.72,
        }}
      />
      <span
        className="relative w-[7px] h-[7px] rounded-full transition-transform duration-200"
        style={{
          background: "#E0E7FF",
          boxShadow: active
            ? "0 0 10px rgba(129, 140, 248, 0.95), 0 0 3px rgba(224, 231, 255, 0.95)"
            : "0 0 7px rgba(129, 140, 248, 0.75), 0 0 2px rgba(224, 231, 255, 0.85)",
        }}
      />
    </span>
  );
}

interface FocusRingGlyphProps {
  progress: number;
  distracted?: boolean;
}

const RING_RADIUS = 6.6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** Smooth radial progress ring around a subtle glowing center core dot. */
export function FocusRingGlyph({ progress, distracted = false }: FocusRingGlyphProps) {
  const clamped = Math.max(0.03, Math.min(1, progress));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped);
  const strokeColor = distracted
    ? "var(--color-status-distracting)"
    : "var(--color-status-focus)";
  const coreColor = distracted ? "#FECDD3" : "#A7F3D0";
  const glowColor = distracted ? "rgba(248, 113, 113, 0.5)" : "rgba(52, 211, 153, 0.45)";

  return (
    <span className="relative inline-flex items-center justify-center w-[18px] h-[18px] shrink-0">
      <svg
        viewBox="0 0 18 18"
        className="w-[18px] h-[18px]"
        style={{ filter: `drop-shadow(0 0 4px ${glowColor})` }}
        aria-hidden="true"
      >
        <circle
          cx="9"
          cy="9"
          r={RING_RADIUS}
          fill="none"
          stroke="rgba(255, 255, 255, 0.14)"
          strokeWidth="2"
        />
        {distracted && (
          <circle
            cx="9"
            cy="9"
            r="8.2"
            fill="none"
            stroke="var(--color-status-distracting)"
            strokeWidth="1.15"
            strokeDasharray="4 3"
            strokeLinecap="round"
            opacity="0.78"
          />
        )}
        <circle
          cx="9"
          cy="9"
          r={RING_RADIUS}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 9 9)"
          className="transition-[stroke-dashoffset,stroke] duration-300 ease-[var(--ease-out)]"
        />
        <circle
          cx="9"
          cy="9"
          r="2.2"
          fill={coreColor}
          className="locus-motion-loop"
          style={{
            transformOrigin: "9px 9px",
            animation: "locus-pause-breathe 2.6s ease-in-out infinite",
          }}
        />
      </svg>
    </span>
  );
}

interface FocusWaveGlyphProps {
  calm?: boolean;
}

/** Periwinkle beacon + 5 oscillating bars matching Free focus without colliding with Break sky blue. */
export function FocusWaveGlyph({ calm = false }: FocusWaveGlyphProps) {
  const bars = [
    { h: 7, delay: "0ms" },
    { h: 12, delay: "140ms" },
    { h: 9, delay: "280ms" },
    { h: 13, delay: "90ms" },
    { h: 7, delay: "220ms" },
  ];
  const cycleSec = calm ? "2.4s" : "1.15s";

  return (
    <span className="inline-flex items-center gap-[4px] h-[18px] shrink-0" aria-hidden="true">
      <span
        className="w-[6px] h-[6px] rounded-full shrink-0"
        style={{
          background: "var(--color-status-free)",
          boxShadow: "0 0 8px rgba(129, 140, 248, 0.85)",
        }}
      />
      <span className="inline-flex items-center gap-[2px] h-[14px]">
        {bars.map((b, i) => (
          <span
            key={i}
            className={`locus-motion-loop w-[2px] rounded-full origin-center ${
              calm ? "bg-white/75" : "bg-white/90"
            }`}
            style={{
              height: `${b.h}px`,
              animation: `locus-wave-bar ${cycleSec} ease-in-out ${b.delay} infinite`,
            }}
          />
        ))}
      </span>
    </span>
  );
}

/** Crisp amber lightning bolt with subtle twinkling micro-sparkles for overtime flow. */
export function OvertimeBoltGlyph() {
  return (
    <span className="relative inline-flex items-center justify-center w-[18px] h-[18px] shrink-0">
      <svg
        viewBox="0 0 18 18"
        className="w-[17px] h-[17px]"
        style={{ filter: "drop-shadow(0 0 5px rgba(251, 191, 36, 0.55))" }}
        aria-hidden="true"
      >
        <path
          d="M10.1 1.8 4.4 9.6a.45.45 0 0 0 .36.72h3.4l-1.15 5.42a.45.45 0 0 0 .8.37l5.75-7.75a.45.45 0 0 0-.36-.72H9.8l1.1-5.48a.45.45 0 0 0-.8-.36Z"
          fill="var(--color-status-overtime)"
        />
        <circle
          cx="14.4"
          cy="4.1"
          r="1"
          fill="#FDE68A"
          className="locus-motion-loop"
          style={{
            transformOrigin: "14.4px 4.1px",
            animation: "locus-sparkle 1.8s ease-in-out infinite",
          }}
        />
        <circle
          cx="3.5"
          cy="13.2"
          r="0.8"
          fill="#FDE68A"
          className="locus-motion-loop"
          style={{
            transformOrigin: "3.5px 13.2px",
            animation: "locus-sparkle 1.8s ease-in-out 0.75s infinite",
          }}
        />
      </svg>
    </span>
  );
}

interface SteamingCoffeeGlyphProps {
  tone: "short" | "long";
}

/** Steaming coffee mug outline with cool restorative break hues (distinct from overtime amber). */
export function SteamingCoffeeGlyph({ tone }: SteamingCoffeeGlyphProps) {
  const stroke = tone === "long" ? "#38BDF8" : "#7DD3FC";
  const glow = tone === "long" ? "rgba(56, 189, 248, 0.45)" : "rgba(125, 211, 252, 0.38)";

  return (
    <span className="relative inline-flex items-center justify-center w-[18px] h-[18px] shrink-0">
      <svg
        viewBox="0 0 18 18"
        fill="none"
        className="w-[18px] h-[18px]"
        style={{ filter: `drop-shadow(0 0 4px ${glow})` }}
        aria-hidden="true"
      >
        <path
          d="M5.6 6.2c-.3-.7.3-1.4 0-2.1"
          stroke={stroke}
          strokeWidth="1.25"
          strokeLinecap="round"
          className="locus-motion-loop"
          style={{ animation: "locus-steam-rise 2.2s ease-in-out 0s infinite" }}
        />
        <path
          d="M8.0 5.9c-.3-.8.3-1.5 0-2.3"
          stroke={stroke}
          strokeWidth="1.25"
          strokeLinecap="round"
          className="locus-motion-loop"
          style={{ animation: "locus-steam-rise 2.2s ease-in-out 0.55s infinite" }}
        />
        <path
          d="M10.4 6.2c-.3-.7.3-1.4 0-2.1"
          stroke={stroke}
          strokeWidth="1.25"
          strokeLinecap="round"
          className="locus-motion-loop"
          style={{ animation: "locus-steam-rise 2.2s ease-in-out 1.1s infinite" }}
        />
        <path
          d="M3.6 8.3h8.8v3.7a4.1 4.1 0 0 1-4.1 4.1h-.6a4.1 4.1 0 0 1-4.1-4.1V8.3Z"
          stroke={stroke}
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        <path
          d="M12.4 9.3h1.3a1.65 1.65 0 0 1 0 3.3h-1.3"
          stroke={stroke}
          strokeWidth="1.45"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

/** Muted breathing silver pause indicator inside a hairline ring. */
export function PausedBadgeGlyph() {
  return (
    <span className="inline-flex items-center justify-center w-[18px] h-[18px] shrink-0">
      <svg viewBox="0 0 18 18" className="w-[17px] h-[17px]" aria-hidden="true">
        <circle
          cx="9"
          cy="9"
          r="7"
          fill="none"
          stroke="rgba(255, 255, 255, 0.22)"
          strokeWidth="1.4"
        />
        <g
          className="locus-motion-loop"
          style={{ animation: "locus-pause-breathe 2.4s ease-in-out infinite" }}
        >
          <rect x="6.5" y="6" width="1.8" height="6" rx="0.9" fill="#D4D4D8" />
          <rect x="9.7" y="6" width="1.8" height="6" rx="0.9" fill="#D4D4D8" />
        </g>
      </svg>
    </span>
  );
}

/** Soft amber pulsing beacon when returning from lock/idle prompts. */
export function AwayBeaconGlyph() {
  return (
    <span className="relative inline-flex items-center justify-center w-[16px] h-[16px] shrink-0">
      <span
        className="locus-motion-loop absolute inset-[1px] rounded-full border border-amber-400/50"
        style={{ animation: "locus-orb-breathe 2.1s ease-in-out infinite" }}
      />
      <span
        className="w-[6.5px] h-[6.5px] rounded-full bg-amber-300"
        style={{ boxShadow: "0 0 8px rgba(251, 191, 36, 0.85)" }}
      />
    </span>
  );
}
