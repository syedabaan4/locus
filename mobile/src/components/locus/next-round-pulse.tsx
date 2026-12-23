import { useEffect } from "react";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";

/** Fills the next round's bar and breathes in blue once a break is over, like the desktop's `break-done-breathe`. */
export function NextRoundPulse() {
  const reducedMotion = useReducedMotion();
  const opacity = useSharedValue(1);

  useEffect(() => {
    if (reducedMotion) return;
    opacity.set(
      withRepeat(
        withTiming(0.24, { duration: 1050, easing: Easing.bezier(0.45, 0, 0.55, 1) }),
        -1,
        true,
        undefined,
        ReduceMotion.System,
      ),
    );
  }, [opacity, reducedMotion]);

  const breathe = useAnimatedStyle(() => ({ opacity: opacity.get() }));

  return (
    <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(140)} className="absolute inset-0">
      <Animated.View className="flex-1 rounded-full bg-break" style={breathe} />
    </Animated.View>
  );
}
