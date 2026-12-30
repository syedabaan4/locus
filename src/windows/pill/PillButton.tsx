import type { ComponentProps, CSSProperties, ReactNode } from "react";

interface PillButtonProps extends Omit<ComponentProps<"button">, "className" | "style"> {
  /** Diameter of the visible circle. */
  size: number;
  /** How far the click area reaches past the circle on each side, in px. Negative stops short of it. */
  hitLeft?: number;
  hitRight?: number;
  /** Styles the circle. Use `group-hover:` and `group-active:`, as the button around it is what's hovered. */
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * A round pill button whose click area is as tall as the pill. A press that misses opens the panel,
 * so neighbouring areas should meet without a gap or an overlap. It takes up the circle's width.
 */
export function PillButton({
  size,
  hitLeft = 0,
  hitRight = 0,
  className = "",
  style,
  children,
  ...props
}: PillButtonProps) {
  return (
    <button
      type="button"
      data-no-drag="true"
      {...props}
      style={{ width: size + hitLeft + hitRight, marginLeft: -hitLeft, marginRight: -hitRight, ...style }}
      className="group relative h-full shrink-0 cursor-pointer"
    >
      <span
        style={{ width: size, height: size, left: hitLeft, top: `calc(50% - ${size / 2}px)` }}
        className={`pointer-events-none absolute flex items-center justify-center rounded-full duration-150 ${className}`}
      >
        {children}
      </span>
    </button>
  );
}
