import { useState } from "react";
import Svg, { Circle, Line, Path } from "react-native-svg";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Text } from "@/components/ui/text";
import type { EndurancePoint } from "@/db/insights";
import { cn } from "@/lib/utils";
import { useThemeColors } from "@/theme";
import { ChartDetail, stepIndex, TouchChart } from "./chart";

const AXIS_W = 36;
const TOP = 22; // Room for the drop-off label above the curve
const PLOT_H = 150;
const MINUTES_H = 20;
const RIGHT = 10;
const LABEL_W = 110;
const SHARES = [0, 0.25, 0.5, 0.75, 1];

/** Share of sessions still unbroken at each minute, with the point where focus tends to fade. */
export function EnduranceCard({ points, dropOffMin }: { points: EndurancePoint[]; dropOffMin: number | null }) {
  const colors = useThemeColors();
  const [selectedMinute, setSelectedMinute] = useState<number | null>(null);
  const selectedIndex = points.findIndex((p) => p.minute === selectedMinute);
  const selected = points[selectedIndex];
  const last = points[points.length - 1];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Focus endurance</CardTitle>
        <CardDescription>Share of sessions still unbroken at each minute</CardDescription>
      </CardHeader>
      <CardContent className="gap-3">
        <TouchChart
          height={TOP + PLOT_H + MINUTES_H}
          label={`Focus endurance. ${percent(last)} of sessions still unbroken at minute ${last.minute}.${dropOffMin != null ? ` Drop-off around minute ${dropOffMin}.` : ""}`}
          selectedText={selected ? `Minute ${selected.minute}, ${percent(selected)} still focused` : undefined}
          onStep={(delta) => setSelectedMinute(points[stepIndex(selectedIndex, delta, points.length)].minute)}
          onPick={(x, _y, width) => {
            const i = Math.round(((x - AXIS_W) / (width - AXIS_W - RIGHT)) * (points.length - 1));
            setSelectedMinute(points[Math.min(points.length - 1, Math.max(0, i))].minute);
          }}
        >
          {(width) => {
            const x = (minute: number) => AXIS_W + ((minute - 1) / (last.minute - 1)) * (width - AXIS_W - RIGHT);
            const y = (share: number) => TOP + (1 - share) * PLOT_H;
            const curve = points
              .map((p, i) => (i === 0 ? `M${x(p.minute)} ${y(p.survival)}` : `H${x(p.minute)}V${y(p.survival)}`))
              .join("");
            const dropX = dropOffMin != null ? x(dropOffMin) : null;
            return (
              <>
                <Svg width={width} height={TOP + PLOT_H + 1}>
                  {SHARES.map((share) => (
                    <Line key={share} x1={AXIS_W} x2={width - RIGHT} y1={y(share)} y2={y(share)} stroke={colors.border} strokeWidth={1} />
                  ))}
                  <Path d={`${curve}V${y(0)}H${x(1)}Z`} fill={colors.focus} fillOpacity={0.1} />
                  <Path d={curve} fill="none" stroke={colors.focus} strokeWidth={2} strokeLinejoin="round" />
                  {dropX != null && (
                    <Line x1={dropX} x2={dropX} y1={TOP - 4} y2={y(0)} stroke={colors.overtime} strokeWidth={1.5} strokeDasharray="4 4" />
                  )}
                  {selected && (
                    <>
                      <Line
                        x1={x(selected.minute)}
                        x2={x(selected.minute)}
                        y1={TOP}
                        y2={y(0)}
                        stroke={colors.mutedForeground}
                        strokeWidth={1}
                      />
                      <Circle cx={x(selected.minute)} cy={y(selected.survival)} r={4} fill={colors.foreground} stroke={colors.card} strokeWidth={2} />
                    </>
                  )}
                </Svg>
                {SHARES.map((share) => (
                  <Text
                    key={share}
                    className="absolute left-0 text-[11px] leading-4 text-muted-foreground tabular-nums"
                    style={{ top: y(share) - 8 }}
                    allowFontScaling={false}
                  >
                    {`${share * 100}%`}
                  </Text>
                ))}
                {minuteTicks(last.minute).map((minute) => (
                  <Text
                    key={minute}
                    className="absolute text-center text-[11px] text-muted-foreground tabular-nums"
                    style={{ left: Math.min(width - 32, x(minute) - 16), top: TOP + PLOT_H + 5, width: 32 }}
                    allowFontScaling={false}
                  >
                    {`${minute}m`}
                  </Text>
                ))}
                {dropX != null && (
                  <Text
                    className={cn(
                      "absolute top-0 text-[11px] leading-4 text-overtime tabular-nums",
                      dropX < AXIS_W + LABEL_W / 2 ? "text-left" : dropX > width - LABEL_W / 2 ? "text-right" : "text-center",
                    )}
                    style={{ left: Math.min(width - LABEL_W, Math.max(AXIS_W, dropX - LABEL_W / 2)), width: LABEL_W }}
                    allowFontScaling={false}
                  >
                    {`Drop-off ~${dropOffMin}m`}
                  </Text>
                )}
              </>
            );
          }}
        </TouchChart>
        {selected && <ChartDetail title={`Minute ${selected.minute}`} detail={`${percent(selected)} still focused`} />}
      </CardContent>
    </Card>
  );
}

const percent = (p: EndurancePoint) => `${Math.round(p.survival * 100)}%`;

function minuteTicks(last: number): number[] {
  const step = last > 60 ? 30 : last > 30 ? 15 : 5;
  return Array.from({ length: Math.floor(last / step) }, (_, i) => (i + 1) * step);
}
