import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";

const EPOCH_MS = typeof performance !== "undefined" ? performance.now() : 0;
const TAU = Math.PI * 2;

/**
 * The canvas matches physical pixels, so it is sharp at any display scaling. A CSS transform
 * applied from outside the page (the README demo's camera zoom) can't be detected, so in dev
 * `?ringScale=N` renders the ring at N times resolution instead. Always 1 in production.
 */
const OVERSAMPLE = (() => {
  if (!import.meta.env.DEV || typeof window === "undefined") return 1;
  const n = Number(new URLSearchParams(window.location.search).get("ringScale"));
  return Number.isFinite(n) && n > 1 ? Math.min(8, n) : 1;
})();

interface ColorStop {
  pos: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

// Gradient 4 app icon palette: warm persimmon ember -> sunlit apricot-pearl -> cool silver mist -> twilight slate-indigo
const COLORED_STOPS: readonly ColorStop[] = [
  { pos: 0.0, r: 246, g: 134, b: 78, a: 0.98 },
  { pos: 0.2, r: 252, g: 184, b: 142, a: 0.96 },
  { pos: 0.38, r: 220, g: 226, b: 242, a: 0.86 },
  { pos: 0.54, r: 140, g: 148, b: 200, a: 0.46 },
  { pos: 0.68, r: 88, g: 94, b: 146, a: 0.14 },
  { pos: 0.81, r: 132, g: 126, b: 174, a: 0.28 },
  { pos: 0.92, r: 226, g: 124, b: 86, a: 0.8 },
  { pos: 1.0, r: 246, g: 134, b: 78, a: 0.98 },
];

// Precomputed LUT (256 entries) for fast, smooth angular color sampling per frame
const LUT_SIZE = 256;
const COLOR_LUT_R = new Float32Array(LUT_SIZE);
const COLOR_LUT_G = new Float32Array(LUT_SIZE);
const COLOR_LUT_B = new Float32Array(LUT_SIZE);
const COLOR_LUT_A = new Float32Array(LUT_SIZE);

(function buildColorLut() {
  for (let i = 0; i < LUT_SIZE; i++) {
    const u = i / LUT_SIZE;
    let s0 = COLORED_STOPS[0];
    let s1 = COLORED_STOPS[1];
    for (let j = 0; j < COLORED_STOPS.length - 1; j++) {
      if (u >= COLORED_STOPS[j].pos && u <= COLORED_STOPS[j + 1].pos) {
        s0 = COLORED_STOPS[j];
        s1 = COLORED_STOPS[j + 1];
        break;
      }
    }
    const span = Math.max(1e-5, s1.pos - s0.pos);
    const f = (u - s0.pos) / span;
    const smooth = f * f * (3 - 2 * f);
    COLOR_LUT_R[i] = s0.r + (s1.r - s0.r) * smooth;
    COLOR_LUT_G[i] = s0.g + (s1.g - s0.g) * smooth;
    COLOR_LUT_B[i] = s0.b + (s1.b - s0.b) * smooth;
    COLOR_LUT_A[i] = s0.a + (s1.a - s0.a) * smooth;
  }
})();

interface GeometryCache {
  pw: number;
  ph: number;
  imageData: ImageData;
  /** Compact list of ring pixel byte offsets (y * pw + x) * 4 */
  offsets: Uint32Array;
  theta: Float32Array;
  /** Exact 4x4 MSAA analytical ring coverage in [0, 1] */
  coreCov: Float32Array;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Precomputes exact 4x4 supersampled ring coverage once per physical size.
 * Subsequent animation frames only evaluate angular flow on ring pixels.
 */
function buildGeometry(
  ctx: CanvasRenderingContext2D,
  pw: number,
  ph: number,
  radiusRatio: number,
  strokeCss: number,
  cssSize: number,
): GeometryCache {
  const dpr = pw / cssSize;
  const cx = pw * 0.5;
  const cy = ph * 0.5;
  const minDim = Math.min(pw, ph);
  const R = radiusRatio * 0.5 * minDim;

  const strokePx = Math.max(1.25, strokeCss * dpr);
  const halfW = strokePx * 0.5;

  const offsetsList: number[] = [];
  const thetaList: number[] = [];
  const coreList: number[] = [];

  // 4x4 stratified subpixel grid for crisp circular MSAA
  const sub = [0.125, 0.375, 0.625, 0.875];

  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const distCenter = Math.abs(Math.hypot(dx, dy) - R);

      if (distCenter > halfW + 1.1) continue;

      let hits = 0;
      for (let sy = 0; sy < 4; sy++) {
        const py = y + sub[sy] - cy;
        for (let sx = 0; sx < 4; sx++) {
          const px = x + sub[sx] - cx;
          if (Math.abs(Math.hypot(px, py) - R) <= halfW) {
            hits++;
          }
        }
      }

      if (hits > 0) {
        offsetsList.push((y * pw + x) * 4);
        thetaList.push(Math.atan2(dy, dx));
        coreList.push(hits / 16);
      }
    }
  }

  return {
    pw,
    ph,
    imageData: ctx.createImageData(pw, ph),
    offsets: Uint32Array.from(offsetsList),
    theta: Float32Array.from(thetaList),
    coreCov: Float32Array.from(coreList),
  };
}

