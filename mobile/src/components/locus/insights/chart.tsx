import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

/**
 * A chart that is one touch target, so parts too small for a finger can still be picked:
 * `onPick` gets the touch position and the chart chooses what is nearest. Screen readers get
 * the summary, and step through the parts by swiping up or down.
 */
export function TouchChart({
  height,
  label,
  selectedText,
  onPick,
  onStep,
  children,
}: {
  height: number;
  label: string;
  selectedText?: string;
  onPick: (x: number, y: number, width: number) => void;
  onStep: (delta: 1 | -1) => void;
  children: (width: number) => ReactNode;
}) {
  const [width, setWidth] = useState(0);
  return (
    <Pressable
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={selectedText ? { text: selectedText } : undefined}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onStep(e.nativeEvent.actionName === "decrement" ? -1 : 1)}
      style={{ height }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      onPress={(e) => {
        const { locationX, locationY } = e.nativeEvent;
        if (width > 0 && Number.isFinite(locationX)) onPick(locationX, locationY, width);
      }}
    >
      <View pointerEvents="none" className="absolute inset-0">
        {width > 0 && children(width)}
      </View>
    </Pressable>
  );
}

/** The next part when stepping through a chart; starts at either end when nothing is selected. */
export function stepIndex(current: number, delta: 1 | -1, count: number): number {
  if (current < 0) return delta > 0 ? 0 : count - 1;
  return Math.min(count - 1, Math.max(0, current + delta));
}

/** What the selected part of a chart says. */
export function ChartDetail({ title, value, detail }: { title: string; value?: string; detail: string }) {
  return (
    <View className="gap-0.5">
      <View className="flex-row items-baseline justify-between gap-3">
        <Text className="flex-1 text-sm" numberOfLines={1}>
          {title}
        </Text>
        {value ? <Text className="text-[13px] text-muted-foreground tabular-nums">{value}</Text> : null}
      </View>
      <Text className="text-xs text-muted-foreground tabular-nums">{detail}</Text>
    </View>
  );
}

export function Legend({ swatch, label }: { swatch: string; label: string }) {
  return (
    <View className="flex-row items-center gap-1.5">
      <View className={cn("h-2 w-2 rounded-full", swatch)} />
      <Text className="text-xs text-muted-foreground">{label}</Text>
    </View>
  );
}

/** Four steps of green between two words, for charts that use strength of colour. */
export function StrengthLegend({ low, high, steps }: { low: string; high: string; steps: number[] }) {
  return (
    <View className="flex-row items-center justify-end gap-1.5">
      <Text className="text-xs text-muted-foreground">{low}</Text>
      {steps.map((opacity) => (
        <View key={opacity} className="size-3 overflow-hidden rounded-[3px] bg-foreground/[0.05]">
          <View className="absolute inset-0 bg-focus" style={{ opacity }} />
        </View>
      ))}
      <Text className="text-xs text-muted-foreground">{high}</Text>
    </View>
  );
}
