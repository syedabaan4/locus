import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Scrolling page body with the app's standard padding. */
export function Screen({ children, className }: { children: ReactNode; className?: string }) {
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <ScrollView
        className="flex-1"
        contentContainerClassName={cn("px-5 pt-2 pb-10 gap-6", className)}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {children}
      </ScrollView>
    </View>
  );
}

export function PageHeader({ title, description, right }: { title: string; description?: string; right?: ReactNode }) {
  return (
    <View className="min-h-11 flex-row items-center justify-between gap-3">
      <View className="flex-1">
        <Text className="text-2xl font-semibold tracking-tight">{title}</Text>
        {description ? <Text className="text-[13px] text-muted-foreground">{description}</Text> : null}
      </View>
      {right}
    </View>
  );
}
