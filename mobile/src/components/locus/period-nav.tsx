import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { ChevronLeft, ChevronRight } from "lucide-react-native";
import { View } from "react-native";

/** Previous / current / next control for date-ranged views. */
export function PeriodNav({
  label,
  unit,
  onPrev,
  onNext,
  isCurrent,
  onReset,
}: {
  label: string;
  unit: "day" | "week" | "month";
  onPrev: () => void;
  onNext: () => void;
  isCurrent: boolean;
  onReset: () => void;
}) {
  const currentLabel = unit === "day" ? "Today" : unit === "week" ? "This week" : "This month";
  return (
    <View className="flex-row items-center justify-between gap-2">
      <View className="flex-1 flex-row items-center rounded-lg border border-border bg-card p-0.5">
        <Button variant="ghost" size="icon-sm" accessibilityLabel={`Previous ${unit}`} onPress={onPrev}>
          <Icon as={ChevronLeft} className="size-4" />
        </Button>
        <Text className="flex-1 text-center text-sm font-medium tabular-nums" numberOfLines={1}>
          {label}
        </Text>
        <Button
          variant="ghost"
          size="icon-sm"
          accessibilityLabel={`Next ${unit}`}
          onPress={onNext}
          disabled={isCurrent}
        >
          <Icon as={ChevronRight} className="size-4" />
        </Button>
      </View>
      {!isCurrent && (
        <Button variant="ghost" size="sm" onPress={onReset}>
          <Text className="text-muted-foreground">{currentLabel}</Text>
        </Button>
      )}
    </View>
  );
}
