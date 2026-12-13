import { cn } from "@/lib/utils";
import { Text as RNText, View } from "react-native";
import Animated, { Easing, Keyframe, LayoutAnimationConfig } from "react-native-reanimated";

const EASE = Easing.bezier(0.23, 1, 0.32, 1);

function frames(size: number) {
  const d = Math.round(size * 0.55);
  return {
    enter: new Keyframe({
      0: { transform: [{ translateY: d }], opacity: 0 },
      100: { transform: [{ translateY: 0 }], opacity: 1, easing: EASE },
    }).duration(170),
    exit: new Keyframe({
      0: { transform: [{ translateY: 0 }], opacity: 1 },
      100: { transform: [{ translateY: -d }], opacity: 0, easing: EASE },
    }).duration(170),
  };
}

const cache = new Map<number, ReturnType<typeof frames>>();

/** Digits that roll up when they change, like the desktop timer (170 ms). */
export function RollingDigits({ value, size, className }: { value: string; size: number; className?: string }) {
  let f = cache.get(size);
  if (!f) cache.set(size, (f = frames(size)));
  const lineHeight = Math.round(size * 1.08);
  const textCls = cn("font-sans font-semibold tabular-nums", className);
  const style = { fontSize: size, lineHeight, letterSpacing: -size * 0.045 };
  return (
    <LayoutAnimationConfig skipEntering>
    <View className="flex-row" style={{ height: lineHeight }}>
      {value.split("").map((ch, i) => (
        <View key={i} className="overflow-hidden" style={{ height: lineHeight }}>
          {/* invisible sizer keeps the slot width stable while digits swap */}
          <RNText className={cn(textCls, "opacity-0")} style={style}>
            {ch}
          </RNText>
          <Animated.View key={ch} entering={f.enter} exiting={f.exit} className="absolute inset-0">
            <RNText className={textCls} style={style}>
              {ch}
            </RNText>
          </Animated.View>
        </View>
      ))}
    </View>
    </LayoutAnimationConfig>
  );
}
