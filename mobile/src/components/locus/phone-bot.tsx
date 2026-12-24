import { useIsFocused } from "expo-router";
import { autoInk, BotAvatarSim, restPose } from "bot-avatars";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { applyCue, BOX, botColors, CUE_SEC, drawBot, movement, type BotColors, type BotCueKind, type BotPose } from "@/lib/bot";
import { takeDistraction } from "@/lib/recent-distraction";
import { useResolvedTheme } from "@/theme";
import type { SessionFinish } from "@/types";

/** awake: attentive, for focus. idle: looks around more. asleep: on a break. */
export type PhoneBotMood = "awake" | "idle" | "asleep";

const SIZE = 44;
const CANVAS = (SIZE * BOX) / 100;

/** The same colours as the notification's pictures (`scripts/bot-icons.mjs`). */
const COLORS = {
  dark: { calm: "#DCE2F2", angry: "#F86B6F" },
  light: { calm: "#AEB8D2", angry: "#E5484D" },
};
/** Steps between calm and angry, so each colour is worked out once. */
const TINTS = 10;

/** While something moves quickly. A calm bot is only looked at every `CALM_MS`. */
const FRAME_MS = 20;
const CALM_MS = 66;
/** Smaller moves than this, in the 100 units the bot is wide, aren't drawn. About half a pixel. */
const VISIBLE = 0.45;
/** Faster than this, in units a second, needs every frame. */
const QUICK = 8;
const SPEED = 0.7;

/** How long after Locus opens a reaction starts, so the opening animation is over. */
const OPEN_DELAY_MS = 550;
const FINISH_DELAY_MS = 250;

/** Locus was already opened since it was launched, so coming back to the tab isn't an opening. */
let launched = false;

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
 * The pill's bot, at the end of the Focus screen's timer. It winks when Locus opens, glares if a
 * distracting app was open just before, and hops when a session ends.
 */
export function PhoneBot({ mood, finish }: { mood: PhoneBotMood; finish: SessionFinish | null }) {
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
  const cheered = useRef<SessionFinish | null>(null);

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
      if (finish && cheered.current !== finish) {
        cheered.current = finish;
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
