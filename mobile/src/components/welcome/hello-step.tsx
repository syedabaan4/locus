import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { Text } from "@/components/ui/text";
import { feelTick } from "@/components/welcome/haptics";
import { Sentence, type SentenceHandle } from "@/components/welcome/sentence";
import { useScript, type StepProps } from "@/components/welcome/stage";

/** A tap this soon is the end of the one before, not a wish to go on. */
const SETTLE_MS = 350;

const HELLO = ["Hello."];
const WHO = ["I’m Loco.", "You work on", "your computer.", "I’ll mind", "the phone."];

/** Loco drops in, looks round and turns out to be the full stop of "Hello." */
export function HelloStep({ loco, stage, next }: StepProps) {
  const sentence = useRef<SentenceHandle>(null);
  const play = useScript();
  const [hint, setHint] = useState(false);
  const size = Math.round(stage.type * 1.32);
  const top = stage.y(0.4);

  const run = useCallback(() => {
    play(async (s) => {
      const [stop] = await s.after(sentence.current!.endings());
      if (loco.y.get() < 0) {
        loco.place({ x: stage.width / 2, y: -stop.r * 2, r: stop.r });
        await s.wait(450);
        await s.after(loco.hop({ x: stage.width / 2, y: stop.y }, { height: 0, ms: 420, crouch: false }));
        await s.after(loco.hop({}, { height: 34, ms: 330, crouch: false }));
        await s.after(loco.hop({}, { height: 9, ms: 190, crouch: false }));
        await s.wait(420);
      } else {
        // Back from the next step
        await s.after(loco.hop({ x: stage.width / 2, y: stop.y, r: stop.r }));
      }
      loco.look({ x: stage.margin, y: stop.y });
      await s.wait(180);
      sentence.current?.show();
      await s.wait(420);
      await s.after(loco.hop(stop, { height: 46 }));
      loco.look(null);
      await s.wait(1300);
      setHint(true);
    });
  }, [play, loco, stage]);
  useEffect(run, [run]);

  return (
    <TapStep words={HELLO} onNext={next} hint={hint} stage={stage}>
      <Sentence ref={sentence} lines={HELLO} size={size} top={top} stage={stage} />
    </TapStep>
  );
}

/** He finishes one sentence, then jumps to the end of the next. */
export function WhoStep({ loco, stage, next }: StepProps) {
  const sentence = useRef<SentenceHandle>(null);
  const play = useScript();
  const [hint, setHint] = useState(false);

  useEffect(() => {
    play(async (s) => {
      const words = sentence.current!;
      const stops = await s.after(words.endings());
      words.show(0, 180);
      await s.wait(280);
      await s.after(loco.hop(stops[0], { height: 60 }));
      loco.feel("happy");
      await s.wait(850);
      loco.feel("open");
      words.show(1);
      await s.wait(360);
      words.leave(0);
      await s.after(loco.hop(stops[1], { height: 54 }));
      await s.wait(700);
      words.show(2);
      await s.wait(300);
      words.leave(1);
      await s.after(loco.hop(stops[2], { height: 50 }));
      await s.wait(900);
      setHint(true);
    });
  }, [play, loco]);

  return (
    <TapStep words={WHO} onNext={next} hint={hint} stage={stage}>
      <Sentence
        ref={sentence}
        lines={WHO}
        top={stage.y(0.27)}
        stage={stage}
      />
    </TapStep>
  );
}

/** A step with nothing to answer: a tap anywhere goes on, even before the animation is over. */
function TapStep({
  words,
  onNext,
  hint,
  stage,
  children,
}: {
  words: string[];
  onNext: () => void;
  hint: boolean;
  stage: StepProps["stage"];
  children: ReactNode;
}) {
  const opened = useRef(0);
  useEffect(() => {
    opened.current = performance.now();
  }, []);
  return (
    <Pressable
      className="absolute inset-0"
      role="button"
      accessibilityLabel={words.join(" ")}
      accessibilityHint="Goes on to the next step"
      onPress={() => {
        if (performance.now() - opened.current < SETTLE_MS) return;
        feelTick();
        onNext();
      }}
    >
      {children}
      {hint ? (
        <Animated.View
          entering={FadeIn.duration(500)}
          exiting={FadeOut.duration(160)}
          className="absolute"
          style={{ left: stage.margin, bottom: stage.bottom + 34 }}
        >
          <Text className="text-[15px] text-muted-foreground" maxFontSizeMultiplier={1.2}>
            Tap to continue
          </Text>
        </Animated.View>
      ) : null}
    </Pressable>
  );
}
