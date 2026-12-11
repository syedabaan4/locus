import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";

const EPOCH_MS = typeof performance !== "undefined" ? performance.now() : 0;

function drawFlowingRing(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  radiusRatio: number,
  strokePx: number,
  glowScale: number,
  active: boolean,
  colored: boolean,
  time: number,
) {
  ctx.clearRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.5;
  const r = radiusRatio * 0.5 * Math.min(w, h);
  const fullCircle = Math.PI * 2;

  // Organic clockwise flow with gentle velocity breathing
  const primaryAngle = time * 1.45 + 0.28 * Math.sin(time * 0.85) - Math.PI * 0.65;
  const secondaryAngle = -time * 0.72 + 0.22 * Math.cos(time * 0.52) + Math.PI * 0.35;

  const hasConic = typeof ctx.createConicGradient === "function";

  if (hasConic) {
    // 1. Subtle soft luminous halo tucked behind the bright crest
    if (glowScale > 0) {
      const haloLayers: ReadonlyArray<[number, number]> = [
        [strokePx * 4.4, 0.04 * glowScale],
        [strokePx * 2.8, 0.08 * glowScale],
        [strokePx * 1.8, 0.13 * glowScale],
      ];
      for (const [lw, peak] of haloLayers) {
        const g = ctx.createConicGradient(primaryAngle, cx, cy);
        if (colored) {
          // App icon palette: warm persimmon-ember crest -> soft silver mist -> cool slate-indigo
          g.addColorStop(0.0, `rgba(244, 132, 78, ${(peak * 1.05).toFixed(4)})`);
          g.addColorStop(0.22, `rgba(250, 174, 126, ${(peak * 0.85).toFixed(4)})`);
          g.addColorStop(0.42, `rgba(186, 196, 224, ${(peak * 0.42).toFixed(4)})`);
          g.addColorStop(0.58, `rgba(116, 124, 176, ${(peak * 0.14).toFixed(4)})`);
          g.addColorStop(0.72, "rgba(84, 90, 140, 0)");
          g.addColorStop(0.86, `rgba(218, 128, 92, ${(peak * 0.45).toFixed(4)})`);
          g.addColorStop(1.0, `rgba(244, 132, 78, ${(peak * 1.05).toFixed(4)})`);
        } else {
          g.addColorStop(0.0, `rgba(247, 248, 251, ${peak.toFixed(4)})`);
          g.addColorStop(0.24, `rgba(247, 248, 251, ${(peak * 0.85).toFixed(4)})`);
          g.addColorStop(0.46, `rgba(247, 248, 251, ${(peak * 0.22).toFixed(4)})`);
          g.addColorStop(0.62, "rgba(247, 248, 251, 0)");
          g.addColorStop(0.76, "rgba(247, 248, 251, 0)");
          g.addColorStop(0.90, `rgba(247, 248, 251, ${(peak * 0.52).toFixed(4)})`);
          g.addColorStop(1.0, `rgba(247, 248, 251, ${peak.toFixed(4)})`);
        }

        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, fullCircle);
        ctx.strokeStyle = g;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
    }

    // 2. Quiet continuous base track so the circle always reads whole
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, fullCircle);
    ctx.strokeStyle = colored
      ? active
        ? "rgba(156, 164, 206, 0.28)"
        : "rgba(136, 144, 188, 0.18)"
      : active
        ? "rgba(247, 248, 251, 0.22)"
        : "rgba(247, 248, 251, 0.13)";
    ctx.lineWidth = strokePx;
    ctx.stroke();

    // 3. Primary crisp flowing conic ring
    const primary = ctx.createConicGradient(primaryAngle, cx, cy);
    if (colored) {
      // Subtle Gradient 4 palette: warm persimmon -> sunlit apricot-pearl -> cool silver mist -> twilight slate-indigo
      primary.addColorStop(0.0, "rgba(246, 134, 78, 0.98)");
      primary.addColorStop(0.20, "rgba(252, 178, 134, 0.96)");
      primary.addColorStop(0.38, "rgba(218, 224, 238, 0.84)");
      primary.addColorStop(0.54, "rgba(138, 146, 196, 0.44)");
      primary.addColorStop(0.68, "rgba(86, 92, 142, 0.10)");
      primary.addColorStop(0.80, "rgba(116, 120, 168, 0.22)");
      primary.addColorStop(0.91, "rgba(218, 122, 86, 0.76)");
      primary.addColorStop(1.0, "rgba(246, 134, 78, 0.98)");
    } else {
      primary.addColorStop(0.0, "rgba(250, 251, 255, 0.98)");
      primary.addColorStop(0.26, "rgba(248, 249, 253, 0.94)");
      primary.addColorStop(0.48, "rgba(247, 248, 251, 0.44)");
      primary.addColorStop(0.64, "rgba(247, 248, 251, 0.04)");
      primary.addColorStop(0.76, "rgba(247, 248, 251, 0.08)");
      primary.addColorStop(0.90, "rgba(248, 249, 253, 0.72)");
      primary.addColorStop(1.0, "rgba(250, 251, 255, 0.98)");
    }

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, fullCircle);
    ctx.strokeStyle = primary;
    ctx.lineWidth = strokePx;
    ctx.stroke();

    // 4. Subtle counter-flowing secondary harmonic so the bright crest organically swells & glides
    const secondary = ctx.createConicGradient(secondaryAngle, cx, cy);
    if (colored) {
      secondary.addColorStop(0.0, "rgba(255, 244, 234, 0.30)");
      secondary.addColorStop(0.18, "rgba(222, 228, 242, 0.16)");
      secondary.addColorStop(0.42, "rgba(140, 148, 198, 0)");
      secondary.addColorStop(0.82, "rgba(140, 148, 198, 0)");
      secondary.addColorStop(1.0, "rgba(255, 244, 234, 0.30)");
    } else {
      secondary.addColorStop(0.0, "rgba(255, 255, 255, 0.34)");
      secondary.addColorStop(0.18, "rgba(255, 255, 255, 0.16)");
      secondary.addColorStop(0.42, "rgba(255, 255, 255, 0)");
      secondary.addColorStop(0.82, "rgba(255, 255, 255, 0)");
      secondary.addColorStop(1.0, "rgba(255, 255, 255, 0.34)");
    }

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, fullCircle);
    ctx.strokeStyle = secondary;
    ctx.lineWidth = strokePx;
    ctx.stroke();
    return;
  }

  // Fallback for environments without createConicGradient
  const segments = 64;
  ctx.lineWidth = strokePx;
  ctx.lineCap = "round";
  for (let i = 0; i < segments; i++) {
    const t0 = (i / segments) * fullCircle;
    const t1 = ((i + 1.15) / segments) * fullCircle;
    const mid = (t0 + t1) * 0.5;
    const wave = 0.5 + 0.5 * Math.cos(mid - primaryAngle);
    const floor = active ? 0.22 : 0.13;
    const lum = floor + (1 - floor) * Math.pow(wave, 0.85);
    ctx.beginPath();
    ctx.arc(cx, cy, r, t0, t1);
    ctx.strokeStyle = colored
      ? `rgba(${Math.round(112 + 138 * wave)}, ${Math.round(120 + 48 * wave)}, ${Math.round(176 - 84 * wave)}, ${lum.toFixed(3)})`
      : `rgba(248, 249, 253, ${lum.toFixed(3)})`;
    ctx.stroke();
  }
}

