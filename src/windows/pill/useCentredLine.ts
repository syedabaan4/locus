import { useLayoutEffect, useState } from "react";

/** Height of Geist's capitals and digits, in em. */
export const CAP_HEIGHT = 0.71;

/** Where the browser puts the baseline, from the top of a line of this size. */
function measureBaseline(fontPx: number, lineHeightPx: number): number {
  const line = document.createElement("div");
  line.style.cssText = `position:absolute;top:0;left:0;visibility:hidden;white-space:nowrap;font-size:${fontPx}px;line-height:${lineHeightPx}px`;
  const mark = document.createElement("span");
  mark.style.cssText = "display:inline-block;width:0;height:0";
  line.append("0", mark);
  document.body.append(line);
  const baseline = mark.getBoundingClientRect().bottom - line.getBoundingClientRect().top;
  line.remove();
  return baseline;
}

function centreLine(fontPx: number, barPx: number, dpr: number) {
  let lineHeight = Math.round(fontPx * 1.24 * dpr) / dpr;
  let baseline = measureBaseline(fontPx, lineHeight);
  // One line height in two puts the baseline on half a pixel, where rounding can go either way
  if (Math.abs(baseline * dpr - Math.round(baseline * dpr)) > 0.2) {
    lineHeight += 1 / dpr;
    baseline = measureBaseline(fontPx, lineHeight);
  }
  const top = Math.round((barPx / 2 + (fontPx * CAP_HEIGHT) / 2 - baseline) * dpr) / dpr;
  return { lineHeight: `${lineHeight}px`, top };
}

/**
 * The line height and top that centre a line of digits in a bar, as the bot is centred in it.
 * CSS centres the line box instead, and the browser rounds the font's ascent and descent, so the
 * digits would sit up to two pixels off, by an amount that changes with the pill's size. Both are
 * whole device pixels, to stay sharp.
 */
export function useCentredLine(fontPx: number, barPx: number, dpr: number) {
  const [line, setLine] = useState(() => centreLine(fontPx, barPx, dpr));
  useLayoutEffect(() => {
    let current = true;
    const measure = () => {
      if (!current) return;
      const next = centreLine(fontPx, barPx, dpr);
      setLine((prev) => (prev.top === next.top && prev.lineHeight === next.lineHeight ? prev : next));
    };
    measure();
    // Geist may still be loading when the pill first appears
    void document.fonts.ready.then(measure);
    return () => {
      current = false;
    };
  }, [fontPx, barPx, dpr]);
  return line;
}
