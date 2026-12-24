import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BackHandler, PixelRatio, Pressable, Text as RNText, View, type GestureResponderEvent } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { Text } from "@/components/ui/text";
import { Controls } from "@/components/welcome/controls";
import { feelConfirm, feelTick } from "@/components/welcome/haptics";
import { FLIGHT_MS, land, whereIs, type ClockPlace } from "@/components/welcome/landing";
import { Sentence, type SentenceHandle } from "@/components/welcome/sentence";
import { useScript, type StepProps } from "@/components/welcome/stage";
import { cn } from "@/lib/utils";
import { useLocusStore } from "@/store/useLocusStore";

const STOPS = ["preset_25_5", "preset_50_10", "preset_90_20", "preset_free"];

/** Not for a phone that follows a computer's usual cadence, or whose own is one the slider doesn't have. */
export function needsRhythmStep(): boolean {
  const { presets, syncStatus } = useLocusStore.getState();
  const usual = presets.find((p) => p.isDefault);
  return !syncStatus.paired && (!usual || STOPS.includes(usual.id));
}

const EASE_OUT = Easing.bezier(0.2, 0.8, 0.2, 1);
const FLIGHT = Easing.bezier(0.5, 0, 0.1, 1);
/** Fades still run with reduced motion; everything that travels doesn't. */
const fade = (ms: number) => ({ duration: ms, reduceMotion: ReduceMotion.Never });

/** The number, as `RollingDigits` sets it, so it can become the clock on Focus. */
const LINE_HEIGHT = 1.08;
const TRACKING = -0.045;
/** From the top of its line to the feet of the digits, in font sizes. */
const BASELINE = 1.005 + (LINE_HEIGHT - 1.3) / 2;
/** The clock's usual size, until Focus has said which one it is using. */
const USUAL_CLOCK = 64;

const RAIL = 5;
/** How close to Loco a drag has to start. */
const REACH = 48;

