import type { BottomTabBarProps } from "expo-router/js-tabs";
import { BarChart3, ListChecks, Settings2, Timer, type LucideIcon } from "lucide-react-native";
import { Pressable, View } from "react-native";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { useLocusStore } from "@/store/useLocusStore";
import { useUpdateStore } from "@/update/useUpdateStore";
import { useThemeColors } from "@/theme";

export const TAB_BAR_HEIGHT = 60;

const ICONS: Record<string, LucideIcon> = {
  index: Timer,
  tasks: ListChecks,
  insights: BarChart3,
  settings: Settings2,
};

/** Bottom navigation, styled like the desktop sidebar. */
export function TabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const colors = useThemeColors();
  const running = useLocusStore((s) => s.phase !== "idle");
  const todayCount = useLocusStore((s) => s.tasks.filter((t) => t.status === "today").length);
  const updateReady = useUpdateStore((s) => s.available != null);

  return (
    <View className="border-t border-border bg-sidebar" style={{ paddingBottom: insets.bottom }}>
      <View className="flex-row px-2" style={{ height: TAB_BAR_HEIGHT }}>
        {state.routes.map((route, index) => {
          const active = state.index === index;
          const label = descriptors[route.key].options.title ?? route.name;
          const count = route.name === "tasks" && todayCount > 0 ? todayCount : null;
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={
                count ? `${label}, ${count} for today` : route.name === "settings" && updateReady ? `${label}, update available` : label
              }
              onPress={() => {
                const event = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
                if (!active && !event.defaultPrevented) navigateToTab(route.key);
              }}
              onLongPress={() => emitter.emit({ type: "tabLongPress", target: route.key })}
              className="flex-1 items-center justify-center gap-1"
            >
              <View className="h-8 w-14 items-center justify-center">
                {/* Mounted only when active: on Android, toggling a background colour can drop the radius */}
                {active && (
                  <View
                    pointerEvents="none"
                    style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, borderRadius: 16, backgroundColor: colors.accent }}
                  />
                )}
                <Icon as={ICONS[route.name] ?? Timer} className={cn("size-5", active ? "text-foreground" : "text-muted-foreground")} />
                {((route.name === "index" && running) || (route.name === "settings" && updateReady)) && (
                  <View className="absolute top-1.5 right-3.5 size-1.5 rounded-full bg-focus" />
                )}
              </View>
              <Text className={cn("text-[11px] font-medium", active ? "text-foreground" : "text-muted-foreground")}>
                {label}
                {count ? <Text className="text-[11px] text-muted-foreground tabular-nums"> {count}</Text> : null}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