/** Idle state: physical-pixel-matched 2D canvas flowing luminous ring. */
export function IdleRing({
  active = false,
  colored = false,
  size = "orb",
}: {
  active?: boolean;
  colored?: boolean;
  size?: "orb" | "compact";
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reducedMotion = useReducedMotion();
  const activeRef = useRef(active);
  const coloredRef = useRef(colored);
  activeRef.current = active;
  coloredRef.current = colored;

  const cssSize = size === "orb" ? 34 : 20;
  // Ring fills ~58% of the 38px orb (~20px diameter) and ~68% of the 20px compact box (~13.6px diameter)
  const radiusRatio = size === "orb" ? 0.58 : 0.68;
  const strokeCss = size === "orb" ? 1.8 : 1.6;
  const glowScale = size === "orb" ? 0.85 : 0.4;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Match exact devicePixelRatio so Chromium never applies fractional resampling blur
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const pw = Math.round(cssSize * dpr);
    const ph = Math.round(cssSize * dpr);
    canvas.width = pw;
    canvas.height = ph;

    let rafId = 0;

    const render = (now: number) => {
      const t = reducedMotion ? 0.8 : (now - EPOCH_MS) / 1000;
      drawFlowingRing(
        ctx,
        pw,
        ph,
        radiusRatio,
        strokeCss * dpr,
        glowScale,
        activeRef.current,
        coloredRef.current,
        t,
      );
      if (!reducedMotion && !document.hidden) {
        rafId = requestAnimationFrame(render);
      }
    };

    const onVis = () => {
      cancelAnimationFrame(rafId);
      if (!document.hidden && !reducedMotion) {
        rafId = requestAnimationFrame(render);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    render(performance.now());

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [active, colored, cssSize, glowScale, radiusRatio, reducedMotion, strokeCss]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{ width: cssSize, height: cssSize }}
      className="block shrink-0 pointer-events-none"
    />
  );
}