/** Loco is the slider's thumb: how long a focus session is. Setting it is the way into the app. */
export function RhythmStep({ loco, stage, backdrop }: StepProps) {
  const play = useScript();
  const sentence = useRef<SentenceHandle>(null);
  const presets = useLocusStore((s) => s.presets);

  const stops = useMemo(
    () =>
      STOPS.flatMap((id) => {
        const p = presets.find((x) => x.id === id);
        if (!p) return [];
        const free = p.mode === "free";
        const minutes = String(Math.round(p.focusSec / 60));
        return [
          {
            id,
            free,
            name: free ? "Flow" : minutes,
            length: free ? "Flow" : `${minutes} minutes`,
            rest: free ? "No end. Stop when you’re done." : `${Math.round(p.shortBreakSec / 60)} minute breaks`,
          },
        ];
      }),
    [presets],
  );
  const [index, setIndex] = useState(() =>
    Math.max(0, stops.findIndex((s) => s.id === useLocusStore.getState().presetId)),
  );
  const chosen = stops[Math.min(index, stops.length - 1)];

  // Layout, all from the top left of the window
  const railTop = stage.y(0.64);
  const radius = Math.round(stage.width * 0.046);
  const firstX = stage.margin + 16;
  const spacing = (stage.width - 2 * firstX) / Math.max(1, stops.length - 1);
  const stopX = (i: number) => firstX + spacing * i;
  const big = Math.round(Math.min(stage.width * 0.33, stage.height * 0.2));
  const numberTop = stage.y(0.35);
  const numberLeft = stage.margin - big * 0.04;

  const [ready, setReady] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const active = ready && !leaving;

  /** Which stop the number shows. It passes through the ones between, so it slides the way Loco goes. */
  const at = useSharedValue(index);
  const pieces = useSharedValue(0);
  const number = useSharedValue(0);
  const rest = useSharedValue(1);

  // The number is set at the clock's size and scaled up from there, so that it lands pixel for pixel
  const [clockSize, setClockSize] = useState(USUAL_CLOCK);
  const scale = big / (clockSize * PixelRatio.getFontScale());
  const flight = useSharedValue(0);
  const target = useSharedValue({ x: numberLeft, y: numberTop, scale });

  useEffect(() => {
    play(async (s) => {
      loco.feel("open");
      loco.look(null);
      void whereIs("clock").then((clock) => clock && setClockSize(clock.size));
      sentence.current?.show(0, 180);
      const [dot] = (await s.after(sentence.current?.endings() ?? Promise.resolve([]))) ?? [];
      await s.wait(160);
      if (dot) await s.after(loco.hop(dot, { height: 70 }));
      pieces.set(withDelay(120, withTiming(1, { duration: 480, easing: EASE_OUT })));
      number.set(withDelay(120, withTiming(1, fade(420)), ReduceMotion.Never));
      await s.wait(620);
      sentence.current?.leave(0);
      await s.after(loco.hop({ x: stopX(index), y: railTop - radius, r: radius }, { height: 90 }));
      setReady(true);
    });
    // Plays once, on arriving at the step
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Once he is on his way into the app there is no step to go back to
  useEffect(() => {
    if (!leaving) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, [leaving]);

  // Moves come faster than renders
  const now = useRef(index);
  const show = (i: number) => {
    if (i === now.current) return;
    now.current = i;
    setIndex(i);
    at.set(withTiming(i, { duration: 260, easing: EASE_OUT }));
    feelTick();
  };
  const pick = (i: number) => {
    if (!active || i === now.current) return;
    const far = Math.abs(i - now.current);
    show(i);
    void loco.roll(stopX(i), { ms: 300 + 120 * far });
  };

  const touch = useRef({ x: 0, y: 0, offset: 0 });
  const onTouch = (e: GestureResponderEvent) => {
    const { pageX, pageY } = e.nativeEvent;
    touch.current = { x: pageX, y: pageY, offset: loco.x.get() - pageX };
    // A tap still belongs to the stop under it
    return false;
  };
  const isDrag = (e: GestureResponderEvent) => {
    const dx = Math.abs(e.nativeEvent.pageX - touch.current.x);
    const dy = Math.abs(e.nativeEvent.pageY - touch.current.y);
    return active && Math.abs(touch.current.offset) < REACH && dx > 3 && dx > dy;
  };
  const onDrag = (e: GestureResponderEvent) => {
    if (!active) return;
    const x = Math.min(stopX(stops.length - 1), Math.max(firstX, e.nativeEvent.pageX + touch.current.offset));
    loco.drag(x);
    show(Math.round((x - firstX) / spacing));
  };
  const onDrop = () => {
    if (active) void loco.roll(stopX(now.current), { ms: 220 });
  };

  const fly = (clock: ClockPlace | null) => {
    const { phase, presetId } = useLocusStore.getState();
    if (!clock || chosen.free || phase !== "idle" || presetId !== chosen.id) {
      number.set(withTiming(0, fade(200)));
      return;
    }
    target.set({ x: clock.x, y: clock.y, scale: clock.size / clockSize });
    flight.set(withTiming(1, { duration: FLIGHT_MS, easing: FLIGHT }));
  };
  const set = () => {
    if (!active) return;
    setLeaving(true);
    feelConfirm();
    useLocusStore.getState().setUsualPreset(chosen.id);
    rest.set(withTiming(0, fade(200)));
    // Flow's clock counts up from nothing, so there is no number to hand over
    if (chosen.free) number.set(withTiming(0, fade(200)));
    play(async (s) => {
      await s.wait(120);
      await s.after(land({ loco, backdrop, stage, before: fly }));
    });
  };

  const restStyle = useAnimatedStyle(() => ({ opacity: rest.get() }));
  const pieceStyle = useAnimatedStyle(() => ({
    opacity: pieces.get(),
    transform: [{ translateY: (1 - pieces.get()) * 14 }],
  }));
  const numberStyle = useAnimatedStyle(() => {
    const p = flight.get();
    const to = target.get();
    return {
      opacity: number.get(),
      transform: [
        { translateX: numberLeft + (to.x - numberLeft) * p },
        { translateY: numberTop + (to.y - numberTop) * p + (1 - pieces.get()) * 14 },
        { scale: scale + (to.scale - scale) * p },
      ],
    };
  });

  if (!chosen) return null;
  const lineHeight = Math.round(clockSize * LINE_HEIGHT);

  return (
    <View className="absolute inset-0" pointerEvents="box-none">
      <Animated.View className="absolute inset-0" style={restStyle} pointerEvents={leaving ? "none" : "box-none"}>
        <Sentence ref={sentence} stage={stage} top={stage.y(0.15)} lines={["How long", "can you go?"]} />

        <Animated.View className="absolute inset-0" style={pieceStyle} pointerEvents="box-none">
          <View
            pointerEvents="none"
            className="absolute"
            style={{ left: stage.margin, right: stage.margin, top: numberTop + big * BASELINE + 14 }}
          >
            <Animated.View key={chosen.id} entering={FadeIn.duration(220)} exiting={FadeOut.duration(140)}>
              <Text className="text-[17px] text-muted-foreground tabular-nums" maxFontSizeMultiplier={1.2} numberOfLines={1}>
                {chosen.rest}
              </Text>
            </Animated.View>
          </View>

          <View
            accessibilityRole="radiogroup"
            accessibilityLabel="Length of a focus session"
            className="absolute inset-x-0"
            style={{ top: railTop - 2 * radius - 8, height: 2 * radius + 72 }}
            onStartShouldSetResponderCapture={onTouch}
            onMoveShouldSetResponder={isDrag}
            onResponderMove={onDrag}
            onResponderRelease={onDrop}
            onResponderTerminate={onDrop}
            onResponderTerminationRequest={() => false}
          >
            <View
              pointerEvents="none"
              className="absolute rounded-full bg-foreground/12"
              style={{ left: stage.margin - 2, right: stage.margin - 2, top: 2 * radius + 8, height: RAIL }}
            />
            {stops.map((stop, i) => (
              <Pressable
                key={stop.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: i === index, disabled: !active }}
                accessibilityLabel={`${stop.length}, ${stop.rest}`}
                onPress={() => pick(i)}
                className="absolute inset-y-0 items-center"
                style={{ left: stopX(i) - spacing / 2, width: spacing, paddingTop: 2 * radius + 8 }}
              >
                <View className="w-1 bg-foreground/30" style={{ height: RAIL }} />
                <Text
                  maxFontSizeMultiplier={1.2}
                  className={cn("mt-4 text-[15px] tabular-nums", i === index ? "text-foreground" : "text-muted-foreground")}
                >
                  {stop.name}
                </Text>
              </Pressable>
            ))}
          </View>
        </Animated.View>

        <Controls stage={stage} main={active ? { label: `Set ${chosen.length}`, onPress: set } : null} />
      </Animated.View>

      <Animated.View
        pointerEvents="none"
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        style={[
          {
            position: "absolute",
            left: 0,
            top: 0,
            width: (stage.width - numberLeft) / scale,
            height: lineHeight,
            transformOrigin: [0, 0, 0],
          },
          numberStyle,
        ]}
      >
        {stops.map((stop, i) => (
          <Slide key={stop.id} index={i} at={at} lift={clockSize * 0.6}>
            {(stop.free ? [stop.name] : stop.name.split("")).map((text, j) => (
              <RNText
                key={j}
                className="font-sans font-semibold text-foreground tabular-nums"
                style={{ fontSize: clockSize, lineHeight, letterSpacing: clockSize * TRACKING }}
              >
                {text}
              </RNText>
            ))}
          </Slide>
        ))}
      </Animated.View>
    </View>
  );
}

/** One of the numbers. They stand below each other in order, and only the one it stops at is seen. */
function Slide({ index, at, lift, children }: { index: number; at: SharedValue<number>; lift: number; children: ReactNode }) {
  const style = useAnimatedStyle(() => {
    const away = Math.max(-1, Math.min(1, index - at.get()));
    return { opacity: Math.max(0, 1 - Math.abs(away) * 1.35), transform: [{ translateY: away * lift }] };
  });
  return <Animated.View style={[{ position: "absolute", left: 0, top: 0, flexDirection: "row" }, style]}>{children}</Animated.View>;
}
