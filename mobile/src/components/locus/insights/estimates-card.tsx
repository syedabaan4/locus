import { View } from "react-native";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Text } from "@/components/ui/text";
import { RAN_OVER_RATIO, type TaskEstimate } from "@/db/insights";
import { formatDuration } from "@/format";
import { cn } from "@/lib/utils";
import { Legend } from "./chart";

/** Estimated against actual time per task, amber where the task ran well over. */
export function EstimatesCard({ estimates }: { estimates: TaskEstimate[] }) {
  // Whole minutes, as on the desktop chart
  const tasks = estimates.slice(0, 8).map((t) => ({
    id: t.taskId,
    title: t.title,
    estimated: Math.round(t.estimatedSec / 60),
    actual: Math.round(t.actualSec / 60),
    ranOver: t.ratio > RAN_OVER_RATIO,
  }));
  const max = Math.max(1, ...tasks.flatMap((t) => [t.estimated, t.actual]));

  if (tasks.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Estimated vs. actual</CardTitle>
        </CardHeader>
        <CardContent className="gap-1 py-4">
          <Text className="text-center text-sm font-medium">No estimated tasks yet</Text>
          <Text className="text-center text-[13px] leading-5 text-muted-foreground">Set an estimate when you add a task.</Text>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Estimated vs. actual</CardTitle>
        <View className="mt-1 flex-row flex-wrap gap-x-4 gap-y-1">
          <Legend swatch="bg-muted-foreground/45" label="Estimated" />
          <Legend swatch="bg-foreground" label="Actual" />
          {tasks.some((t) => t.ranOver) && <Legend swatch="bg-overtime" label="Ran over" />}
        </View>
      </CardHeader>
      <CardContent className="gap-4">
        {tasks.map((t) => (
          <View
            key={t.id}
            accessible
            accessibilityLabel={`${t.title}: estimated ${minutes(t.estimated)}, took ${minutes(t.actual)}${t.ranOver ? ", ran over" : ""}`}
            className="gap-1.5"
          >
            <Text className="text-sm" numberOfLines={1}>
              {t.title}
            </Text>
            <TimeBar value={t.estimated} max={max} barClass="bg-muted-foreground/45" textClass="text-muted-foreground" />
            <TimeBar
              value={t.actual}
              max={max}
              barClass={t.ranOver ? "bg-overtime" : "bg-foreground"}
              textClass={t.ranOver ? "text-overtime" : "text-foreground"}
            />
          </View>
        ))}
      </CardContent>
    </Card>
  );
}

function TimeBar({ value, max, barClass, textClass }: { value: number; max: number; barClass: string; textClass: string }) {
  return (
    <View className="flex-row items-center gap-2">
      <View className="flex-1">
        <View className={cn("h-2 min-w-1 rounded-full", barClass)} style={{ width: `${(value / max) * 100}%` }} />
      </View>
      <Text className={cn("w-14 text-right text-xs tabular-nums", textClass)}>{minutes(value)}</Text>
    </View>
  );
}

const minutes = (m: number) => formatDuration(m * 60);
