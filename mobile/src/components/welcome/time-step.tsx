import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeInDown, FadeOut, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Controls } from "@/components/welcome/controls";
import { feelConfirm, feelTick } from "@/components/welcome/haptics";
import { Sentence, type SentenceHandle } from "@/components/welcome/sentence";
import { useScript, type Script, type Spot, type StepProps } from "@/components/welcome/stage";
import { locusNative } from "@/native/locusNative";
import { useLocusStore } from "@/store/useLocusStore";

const SWITCH_WIDTH = 84;
const SWITCH_HEIGHT = 50;
const KNOB = 21;
/** From the switch's edge to the middle of the knob. */
const KNOB_INSET = SWITCH_HEIGHT / 2;

/** Asks for notifications. The switch has no knob, because Loco is the knob. */
export function TimeStep({ loco, stage, next }: StepProps) {
  const play = useScript();
  const question = useRef<SentenceHandle>(null);
  const answer = useRef<SentenceHandle>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [tapped, setTapped] = useState(false);
  const [on, setOn] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [switchGone, setSwitchGone] = useState(false);
  /** Notifications were on before this step, so there was nothing to ask. */
  const [known, setKnown] = useState(false);

  const top = stage.y(0.25);
  const switchTop = stage.y(0.5) - SWITCH_HEIGHT / 2;
  const knobY = switchTop + SWITCH_HEIGHT / 2;
  const offX = stage.margin + KNOB_INSET;
  const onX = stage.margin + SWITCH_WIDTH - KNOB_INSET;

  const lit = useSharedValue(0);
  useEffect(() => {
    lit.set(withTiming(on ? 1 : 0, { duration: 300 }));
  }, [on, lit]);
  const light = useAnimatedStyle(() => ({ opacity: lit.get() }));

  const showAnswer = async (s: Script, delayMs: number): Promise<Spot> => {
    setAnswered(true);
    while (!answer.current) await s.wait(16);
    answer.current.show(undefined, delayMs);
    const [stop] = await s.after(answer.current.endings());
    return stop;
  };

  useEffect(() => {
    play(async (s) => {
      loco.look(null);
      const allowed = await s.after(
        locusNative.getPermissions().then(
          (p) => p.notifications,
          () => false,
        ),
      );
      if (allowed) {
        setTapped(true);
        const stop = await showAnswer(s, 180);
        await s.wait(240);
        await s.after(loco.hop(stop, { height: 80 }));
        await s.wait(700);
        answer.current?.leave(0);
        await s.after(loco.hop({ x: offX, y: knobY, r: KNOB }, { height: 60 }));
        await s.wait(90);
        feelTick();
        setOn(true);
        await s.after(loco.roll(onX, { ms: 380, turns: 1 }));
        loco.feel("happy");
        setKnown(true);
        await s.wait(1100);
        loco.feel("open");
        return;
      }
      question.current?.show(undefined, 180);
      await s.wait(240);
      const [dot] = await s.after(question.current!.endings());
      await s.after(loco.hop(dot, { height: 80 }));
      setSpot(dot);
      loco.look({ x: stage.margin + SWITCH_WIDTH / 2, y: knobY });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the opening plays once, when the step comes on
  }, []);

  const turnOn = () => {
    if (tapped) return;
    setTapped(true);
    play(async (s) => {
      loco.look(null);
      question.current?.leave(0);
      await s.after(loco.hop({ x: offX, y: knobY, r: KNOB }, { height: 60 }));
      await s.wait(90);
      feelTick();
      setOn(true);
      await s.after(loco.roll(onX, { ms: 380, turns: 1 }));

      const allowed = await s.after(
        useLocusStore
          .getState()
          .askForNotifications()
          .catch(() => false),
      );
      if (!allowed) {
        await s.wait(200);
        setOn(false);
        await s.after(loco.roll(offX, { ms: 380, turns: 1 }));
        await s.wait(500);
        next();
        return;
      }

      feelConfirm();
      loco.feel("happy");
      const stop = await showAnswer(s, 120);
      await s.wait(1100);
      loco.feel("open");
      setSwitchGone(true);
      await s.after(loco.hop(stop, { height: 70 }));
      await s.wait(800);
      next();
    });
  };

  const proceed = () => {
    loco.feel("open");
    loco.look(null);
    next();
  };

  const skip = () => {
    if (tapped) return;
    setTapped(true);
    question.current?.leave(0);
    loco.look(null);
    next();
  };

  return (
    <View className="absolute inset-0">
      {answered ? (
        <Sentence key="answer" ref={answer} stage={stage} top={top} lines={["I’ll tell you", "when time’s up."]} />
      ) : (
        <Animated.View key="question" exiting={FadeOut.duration(240)} pointerEvents="none" className="absolute inset-0">
          <Sentence ref={question} stage={stage} top={top} lines={["Can I tell you", "when time’s up?"]} />
        </Animated.View>
      )}

      {switchGone ? null : (
        <Animated.View
          entering={FadeInDown.duration(480).delay(260)}
          exiting={FadeOut.duration(220)}
          className="absolute"
          style={{ left: stage.margin, top: switchTop }}
        >
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="Tell me when time’s up"
            accessibilityState={{ checked: on, disabled: tapped }}
            hitSlop={12}
            onPress={turnOn}
            className="rounded-full bg-foreground/15"
            style={{ width: SWITCH_WIDTH, height: SWITCH_HEIGHT }}
          >
            {/* The hole where a knob should be */}
            <View
              className="absolute rounded-full bg-background/70"
              style={{ left: KNOB_INSET - KNOB, top: KNOB_INSET - KNOB, width: 2 * KNOB, height: 2 * KNOB }}
            />
            {/* A second view, because changing a background colour can drop its rounded corners */}
            <Animated.View pointerEvents="none" className="absolute inset-0 rounded-full bg-focus" style={light} />
          </Pressable>
        </Animated.View>
      )}

      {/* Tapping Loco himself works too, while he waits as the question mark's dot */}
      {spot && !tapped ? (
        <Pressable
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          onPress={turnOn}
          className="absolute size-14"
          style={{ left: spot.x - 28, top: spot.y - 28 }}
        />
      ) : null}

      <Controls
        stage={stage}
        main={known ? { label: "Continue", onPress: proceed } : null}
        other={spot && !tapped ? { label: "Not now", onPress: skip } : null}
      />
    </View>
  );
}
