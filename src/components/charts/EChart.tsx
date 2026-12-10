import { useEffect, useRef } from "react";
import * as echarts from "echarts";

export const CHART_TOOLTIP_BASE = {
  backgroundColor: "rgba(15, 15, 18, 0.96)",
  borderColor: "rgba(255, 255, 255, 0.12)",
  borderWidth: 1,
  padding: [8, 12] as [number, number],
  textStyle: { color: "#f4f4f5", fontSize: 12 },
  extraCssText:
    "border-radius: 12px; backdrop-filter: blur(12px); box-shadow: 0 12px 28px -4px rgba(0, 0, 0, 0.65);",
} as const;

interface EChartProps {
  option: echarts.EChartsOption;
  className?: string;
  height?: number;
  ariaLabel?: string;
}

export function EChart({ option, className = "", height = 260, ariaLabel }: EChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    const ro = new ResizeObserver(() => {
      chart.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    chartRef.current?.setOption(
      {
        animation: !reducedMotion,
        animationDuration: reducedMotion ? 0 : 320,
        animationEasing: "cubicOut",
        animationDurationUpdate: reducedMotion ? 0 : 200,
        animationEasingUpdate: "cubicOut",
        ...option,
      },
      { notMerge: true },
    );
  }, [option]);

  return (
    <div
      ref={containerRef}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      className={`w-full ${className}`}
      style={{ height: `${height}px` }}
    />
  );
}
