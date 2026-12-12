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
  const hasDigits = chars.some((c) => DIGIT_RE.test(c));
  const dir = direction === "down" ? 1 : -1;

  if (!hasDigits) {
    return (
      <span
        dir="ltr"
        className={`inline-flex items-center h-[1.24em] leading-none select-none ${className}`}
        aria-label={value}
      >
        {value}
      </span>
    );
  }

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
                  initial={{ y: dir * 7, opacity: 0 }}
                  animate={{
                    y: 0,
                    opacity: 1,
                    transition: {
                      duration: 0.17,
                      ease: EASE_OUT_CUBIC,
                    },
                  }}
                  exit={{
                    y: -dir * 7,
                    opacity: 0,
                    transition: { duration: 0.09, ease: EASE_OUT_CUBIC },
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
