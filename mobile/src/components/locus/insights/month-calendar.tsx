import { useState } from "react";
import { Pressable, View } from "react-native";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Text } from "@/components/ui/text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MonthDay } from "@/db/insights";
import { formatDuration, formatHumanDate, localDateStr } from "@/format";
import { cn } from "@/lib/utils";
import { ChartDetail, StrengthLegend } from "./chart";

type Metric = "total" | "deep" | "quality";

const METRICS: { value: Metric; label: string; noun: string }[] = [
  { value: "total", label: "Total", noun: "focus" },
  { value: "deep", label: "Deep", noun: "deep work" },
  { value: "quality", label: "Quality", noun: "quality" },
];

const valueOf = (d: MonthDay, metric: Metric) =>
  metric === "quality" ? (d.avgQuality ?? 0) : metric === "deep" ? d.deepSec : d.focusSec;

export function MonthCalendar({ ym, days }: { ym: string; days: MonthDay[] }) {
  const [metric, setMetric] = useState<Metric>("total");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const today = localDateStr();
  const max = metric === "quality" ? 100 : Math.max(1, ...days.map((d) => valueOf(d, metric)));
  const selected = days.find((d) => d.date === selectedDate);

  const [y, m] = ym.split("-").map(Number);
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7; // Monday-first
  const cells: (MonthDay | null)[] = [...Array(lead).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));

  return (
    <Card>
      <CardHeader>
        <View className="flex-row items-center justify-between gap-3">
          <CardTitle>Calendar</CardTitle>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            className="h-8"
            value={metric}
            onValueChange={(v) => {
              const next = METRICS.find((o) => o.value === v);
              if (next) setMetric(next.value);
            }}
            accessibilityLabel="Calendar shows"
          >
            {METRICS.map((o, i) => (
              <ToggleGroupItem key={o.value} value={o.value} isFirst={i === 0} isLast={i === METRICS.length - 1} className="px-2.5">
                <Text className="text-xs">{o.label}</Text>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </View>
        <CardDescription>Greener days had more {METRICS.find((o) => o.value === metric)?.noun}</CardDescription>
      </CardHeader>
      <CardContent className="gap-3">
        <View className="gap-1.5">
          <View className="flex-row gap-1.5" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
              <Text key={i} className="flex-1 text-center text-[11px] text-muted-foreground">
                {d}
              </Text>
            ))}
          </View>
          {weeks.map((week, wi) => (
            <View key={wi} className="flex-row gap-1.5">
              {week.map((d, di) => {
                if (!d) return <View key={di} className="aspect-square flex-1" />;
                const value = valueOf(d, metric);
                const strength = value > 0 ? Math.max(0.12, Math.min(1, value / max)) : 0;
                return (
                  <Pressable
                    key={di}
                    accessibilityRole="button"
                    accessibilityState={{ selected: d.date === selectedDate }}
                    accessibilityLabel={`${formatHumanDate(d.date)}: ${dayText(d, today)}`}
                    hitSlop={3}
                    onPress={() => setSelectedDate((cur) => (cur === d.date ? null : d.date))}
                    className="aspect-square flex-1"
                  >
                    <View
                      className={cn(
                        "absolute inset-0 items-center justify-center overflow-hidden rounded-md bg-foreground/[0.05]",
                        d.date > today && "opacity-40",
                      )}
                    >
                      <View className="absolute inset-0 bg-focus" style={{ opacity: strength * 0.55 }} />
                      <Text className={cn("text-[11px] tabular-nums", value > 0 ? "text-foreground" : "text-muted-foreground")}>{d.dayNum}</Text>
                    </View>
                    {d.date === today && <View className="absolute inset-0 rounded-md border border-foreground/40" />}
                    {d.date === selectedDate && <View className="absolute -inset-0.5 rounded-lg border-[1.5px] border-foreground" />}
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
        <StrengthLegend low="Less" high="More" steps={[0.08, 0.2, 0.34, 0.55]} />
        {selected && <ChartDetail title={formatHumanDate(selected.date)} detail={dayText(selected, today)} />}
      </CardContent>
    </Card>
  );
}

function dayText(d: MonthDay, today: string): string {
  if (d.focusSec === 0) return d.date > today ? "Upcoming" : "No sessions";
  const parts = [`${formatDuration(d.focusSec)} focus`, `${formatDuration(d.deepSec)} deep`];
  if (d.avgQuality != null) parts.push(`quality ${Math.round(d.avgQuality)}`);
  return parts.join(" · ");
}
