import { useEffect, useMemo, useState } from "react";
import { AppState, Image, Pressable, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import {
  Check,
  ChevronDown,
  Coffee,
  Eye,
  EyeOff,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Square,
  Target,
  Trash2,
} from "lucide-react-native";
import { CLASSIFICATION_DOT, CLASSIFICATION_LABEL, CLASSIFICATIONS } from "@/components/locus/classification";
import { RollingDigits } from "@/components/locus/rolling-digits";
import { Screen } from "@/components/locus/screen";
import { Sheet, SheetLabel, SheetOption } from "@/components/locus/sheet";
import { SplitBar } from "@/components/locus/split-bar";
import { StateEmpty } from "@/components/locus/state-empty";
import { PencilScribble } from "@/components/locus/pencil-scribble";
import { ThoughtSheet } from "@/components/locus/thought-sheet";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { BUILTIN_PRESET_IDS } from "@/db/queries";
import { formatClock, formatDuration } from "@/format";
import { finishSummary } from "@/lib/session-finish";
import { useSessionFinish } from "@/lib/use-session-finish";
import { cn } from "@/lib/utils";
import { useNowSec } from "@/lib/use-now";
import { locusNative } from "@/native/locusNative";
import { useShallow } from "zustand/react/shallow";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import type { AppBreakdownItem, Preset } from "@/types";

function presetDetail(p: Preset) {
  return p.mode === "free"
    ? "Open-ended, no breaks"
    : `${Math.round(p.focusSec / 60)}m focus · ${Math.round(p.shortBreakSec / 60)}m break`;
}

export function FocusScreen({ onNavigateTasks }: { onNavigateTasks: () => void }) {
  const {
    presets,
    tasks,
    settings,
    phase,
    kind,
    presetId,
    roundIndex,
    roundsBeforeLong,
    activeTaskId,
    plannedSec,
    elapsedSec,
    remainingSec,
    overtimeSec,
    todayFocusSecCached,
    lastFinishedSessionId,
    feelPromptUntilUtc,
    breakComplete,
    todayActivity,
    sessionActivity,
    startFocus,
    togglePause,
    stopTimer,
    discardSession,
    startBreakNow,
    skipBreak,
    dismissBreakComplete,
    selectPreset,
    setRounds,
    setActiveTask,
    submitFeel,
    saveCustomPreset,
    removeCustomPreset,
    reclassifyApp,
    updateSettings,
    companion,
    resolveTimerConflict,
    startFocusOnDesktop,
    detachMirroredTimer,
    resolveRemoteAway,
    syncNow,
    syncStatus,
    phoneDistractionGuard,
    setPhoneDistractionGuard,
  } = useLocusStore(
    useShallow((s) => ({ presets: s.presets, tasks: s.tasks, settings: s.settings, phase: s.phase, kind: s.kind, presetId: s.presetId, roundIndex: s.roundIndex, roundsBeforeLong: s.roundsBeforeLong, activeTaskId: s.activeTaskId, plannedSec: s.plannedSec, elapsedSec: s.elapsedSec, remainingSec: s.remainingSec, overtimeSec: s.overtimeSec, todayFocusSecCached: s.todayFocusSecCached, lastFinishedSessionId: s.lastFinishedSessionId, feelPromptUntilUtc: s.feelPromptUntilUtc, breakComplete: s.breakComplete, todayActivity: s.todayActivity, sessionActivity: s.sessionActivity, startFocus: s.startFocus, togglePause: s.togglePause, stopTimer: s.stopTimer, discardSession: s.discardSession, startBreakNow: s.startBreakNow, skipBreak: s.skipBreak, dismissBreakComplete: s.dismissBreakComplete, selectPreset: s.selectPreset, setRounds: s.setRounds, setActiveTask: s.setActiveTask, submitFeel: s.submitFeel, saveCustomPreset: s.saveCustomPreset, removeCustomPreset: s.removeCustomPreset, reclassifyApp: s.reclassifyApp, updateSettings: s.updateSettings, companion: s.companion, resolveTimerConflict: s.resolveTimerConflict, startFocusOnDesktop: s.startFocusOnDesktop, detachMirroredTimer: s.detachMirroredTimer, resolveRemoteAway: s.resolveRemoteAway, syncNow: s.syncNow, syncStatus: s.syncStatus, phoneDistractionGuard: s.phoneDistractionGuard, setPhoneDistractionGuard: s.setPhoneDistractionGuard })),
  );
  const { width } = useWindowDimensions();

  const finish = useSessionFinish();
  const summary = finish ? finishSummary(finish) : null;

  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [cadenceOpen, setCadenceOpen] = useState(false);
  const [creatingCustom, setCreatingCustom] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customFocusMin, setCustomFocusMin] = useState("45");
  const [customBreakMin, setCustomBreakMin] = useState("10");
  const [taskPickerOpen, setTaskPickerOpen] = useState(false);
  const [activityScope, setActivityScope] = useState<"session" | "today">("session");
  const [reclassifyTarget, setReclassifyTarget] = useState<AppBreakdownItem | null>(null);
  const [usageAccess, setUsageAccess] = useState<boolean | null>(null);

  useEffect(() => {
    let mounted = true;
    const checkPerms = () => {
      void locusNative
        .getPermissions()
        .then((p) => {
          if (mounted) setUsageAccess(p.usageAccess);
        })
        .catch(() => undefined);
    };
    checkPerms();
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") checkPerms();
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const activeTask = tasks.find((t) => t.id === activeTaskId);
  const openTasks = useMemo(() => tasks.filter((t) => t.status === "today" || t.status === "backlog"), [tasks]);

  const isIdle = phase === "idle";
  const isBreakDone = isIdle && breakComplete;
  const isOvertime = phase === "overtimeFocus";
  const isPaused = phase === "paused";
  const isBreak = phase === "runningBreak" || (kind !== "focus" && isPaused);
  const isFree = preset?.mode === "free";
  const isFocusSession = !isIdle && !isBreak;
  const isFocusActive = phase === "runningFocus" || phase === "overtimeFocus";
  const pairedDevice = syncStatus.paired ? syncStatus.pairedDevice : null;
  const isMirrored = companion.kind === "mirroring";
  const remoteOwnerName = companion.kind === "mirroring" ? companion.ownerName : null;
  const ownerLabel = remoteOwnerName?.trim() || pairedDevice?.name || "your computer";
  const isMirrorLost = companion.kind === "mirroring" && companion.link === "lost";
  const remoteAwaySec = companion.kind === "mirroring" ? companion.awaySec : null;
  const isAway = remoteAwaySec != null;
  const timerConflict = companion.kind === "conflict" ? companion.conflict : null;
  const isStartingDesktop = companion.kind === "none" && companion.startingDesktopAtMs != null;
  const compactControls = isOvertime || (isBreak && !isPaused);

  const shownSeconds = isOvertime ? overtimeSec : remainingSec != null ? remainingSec : elapsedSec;
  const { mins, secs } = formatClock(shownSeconds);

  const digitColor = isOvertime
    ? "text-overtime"
    : isBreak
      ? "text-break"
      : isPaused
        ? "text-muted-foreground"
        : isFree && !isIdle
          ? "text-focus"
          : "text-foreground";

  const liveTodayFocus = todayFocusSecCached + (kind === "focus" && !isIdle ? elapsedSec + overtimeSec : 0);
  const meta = isOvertime
    ? "Overtime"
    : isBreak
      ? kind === "long_break"
        ? "Long break"
        : "Short break"
      : isAway
        ? "Away"
        : isPaused
          ? "Paused"
          : isBreakDone
            ? "Break complete"
            : liveTodayFocus > 0
              ? `${formatDuration(liveTodayFocus)} today`
              : "";

  const roundProgress = isBreak
    ? 1
    : isIdle || !plannedSec
      ? 0
      : Math.min(1, elapsedSec / Math.max(1, plannedSec));
  const nowUtc = useNowSec(5_000);
  const showFeel =
    !isBreakDone && feelPromptUntilUtc != null && nowUtc <= feelPromptUntilUtc && lastFinishedSessionId != null;

  const showingSession = isFocusSession && activityScope === "session";
  const shownActivity = showingSession ? sessionActivity : todayActivity;
  const total = shownActivity.totalTrackedSec;
  const trackingOn = settings.appTrackingEnabled;

  // Fit the clock and its controls on one row, as in the desktop panel
  // The clock takes what the buttons beside it leave. Widths are in multiples of the font size.
  const controlsWidth = isOvertime ? 188 : compactControls ? 178 : 160;
  const clockEms = 2.76 + Math.max(0, mins.length - 2) * 0.62 + (isOvertime ? 0.36 : 0);
  const clockSize = Math.max(
    36,
    Math.min(64, Math.round((width - 40 - 170) / 3.05), Math.floor((width - 40 - 12 - controlsWidth) / clockEms)),
  );
  const controlsKey = isAway
    ? "away"
    : isIdle
      ? "idle"
      : isOvertime
        ? "overtime"
        : isBreak && !isPaused
          ? "break"
          : "running";

  const handleSaveCustom = () => {
    const fMin = Math.max(1, Math.min(180, parseInt(customFocusMin, 10) || 45));
    const bMin = Math.max(1, Math.min(60, parseInt(customBreakMin, 10) || 10));
    saveCustomPreset({
      id: "",
      name: customName.trim() || `${fMin} / ${bMin}`,
      mode: "pomodoro",
      focusSec: fMin * 60,
      shortBreakSec: bMin * 60,
      longBreakSec: Math.min(60, bMin * 2) * 60,
      roundsBeforeLong: 4,
      allowOvertime: true,
      isDefault: false,
      sortOrder: presets.length + 1,
    });
    setCreatingCustom(false);
    setCustomName("");
    setCadenceOpen(false);
  };

  const closeCadence = () => {
    setCadenceOpen(false);
    setCreatingCustom(false);
  };

  return (
    <Screen className="gap-0">
      {/* Header: cadence menu */}
      <View className="flex-row items-center justify-between">
        <Button variant="ghost" size="sm" className="-ml-3" disabled={!isIdle || isMirrorLost} onPress={() => setCadenceOpen(true)}>
          <Text className="text-[15px] font-medium">{preset?.mode === "free" ? "Flow" : (preset?.name ?? "Classic 25 / 5")}</Text>
          {isIdle && !isMirrorLost && <Icon as={ChevronDown} className="size-4 text-muted-foreground" />}
        </Button>
        <View className="flex-row items-center gap-1.5">
          {preset?.mode === "pomodoro" && (!isIdle || roundIndex > 1) && (
            <Text className="text-[13px] text-muted-foreground tabular-nums">
              Round {Math.min(roundIndex, roundsBeforeLong)} of {roundsBeforeLong}
            </Text>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="-mr-2.5"
            accessibilityLabel="Save a thought"
            onPress={() => setThoughtOpen(true)}
          >
            <Icon as={PencilScribble} className="size-[18px] text-muted-foreground" />
          </Button>
        </View>
      </View>
      <ThoughtSheet open={thoughtOpen} onClose={() => setThoughtOpen(false)} />

      {/* Hero timer */}
      <View className="pt-4 pb-5">
        <View className="flex-row items-center justify-between gap-3">
          <View className="flex-row items-baseline">
            {isOvertime && (
              <Text className={cn("mr-0.5 font-semibold", digitColor)} style={{ fontSize: clockSize * 0.55 }}>
                +
              </Text>
            )}
            <RollingDigits value={mins} size={clockSize} className={digitColor} />
            <Text
              className={cn("font-semibold opacity-35", digitColor)}
              style={{ fontSize: clockSize, lineHeight: Math.round(clockSize * 1.08) }}
            >
              :
            </Text>
            <RollingDigits value={secs} size={clockSize} className={digitColor} />
          </View>

          <Animated.View
            key={controlsKey}
            entering={FadeIn.duration(180)}
            exiting={FadeOut.duration(120)}
            className={cn("flex-row items-center", compactControls ? "gap-1.5" : "gap-2")}
          >
            {isAway ? null : isIdle ? (
              <Button size="lg" className="rounded-full px-5" disabled={isMirrorLost} onPress={() => startFocus()}>
                <Icon as={Play} className="size-4" fill="currentColor" />
                <Text>Start focus</Text>
              </Button>
            ) : (
              <>
                {isOvertime ? (
                  <Button
                    className="rounded-full bg-overtime px-3.5 active:bg-overtime/85"
                    disabled={isMirrorLost}
                    accessibilityLabel="Start break"
                    onPress={startBreakNow}
                  >
                    <Icon as={Coffee} className="size-4 text-white dark:text-black" />
                    <Text className="text-white dark:text-black">Break</Text>
                  </Button>
                ) : isBreak && !isPaused ? (
                  <Button variant="secondary" className="rounded-full px-3.5" disabled={isMirrorLost} onPress={skipBreak}>
                    <Icon as={SkipForward} className="size-4" />
                    <Text>Skip</Text>
                  </Button>
                ) : (
                  <Button
                    size="icon-lg"
                    variant={isPaused ? "default" : "secondary"}
                    className="rounded-full"
                    disabled={isMirrorLost}
                    accessibilityLabel={isPaused ? "Resume" : "Pause"}
                    onPress={togglePause}
                  >
                    {isPaused ? (
                      <Icon as={Play} className="size-5" fill="currentColor" />
                    ) : (
                      <Icon as={Pause} className="size-5" fill="currentColor" />
                    )}
                  </Button>
                )}
                <Button
                  size={compactControls ? "icon" : "icon-lg"}
                  variant="secondary"
                  className="rounded-full"
                  disabled={isMirrorLost}
                  accessibilityLabel={isFree ? "Stop and save session" : isBreak ? "End cycle" : "End cycle and save session"}
                  onPress={stopTimer}
                >
                  <Icon as={Square} className="size-3.5" fill="currentColor" />
                </Button>
                <Button
                  size={compactControls ? "icon" : "icon-lg"}
                  variant="ghost"
                  className="rounded-full active:bg-destructive/15"
                  disabled={isMirrorLost}
                  accessibilityLabel="Discard session"
                  onPress={discardSession}
                >
                  <Icon as={Trash2} className="size-[18px] text-muted-foreground" />
                </Button>
              </>
            )}
          </Animated.View>
        </View>

        {preset?.mode === "pomodoro" && (
          <View className="mt-5 flex-row items-center gap-2.5">
            <View className="flex-1 flex-row gap-1.5">
              {Array.from({ length: roundsBeforeLong }).map((_, i) => {
                const n = i + 1;
                const fill = n < roundIndex ? 1 : n === roundIndex ? (isOvertime ? 1 : roundProgress) : 0;
                return (
                  <View key={i} className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/10">
                    <View
                      className={cn(
                        "h-full rounded-full",
                        n === roundIndex && isOvertime
                          ? "bg-overtime"
                          : n === roundIndex && !isIdle && !isBreak
                            ? "bg-focus"
                            : "bg-foreground/70",
                      )}
                      style={{ width: `${Math.round(fill * 100)}%` }}
                    />
                  </View>
                );
              })}
            </View>
            <View className="flex-row items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon-xs"
                accessibilityLabel="Decrease rounds"
                disabled={isMirrorLost || roundsBeforeLong <= 2}
                onPress={() => setRounds(roundsBeforeLong - 1)}
              >
                <Icon as={Minus} className="size-3.5 text-muted-foreground" />
              </Button>
              <Text className="min-w-4 text-center text-xs text-muted-foreground tabular-nums">{roundsBeforeLong}</Text>
              <Button
                variant="ghost"
                size="icon-xs"
                accessibilityLabel="Increase rounds"
                disabled={isMirrorLost || roundsBeforeLong >= 12}
                onPress={() => setRounds(roundsBeforeLong + 1)}
              >
                <Icon as={Plus} className="size-3.5 text-muted-foreground" />
              </Button>
            </View>
          </View>
        )}

        {/* Task and status, which give way to a summary for a few seconds when a session ends */}
        <View className="mt-4 min-h-8 justify-center">
          {summary ? (
            <Animated.View
              key="finish"
              entering={FadeIn.duration(180)}
              exiting={FadeOut.duration(120)}
              accessibilityLiveRegion="polite"
              className="flex-row items-center gap-2"
            >
              <Text className="text-[15px] font-medium tabular-nums">{summary.main}</Text>
              {summary.detail ? (
                <Text className="text-[15px] text-muted-foreground tabular-nums">{summary.detail}</Text>
              ) : null}
            </Animated.View>
          ) : (
            <Animated.View
              key="task"
              entering={FadeIn.duration(180)}
              exiting={FadeOut.duration(120)}
              className="flex-row items-center justify-between gap-3"
            >
              <Pressable
                className="min-h-8 min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-70"
                disabled={isMirrorLost}
                onPress={() => (openTasks.length > 0 ? setTaskPickerOpen(true) : onNavigateTasks())}
                accessibilityLabel="Link a task"
              >
                <Icon as={Target} className="size-3.5 text-muted-foreground" />
                <Text className={cn("shrink text-[13px]", activeTask ? "text-foreground" : "text-muted-foreground")} numberOfLines={1}>
                  {activeTask ? activeTask.title : "No task linked"}
                </Text>
              </Pressable>
              {meta ? <Text className="text-[13px] text-muted-foreground tabular-nums">{meta}</Text> : null}
            </Animated.View>
          )}
        </View>

        {isMirrored && !isMirrorLost && !isAway && !timerConflict && (
          <View className="mt-2 gap-1">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="min-w-0 flex-1 text-xs text-muted-foreground" numberOfLines={1}>
                {isFocusActive
                  ? !phoneDistractionGuard
                    ? `Running on ${ownerLabel} · Phone distractions ignored`
                    : usageAccess === false
                      ? `Running on ${ownerLabel}`
                      : `Running on ${ownerLabel} · Phone distractions count`
                  : `Running on ${ownerLabel}`}
              </Text>
              {isFocusActive && !phoneDistractionGuard && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="-mr-2 h-7 px-2.5"
                  onPress={() => setPhoneDistractionGuard(true)}
                >
                  <Text className="text-xs">Turn on</Text>
                </Button>
              )}
            </View>
            {isFocusActive && phoneDistractionGuard && usageAccess === false && (
              <View className="flex-row items-center justify-between gap-2">
                <Text className="min-w-0 flex-1 text-xs text-muted-foreground" numberOfLines={1}>
                  Allow usage access to count phone distractions
                </Text>
                <Button
                  variant="ghost"
                  size="sm"
                  className="-mr-2 h-7 px-2.5"
                  onPress={() => void locusNative.openUsageAccessSettings()}
                >
                  <Text className="text-xs">Allow</Text>
                </Button>
              </View>
            )}
          </View>
        )}

        {isIdle && !isBreakDone && !isMirrored && !timerConflict && syncStatus.connected && pairedDevice && (
          <View className="mt-2 flex-row items-center justify-between gap-2">
            <Text className="min-w-0 flex-1 text-xs text-muted-foreground" numberOfLines={1}>
              Connected to {pairedDevice.name}
            </Text>
            <Button
              variant="ghost"
              size="sm"
              className="-mr-2 h-7 px-2.5"
              disabled={isStartingDesktop}
              onPress={startFocusOnDesktop}
            >
              <Text className="text-xs">{isStartingDesktop ? "Starting…" : "Start on computer"}</Text>
            </Button>
          </View>
        )}
      </View>

      {/* Timer conflict */}
      {timerConflict && (
        <Animated.View
          entering={FadeIn.duration(200)}
          exiting={FadeOut.duration(140)}
          className="mb-4 gap-3 rounded-xl border border-border bg-card p-3.5"
        >
          <View className="gap-0.5">
            <Text className="text-sm font-medium">{timerConflict.desktopOwnerName} is also running a timer</Text>
            <Text className="text-xs text-muted-foreground tabular-nums">
              {timerConflict.desktopOwnerName} {formatDuration(timerConflict.desktopElapsedSec)} · This phone {formatDuration(timerConflict.phoneElapsedSec)}
            </Text>
            <Text className="text-xs text-muted-foreground">Switching saves this phone&apos;s session and shows the computer&apos;s timer.</Text>
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button size="sm" variant="default" onPress={() => resolveTimerConflict("switch_to_desktop")}>
              <Text>Switch to computer</Text>
            </Button>
            <Button size="sm" variant="secondary" onPress={() => resolveTimerConflict("run_separately")}>
              <Text>Keep both</Text>
            </Button>
          </View>
        </Animated.View>
      )}

      {/* Remote away prompt */}
      {isMirrored && remoteAwaySec != null && !timerConflict && (
        <Animated.View
          entering={FadeIn.duration(200)}
          exiting={FadeOut.duration(140)}
          className="mb-4 gap-3 rounded-xl border border-border bg-card p-3.5"
        >
          <View className="gap-0.5">
            <Text className="text-sm font-medium tabular-nums">
              Away from {ownerLabel} for {formatDuration(remoteAwaySec)}
            </Text>
            <Text className="text-xs text-muted-foreground">Resume leaves the away time out.</Text>
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button size="sm" variant="default" className="basis-[48%] grow" onPress={() => resolveRemoteAway("resume")}>
              <Text>Resume</Text>
            </Button>
            <Button size="sm" variant="secondary" className="basis-[48%] grow" onPress={() => resolveRemoteAway("count_offline")}>
              <Text>Count it and resume</Text>
            </Button>
            <Button size="sm" variant="ghost" className="basis-[48%] grow" onPress={() => resolveRemoteAway("keep_pre_lock")}>
              <Text>End session</Text>
            </Button>
            <Button size="sm" variant="ghost" className="basis-[48%] grow" onPress={() => resolveRemoteAway("discard")}>
              <Text className="text-destructive">Discard</Text>
            </Button>
          </View>
        </Animated.View>
      )}

      {/* Mirror disconnected */}
      {isMirrored && isMirrorLost && !timerConflict && !isAway && (
        <Animated.View
          entering={FadeIn.duration(200)}
          exiting={FadeOut.duration(140)}
          className="mb-4 gap-3 rounded-xl border border-border bg-card p-3.5"
        >
          <View className="gap-0.5">
            <Text className="text-sm font-medium">Lost connection to {ownerLabel}</Text>
            <Text className="text-xs text-muted-foreground">
              The timer keeps running there. Reconnect to see it here.
            </Text>
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button size="sm" variant="secondary" onPress={() => void syncNow()}>
              <Text>Reconnect</Text>
            </Button>
            <Button size="sm" variant="ghost" onPress={detachMirroredTimer}>
              <Text className="text-muted-foreground">Dismiss</Text>
            </Button>
          </View>
        </Animated.View>
      )}

      {/* Break complete */}
      {isBreakDone && (
        <Animated.View
          entering={FadeIn.duration(200)}
          exiting={FadeOut.duration(140)}
          className="mb-5 gap-3 rounded-xl border border-border bg-card p-4"
        >
          <View className="flex-row items-center gap-2.5">
            <View className="size-2 shrink-0 rounded-full bg-break" />
            <View className="min-w-0 flex-1">
              <Text className="text-sm font-medium">Break complete</Text>
              <Text className="text-xs text-muted-foreground">
                {preset?.mode === "pomodoro" && roundIndex > 1
                  ? `Ready for Round ${roundIndex} of ${roundsBeforeLong}.`
                  : "Ready for your next focus round."}
              </Text>
            </View>
          </View>
          <View className="flex-row justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={isMirrorLost} onPress={dismissBreakComplete}>
              <Text className="text-muted-foreground">Dismiss</Text>
            </Button>
            <Button size="sm" disabled={isMirrorLost} onPress={() => startFocus()}>
              <Text>{preset?.mode === "pomodoro" && roundIndex > 1 ? `Round ${roundIndex}` : "Start"}</Text>
            </Button>
          </View>
        </Animated.View>
      )}

      {/* Feel prompt */}
      {showFeel && (
        <Animated.View entering={FadeIn.duration(200)} className="mb-5 gap-3 rounded-xl border border-border bg-card p-4">
          <Text className="text-sm font-medium">How did that session feel?</Text>
          <View className="flex-row gap-2">
            {(
              [
                [3, "Flow"],
                [2, "Steady"],
                [1, "Scattered"],
              ] as const
            ).map(([val, label]) => (
              <Button key={val} size="sm" variant="secondary" className="flex-1" onPress={() => submitFeel(val)}>
                <Text>{label}</Text>
              </Button>
            ))}
          </View>
        </Animated.View>
      )}

      {/* Activity (the desktop panel's Today tab) */}
      <View className="gap-4 border-t border-border pt-5">
        <View className="flex-row items-start justify-between gap-3">
          <View className="flex-1">
            {total > 0 ? (
              <Text className="text-xl font-semibold tracking-tight tabular-nums">
                {Math.round(shownActivity.focusedPct)}%<Text className="text-base font-normal text-muted-foreground"> focused</Text>
              </Text>
            ) : !showingSession && liveTodayFocus > 0 ? (
              <Text className="text-xl font-semibold tracking-tight tabular-nums">
                {formatDuration(liveTodayFocus)}
                <Text className="text-base font-normal text-muted-foreground"> focused</Text>
              </Text>
            ) : (
              <Text className="text-xl font-semibold tracking-tight">Activity</Text>
            )}
            {total > 0 && (
              <Text className="text-xs text-muted-foreground tabular-nums">
                {formatDuration(total)} of app activity {showingSession ? "this session" : "today"}
              </Text>
            )}
          </View>
          <View className="flex-row items-center gap-1.5">
            {isFocusSession && (
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={activityScope}
                onValueChange={(v) => {
                  if (v === "session" || v === "today") setActivityScope(v);
                }}
              >
                <ToggleGroupItem value="session" isFirst className="h-8 px-2.5">
                  <Text className="text-xs">Session</Text>
                </ToggleGroupItem>
                <ToggleGroupItem value="today" isLast className="h-8 px-2.5">
                  <Text className="text-xs">Today</Text>
                </ToggleGroupItem>
              </ToggleGroup>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              accessibilityLabel={trackingOn ? "Pause app tracking" : "Resume app tracking"}
              onPress={() => updateSettings({ appTrackingEnabled: !trackingOn })}
            >
              <Icon as={trackingOn ? Eye : EyeOff} className="size-4 text-muted-foreground" />
            </Button>
          </View>
        </View>

        {shownActivity.apps.length === 0 ? (
          !trackingOn ? (
            <StateEmpty compact title="App tracking is paused" description="Timers and tasks still record.">
              <Button size="sm" variant="secondary" onPress={() => updateSettings({ appTrackingEnabled: true })}>
                <Text>Resume tracking</Text>
              </Button>
            </StateEmpty>
          ) : usageAccess === false && !isMirrored ? (
            <StateEmpty compact title="Allow usage access" description="Locus needs Android usage access to see which apps you use.">
              <Button size="sm" variant="secondary" onPress={() => void locusNative.openUsageAccessSettings()}>
                <Text>Open settings</Text>
              </Button>
            </StateEmpty>
          ) : isIdle ? (
            <StateEmpty compact title="No activity yet" description="Apps you use while focusing show up here." />
          ) : (
            <StateEmpty
              compact
              title="No apps recorded yet"
              description="Apps you use this session show up here."
            />
          )
        ) : (
          <>
            <SplitBar summary={shownActivity} />
            <View className="-mx-2">
              {shownActivity.apps.map((app) => (
                <Pressable
                  key={`${app.appExe}:${app.appName}:${app.classification}`}
                  className="min-h-12 flex-row items-center gap-3 rounded-lg px-2 py-2 active:bg-accent/50"
                  onPress={() => setReclassifyTarget(app)}
                  accessibilityLabel={`${app.appName}, ${CLASSIFICATION_LABEL[app.classification]}. Change category`}
                >
                  <View className={cn("size-1.5 rounded-full", CLASSIFICATION_DOT[app.classification])} />
                  {app.iconDataUri ? (
                    <Image source={{ uri: app.iconDataUri }} className="size-7 rounded-md" />
                  ) : (
                    <View className="size-7 items-center justify-center rounded-md bg-secondary">
                      <Text className="text-xs font-semibold text-muted-foreground">
                        {app.appName.slice(0, 1).toUpperCase()}
                      </Text>
                    </View>
                  )}
                  <View className="min-w-0 flex-1">
                    <Text className="text-sm" numberOfLines={1}>
                      {app.appName}
                    </Text>
                    <Text className="text-xs text-muted-foreground">
                      {CLASSIFICATION_LABEL[app.classification]}
                      {app.sessionOverride ? " · session" : ""}
                    </Text>
                  </View>
                  <Text className="text-[13px] text-muted-foreground tabular-nums">{formatDuration(app.durationSec)}</Text>
                </Pressable>
              ))}
            </View>
          </>
        )}
      </View>

      {/* Cadence menu */}
      <Sheet
        open={cadenceOpen}
        onClose={closeCadence}
        title={creatingCustom ? "New cadence" : "Cadence"}
        footer={
          creatingCustom ? (
            <>
              <Button variant="secondary" className="flex-1" onPress={() => setCreatingCustom(false)}>
                <Text>Back</Text>
              </Button>
              <Button className="flex-1" onPress={handleSaveCustom}>
                <Text>Save cadence</Text>
              </Button>
            </>
          ) : (
            <Button variant="outline" className="flex-1" onPress={() => setCreatingCustom(true)}>
              <Icon as={Plus} className="size-4" />
              <Text>Custom cadence</Text>
            </Button>
          )
        }
      >
        {creatingCustom ? (
          <View className="gap-3">
            <Input placeholder="Name (optional)" value={customName} onChangeText={setCustomName} />
            <View className="flex-row gap-3">
              <View className="flex-1 gap-1.5">
                <Text className="text-xs text-muted-foreground">Focus, minutes</Text>
                <Input keyboardType="number-pad" value={customFocusMin} onChangeText={setCustomFocusMin} className="tabular-nums" />
              </View>
              <View className="flex-1 gap-1.5">
                <Text className="text-xs text-muted-foreground">Break, minutes</Text>
                <Input keyboardType="number-pad" value={customBreakMin} onChangeText={setCustomBreakMin} className="tabular-nums" />
              </View>
            </View>
          </View>
        ) : (
          <View>
            <SheetLabel>Pomodoro</SheetLabel>
            {presets
              .filter((p) => p.mode === "pomodoro")
              .map((p) => (
                <SheetOption
                  key={p.id}
                  label={p.name}
                  description={presetDetail(p)}
                  selected={p.id === presetId}
                  onPress={() => {
                    selectPreset(p.id);
                    closeCadence();
                  }}
                  trailing={
                    <View className="flex-row items-center gap-1">
                      {p.id === presetId && <Icon as={Check} className="size-4" />}
                      {!BUILTIN_PRESET_IDS.has(p.id) && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          accessibilityLabel={`Delete ${p.name}`}
                          onPress={() => {
                            const backup = { ...p };
                            removeCustomPreset(p.id);
                            useToastStore.getState().show(`Deleted ${p.name}`, {
                              actionLabel: "Undo",
                              onAction: () => saveCustomPreset(backup),
                            });
                          }}
                        >
                          <Icon as={Trash2} className="size-4 text-muted-foreground" />
                        </Button>
                      )}
                    </View>
                  }
                />
              ))}
            <SheetLabel>Open-ended</SheetLabel>
            {presets
              .filter((p) => p.mode === "free")
              .map((p) => (
                <SheetOption
                  key={p.id}
                  label="Flow"
                  description={presetDetail(p)}
                  selected={p.id === presetId}
                  onPress={() => {
                    selectPreset(p.id);
                    closeCadence();
                  }}
                  trailing={p.id === presetId ? <Icon as={Check} className="size-4" /> : undefined}
                />
              ))}
          </View>
        )}
      </Sheet>

      {/* Task picker */}
      <Sheet open={taskPickerOpen} onClose={() => setTaskPickerOpen(false)} title="Link a task">
        <SheetOption
          label="No linked task"
          muted
          selected={activeTaskId == null}
          onPress={() => {
            setActiveTask(null);
            setTaskPickerOpen(false);
          }}
          trailing={activeTaskId == null ? <Icon as={Check} className="size-4" /> : undefined}
        />
        {openTasks.map((t) => (
          <SheetOption
            key={t.id}
            label={t.title}
            description={t.status === "backlog" ? "Backlog" : undefined}
            selected={activeTaskId === t.id}
            onPress={() => {
              setActiveTask(t.id);
              setTaskPickerOpen(false);
            }}
            trailing={activeTaskId === t.id ? <Icon as={Check} className="size-4" /> : undefined}
          />
        ))}
      </Sheet>

      {/* Category for an app */}
      <Sheet
        open={reclassifyTarget != null}
        onClose={() => setReclassifyTarget(null)}
        title={reclassifyTarget?.appName ?? ""}
        description={reclassifyTarget ? `Currently ${CLASSIFICATION_LABEL[reclassifyTarget.classification].toLowerCase()}` : undefined}
      >
        {reclassifyTarget && (
          <View>
            {isFocusSession && (
              <>
                <SheetLabel>For this session</SheetLabel>
                {CLASSIFICATIONS.map((c) => {
                  const active = reclassifyTarget.sessionOverride && reclassifyTarget.classification === c;
                  return (
                    <SheetOption
                      key={`session-${c}`}
                      label={CLASSIFICATION_LABEL[c]}
                      selected={active}
                      leading={<View className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />}
                      trailing={active ? <Icon as={Check} className="size-4" /> : undefined}
                      onPress={() => {
                        reclassifyApp(reclassifyTarget.appExe, reclassifyTarget.appName, c, "session");
                        setReclassifyTarget(null);
                      }}
                    />
                  );
                })}
                {reclassifyTarget.sessionOverride && (
                  <SheetOption
                    label="Reset to default"
                    muted
                    leading={<Icon as={RotateCcw} className="size-3.5 text-muted-foreground" />}
                    onPress={() => {
                      reclassifyApp(
                        reclassifyTarget.appExe,
                        reclassifyTarget.appName,
                        reclassifyTarget.defaultClassification,
                        "reset",
                      );
                      setReclassifyTarget(null);
                    }}
                  />
                )}
              </>
            )}
            <SheetLabel>{isFocusSession ? "Always (default rule)" : "Default for future sessions"}</SheetLabel>
            {CLASSIFICATIONS.map((c) => {
              const active = reclassifyTarget.defaultClassification === c;
              return (
                <SheetOption
                  key={`always-${c}`}
                  label={CLASSIFICATION_LABEL[c]}
                  selected={active}
                  leading={<View className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />}
                  trailing={active ? <Icon as={Check} className="size-4" /> : undefined}
                  onPress={() => {
                    reclassifyApp(reclassifyTarget.appExe, reclassifyTarget.appName, c, "always");
                    setReclassifyTarget(null);
                  }}
                />
              );
            })}
          </View>
        )}
      </Sheet>
    </Screen>
  );
}
