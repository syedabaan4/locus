import { Pressable, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { Text } from "@/components/ui/text";
import type { Stage } from "@/components/welcome/stage";

export interface Control {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}

/** How much room the buttons take above the safe area. */
export const CONTROLS_HEIGHT = 130;

/** The step's button and the quiet way past it. Each fades in once it's given, and its words crossfade. */
export function Controls({ stage, main, other }: { stage: Stage; main?: Control | null; other?: Control | null }) {
  return (
    <View
      pointerEvents="box-none"
      className="absolute gap-1"
      style={{ left: stage.margin - 4, right: stage.margin - 4, bottom: stage.bottom + 14 }}
    >
      <View className="h-14">
        {main ? (
          <Animated.View entering={FadeIn.duration(320)} exiting={FadeOut.duration(160)} className="flex-1">
            <Pressable
              role="button"
              disabled={main.disabled}
              onPress={main.onPress}
              accessibilityLabel={main.label}
              className="flex-1 items-center justify-center rounded-full bg-primary active:bg-primary/85"
            >
              <Label text={main.label} className="text-[17px] font-semibold text-primary-foreground" />
            </Pressable>
          </Animated.View>
        ) : null}
      </View>
      <View className="h-12 items-center">
        {other ? (
          <Animated.View entering={FadeIn.duration(320)} exiting={FadeOut.duration(160)}>
            <Pressable
              role="button"
              disabled={other.disabled}
              onPress={other.onPress}
              accessibilityLabel={other.label}
              className="h-12 min-w-44 items-center justify-center px-5 active:opacity-60"
            >
              <Label text={other.label} className="text-[15px] text-muted-foreground" />
            </Pressable>
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

function Label({ text, className }: { text: string; className: string }) {
  return (
    <Animated.View key={text} entering={FadeIn.duration(140)}>
      <Text className={className} maxFontSizeMultiplier={1.2} numberOfLines={1}>
        {text}
      </Text>
    </Animated.View>
  );
}
