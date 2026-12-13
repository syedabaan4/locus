import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { View } from "react-native";

/** Short title, at most one useful sentence, and an optional action. */
export function StateEmpty({
  title,
  description,
  children,
  compact = false,
  className,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <View
      className={cn(
        "items-center rounded-xl border border-dashed border-border",
        compact ? "gap-3 px-6 py-7" : "gap-4 px-8 py-12",
        className,
      )}
    >
      <View className="items-center gap-1">
        <Text className={cn("text-center font-medium", compact ? "text-sm" : "text-base")}>{title}</Text>
        {description ? (
          <Text className="max-w-72 text-center text-[13px] leading-5 text-muted-foreground">{description}</Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}
