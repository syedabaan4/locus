import { useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { FADE_EASE, FADE_EASE_CSS, REDUCED_MS, SHELL_EASE_CSS, SHELL_MS } from "./pillMotion";

interface RollingDigitsProps {
  value: string;
  direction?: "down" | "up";
  className?: string;
  digitClassName?: string;
}

const DIGIT_RE = /^[0-9]$/;

/** Keep every digit on a permanent GPU layer so Motion never drops to `transform: none` on the last frame. */
const keepGpuTransform = ({ y }: { y?: string | number }) => {
  const ty = typeof y === "number" ? `${y}px` : (y ?? "0px");
  return `translate3d(0, ${ty}, 0)`;
};

export function RollingDigits({
  value,
  direction = "down",
  className = "",
  digitClassName = "",
}: RollingDigitsProps) {
  const reducedMotion = useReducedMotion();
  const all = Array.from(value);
  // A leading sign ("+" in overtime) expands via CSS grid 0fr->1fr (no px->auto snap)
  const sign = all[0] === "+" || all[0] === "-" ? all[0] : null;
  const lastSignRef = useRef<string>("+");
  if (sign) lastSignRef.current = sign;
  const chars = sign ? all.slice(1) : all;
  const hasDigits = chars.some((c) => DIGIT_RE.test(c));
  const dir = direction === "down" ? 1 : -1;

  return (
    <span
      dir="ltr"
      className={`inline-flex items-baseline whitespace-nowrap leading-[1.24] tabular-nums select-none ${className}`}
      aria-label={value}
    >
      {/* Persistent grid slot for leading sign so it never snaps when switching px -> auto */}
      <span
        aria-hidden={!sign || undefined}
        style={{
          display: "inline-grid",
          gridTemplateColumns: sign && hasDigits ? "1fr" : "0fr",
          opacity: sign && hasDigits ? 0.85 : 0,
          transform: "translate3d(0, 0, 0)",
          willChange: "opacity",
          transition: reducedMotion
            ? `opacity ${REDUCED_MS}ms ${FADE_EASE_CSS}`
            : `grid-template-columns ${SHELL_MS}ms ${SHELL_EASE_CSS}, opacity 160ms ${FADE_EASE_CSS}`,
        }}
        className="shrink-0 items-baseline leading-[1.24]"
      >
        <span className="overflow-hidden whitespace-nowrap">
          <span className="pr-[0.5px]">{sign ?? lastSignRef.current}</span>
        </span>
      </span>

      {!hasDigits ? (
        <span
          style={{ transform: "translate3d(0, 0, 0)" }}
          className="inline-flex items-center whitespace-nowrap h-[1.24em] leading-[1.24] select-none"
        >
          {value}
        </span>
      ) : (
        chars.map((ch, idx) => {
          const slotKey = chars.length - 1 - idx;

          if (DIGIT_RE.test(ch)) {
            if (reducedMotion) {
              return (
                <span
                  key={`slot-${slotKey}`}
                  className={`relative inline-block shrink-0 h-[1.24em] leading-[1.24] text-center tracking-normal ${digitClassName}`}
                >
                  {ch}
                </span>
              );
            }

            return (
              <span
                key={`slot-${slotKey}`}
                className="relative inline-block shrink-0 leading-[1.24] tracking-normal"
              >
                <span className="invisible block select-none leading-[1.24]" aria-hidden="true">
                  0
                </span>
                <span className="pointer-events-none absolute inset-0 overflow-y-clip">
                  <AnimatePresence initial={false} mode="sync">
                    <motion.span
                      key={`${slotKey}-${ch}`}
                      initial={{ y: `${dir * 55}%`, opacity: 0 }}
                      animate={{
                        y: "0%",
                        opacity: 1,
                        transition: {
                          duration: 0.185,
                          ease: FADE_EASE,
                        },
                      }}
                      exit={{
                        y: `${-dir * 55}%`,
                        opacity: 0,
                        transition: { duration: 0.13, ease: FADE_EASE },
                      }}
                      transformTemplate={keepGpuTransform}
                      style={{ willChange: "transform, opacity" }}
                      className={`absolute inset-x-0 top-0 text-center leading-[1.24] ${digitClassName}`}
                    >
                      {ch}
                    </motion.span>
                  </AnimatePresence>
                </span>
              </span>
            );
          }

          if (ch === ":") {
            return (
              <span
                key={`sep-${slotKey}`}
                className="inline-block shrink-0 opacity-70 mx-[0.5px] -translate-y-[0.06em] leading-[1.24]"
              >
                :
              </span>
            );
          }

          return (
            <span
              key={`unit-${slotKey}`}
              className="inline-block shrink-0 text-[0.82em] opacity-75 ml-[0.12em] leading-[1.24]"
            >
              {ch}
            </span>
          );
        })
      )}
    </span>
  );
}
