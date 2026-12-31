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

  // w-max: the sign's 1fr slot has a min-content width of 0, so a shrink-to-fit parent would leave
  // it out of the box and the digits would spill past the right edge.
  return (
    <span
      dir="ltr"
      style={{ transform: "translate3d(0, 0, 0)" }}
      className={`inline-flex w-max items-baseline whitespace-nowrap leading-[inherit] tabular-nums select-none ${className}`}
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
        className="shrink-0 items-baseline leading-[inherit]"
      >
        <span className="overflow-hidden whitespace-nowrap">
          <span className="pr-[0.5px]">{sign ?? lastSignRef.current}</span>
        </span>
      </span>

      {!hasDigits ? (
        <span
          style={{ transform: "translate3d(0, 0, 0)" }}
          className="inline-flex items-center whitespace-nowrap leading-[inherit] select-none"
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
                  className={`relative inline-block shrink-0 leading-[inherit] text-center tracking-normal ${digitClassName}`}
                >
                  {ch}
                </span>
              );
            }

            return (
              <span
                key={`slot-${slotKey}`}
                className="relative inline-block shrink-0 leading-[inherit] tracking-normal"
              >
                <span className="invisible block select-none leading-[inherit]" aria-hidden="true">
                  0
                </span>
                <span className="pointer-events-none absolute inset-0 overflow-y-clip">
                  <AnimatePresence initial={false} mode="sync">
                    <motion.span
                      key={`${slotKey}-${ch}`}
                      initial={{ y: `${dir * 50}%`, opacity: 0 }}
                      animate={{
                        y: "0%",
                        opacity: 1,
                        transition: {
                          duration: 0.185,
                          ease: FADE_EASE,
                        },
                      }}
                      exit={{
                        y: `${-dir * 50}%`,
                        opacity: 0,
                        transition: { duration: 0.13, ease: FADE_EASE },
                      }}
                      className={`absolute inset-x-0 top-0 text-center leading-[inherit] ${digitClassName}`}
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
                className="inline-block shrink-0 opacity-70 mx-[0.5px] -translate-y-[0.06em] leading-[inherit]"
              >
                :
              </span>
            );
          }

          return (
            <span
              key={`unit-${slotKey}`}
              className="inline-block shrink-0 opacity-75 ml-[0.1em] leading-[inherit]"
            >
              {/* Only this inner span is smaller, and it adds no height. A smaller slot has a higher
                  baseline, which makes the row taller and centres all of it on half a pixel. */}
              <span className="text-[0.82em] leading-[0]">{ch}</span>
            </span>
          );
        })
      )}
    </span>
  );
}