function renderFrame(
  ctx: CanvasRenderingContext2D,
  geo: GeometryCache,
  active: boolean,
  colored: boolean,
  time: number,
) {
  const data = geo.imageData.data;
  const offsets = geo.offsets;
  const thetas = geo.theta;
  const cores = geo.coreCov;
  const count = offsets.length;

  // Clockwise phase (screen Y is downward, so subtracting time rotates clockwise)
  const primaryPhase = -time * 1.45 - 0.24 * Math.sin(time * 0.85) + Math.PI * 0.65;
  const warpPhase = time * 0.85;
  const secondaryPhase = time * 0.72 + 0.25 * Math.sin(time * 0.55);

  const floorLum = active ? 0.23 : 0.13;
  const coloredFloor = active ? 0.24 : 0.14;

  for (let i = 0; i < count; i++) {
    const theta = thetas[i];
    const core = cores[i];

    const warp = 0.26 * Math.sin(theta + warpPhase);
    const a1 = theta + primaryPhase + warp;
    const w2 = 0.5 + 0.5 * Math.cos(theta * 2 + secondaryPhase);
    const shimmer = w2 * w2 * 0.16;

    let r: number;
    let g: number;
    let b: number;
    let coreAlpha: number;

    if (colored) {
      let u = a1 / TAU;
      u -= Math.floor(u);
      const idx = Math.min(LUT_SIZE - 1, (u * LUT_SIZE) | 0);

      const baseA = Math.max(coloredFloor, Math.min(1, COLOR_LUT_A[idx] + shimmer));
      const sMix = shimmer * 0.6;
      r = COLOR_LUT_R[idx] * (1 - sMix) + 255 * sMix;
      g = COLOR_LUT_G[idx] * (1 - sMix) + 246 * sMix;
      b = COLOR_LUT_B[idx] * (1 - sMix) + 236 * sMix;
      coreAlpha = core * baseA;
    } else {
      const w1 = 0.5 + 0.5 * Math.cos(a1);
      const flow = Math.min(1, Math.pow(w1, 0.72) * 0.88 + shimmer);
      const lum = floorLum + (1 - floorLum) * smoothstep(0.06, 0.8, flow);

      r = 248;
      g = 249;
      b = 253;
      coreAlpha = core * lum;
    }

    const outAlpha = coreAlpha > 0 ? Math.pow(coreAlpha, 0.84) : 0;

    const o = offsets[i];
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = Math.round(outAlpha * 255);
  }

  ctx.putImageData(geo.imageData, 0, 0);
}

/** Idle state: 1:1 physical-pixel, 4x4 MSAA single-pass SDF flowing ring (no glow). */
export function IdleRing({
  active = false,
  colored = false,
  size = "orb",
  scale = 1,
}: {
  active?: boolean;
  colored?: boolean;
  size?: "orb" | "compact";
  scale?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reducedMotion = useReducedMotion();
  const activeRef = useRef(active);
  const coloredRef = useRef(colored);
  activeRef.current = active;
  coloredRef.current = colored;

  const s = Math.min(1.4, Math.max(0.85, scale));
  const cssSize = Math.round((size === "orb" ? 18 : 15) * s);
  // Ring fills ~76% of the canvas box (~13.5px at 100% orb, scaling cleanly with pill size)
  const radiusRatio = 0.76;
  const strokeCss = (size === "orb" ? 1.55 : 1.45) * s;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let geo: GeometryCache | null = null;

    const syncPhysicalSize = (pw: number, ph: number) => {
      const nextW = Math.max(16, Math.round(pw * OVERSAMPLE));
      const nextH = Math.max(16, Math.round(ph * OVERSAMPLE));
      if (geo && geo.pw === nextW && geo.ph === nextH) return;
      canvas.width = nextW;
      canvas.height = nextH;
      geo = buildGeometry(ctx, nextW, nextH, radiusRatio, strokeCss, cssSize);
    };

    const fallbackDpr = Math.max(1, window.devicePixelRatio || 1);
    syncPhysicalSize(cssSize * fallbackDpr, cssSize * fallbackDpr);

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const dpBox = entry.devicePixelContentBoxSize?.[0];
        if (dpBox && dpBox.inlineSize > 0 && dpBox.blockSize > 0) {
          syncPhysicalSize(dpBox.inlineSize, dpBox.blockSize);
        } else {
          const dpr = Math.max(1, window.devicePixelRatio || 1);
          syncPhysicalSize(cssSize * dpr, cssSize * dpr);
        }
      }
      if (geo) {
        const t = reducedMotion ? 0.8 : (performance.now() - EPOCH_MS) / 1000;
        renderFrame(ctx, geo, activeRef.current, coloredRef.current, t);
      }
    });

    try {
      ro.observe(canvas, { box: "device-pixel-content-box" });
    } catch {
      ro.observe(canvas);
    }

    const tick = (now: number) => {
      if (geo) {
        const t = reducedMotion ? 0.8 : (now - EPOCH_MS) / 1000;
        renderFrame(ctx, geo, activeRef.current, coloredRef.current, t);
      }
      if (!reducedMotion && !document.hidden) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const onVis = () => {
      cancelAnimationFrame(rafId);
      if (!document.hidden && !reducedMotion) {
        rafId = requestAnimationFrame(tick);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    tick(performance.now());

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVis);
      ro.disconnect();
    };
  }, [active, colored, cssSize, radiusRatio, reducedMotion, strokeCss]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{ width: cssSize, height: cssSize }}
      className="block shrink-0 pointer-events-none"
    />
  );
}
