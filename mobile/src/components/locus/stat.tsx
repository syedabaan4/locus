import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { View } from "react-native";

export type Tone = "default" | "focus" | "overtime" | "break" | "distract";

const TONE_TEXT: Record<Tone, string> = {
  default: "text-foreground",
  focus: "text-focus",
  overtime: "text-overtime",
  break: "text-break",
  distract: "text-distract",
};

/** One figure in a StatGrid: label, value and an optional one-line note. */
export function StatCard({
  label,
  value,
  unit,
  hint,
  tone = "default",
  first,
}: {
  label: string;
  value: string;
  unit?: string;
  hint?: string;
  tone?: Tone;
  first?: boolean;
}) {
  return (
    <View className={cn("min-w-0 flex-1 px-4", first ? "pl-0" : "border-l border-border")}>
      <Text className="text-[13px] text-muted-foreground" numberOfLines={1}>
        {label}
      </Text>
      <View className="mt-1 flex-row items-baseline gap-1">
        <Text
          className={cn("text-2xl font-semibold tracking-tight tabular-nums", TONE_TEXT[tone])}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {value}
        </Text>
        {unit ? <Text className="text-sm text-muted-foreground">{unit}</Text> : null}
      </View>
      {hint ? (
        <Text className="mt-1 text-xs text-muted-foreground" numberOfLines={2}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

/** A row of figures separated by hairlines. */
export function StatGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <View className={cn("flex-row", className)}>{children}</View>;
}
