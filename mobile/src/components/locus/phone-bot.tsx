import { useIsFocused } from "expo-router";
import { autoInk, BotAvatarSim, restPose } from "bot-avatars";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, PixelRatio, View, type ViewInstance } from "react-native";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { boxOf, useBotAway, useLandingPlace } from "@/components/welcome/landing";
import { applyCue, BOX, botColors, CUE_SEC, drawBot, movement, type BotColors, type BotCueKind, type BotPose } from "@/lib/bot";
import { takeDistraction } from "@/lib/recent-distraction";
import { useResolvedTheme } from "@/theme";
import type { SessionFinish } from "@/types";

/** awake: attentive, for focus. idle: looks around more. asleep: on a break. */
export type PhoneBotMood = "awake" | "idle" | "asleep";

const SIZE = 32;
/** The bot's feet are this far above the bottom of its box. */
const FEET = SIZE * 0.076;
const CANVAS = (SIZE * BOX) / 100;
/** Its radius and middle, for Loco to land on from the welcome screens. */
const RADIUS = SIZE / 2 - FEET;
const MIDDLE = SIZE * 0.496;

/** The same colours as the notification's pictures (`scripts/bot-icons.mjs`). */
export const COLORS = {
  dark: { calm: "#DCE2F2", angry: "#F86B6F" },
  light: { calm: "#AEB8D2", angry: "#E5484D" },
};
/** Steps between calm and angry, so each colour is worked out once. */
const TINTS = 10;

/** While something moves quickly. A calm bot is only looked at every `CALM_MS`. */
const FRAME_MS = 20;
const CALM_MS = 66;
/** Smaller moves than this, in the 100 units the bot is wide, aren't drawn. About half a pixel. */
const VISIBLE = 0.6;
/** Faster than this, in units a second, needs every frame. */
const QUICK = 8;
const SPEED = 0.7;

/** How long after Locus opens a reaction starts, so the opening animation is over. */
const OPEN_DELAY_MS = 550;
const FINISH_DELAY_MS = 250;

/** Locus was already opened since it was launched, so coming back to the tab isn't an opening. */
let launched = false;
/** The session it last hopped for, kept here because it changes place between rounds and Flow. */
let cheered: SessionFinish | null = null;

const simState = (mood: PhoneBotMood) => (mood === "asleep" ? "sleeping" : "default");

function poseFor(sim: BotAvatarSim | null, mood: PhoneBotMood): BotPose {
  const from = sim ? sim.pose : restPose(simState(mood));
  const pose: BotPose = { ...from, w: [...from.w], glare: 0 };
  if (mood === "asleep") return pose;
  // Small looks around and a shallow breath: it sits beside the timer for hours
  const look = mood === "awake" ? 0.3 : 0.5;
  pose.yaw *= look;
  pose.pitch *= look;
  pose.roll *= look;
  pose.lookX *= look;
  pose.lookY *= look;
  pose.sx = 1 + (pose.sx - 1) * 0.5;
  pose.sy = 1 + (pose.sy - 1) * 0.5;
  pose.y *= 0.5;
  return pose;
}

