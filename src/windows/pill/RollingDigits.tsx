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
  const all = Array.from(value);
  // A leading sign ("+" in overtime) grows and fades in or out instead of popping and shifting the digits
  const sign = all[0] === "+" || all[0] === "-" ? all[0] : null;
  const chars = sign ? all.slice(1) : all;
  const hasDigits = chars.some((c) => DIGIT_RE.test(c));
  const dir = direction === "down" ? 1 : -1;

  if (!hasDigits) {
    return (
      <span
        dir="ltr"
        className={`inline-flex items-center whitespace-nowrap h-[1.24em] leading-[1.24] select-none ${className}`}
        aria-label={value}
      >
        {value}
      </span>
    );
  }

  return (
    <span
      dir="ltr"
      className={`inline-flex items-baseline whitespace-nowrap leading-[1.24] tabular-nums select-none ${className}`}
      aria-label={value}
    >
      <AnimatePresence initial={false}>
        {sign && (
          <motion.span
            key="sign"
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, width: 0 }}
            animate={reducedMotion ? { opacity: 0.85 } : { opacity: 0.85, width: "auto" }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, width: 0 }}
            transition={{ duration: 0.17, ease: EASE_OUT_CUBIC }}
            className="inline-flex shrink-0 items-baseline overflow-hidden leading-[1.24]"
          >
            <span className="pr-[0.5px]">{sign}</span>
          </motion.span>
        )}
      </AnimatePresence>
      {chars.map((ch, idx) => {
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
      })}
    </span>
  );
}
