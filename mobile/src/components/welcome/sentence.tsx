import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import type { Spot, Stage } from "@/components/welcome/stage";
import { useThemeColors } from "@/theme";

export interface SentenceHandle {
  /** Where Loco stands as each full stop or question mark, first to last. Resolves once laid out. */
  endings: () => Promise<Spot[]>;
  /** Brings in the words up to ending `part`, the first being 0. */
  show: (part?: number, delayMs?: number) => void;
  /** Loco is leaving an ending, so the font's own full stop or question mark takes over from him. */
  leave: (ending: number) => void;
}

const EASE_OUT = Easing.bezier(0.2, 0.8, 0.2, 1);
const LINE_HEIGHT = 1.13;
const TRACKING = -0.038;
const SPACE = 0.22;
/** Geist's baseline from the top of a line, in font sizes: its ascent, and half of what the line height cuts off. */
const BASELINE = 1.005 + (LINE_HEIGHT - 1.3) / 2;

/** Geist SemiBold's own glyphs, 1000 units to the font size. The question mark is only the hook. */
const HOOK =
  "M223 -217Q223 -294 245 -336.5Q267 -379 321 -408Q358 -428 377 -443.5Q396 -459 402.5 -476.5Q409 -494 409 -520Q409 -562 381.5 -589Q354 -616 303 -616Q244 -616 212 -585Q180 -554 173 -494L39 -500Q45 -566 77.5 -617Q110 -668 167 -697Q224 -726 303 -726Q378 -726 431.5 -699Q485 -672 513 -625.5Q541 -579 541 -520Q541 -476 528.5 -446Q516 -416 488.5 -391.5Q461 -367 417 -340Q379 -318 364.5 -292Q350 -266 350 -217L223 -217Z";
const HOOK_FOOT = 0.217;
/** The middle of the hook's stem, and of the dot below it. */
const HOOK_MIDDLE = 0.2865;
const DOT = "M0 0L0 -140L146 -140L146 0Z";

/**
 * Loco as a full stop or as the dot of a question mark, in font sizes. He is the same size as both,
 * stands on the line, and the hook is as wide as he is and centred over him with a clear gap.
 */
export const MARK_RADIUS = 0.33;
const STOP_SPACE = 0.05;
const QUESTION_SPACE = 0.09;
const HOOK_GAP = 0.095;
const HOOK_SCALE = 1.25;
/** His middle, from the end of the word. */
const MIDDLE = { ".": STOP_SPACE + MARK_RADIUS, "?": QUESTION_SPACE + HOOK_MIDDLE * HOOK_SCALE };
const MARK_WIDTH = { ".": STOP_SPACE + 2 * MARK_RADIUS, "?": QUESTION_SPACE + 0.581 * HOOK_SCALE };
/** He crouches before he jumps, and the mark he leaves behind waits for that. */
const LIFT_OFF_MS = 120;

interface Word {
  text: string;
  /** Which ending it leads up to. */
  part: number;
  /** Its place within that part, for the stagger. */
  order: number;
  /** The mark it ends with, and which ending that is. */
  mark: "." | "?" | null;
}

function parse(lines: string[]): Word[][] {
  let part = 0;
  let order = 0;
  return lines.map((line) =>
    line.split(" ").map((raw) => {
      const mark = raw.endsWith(".") ? "." : raw.endsWith("?") ? "?" : null;
      const word: Word = { text: mark ? raw.slice(0, -1) : raw, part, order, mark };
      order += 1;
      if (mark) {
        part += 1;
        order = 0;
      }
      return word;
    }),
  );
}

/**
 * Big words that rise in one after another. Loco stands in for every full stop and question mark,
 * so the sentence leaves him room and says where he goes.
 */
