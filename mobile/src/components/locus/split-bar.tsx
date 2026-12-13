import { Text } from "@/components/ui/text";
import { formatDuration } from "@/format";
import { cn } from "@/lib/utils";
import { View } from "react-native";

export function SplitBar({
  summary,
}: {
  summary: { totalTrackedSec: number; focusedSec: number; neutralSec: number; distractingSec: number };
}) {
  const parts = [
    { key: "Focused", sec: summary.focusedSec, cls: "bg-focus" },
    { key: "Neutral", sec: summary.neutralSec, cls: "bg-muted-foreground/45" },
    { key: "Distracting", sec: summary.distractingSec, cls: "bg-distract" },
  ];
  const shown = parts.filter((p) => p.sec > 0);
  return (
    <View className="gap-2.5">
      <View className="h-2 flex-row gap-0.5 overflow-hidden rounded-full">
        {shown.map((p) => (
          <View key={p.key} className={cn("h-full", p.cls)} style={{ flex: p.sec }} />
        ))}
      </View>
      <View className="flex-row flex-wrap gap-x-4 gap-y-1">
        {parts.map((p) => (
          <View key={p.key} className="flex-row items-center gap-1.5">
            <View className={cn("size-2 rounded-full", p.cls)} />
            <Text className="text-xs text-muted-foreground">{p.key}</Text>
            <Text className="text-xs tabular-nums">{formatDuration(p.sec)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
