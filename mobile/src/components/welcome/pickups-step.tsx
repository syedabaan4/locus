import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import Animated, { FadeIn, FadeInDown, useAnimatedStyle, useSharedValue, type SharedValue } from "react-native-reanimated";
import { Text } from "@/components/ui/text";
import { useReturn } from "@/components/welcome/alarm-step";
import { Controls, CONTROLS_HEIGHT } from "@/components/welcome/controls";
import { feelConfirm, feelTick } from "@/components/welcome/haptics";
import { Sentence, type SentenceHandle } from "@/components/welcome/sentence";
import { useScript, type StepProps } from "@/components/welcome/stage";
import { locusNative } from "@/native/locusNative";

const LINE = 5;
const BALL = 13;
/** He ends this far inside the line, so that he stands on it and not over its end. */
const LEAD = 10;
/** The pieces of the line, as shares of its length, and how long Loco takes over each. */
const PIECES = [
  { from: 0, to: 0.333, ms: 620 },
  { from: 0.447, to: 0.686, ms: 520 },
  { from: 0.824, to: 1, ms: 460 },
];
const GAPS = ["20s", "1m"];

/**
 * Asks for usage access. Loco draws a session as one line, which breaks wherever the phone was
 * picked up, as `PhoneUseLine` does on Focus.
 */
export function PickupsStep({ loco, stage, next }: StepProps) {
  const play = useScript();
  const sentence = useRef<SentenceHandle>(null);
  const left = useRef(false);
  /** Usage access is already on, so there is nothing to ask. */
  const [allowed, setAllowed] = useState(false);
  const [asked, setAsked] = useState(false);
  const [gaps, setGaps] = useState(0);
  const [drawn, setDrawn] = useState(false);

  // High enough for the text below it to clear the buttons on a short phone
  const lineTop = Math.min(stage.y(0.5), stage.height - stage.bottom - CONTROLS_HEIGHT - 170);
  const start = stage.margin + LINE / 2;
  const length = stage.width - 2 * start;
  /** The piece being drawn. Halves are the hops between them. */
  const drawing = useSharedValue(-1);

  useEffect(() => {
    let mounted = true;
    locusNative.getPermissions().then(
      (p) => {
        if (mounted) setAllowed(p.usageAccess);
      },
      () => undefined,
    );
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    play(async (s) => {
      loco.look(null);
      sentence.current?.show(undefined, 180);
      await s.wait(300);
      const [dot] = await s.after(sentence.current!.endings());
      await s.after(loco.hop(dot, { height: 80 }));
      setAsked(true);
      await s.wait(700);
      sentence.current?.leave(0);

      const y = lineTop - BALL;
      for (const [i, piece] of PIECES.entries()) {
        const from = start + piece.from * length;
        const to = start + piece.to * length - (i === PIECES.length - 1 ? LEAD : 0);
        await s.after(loco.hop({ x: from, y, r: BALL }, i === 0 ? { height: 60 } : { height: 28, ms: 310 }));
        loco.look(null);
        drawing.set(i);
        await s.after(loco.roll(to, { ms: piece.ms }));
        drawing.set(i + 0.5);
        if (i < GAPS.length) {
          // He glances at the phone, and that is what breaks the line
          loco.look({ x: to, y: lineTop + 260 });
          await s.wait(420);
          feelTick();
          setGaps(i + 1);
        }
      }
      setDrawn(true);
    });
  }, [play, loco, stage, lineTop, start, length, drawing]);

  const leave = () => {
    if (left.current) return;
    left.current = true;
    sentence.current?.leave(0);
    loco.feel("open");
    loco.look(null);
    next();
  };

  useReturn((perms) => {
    if (!perms.usageAccess || allowed || left.current) return;
    play(async (s) => {
      feelConfirm();
      loco.look(null);
      loco.feel("happy");
      setAsked(false);
      await s.after(loco.hop({ x: loco.x.get(), y: lineTop - BALL, r: BALL }, { height: 26, ms: 300 }));
      await s.wait(300);
      leave();
    });
  });

  return (
    <View className="absolute inset-0">
      <Sentence ref={sentence} stage={stage} top={stage.y(0.19)} lines={["Can I count", "how often", "you pick it up?"]} />

      <View
        pointerEvents="none"
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        className="absolute inset-0"
      >
        {PIECES.map((piece, i) => (
          <LinePiece
            key={i}
            index={i}
            from={start + piece.from * length}
            to={start + piece.to * length}
            lead={i === PIECES.length - 1 ? LEAD : 0}
            top={lineTop}
            x={loco.x}
            drawing={drawing}
          />
        ))}
        {GAPS.slice(0, gaps).map((label, i) => (
          <Animated.View
            key={label}
            entering={FadeIn.duration(260)}
            className="absolute w-16 items-center"
            style={{ left: start + ((PIECES[i].to + PIECES[i + 1].from) / 2) * length - 32, top: lineTop + 16 }}
          >
            <Text className="text-[13px] text-muted-foreground tabular-nums" allowFontScaling={false}>
              {label}
            </Text>
          </Animated.View>
        ))}
      </View>

      {drawn ? (
        <Animated.View
          entering={FadeInDown.duration(480)}
          pointerEvents="none"
          className="absolute"
          style={{ left: stage.margin, right: stage.margin, top: lineTop + 58 }}
        >
          <Text className="text-[15px] leading-[22px] text-muted-foreground tabular-nums" maxFontSizeMultiplier={1.2}>
            {allowed
              ? "2 pickups in 25 minutes.\nIt all stays on your own devices."
              : "2 pickups in 25 minutes.\nAndroid opens its settings for this one. Turn on Locus there. It all stays on your own devices."}
          </Text>
        </Animated.View>
      ) : null}

      <Controls
        stage={stage}
        main={
          !asked || !drawn
            ? null
            : allowed
              ? { label: "Continue", onPress: leave }
              : { label: "Allow usage access", onPress: () => void locusNative.openUsageAccessSettings() }
        }
        other={asked && !allowed ? { label: "Not now", onPress: leave } : null}
      />
    </View>
  );
}

/** One piece of the line. Its end stays under Loco while he draws it, so it moves on the UI thread. */
function LinePiece({
  index,
  from,
  to,
  lead,
  top,
  x,
  drawing,
}: {
  index: number;
  from: number;
  to: number;
  /** How far the end gets ahead of Loco by the time he stops. */
  lead: number;
  top: number;
  x: SharedValue<number>;
  drawing: SharedValue<number>;
}) {
  const long = to - from;
  const style = useAnimatedStyle(() => {
    const at = drawing.get();
    const grown = at > index ? long : at === index ? Math.min(long, (Math.max(0, x.get() - from) * long) / (long - lead)) : 0;
    return { opacity: at >= index ? 1 : 0, transform: [{ translateX: grown - long }] };
  });
  return (
    <View
      className="absolute overflow-hidden rounded-full"
      style={{ left: from - LINE / 2, top, width: long + LINE, height: LINE }}
    >
      <Animated.View className="flex-1 rounded-full bg-foreground" style={style} />
    </View>
  );
}