const mixHex = (a: string, b: string, k: number) =>
  `#${[1, 3, 5]
    .map((i) => {
      const from = parseInt(a.slice(i, i + 2), 16);
      const to = parseInt(b.slice(i, i + 2), 16);
      return Math.round(from + (to - from) * k)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;

/**
 * The pill's bot, beside the Focus screen's timer. It winks when Locus opens, glares if a
 * distracting app was open just before, and hops when a session ends.
 */
function Bot({ mood, finish }: { mood: PhoneBotMood; finish: SessionFinish | null }) {
  const showing = useIsFocused();
  const reduced = useReducedMotion();
  const theme = useResolvedTheme();
  const [sim] = useState(() => {
    const s = new BotAvatarSim(0.37, simState(mood));
    s.setJump({ every: 0 });
    return s;
  });
  const [pose, setPose] = useState(() => poseFor(null, mood));
  const cue = useRef<{ kind: BotCueKind; at: number } | null>(null);

  useEffect(() => sim.setState(simState(mood)), [sim, mood]);

  useEffect(() => {
    if (!showing || reduced) return;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    let drawn: BotPose | null = null;
    let before: BotPose | null = null;

    const step = () => {
      const now = performance.now();
      const ms = last ? now - last : FRAME_MS;
      if (ms < FRAME_MS) {
        raf = requestAnimationFrame(step);
        return;
      }
      last = now;
      const sec = Math.min(0.1, ms / 1000);
      sim.update(sec * SPEED);
      const next = poseFor(sim, mood);

      const playing = cue.current;
      if (playing) {
        const t = (now - playing.at) / 1000;
        if (t >= CUE_SEC[playing.kind]) cue.current = null;
        else if (t >= 0) applyCue(next, playing.kind, t);
      }

      if (!drawn || movement(drawn, next) > VISIBLE) {
        drawn = next;
        setPose(next);
      }
      const quick = cue.current !== null || (before !== null && movement(before, next) / sec > QUICK);
      before = next;
      if (quick) raf = requestAnimationFrame(step);
      else timer = setTimeout(step, CALM_MS);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
    const play = (kind: BotCueKind, delayMs: number) => {
      cue.current = { kind, at: performance.now() + delayMs };
    };
    const start = (opened: boolean) => {
      stop();
      last = 0;
      if (finish && cheered !== finish) {
        cheered = finish;
        play("cheer", opened ? OPEN_DELAY_MS : FINISH_DELAY_MS);
      } else if (opened) {
        play(mood === "awake" && takeDistraction() ? "glare" : "wink", OPEN_DELAY_MS);
      }
      step();
    };

    if (AppState.currentState === "active") {
      start(!launched);
      launched = true;
    }
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        launched = true;
        start(true);
      } else stop();
    });
    return () => {
      stop();
      sub.remove();
    };
  }, [sim, showing, reduced, mood, finish]);

  const shown = reduced ? poseFor(null, mood) : pose;
  const { layers, eyes, lids } = drawBot(shown);
  const tint = Math.round(shown.glare * TINTS) / TINTS;
  const colors: BotColors = useMemo(() => {
    const color = mixHex(COLORS[theme].calm, COLORS[theme].angry, tint);
    return botColors(color, autoInk(COLORS[theme].calm));
  }, [theme, tint]);
  const front = colors.layers[colors.layers.length - 1];

  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{ width: SIZE, height: SIZE }}
    >
      {/* The bot's 100 units sit 25 in and 35 down, which leaves room above it to hop */}
      <Svg
        width={CANVAS}
        height={CANVAS}
        viewBox={`0 0 ${BOX} ${BOX}`}
        style={{ position: "absolute", left: -0.25 * SIZE, top: -0.35 * SIZE }}
      >
        {layers.map((d, i) => (
          <Path key={i} d={d} fill={colors.layers[i]} />
        ))}
        {eyes.map((eye, i) => (
          <Path
            key={i}
            d={eye.d}
            stroke={colors.ink}
            strokeWidth={eye.width}
            strokeOpacity={eye.opacity}
            strokeLinecap="round"
            fill="none"
          />
        ))}
        {lids.map((d, i) => (
          <Path key={i} d={d} fill={front} />
        ))}
      </Svg>
    </View>
  );
}

/** The bot by itself, for Flow. Its place stays empty until Loco has landed there from the welcome screens. */
export function PhoneBot(props: { mood: PhoneBotMood; finish: SessionFinish | null }) {
  const away = useBotAway();
  const box = useRef<ViewInstance>(null);
  useLandingPlace(
    "bot",
    useCallback(async () => {
      const at = await boxOf(box);
      return at && { x: at.x + SIZE / 2, y: at.y + MIDDLE, r: RADIUS };
    }, []),
  );
  return (
    <View ref={box} style={{ width: SIZE, height: SIZE }}>
      {away ? null : <Bot {...props} />}
    </View>
  );
}

/** Between two bars: `gap-1.5`. */
const BAR_GAP = 6;
/** How far its middle stays inside the ends of the row, so it hangs over neither. */
const START_INSET = 12;
const END_INSET = 6;

/** The bot standing on the current round's bar, at the point the round has reached. Goes inside the row of bars. */
export function BotOnBars({
  round,
  rounds,
  progress,
  mood,
  finish,
}: {
  round: number;
  rounds: number;
  progress: number;
  mood: PhoneBotMood;
  finish: SessionFinish | null;
}) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const bar = (width - BAR_GAP * (rounds - 1)) / rounds;
  const reached = (Math.min(Math.max(1, round), rounds) - 1) * (bar + BAR_GAP) + bar * progress;
  // Whole pixels, so it only moves when there is something to see
  const x = PixelRatio.roundToNearestPixel(Math.min(width - END_INSET, Math.max(START_INSET, reached)) - SIZE / 2);

  const left = useSharedValue(0);
  const placed = useRef(false);
  useEffect(() => {
    if (width === 0) return;
    left.set(placed.current && !reduced ? withTiming(x, { duration: 420, easing: Easing.out(Easing.cubic) }) : x);
    placed.current = true;
  }, [left, x, width, reduced]);
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: left.get() }] }));

  const away = useBotAway();
  const bars = useRef<ViewInstance>(null);
  useLandingPlace(
    "bot",
    useCallback(async () => {
      const at = width > 0 ? await boxOf(bars) : null;
      return at && { x: at.x + x + SIZE / 2, y: at.y + FEET - SIZE + MIDDLE, r: RADIUS };
    }, [x, width]),
  );

  return (
    <View ref={bars} className="absolute inset-0" pointerEvents="none" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && !away && (
        <Animated.View style={[{ position: "absolute", left: 0, bottom: "100%", marginBottom: -FEET }, place]}>
          <Bot mood={mood} finish={finish} />
        </Animated.View>
      )}
    </View>
  );
}
