import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { PairDesktopSheet } from "@/components/locus/pair-desktop-sheet";
import { Text } from "@/components/ui/text";
import { Controls, CONTROLS_HEIGHT } from "@/components/welcome/controls";
import { feelConfirm, feelTick } from "@/components/welcome/haptics";
import { Sentence, type SentenceHandle } from "@/components/welcome/sentence";
import { useScript, type Script, type Stage, type StepProps } from "@/components/welcome/stage";
import { cn } from "@/lib/utils";
import { useLocusStore } from "@/store/useLocusStore";
import { computerName, friendlySyncError } from "@/sync/copy";
import { parseQrPayload } from "@/sync/protocol";
import { useThemeColors } from "@/theme";

const HINT = "On your computer, open Locus, go to Settings, then Sync, and choose Pair phone.";
const EASE_OUT = Easing.bezier(0.2, 0.8, 0.2, 1);

/** Loco's size while he sits on the picture and watches it. */
const SITTING = 17;
/** The camera's picture stays this far inside the corners. */
const INSET = 11;
const ROUNDING = 16;
/** How far the corners close in on a code, of the finder's size. */
const CLOSE_IN = 0.14;
/** How long before a code that failed is tried again. */
const RETRY_MS = 2000;
const LINE = 21;

/** `known`: a computer was paired before this step came on. */
type Mode = "arriving" | "ready" | "scanning" | "connecting" | "paired" | "known";

interface Finder {
  x: number;
  y: number;
  size: number;
  /** The middle of it. */
  cx: number;
  cy: number;
}

/** The sentence, the finder and three lines of text, between the status bar and the buttons. */
function layout(stage: Stage): { top: number; finder: Finder } {
  const short = stage.height < 700;
  const top = Math.max(stage.top + 24, stage.y(short ? 0.1 : 0.14));
  const under = top + stage.type * 1.13 * 2;
  const floor = stage.height - stage.bottom - CONTROLS_HEIGHT - 3 * LINE - 22;
  const wanted = Math.min(280, Math.round(stage.width * 0.64));
  // Loco sits on top of the picture, so he needs room below the sentence
  const y = Math.round(Math.max(under + 2 * SITTING + 4 - INSET, Math.min(stage.y(0.38), floor - wanted)));
  const size = Math.max(120, Math.min(wanted, Math.round(floor - y)));
  const x = Math.round((stage.width - size) / 2);
  return { top, finder: { x, y, size, cx: x + size / 2, cy: y + size / 2 } };
}

/**
 * "Show me your computer." Loco waits in the middle of a finder. Scanning puts the camera in it and
 * him on top, looking in; pairing brings him back down.
 */
