import { router } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export const SCREEN_FOOTER_HEIGHT = 60;

/** Scrolling page body with the app's standard padding. `footer` stays in place above the tab bar. */
export function Screen({ children, className, footer }: { children: ReactNode; className?: string; footer?: ReactNode }) {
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
      {footer ? (
        <View className="flex-row items-center gap-2 border-t border-border px-5" style={{ height: SCREEN_FOOTER_HEIGHT }}>
          {footer}
        </View>
      ) : null}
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

/** Header for a page pushed on top of the tabs, with a back button. */
export function SubPageHeader({ title, description, right }: { title: string; description?: string; right?: ReactNode }) {
  return (
    <View className="gap-1">
      <Button variant="ghost" size="sm" className="-ml-3 self-start px-2" accessibilityLabel="Back" onPress={() => router.back()}>
        <Icon as={ChevronLeft} className="size-5" />
        <Text className="text-[15px]">Settings</Text>
      </Button>
      <PageHeader title={title} description={description} right={right} />
    </View>
  );
}
