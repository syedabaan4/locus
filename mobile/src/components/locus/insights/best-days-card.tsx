import { View } from "react-native";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Text } from "@/components/ui/text";
import type { WeekdayAverage } from "@/db/insights";
import { formatDuration } from "@/format";

const BAR_H = 120;

export function BestDaysCard({ weekdays }: { weekdays: WeekdayAverage[] }) {
  // Whole minutes, as on the desktop chart
  const days = weekdays.map((d) => ({ name: d.dayName, minutes: Math.round(d.avgDeepSec / 60) }));
  const max = Math.max(1, ...days.map((d) => d.minutes));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Best days</CardTitle>
        <CardDescription>Average deep work by weekday</CardDescription>
      </CardHeader>
      <CardContent className="flex-row items-end">
        {days.map((d) => (
          <View key={d.name} accessible accessibilityLabel={`${d.name}: ${formatDuration(d.minutes * 60)}`} className="flex-1 items-center gap-2">
            <View className="w-full items-center justify-end border-b border-border px-1" style={{ height: BAR_H + 18 }}>
              {d.minutes > 0 && (
                <>
                  <Text className="mb-1 text-[11px] text-muted-foreground tabular-nums" numberOfLines={1}>
                    {formatDuration(d.minutes * 60)}
                  </Text>
                  <View className="w-full rounded-t-[5px] bg-focus" style={{ height: (d.minutes / max) * BAR_H }} />
                </>
              )}
            </View>
            <Text className="text-xs text-muted-foreground">{d.name}</Text>
          </View>
        ))}
      </CardContent>
    </Card>
  );
}