export function Sentence({
  lines,
  top,
  stage,
  size = stage.type,
  ref,
}: {
  /** Broken by hand, so a question mark always ends the longest line and has room above it. */
  lines: string[];
  top: number;
  stage: Stage;
  size?: number;
  ref?: Ref<SentenceHandle>;
}) {
  const key = lines.join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `lines`
  const words = useMemo(() => parse(lines), [key]);
  const total = words.flat().filter((w) => w.mark).length;
  const lineHeight = Math.round(size * LINE_HEIGHT);

  const [shown, setShown] = useState<{ part: number; delay: number }>({ part: -1, delay: 0 });
  const [left, setLeft] = useState<number[]>([]);
  const spots = useRef<(Spot | undefined)[]>([]);
  const waiting = useRef<((spots: Spot[]) => void)[]>([]);

  const settle = useCallback(() => {
    const found = spots.current.filter((s): s is Spot => s != null);
    if (found.length < total) return;
    waiting.current.forEach((resolve) => resolve(found));
    waiting.current = [];
  }, [total]);

  useImperativeHandle(
    ref,
    () => ({
      endings: () =>
        new Promise<Spot[]>((resolve) => {
          waiting.current.push(resolve);
          settle();
        }),
      show: (part = total, delay = 0) => setShown({ part, delay }),
      leave: (ending) => setLeft((prev) => (prev.includes(ending) ? prev : [...prev, ending])),
    }),
    [settle, total],
  );

  /** `end` is the right edge of the word and its mark, from the start of the line. */
  const place = (word: Word, row: number, end: number) => {
    if (!word.mark) return;
    const x = end - size * MARK_WIDTH[word.mark];
    const r = size * MARK_RADIUS;
    const baseline = top + row * lineHeight + size * BASELINE;
    spots.current[word.part] = { x: stage.margin + x + size * MIDDLE[word.mark], y: baseline - r, r };
    settle();
  };

  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLiveRegion="polite"
      accessibilityLabel={lines.join(" ")}
      pointerEvents="none"
      className="absolute"
      style={{ left: stage.margin, right: 0, top, height: lineHeight * lines.length }}
    >
      {words.map((row, i) => (
        <View key={i} className="absolute flex-row" style={{ top: i * lineHeight, height: lineHeight }}>
          {row.map((word, j) => (
            <Rise
              key={j}
              on={shown.part >= word.part}
              delay={shown.delay + word.order * 55}
              lift={lineHeight * 0.7}
              gap={j < row.length - 1 ? size * SPACE : 0}
              onLayout={(e) => place(word, i, e.nativeEvent.layout.x + e.nativeEvent.layout.width)}
            >
              <Text
                allowFontScaling={false}
                className="font-sans font-semibold text-foreground"
                style={{ fontSize: size, lineHeight, letterSpacing: size * TRACKING, includeFontPadding: false }}
              >
                {word.text}
              </Text>
              {word.mark ? (
                <Mark kind={word.mark} size={size} lineHeight={lineHeight} left={left.includes(word.part)} />
              ) : null}
            </Rise>
          ))}
        </View>
      ))}
    </View>
  );
}

/** A word coming up into its line. */
function Rise({
  on,
  delay,
  lift,
  gap,
  onLayout,
  children,
}: {
  on: boolean;
  delay: number;
  lift: number;
  gap: number;
  onLayout: (e: LayoutChangeEvent) => void;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const p = useSharedValue(0);
  useEffect(() => {
    if (on) p.set(withDelay(delay, withTiming(1, { duration: 520, easing: EASE_OUT })));
  }, [on, delay, p]);
  const style = useAnimatedStyle(() => ({
    opacity: p.get(),
    transform: [{ translateY: reduced ? 0 : (1 - p.get()) * lift }],
  }));
  return (
    <Animated.View onLayout={onLayout} style={[{ flexDirection: "row", marginRight: gap }, style]}>
      {children}
    </Animated.View>
  );
}

/** Room for Loco, and what he leaves behind: the font's full stop, or the dot under its question mark. */
function Mark({ kind, size, lineHeight, left }: { kind: "." | "?"; size: number; lineHeight: number; left: boolean }) {
  const { foreground } = useThemeColors();
  const p = useSharedValue(0);
  useEffect(() => {
    if (left) p.set(withDelay(LIFT_OFF_MS, withTiming(1, { duration: 260, easing: EASE_OUT })));
  }, [left, p]);

  const dot = useAnimatedStyle(() => ({ opacity: p.get(), transform: [{ scale: 0.4 + 0.6 * p.get() }] }));
  // Drawn at its larger size, because a picture scaled up turns rough
  const large = size * HOOK_SCALE;
  const raised = size * (2 * MARK_RADIUS + HOOK_GAP - HOOK_FOOT);
  const aside = size * (MIDDLE["?"] - HOOK_MIDDLE);
  const hook = useAnimatedStyle(() => ({
    transform: [
      { translateX: aside * (1 - p.get()) },
      { translateY: -raised * (1 - p.get()) },
      { scale: 1 + (1 / HOOK_SCALE - 1) * p.get() },
    ],
  }));

  const baseline = size * BASELINE;
  const dotLeft = kind === "?" ? 0.212 : 0.039;
  return (
    <View style={{ width: size * MARK_WIDTH[kind], height: lineHeight }}>
      {kind === "?" ? (
        <Animated.View
          style={[
            {
              position: "absolute",
              left: size * HOOK_MIDDLE - large * HOOK_MIDDLE,
              top: baseline - size * HOOK_FOOT - large * (0.76 - HOOK_FOOT),
              transformOrigin: [large * HOOK_MIDDLE, large * (0.76 - HOOK_FOOT), 0],
            },
            hook,
          ]}
        >
          <Svg width={large * 0.581} height={large * 0.76} viewBox="0 -760 581 760">
            <Path d={HOOK} fill={foreground} />
          </Svg>
        </Animated.View>
      ) : null}
      <Animated.View style={[{ position: "absolute", left: size * dotLeft, top: baseline - size * 0.14 }, dot]}>
        <Svg width={size * 0.146} height={size * 0.14} viewBox="0 -140 146 140">
          <Path d={DOT} fill={foreground} />
        </Svg>
      </Animated.View>
    </View>
  );
}
