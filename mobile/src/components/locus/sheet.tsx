import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { X } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from "react-native";
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

/**
 * Bottom sheet, the mobile stand-in for the desktop's dropdowns and dialogs.
 * Slides up over a dimmed backdrop; tap outside or the close button to dismiss.
 */
export function Sheet({
  open,
  onClose,
  onShow,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  /** Called once the sheet is on screen. */
  onShow?: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(open);
  const progress = useSharedValue(0);
  // Mount as soon as the sheet opens; unmount only after the close animation
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (open) {
      progress.value = withTiming(1, { duration: 280, easing: EASE_OUT });
    } else if (mounted) {
      progress.value = withTiming(0, { duration: 200, easing: Easing.in(Easing.quad) }, (done) => {
        if (done) runOnJS(setMounted)(false);
      });
    }
  }, [open, mounted, progress]);

  const backdrop = useAnimatedStyle(() => ({ opacity: progress.value }));
  const panel = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - progress.value) * 480 }] }));

  if (!mounted) return null;

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose} onShow={onShow}>
      <KeyboardAvoidingView behavior="padding" className="flex-1 justify-end">
        <Animated.View style={backdrop} className="absolute inset-0 bg-black/40 dark:bg-black/60">
          <Pressable className="flex-1" onPress={onClose} accessibilityLabel="Close" />
        </Animated.View>
        <Animated.View
          style={[panel, { paddingBottom: Math.max(insets.bottom, 12) + 8 }]}
          className="max-h-[88%] rounded-t-2xl border-t border-border bg-popover"
        >
          <View className="items-center pt-2.5">
            <View className="h-1 w-9 rounded-full bg-foreground/15" />
          </View>
          <View className="flex-row items-start justify-between gap-3 px-5 pt-3 pb-3">
            <View className="flex-1 gap-0.5">
              <Text className="text-base font-semibold">{title}</Text>
              {description ? (
                <Text className="text-[13px] text-muted-foreground" numberOfLines={3}>
                  {description}
                </Text>
              ) : null}
            </View>
            <Button variant="ghost" size="icon-sm" className="-mt-1 -mr-2" onPress={onClose} accessibilityLabel="Close">
              <Icon as={X} className="size-4 text-muted-foreground" />
            </Button>
          </View>
          <ScrollView
            className="grow-0"
            contentContainerClassName="px-5 pb-2"
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {children}
          </ScrollView>
          {footer ? <View className="flex-row gap-2 px-5 pt-3">{footer}</View> : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** A selectable row inside a sheet: label, optional description, trailing check or action. */
export function SheetOption({
  label,
  description,
  selected,
  leading,
  trailing,
  onPress,
  muted,
}: {
  label: string;
  description?: string;
  selected?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress: () => void;
  muted?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      className={`-mx-2 min-h-12 flex-row items-center gap-3 rounded-lg px-3 py-2.5 active:bg-accent ${selected ? "bg-accent/60" : ""}`}
      accessibilityState={{ selected }}
    >
      {leading}
      <View className="flex-1">
        <Text className={`text-[15px] ${muted ? "text-muted-foreground" : ""}`} numberOfLines={1}>
          {label}
        </Text>
        {description ? <Text className="mt-0.5 text-xs text-muted-foreground tabular-nums">{description}</Text> : null}
      </View>
      {trailing}
    </Pressable>
  );
}

export function SheetLabel({ children }: { children: ReactNode }) {
  return <Text className="mt-2 mb-1 text-xs text-muted-foreground">{children}</Text>;
}
