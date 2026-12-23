import { Text } from "@/components/ui/text";
import { useToastStore } from "@/store/useToastStore";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SCREEN_FOOTER_HEIGHT } from "@/components/locus/screen";
import { TAB_BAR_HEIGHT } from "@/components/locus/tab-bar";
import Animated, { Easing, FadeOutDown, SlideInDown } from "react-native-reanimated";

/** Sonner-style toast above the tab bar, with an optional Undo action. */
export function Toaster() {
  const insets = useSafeAreaInsets();
  const raised = useToastStore((s) => s.raised);
  const bottom = TAB_BAR_HEIGHT + insets.bottom + 10 + (raised ? SCREEN_FOOTER_HEIGHT : 0);
  const toast = useToastStore((s) => s.current);
  const dismiss = useToastStore((s) => s.dismiss);
  return (
    <View pointerEvents="box-none" className="absolute right-0 left-0 items-center px-4" style={{ bottom }}>
      {toast && (
        <Animated.View
          key={toast.id}
          entering={SlideInDown.duration(260).easing(Easing.bezier(0.23, 1, 0.32, 1).factory())}
          exiting={FadeOutDown.duration(160)}
          className="w-full max-w-md flex-row items-center gap-3 rounded-xl border border-input bg-popover py-2.5 pr-2.5 pl-4"
        >
          <Text className={`flex-1 text-sm ${toast.tone === "error" ? "text-distract" : ""}`} numberOfLines={2}>
            {toast.message}
          </Text>
          {toast.actionLabel && toast.onAction && (
            <Pressable
              className="h-8 justify-center rounded-md bg-primary px-3 active:bg-primary/85"
              onPress={() => {
                toast.onAction?.();
                dismiss(toast.id);
              }}
            >
              <Text className="text-xs font-medium text-primary-foreground">{toast.actionLabel}</Text>
            </Pressable>
          )}
        </Animated.View>
      )}
    </View>
  );
}
