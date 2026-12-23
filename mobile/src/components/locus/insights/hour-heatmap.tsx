import { useState } from "react";
import { View } from "react-native";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Text } from "@/components/ui/text";
import type { HourCell } from "@/db/insights";
import { formatDuration } from "@/format";
import { ChartDetail, stepIndex, StrengthLegend, TouchChart } from "./chart";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_W = 32;
const ROW_H = 24;
const HOURS_H = 18;
const MIN_HOURS = 12;

/** Average quality by weekday and hour. Only the hours in use are drawn, so cells stay readable. */
export function HourHeatmap({ cells }: { cells: HourCell[] }) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const used = cells.filter((c) => c.sessionCount > 0);
  const { first, count } = hourRange(used);
  const shown = cells.filter((c) => c.hour >= first && c.hour < first + count);
  const selected = shown.find((c) => keyOf(c) === selectedKey);

  const qualities = used.map((c) => c.avgQuality).filter((q) => q != null);
  const lo = Math.min(...qualities);
  const hi = Math.max(...qualities);
  const strength = (q: number | null) => (q == null ? 0 : hi > lo ? (q - lo) / (hi - lo) : 1);
  const best = used.reduce<HourCell | null>((a, c) => (c.avgQuality != null && c.avgQuality > (a?.avgQuality ?? -1) ? c : a), null);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Focus by hour</CardTitle>
        <CardDescription>Average session quality for each hour of the week</CardDescription>
      </CardHeader>
      <CardContent className="gap-3">
        <TouchChart
          height={ROW_H * 7 + HOURS_H}
          label={`Focus quality by weekday and hour.${best ? ` Highest on ${cellName(best)}, ${cellText(best)}` : ""}`}
          selectedText={selected ? `${cellName(selected)}, ${cellText(selected)}` : undefined}
          onStep={(delta) => {
            const next = used[stepIndex(used.findIndex((c) => keyOf(c) === selectedKey), delta, used.length)];
            setSelectedKey(next ? keyOf(next) : null);
          }}
          onPick={(x, y, width) => {
            const col = Math.floor((x - DAY_W) / ((width - DAY_W) / count));
            const dow = Math.floor(y / ROW_H);
            const hit = shown.find((c) => c.dow === dow && c.hour === first + col);
            setSelectedKey(hit ? keyOf(hit) : null);
          }}
        >
          {(width) => {
            const colW = (width - DAY_W) / count;
            const every = [2, 3, 4, 6].find((n) => colW * n >= 28) ?? 6;
            return (
              <>
                {DAYS.map((day, dow) => (
                  <View key={day} className="absolute left-0 justify-center" style={{ top: dow * ROW_H, height: ROW_H }}>
                    <Text className="text-[11px] text-muted-foreground" allowFontScaling={false}>
                      {day}
                    </Text>
                  </View>
                ))}
                {shown.map((c) => (
                  <View
                    key={keyOf(c)}
                    className="absolute p-px"
                    style={{ left: DAY_W + (c.hour - first) * colW, top: c.dow * ROW_H, width: colW, height: ROW_H }}
                  >
                    <View className="flex-1 overflow-hidden rounded-[3px] bg-foreground/[0.05]">
                      {c.sessionCount > 0 && (
                        <View className="absolute inset-0 bg-focus" style={{ opacity: 0.15 + strength(c.avgQuality) * 0.8 }} />
                      )}
                    </View>
                    {c === selected && <View className="absolute -inset-px rounded-[5px] border-[1.5px] border-foreground" />}
                  </View>
                ))}
                {Array.from({ length: count }, (_, i) => first + i)
                  .filter((hour) => hour % every === 0)
                  .map((hour) => (
                    <Text
                      key={hour}
                      className="absolute text-center text-[11px] text-muted-foreground tabular-nums"
                      style={{ left: DAY_W + (hour - first + 0.5) * colW - 12, top: ROW_H * 7 + 2, width: 24 }}
                      allowFontScaling={false}
                    >
                      {String(hour).padStart(2, "0")}
                    </Text>
                  ))}
              </>
            );
          }}
        </TouchChart>
        <StrengthLegend low="Lower" high="Higher" steps={[0.15, 0.35, 0.6, 0.9]} />
        {selected && <ChartDetail title={cellName(selected)} detail={cellText(selected)} />}
      </CardContent>
    </Card>
  );
}

const keyOf = (c: HourCell) => `${c.dow}-${c.hour}`;
const cellName = (c: HourCell) => `${DAYS[c.dow]} ${String(c.hour).padStart(2, "0")}:00`;

function cellText(c: HourCell): string {
  if (c.sessionCount === 0) return "No sessions";
  const parts = [`${c.sessionCount} ${c.sessionCount === 1 ? "session" : "sessions"}`, formatDuration(c.totalFocusSec)];
  if (c.avgQuality != null) parts.push(`quality ${Math.round(c.avgQuality)}`);
  return parts.join(" · ");
}

/** From the earliest to the latest hour with a session, widened to half a day. */
function hourRange(used: HourCell[]): { first: number; count: number } {
  const hours = used.map((c) => c.hour);
  const min = Math.min(...hours);
  const max = Math.max(...hours);
  const count = Math.max(MIN_HOURS, max - min + 1);
  const spare = count - (max - min + 1);
  return { first: Math.min(24 - count, Math.max(0, min - Math.floor(spare / 2))), count };
}
