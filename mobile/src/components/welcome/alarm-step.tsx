import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { Text } from "@/components/ui/text";
import { Controls } from "@/components/welcome/controls";
import { feelConfirm, feelTick } from "@/components/welcome/haptics";
import { Sentence, type SentenceHandle } from "@/components/welcome/sentence";
import { useScript, type StepProps } from "@/components/welcome/stage";
import { locusNative } from "@/native/locusNative";
import type { AndroidPermissionsStatus } from "@/types";

const FACE = 70;
const HUB = 16;
const HAND_WIDTH = 5;
const HAND_LENGTH = 50;
/** Twenty past, so it has most of the way to go. */
const HAND_FROM = 120;
const SWEEP_MS = 1300;

/** Reminders need this only once Locus may notify at all. */
export async function needsAlarmStep(): Promise<boolean> {
  try {
    const p = await locusNative.getPermissions();
    return p.notifications && !p.exactAlarms;
  } catch {
    return false;
  }
}

/** Calls back with the permissions whenever Locus returns to the front, as after a visit to Android's settings. */
export function useReturn(onReturn: (perms: AndroidPermissionsStatus) => void) {
  const report = useEffectEvent(onReturn);
  useEffect(() => {
    let mounted = true;
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      locusNative.getPermissions().then(
        (p) => {
          if (mounted) report(p);
        },
        () => undefined,
      );
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);
}

/** Asks for exact alarms, which deadline reminders need. Loco is the middle of a clock that stops right on the hour. */
export function AlarmStep({ loco, stage, next }: StepProps) {
  const play = useScript();
  const reduced = useReducedMotion();
  const sentence = useRef<SentenceHandle>(null);
  const left = useRef(false);
  const [asked, setAsked] = useState(false);
  const [drawn, setDrawn] = useState(false);

  const middle = { x: Math.round(stage.width / 2), y: stage.y(0.47) };
  const angle = useSharedValue(HAND_FROM);
  const hand = useAnimatedStyle(() => ({ transform: [{ rotate: `${angle.get()}deg` }] }));

  useEffect(() => {
    play(async (s) => {
      loco.look(null);
      sentence.current?.show(undefined, 180);
      await s.wait(260);
      const [dot] = await s.after(sentence.current!.endings());
      await s.after(loco.hop(dot, { height: 80 }));
      setAsked(true);
      await s.wait(700);
      sentence.current?.leave(0);
      await s.after(loco.hop({ x: middle.x, y: middle.y, r: HUB }, { height: 70 }));
      loco.look({ x: middle.x, y: middle.y - FACE });
      await s.wait(160);
      angle.set(reduced ? 360 : withTiming(360, { duration: SWEEP_MS, easing: Easing.inOut(Easing.cubic) }));
      await s.wait(reduced ? 0 : SWEEP_MS);
      feelTick();
      loco.feel("happy");
      await s.wait(700);
      loco.feel("open");
      loco.look(null);
      setDrawn(true);
    });
  }, [play, loco, stage, reduced, angle, middle.x, middle.y]);

  const leave = () => {
    if (left.current) return;
    left.current = true;
    sentence.current?.leave(0);
    loco.feel("open");
    loco.look(null);
    next();
  };

  useReturn((perms) => {
    if (!perms.exactAlarms || left.current) return;
    play(async (s) => {
      feelConfirm();
      loco.look(null);
      loco.feel("happy");
      setAsked(false);
      await s.after(loco.hop({ x: middle.x, y: middle.y, r: HUB }, { height: 26, ms: 300 }));
      await s.wait(500);
      leave();
    });
  });

  return (
    <View className="absolute inset-0">
      <Sentence ref={sentence} stage={stage} top={stage.y(0.17)} lines={["On time for", "deadlines too?"]} />

      <Animated.View
        entering={FadeInDown.duration(480).delay(260)}
        pointerEvents="none"
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        className="absolute rounded-full border-4 border-foreground"
        style={{ left: middle.x - FACE, top: middle.y - FACE, width: 2 * FACE, height: 2 * FACE }}
      >
        {[0, 90, 180, 270].map((turn) => (
          <View key={turn} className="absolute inset-0 items-center" style={{ transform: [{ rotate: `${turn}deg` }] }}>
            <View className="rounded-full bg-foreground/40" style={{ marginTop: 5, width: 3, height: 7 }} />
          </View>
        ))}
      </Animated.View>
      {/* Turns about its own middle, which is Loco's */}
      <Animated.View
        entering={FadeIn.duration(320).delay(420)}
        pointerEvents="none"
        className="absolute"
        style={{ left: middle.x - FACE, top: middle.y - FACE, width: 2 * FACE, height: 2 * FACE }}
      >
        <Animated.View className="absolute inset-0 items-center" style={hand}>
          <View
            className="rounded-full bg-foreground"
            style={{ marginTop: FACE - HAND_LENGTH, width: HAND_WIDTH, height: HAND_LENGTH }}
          />
        </Animated.View>
      </Animated.View>

      {drawn ? (
        <Animated.View
          entering={FadeInDown.duration(480)}
          pointerEvents="none"
          className="absolute"
          style={{ left: stage.margin, right: stage.margin, top: middle.y + FACE + 26 }}
        >
          <Text className="text-[15px] leading-[22px] text-muted-foreground" maxFontSizeMultiplier={1.2}>
            Reminders come to the minute, even when Locus is closed. Android opens its settings for this one.
          </Text>
        </Animated.View>
      ) : null}

      <Controls
        stage={stage}
        main={
          asked && drawn ? { label: "Open settings", onPress: () => void locusNative.openExactAlarmSettings() } : null
        }
        other={asked ? { label: "Not now", onPress: leave } : null}
      />
    </View>
  );
}
