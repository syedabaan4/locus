import { AnimatePresence, motion, useReducedMotion } from "motion/react";

interface RollingDigitsProps {
  value: string;
  direction?: "down" | "up";
  className?: string;
  digitClassName?: string;
}

const DIGIT_RE = /^[0-9]$/;
const EASE_OUT_CUBIC = [0.23, 1, 0.32, 1] as const;

export function RollingDigits({
  value,
  direction = "down",
  className = "",
  digitClassName = "",
}: RollingDigitsProps) {
  const reducedMotion = useReducedMotion();
  const chars = Array.from(value);
  const dir = direction === "down" ? 1 : -1;

  return (
    <span
      dir="ltr"
      className={`inline-flex items-center leading-none tabular-nums select-none ${className}`}
      aria-label={value}
    >
      {chars.map((ch, idx) => {
        const slotKey = chars.length - 1 - idx;

        if (DIGIT_RE.test(ch)) {
          if (reducedMotion) {
            return (
              <span
                key={`slot-${slotKey}`}
                className={`relative inline-flex items-center justify-center h-[1.24em] leading-none ${digitClassName}`}
              >
                {ch}
              </span>
            );
          }

          return (
            <span
              key={`slot-${slotKey}`}
              className="relative inline-flex items-center justify-center overflow-hidden h-[1.24em] leading-none"
            >
              <span className="invisible select-none" aria-hidden="true">
                0
              </span>
              <AnimatePresence initial={false} mode="sync">
                <motion.span
                  key={`${slotKey}-${ch}`}
                  initial={{ y: dir * 9, opacity: 0, filter: "blur(2px)" }}
                  animate={{
                    y: 0,
                    opacity: 1,
                    filter: "blur(0px)",
                    transition: {
                      type: "spring",
                      duration: 0.28,
                      bounce: 0,
                    },
                  }}
                  exit={{
                    y: -dir * 9,
                    opacity: 0,
                    filter: "blur(2px)",
                    transition: { duration: 0.13, ease: EASE_OUT_CUBIC },
                  }}
                  className={`absolute inset-0 flex items-center justify-center ${digitClassName}`}
                >
                  {ch}
                </motion.span>
              </AnimatePresence>
            </span>
          );
        }

        if (ch === ":") {
          return (
            <span
              key={`sep-${slotKey}`}
              className="inline-flex items-center opacity-70 mx-[0.5px] -translate-y-[0.5px]"
            >
              :
            </span>
          );
        }

        if (ch === "+" || ch === "-") {
          return (
            <span key={`sign-${slotKey}`} className="inline-flex items-center opacity-85 mr-[0.5px]">
              {ch}
            </span>
          );
        }

        return (
          <span
            key={`unit-${slotKey}`}
            className="inline-flex items-center text-[0.82em] opacity-70 ml-[0.5px] translate-y-[0.5px]"
          >
            {ch}
          </span>
        );
      })}
    </span>
  );
}
