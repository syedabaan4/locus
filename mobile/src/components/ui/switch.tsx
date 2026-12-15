import { cn } from "@/lib/utils";
import * as SwitchPrimitives from "@rn-primitives/switch";
import { useEffect } from "react";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

// React Native Reusables switch at a touch size, with the thumb sliding instead of jumping.
function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitives.Root>) {
  const x = useSharedValue(props.checked ? 18 : 0);
  useEffect(() => {
    x.value = withTiming(props.checked ? 18 : 0, { duration: 160 });
  }, [props.checked, x]);
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  return (
    <SwitchPrimitives.Root
      className={cn(
        "h-7 w-12 shrink-0 flex-row items-center rounded-full border border-transparent px-[3px]",
        props.checked ? "bg-primary" : "bg-input",
        props.disabled && "opacity-50",
        className,
      )}
      hitSlop={8}
      {...props}
    >
      <Animated.View style={thumb}>
        <SwitchPrimitives.Thumb
          className={cn("size-[21px] rounded-full", props.checked ? "bg-primary-foreground" : "bg-card dark:bg-foreground")}
        />
      </Animated.View>
    </SwitchPrimitives.Root>
  );
}

export { Switch };
