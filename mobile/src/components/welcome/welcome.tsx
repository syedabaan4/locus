import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { BackHandler, View } from "react-native";
import Animated, { FadeOut, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { AlarmStep, needsAlarmStep } from "@/components/welcome/alarm-step";
import { ComputerStep } from "@/components/welcome/computer-step";
import { HelloStep, WhoStep } from "@/components/welcome/hello-step";
import { land } from "@/components/welcome/landing";
import { Loco, useLocoActor } from "@/components/welcome/loco";
import { PickupsStep } from "@/components/welcome/pickups-step";
import { needsRhythmStep, RhythmStep } from "@/components/welcome/rhythm-step";
import { useStage, type StepProps } from "@/components/welcome/stage";
import { TimeStep } from "@/components/welcome/time-step";
import { useLocusStore } from "@/store/useLocusStore";

type StepName = "hello" | "who" | "time" | "alarm" | "pickups" | "computer" | "rhythm";

/** The saved step is a place in this list, so add new ones at the end or old numbers will point elsewhere. */
const STEPS: StepName[] = ["hello", "who", "time", "alarm", "pickups", "computer", "rhythm"];

const VIEWS: Record<StepName, ComponentType<StepProps>> = {
  hello: HelloStep,
  who: WhoStep,
  time: TimeStep,
  alarm: AlarmStep,
  pickups: PickupsStep,
  computer: ComputerStep,
  rhythm: RhythmStep,
};

/** Steps that have nothing to ask on this phone are left out. */
async function applies(step: StepName): Promise<boolean> {
  if (step === "alarm") return needsAlarmStep().catch(() => false);
  if (step === "rhythm") return needsRhythmStep();
  return true;
}

/** Pairing brings the computer's usual cadence with it. Shows that one, unless a cycle is already under way. */
function takeComputersCadence() {
  const { phase, companion, cycleGroupId, presets, presetId, selectPreset } = useLocusStore.getState();
  const usual = presets.find((p) => p.isDefault);
  if (phase !== "idle" || companion.kind !== "none" || cycleGroupId != null) return;
  if (usual && usual.id !== presetId) selectPreset(usual.id);
}

/**
 * The first time Locus opens, or opens after the update that brought these. Only words and Loco, who is the full stop of every sentence and then
 * whatever the step needs: a switch, a pen, a thumb on a slider. It lies over the whole app, so the
 * end can hand him to the real Focus screen underneath.
 */
export function Welcome() {
  const saved = useLocusStore((s) => s.welcomeStep);
  return saved == null ? null : <WelcomeSteps first={Math.min(saved, STEPS.length - 1)} />;
}

function WelcomeSteps({ first }: { first: number }) {
  const stage = useStage();
  const setWelcomeStep = useLocusStore((s) => s.setWelcomeStep);
  const [index, setIndex] = useState(first);
  const loco = useLocoActor({ x: stage.width / 2, y: -60, r: stage.type * 0.33 });
  const backdrop = useSharedValue(1);
  const cover = useAnimatedStyle(() => ({ opacity: backdrop.get() }));
  const moving = useRef(false);

  const go = useCallback(
    async (from: number, by: 1 | -1) => {
      if (moving.current) return;
      moving.current = true;
      let to = from + by;
      while (to > 0 && to < STEPS.length && !(await applies(STEPS[to]))) to += by;
      moving.current = false;
      if (to < 0) return;
      if (to >= STEPS.length) {
        setIndex(STEPS.length);
        takeComputersCadence();
        await land({ loco, backdrop, stage });
        return;
      }
      loco.feel("open");
      loco.look(null);
      setIndex(to);
      setWelcomeStep(to);
    },
    [loco, backdrop, stage, setWelcomeStep],
  );
  const next = useCallback(() => void go(index, 1), [go, index]);

  // The step it was left on may have nothing to ask any more
  useEffect(() => {
    void applies(STEPS[first]).then((ok) => {
      if (!ok) void go(first, 1);
    });
    // Once, on opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (index === 0) return false;
      if (index < STEPS.length) void go(index, -1);
      return true;
    });
    return () => sub.remove();
  }, [go, index]);

  const Step = index < STEPS.length ? VIEWS[STEPS[index]] : null;
  const props = useMemo(() => ({ loco, stage, backdrop, next }), [loco, stage, backdrop, next]);

  return (
    <View className="absolute inset-0" accessibilityViewIsModal>
      <Animated.View className="absolute inset-0 bg-background" style={cover} />
      {Step ? (
        // Everything is placed by hand, so a step starts again if the window changes under it
        <Animated.View
          key={[index, stage.width, stage.height, stage.top, stage.bottom].join()}
          exiting={FadeOut.duration(170)}
          className="absolute inset-0"
          pointerEvents="box-none"
        >
          <Step {...props} />
        </Animated.View>
      ) : null}
      <Loco actor={loco} />
    </View>
  );
}