export function ComputerStep({ loco, stage, next }: StepProps) {
  const colors = useThemeColors();
  const pairWithQr = useLocusStore((s) => s.pairWithQr);
  const [permission, requestPermission] = useCameraPermissions();
  const play = useScript();
  const sentence = useRef<SentenceHandle>(null);

  const [mode, setMode] = useState<Mode>("arriving");
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [typing, setTyping] = useState(false);

  /** The camera calls back many times a second, faster than the state above changes. */
  const listening = useRef(false);
  const failed = useRef<{ code: string; at: number } | null>(null);
  /** A button pressed while connecting, done as soon as that attempt has failed. */
  const wish = useRef<"type" | "skip" | null>(null);

  /** The corners: how visible, how far closed in, and how green. */
  const seen = useSharedValue(0);
  const closed = useSharedValue(0);
  /** Hides the picture until the camera runs, and again before it stops. */
  const cover = useSharedValue(1);

  const { top, finder } = layout(stage);
  const middle = { x: finder.cx, y: finder.cy, r: Math.min(34, Math.round(finder.size * 0.136)) };

  const frame = useAnimatedStyle(() => ({ opacity: seen.get() }));
  const covered = useAnimatedStyle(() => ({ opacity: cover.get() }));

  const isPaired = () => useLocusStore.getState().syncStatus.paired;

  const close = (on: boolean) => closed.set(withTiming(on ? 1 : 0, { duration: on ? 480 : 320, easing: EASE_OUT }));

  const stopCamera = async (s: Script) => {
    listening.current = false;
    cover.set(withTiming(1, { duration: 160 }));
    await s.wait(180);
    setCameraOn(false);
  };

  /** The end of the step, however the computer was paired. */
  const celebrate = async (s: Script) => {
    setMode("paired");
    setNote({ text: `Paired with ${computerName(useLocusStore.getState().syncStatus)}` });
    feelConfirm();
    close(true);
    loco.look(null);
    await stopCamera(s);
    await s.after(loco.hop(middle, { height: 60, ms: 460 }));
    loco.feel("happy");
    await s.after(loco.hop(middle, { height: 24, ms: 300 }));
    await s.wait(1300);
    loco.feel("open");
    next();
  };

  useEffect(() => {
    play(async (s) => {
      const words = sentence.current;
      if (!words) return;
      loco.look(null);
      const [stop] = await s.after(words.endings());
      words.show(undefined, 180);
      await s.wait(340);
      await s.after(loco.hop(stop, { height: 70 }));
      feelTick();
      await s.wait(260);
      seen.set(withTiming(1, { duration: 480, easing: EASE_OUT }));
      await s.wait(380);
      words.leave(0);
      // Back on this step with a computer already paired
      const done = isPaired();
      if (done) close(true);
      await s.after(loco.hop(middle, { height: 70 }));
      feelTick();
      if (done) {
        setNote({ text: `Paired with ${computerName(useLocusStore.getState().syncStatus)}` });
        setMode("known");
        loco.feel("happy");
        await s.wait(1100);
        loco.feel("open");
      } else {
        setNote({ text: HINT });
        setMode("ready");
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the opening plays once, when the step comes on
  }, []);

  const openTyping = async (s: Script) => {
    if (cameraOn) await stopCamera(s);
    setTyping(true);
  };

  const skip = () =>
    play(async (s) => {
      if (cameraOn) await stopCamera(s);
      loco.look(null);
      next();
    });

  const startScanning = () => {
    setMode("arriving");
    play(async (s) => {
      const answer = permission?.granted ? permission : await s.after(requestPermission().catch(() => null));
      if (!answer?.granted) {
        setMode("ready");
        await openTyping(s);
        return;
      }
      failed.current = null;
      wish.current = null;
      setNote({ text: HINT });
      setCameraOn(true);
      setMode("scanning");
      await s.after(loco.hop({ x: finder.cx, y: finder.y + INSET - SITTING, r: SITTING }, { height: 40 }));
      feelTick();
      loco.look({ x: finder.cx, y: finder.cy });
      listening.current = true;
    });
  };

  const handleScanned = ({ data }: BarcodeScanningResult) => {
    if (!listening.current) return;
    const last = failed.current;
    const again = last?.code === data;
    if (again && Date.now() - last.at < RETRY_MS) return;
    // Any other code in view, such as one on a box: say so, but don't treat it as a computer
    if (!parseQrPayload(data)) {
      failed.current = { code: data, at: Date.now() };
      setNote({ text: friendlySyncError("Invalid pairing QR code.") ?? "", error: true });
      return;
    }

    listening.current = false;
    wish.current = null;
    setMode("connecting");
    if (!again) setNote({ text: "Connecting…" });
    close(true);
    feelTick();
    play(async (s) => {
      const error = await s.after(
        pairWithQr(data).then(
          () => null,
          (err: unknown) => (err instanceof Error ? err.message : ""),
        ),
      );
      // The first sync can fail after the computer has already accepted this phone
      if (error == null || isPaired()) {
        await celebrate(s);
        return;
      }
      failed.current = { code: data, at: Date.now() };
      close(false);
      setNote({ text: friendlySyncError(error) ?? "Couldn't connect to your computer.", error: true });
      setMode("scanning");
      const wanted = wish.current as "type" | "skip" | null;
      if (wanted === "skip") {
        await stopCamera(s);
        loco.look(null);
        next();
        return;
      }
      if (wanted === "type") {
        await openTyping(s);
        return;
      }
      await s.wait(700);
      listening.current = true;
    });
  };

  const cameraFailed = () => {
    if (mode !== "scanning") return;
    setNote({ text: "The camera didn't start. Type the code instead.", error: true });
  };

  const typedClose = () => {
    setTyping(false);
    play(async (s) => {
      // The sheet slides away first
      await s.wait(200);
      if (isPaired()) {
        await celebrate(s);
        return;
      }
      setNote({ text: HINT });
      setMode("ready");
      loco.look(null);
      if (Math.abs(loco.y.get() - middle.y) > 1) await s.after(loco.hop(middle, { height: 40 }));
    });
  };

  const waiting = mode === "connecting";
  const live = mode === "scanning" || waiting;

  return (
    <View className="absolute inset-0" pointerEvents="box-none">
      <Sentence ref={sentence} stage={stage} top={top} lines={["Show me", "your computer."]} />

      <View
        className="absolute"
        style={{ left: finder.x, top: finder.y, width: finder.size, height: finder.size }}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
      >
        {cameraOn ? (
          <View className="absolute overflow-hidden" style={{ inset: INSET, borderRadius: ROUNDING }}>
            <CameraView
              style={{ flex: 1 }}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={handleScanned}
              // The first frames after this are still black
              onCameraReady={() => cover.set(withDelay(160, withTiming(0, { duration: 320 })))}
              onMountError={cameraFailed}
            />
            <RoundedMask size={finder.size - 2 * INSET} color={colors.background} />
            <Animated.View className="absolute inset-0 bg-background" style={covered} />
          </View>
        ) : null}
        <Animated.View className="absolute inset-0" style={frame}>
          {CORNERS.map((corner) => (
            <Corner key={corner.angle} {...corner} size={finder.size} seen={seen} closed={closed} />
          ))}
        </Animated.View>
      </View>

      {note ? (
        <Animated.View
          key={note.text}
          entering={FadeIn.duration(260)}
          exiting={FadeOut.duration(120)}
          accessibilityLiveRegion="polite"
          pointerEvents="none"
          className="absolute"
          style={{ left: stage.margin, right: stage.margin, top: finder.y + finder.size + 14 }}
        >
          <Text
            maxFontSizeMultiplier={1.15}
            className={cn("text-center text-[15px]", note.error ? "text-destructive" : "text-muted-foreground")}
            style={{ lineHeight: LINE }}
          >
            {note.text}
          </Text>
        </Animated.View>
      ) : null}

      <Controls
        stage={stage}
        main={
          mode === "ready"
            ? { label: "Scan the code", onPress: startScanning }
            : mode === "known"
              ? { label: "Continue", onPress: next }
              : null
        }
        other={
          mode === "ready" || live
            ? { label: "Just this phone", onPress: waiting ? () => (wish.current = "skip") : skip }
            : null
        }
      />
      {/* While scanning the thing to do is point the phone, so this stays as quiet as the line below it */}
      {live ? (
        <Animated.View
          entering={FadeIn.duration(320)}
          exiting={FadeOut.duration(160)}
          pointerEvents="box-none"
          className="absolute inset-x-0 items-center"
          style={{ bottom: stage.bottom + 14 + 48 + 4 }}
        >
          <Pressable
            role="button"
            accessibilityLabel="Type the code instead"
            onPress={() => {
              if (waiting) wish.current = "type";
              else play(openTyping);
            }}
            className="h-12 min-w-44 items-center justify-center px-5 active:opacity-60"
          >
            <Text className="text-[15px]" maxFontSizeMultiplier={1.2} numberOfLines={1}>
              Type the code instead
            </Text>
          </Pressable>
        </Animated.View>
      ) : null}

      <PairDesktopSheet open={typing} onClose={typedClose} initialMode="manual" onPaired={noToast} />
    </View>
  );
}

/** The step shows the pairing itself, once the sheet has closed. */
const noToast = () => undefined;

const CORNERS = [
  { angle: 0, dx: 1, dy: 1, place: { left: 0, top: 0 } },
  { angle: 90, dx: -1, dy: 1, place: { right: 0, top: 0 } },
  { angle: 180, dx: -1, dy: -1, place: { right: 0, bottom: 0 } },
  { angle: 270, dx: 1, dy: -1, place: { left: 0, bottom: 0 } },
] as const;

/** One corner of the finder. Moved, not scaled, so its line keeps its width. */
function Corner({
  angle,
  dx,
  dy,
  place,
  size,
  seen,
  closed,
}: (typeof CORNERS)[number] & { size: number; seen: SharedValue<number>; closed: SharedValue<number> }) {
  const { foreground, focus } = useThemeColors();
  const box = Math.round(size * 0.17);
  // They come in from a little outside, and close in on a code
  const style = useAnimatedStyle(() => {
    const move = size * (CLOSE_IN * closed.get() - 0.05 * (1 - seen.get()));
    return { transform: [{ translateX: dx * move }, { translateY: dy * move }] };
  });
  const plain = useAnimatedStyle(() => ({ opacity: 1 - closed.get() }));
  const green = useAnimatedStyle(() => ({ opacity: closed.get() }));
  const turn = size * 0.072;
  const d = `M2 ${box - 2}V${2 + turn}Q2 2 ${2 + turn} 2H${box - 2}`;
  const line = (stroke: string) => (
    <Svg width={box} height={box} style={{ transform: [{ rotate: `${angle}deg` }] }}>
      <Path d={d} stroke={stroke} strokeWidth={4} strokeLinecap="round" fill="none" />
    </Svg>
  );
  return (
    <Animated.View style={[{ position: "absolute", width: box, height: box }, place, style]}>
      <Animated.View style={plain}>{line(foreground)}</Animated.View>
      <Animated.View style={[{ position: "absolute" }, green]}>{line(focus)}</Animated.View>
    </Animated.View>
  );
}

/** Rounds the picture's corners by covering them. Android draws the camera outside the app's own views, so it isn't clipped. */
function RoundedMask({ size, color }: { size: number; color: string }) {
  const r = ROUNDING;
  const end = size - r;
  return (
    <Svg width={size} height={size} style={{ position: "absolute" }}>
      <Path
        fill={color}
        fillRule="evenodd"
        d={
          `M-1 -1H${size + 1}V${size + 1}H-1Z` +
          `M${r} 0H${end}A${r} ${r} 0 0 1 ${size} ${r}V${end}A${r} ${r} 0 0 1 ${end} ${size}` +
          `H${r}A${r} ${r} 0 0 1 0 ${end}V${r}A${r} ${r} 0 0 1 ${r} 0Z`
        }
      />
    </Svg>
  );
}
