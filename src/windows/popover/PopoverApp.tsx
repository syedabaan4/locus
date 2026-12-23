import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Coffee, LayoutDashboard, Minus, Pause, Play, Plus, Settings2, SkipForward, Square, Target, Trash2 } from "lucide-react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import { Hint } from "@/components/locus/hint";
import { Button } from "@/components/ui/button";
import { CollisionBoundaryContext } from "@/components/ui/collision-boundary";
import { Toaster } from "@/components/ui/sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api, onActivityChanged, onPopoverVisibility, onPresetsChanged, onReminderFired, onSessionsChanged, onSettingsChanged, onSyncStatus, onSyncToast, onTasksChanged, onUpdateAvailable } from "@/lib/api";
import { defaultDeadlineDraft, taskToDeadlineDraft, type DeadlineDraft } from "@/lib/deadlines";
import { formatClock, formatDuration } from "@/lib/format";
import { isTypingTarget } from "@/lib/keyboard";
import type { AppSettings, PopoverSize, Preset, SyncStatus, TaskItem, TodayActivitySummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useTimerStore } from "@/stores/useTimerStore";
import { CadenceMenu } from "./CadenceMenu";
import { DeadlineSheet } from "./DeadlineSheet";
import { PulseTab } from "./PulseTab";
import { SessionTab } from "./SessionTab";
import { POPOVER_MIN_HEIGHT, PopoverResizeHandle } from "./PopoverResizeHandle";
import { PopoverScaleHandles, usePopoverScale } from "./PopoverScaleHandles";
import { TasksTab } from "./TasksTab";

type PopoverTab = "session" | "tasks" | "analytics";
const EASE = [0.23, 1, 0.32, 1] as const;

export function PopoverApp() {
  const reducedMotion = useReducedMotion();
  const { snapshot, init, setSnapshot } = useTimerStore();
  const [tab, setTab] = useState<PopoverTab>("session");
  const [hiddenTaskIds, setHiddenTaskIds] = useState<string[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [panelSize, setPanelSize] = useState<PopoverSize>({
    height: POPOVER_MIN_HEIGHT,
    preferredHeight: POPOVER_MIN_HEIGHT,
    maxHeight: POPOVER_MIN_HEIGHT,
    scale: 1,
    minScale: 1,
    maxScale: 1,
  });
  const scaling = usePopoverScale(panelSize, setPanelSize);
  const [visibleArea, setVisibleArea] = useState<HTMLDivElement | null>(null);
  const [activity, setActivity] = useState<TodayActivitySummary | null>(null);
  const [sessionActivity, setSessionActivity] = useState<TodayActivitySummary | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [visible, setVisible] = useState(false);
  const [instant, setInstant] = useState(false);
  const [menusOpenKey, setMenusOpenKey] = useState(0);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [draftDeadline, setDraftDeadline] = useState<DeadlineDraft | null>(null);
  const [deadlineTarget, setDeadlineTarget] = useState<
    | { kind: "task"; task: TaskItem }
    | { kind: "draft"; title: string }
    | null
  >(null);
  const visibilitySeen = useRef(false);
  const discardUndoRef = useRef<{ toastId: string | number; active: boolean } | null>(null);

  const refreshActivity = useCallback(async () => {
    const [a, sa] = await Promise.all([api.getTodayActivity(), api.getSessionActivity()]);
    setActivity(a);
    setSessionActivity(sa);
  }, []);

  const reloadAll = useCallback(async () => {
    const [p, t, a, sa, s, st] = await Promise.all([
      api.listPresets(),
      api.getTasks(),
      api.getTodayActivity(),
      api.getSessionActivity(),
      api.fetchSettings(),
      api.getSyncStatus().catch(() => null),
    ]);
    setPresets(p);
    setTasks(t);
    setActivity(a);
    setSessionActivity(sa);
    setSettings(s);
    if (st) setSyncStatus(st);
  }, []);

  const phase = snapshot?.phase ?? "idle";
  const isIdle = phase === "idle";
  const isOvertime = phase === "overtimeFocus";
  const isPaused = phase === "paused";
  const isBreak = phase === "runningBreak" || (snapshot?.kind !== "focus" && isPaused);
  const isAway = phase === "awayPrompt";
  const isBreakDone = isIdle && (snapshot?.breakComplete ?? false);
  const isFree = snapshot?.mode === "free";

  const actionRef = useRef({ isIdle, isAway, presetId: snapshot?.presetId, taskId: snapshot?.activeTaskId, deadlineOpen: false });
  actionRef.current = { isIdle, isAway, presetId: snapshot?.presetId, taskId: snapshot?.activeTaskId, deadlineOpen: deadlineTarget !== null };

  const startFocus = useCallback(
    async (taskId?: string | null) => {
      if (discardUndoRef.current?.active) {
        toast.dismiss(discardUndoRef.current.toastId);
        discardUndoRef.current = null;
      }
      setSnapshot(await api.startFocus(snapshot?.presetId, taskId ?? snapshot?.activeTaskId));
    },
    [snapshot?.presetId, snapshot?.activeTaskId, setSnapshot],
  );

  const undoDiscard = useCallback(async () => {
    const pending = discardUndoRef.current;
    if (!pending?.active) return;
    discardUndoRef.current = null;
    toast.dismiss(pending.toastId);
    setSnapshot(await api.restoreDiscardedSession());
    void reloadAll();
    toast.success("Restored session", { duration: 2000 });
  }, [reloadAll, setSnapshot]);

  const discardCurrentSession = useCallback(async () => {
    const label = isBreak ? "break" : "focus session";
    const next = isAway ? await api.resolveAway("discard") : await api.discardSession();
    setSnapshot(next);
    void reloadAll();
    const clearPending = () => {
      if (discardUndoRef.current?.toastId === toastId) {
        discardUndoRef.current = null;
      }
    };
    const toastId = toast(`Discarded ${label}`, {
      duration: 6000,
      action: { label: "Undo", onClick: () => void undoDiscard() },
      onAutoClose: clearPending,
      onDismiss: clearPending,
    });
    discardUndoRef.current = { toastId, active: true };
  }, [isAway, isBreak, reloadAll, setSnapshot, undoDiscard]);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    const track = (p: Promise<() => void>) => void p.then((fn) => unsubs.push(fn));

    track(init());
    void reloadAll();
    void api.getPopoverSize().then(setPanelSize).catch(() => undefined);
    track(onTasksChanged(() => void api.getTasks().then(setTasks)));
    track(onPresetsChanged(() => void api.listPresets().then(setPresets)));
    track(onActivityChanged(() => void refreshActivity()));
    track(onSessionsChanged(() => void reloadAll()));
    track(onSettingsChanged(setSettings));
    track(onSyncStatus(setSyncStatus));
    track(onSyncToast((msg) => toast(msg, { duration: 4000 })));
    void api
      .getCachedUpdate()
      .then((info) => {
        if (info?.available && info.version) setUpdateVersion(info.version);
      })
      .catch(() => undefined);
    track(
      onUpdateAvailable((info) => {
        setUpdateVersion(info.available ? info.version : null);
      }),
    );
    track(
      onReminderFired((ev) => {
        const heading = ev.isOverdueCatchup
          ? `Missed deadline: ${ev.taskTitle}`
          : ev.isAtDue
            ? `Due now: ${ev.taskTitle}`
            : `Upcoming: ${ev.taskTitle}`;
        toast(heading, {
          duration: 8000,
          action: {
            label: "Snooze 15m",
            onClick: () => void api.snoozeTaskReminder(ev.taskId, 900),
          },
        });
      }),
    );
    track(
      onPopoverVisibility((ev) => {
        visibilitySeen.current = true;
        setVisible(ev.open);
        // The screen may have changed since last time, and with it the size that fits.
        if (ev.open) void api.getPopoverSize().then(setPanelSize).catch(() => undefined);
        setInstant(ev.instant);
        if (!ev.open) {
          setMenusOpenKey((k) => k + 1); // closes any open menus
          setDeadlineTarget(null);
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }
      }),
    );
    void getCurrentWindow()
      .isVisible()
      .then((v) => !visibilitySeen.current && v && setVisible(true))
      .catch(() => undefined);

    const onKeyDown = (e: KeyboardEvent) => {
      // Radix layers (menus, popovers) claim Escape first and mark it handled.
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        if (actionRef.current.deadlineOpen) {
          setDeadlineTarget(null);
          return;
        }
        void api.hidePopover();
        return;
      }
      if (isTypingTarget()) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        if (!e.shiftKey && e.key.toLowerCase() === "z" && discardUndoRef.current?.active) {
          e.preventDefault();
          void undoDiscard();
          return;
        }
        const tabs: Record<string, PopoverTab> = { "1": "session", "2": "tasks", "3": "analytics" };
        if (tabs[e.key]) {
          e.preventDefault();
          setTab(tabs[e.key]);
          return;
        }
        if (e.key === ",") {
          e.preventDefault();
          void api.openDashboard("settings");
          return;
        }
      }
      if ((e.code === "Space" || e.key === " ") && !mod && !e.altKey) {
        const el = document.activeElement;
        if (el?.closest('button, a, [role="tab"], [role="switch"], [role="menuitem"], [role="checkbox"], [role="option"]')) return;
        const { isIdle: idle, isAway: away, presetId, taskId } = actionRef.current;
        if (away) return;
        e.preventDefault();
        void (idle ? api.startFocus(presetId, taskId) : api.togglePause()).then(setSnapshot);
      }
    };
    const onWindowBlur = () => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      unsubs.forEach((u) => u());
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [init, refreshActivity, reloadAll, setSnapshot, undoDiscard]);

  const seconds = isOvertime
    ? (snapshot?.overtimeSec ?? 0)
    : snapshot?.remainingSec != null
      ? snapshot.remainingSec
      : (snapshot?.elapsedSec ?? 0);
  const { mins, secs } = formatClock(seconds);

  const tone = isOvertime ? "overtime" : isBreak ? "break" : isAway || isPaused ? "muted" : isFree ? "free" : isIdle ? "idle" : "focus";
  const digitColor = {
    overtime: "text-overtime",
    break: "text-break",
    free: "text-free",
    focus: "text-foreground",
    muted: "text-muted-foreground",
    idle: "text-foreground",
  }[tone];

  const todayTaskCount = tasks.filter((t) => t.status === "today" && !hiddenTaskIds.includes(t.id)).length;
  const roundsTotal = Math.min(12, Math.max(2, snapshot?.roundsBeforeLong ?? 4));
  const roundIdx = snapshot?.roundIndex ?? 1;
  const roundProgress = isBreak
    ? 1
    : isIdle || !snapshot?.plannedSec
      ? 0
      : Math.min(1, (snapshot.elapsedSec ?? 0) / snapshot.plannedSec);

  const adjustRounds = useCallback(
    async (delta: number) => {
      const next = Math.min(12, Math.max(2, roundsTotal + delta));
      if (next === roundsTotal) return;
      setSnapshot(await api.setRounds(next));
    },
    [roundsTotal, setSnapshot],
  );

  const controlsKey = isIdle ? "idle" : isOvertime ? "overtime" : isBreak && !isPaused ? "break" : "running";
  const swap = reducedMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.12 } }
    : {
        initial: { opacity: 0, scale: 0.96 },
        animate: { opacity: 1, scale: 1 },
        exit: { opacity: 0, scale: 0.96 },
        transition: { duration: 0.18, ease: EASE },
      };

  const meta = isOvertime
    ? "Overtime"
    : isBreak
      ? snapshot?.kind === "long_break"
        ? "Long break"
        : "Short break"
      : isAway
        ? "Away"
        : isPaused
          ? "Paused"
          : isBreakDone
            ? "Break complete"
            : snapshot?.breakAtLocal && !isFree
            ? `Break at ${snapshot.breakAtLocal}`
            : snapshot?.todayFocusSec
              ? `${formatDuration(snapshot.todayFocusSec)} today`
              : "";

  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider>
        <CollisionBoundaryContext value={visibleArea}>
        <div
          className="flex size-full items-start justify-center bg-transparent"
          style={{ paddingTop: scaling.topGutter }}
        >
          {/* The part of the window that shows; Rust clips the rest off either side. */}
          <div
            ref={setVisibleArea}
            aria-hidden="true"
            className="pointer-events-none fixed inset-y-0 left-1/2 w-[448px] -translate-x-1/2"
          />
          <div
            ref={scaling.panelRef}
            data-open={visible}
            data-instant={instant}
            className="popover-surface relative"
            style={{ scale: scaling.panelScale }}
          >
            <div
              className="hud-surface relative flex w-[400px] flex-col overflow-hidden rounded-[22px]"
              style={{ height: scaling.height }}
            >
              <h1 className="sr-only">Locus focus timer</h1>

              {/* Header */}
              <header className="flex items-center justify-between gap-2 px-4 pt-4 select-none">
                <CadenceMenu
                  key={menusOpenKey}
                  presets={presets}
                  snapshot={snapshot}
                  onPresetsChanged={setPresets}
                  onSnapshot={setSnapshot}
                />
                <div className="flex items-center gap-0.5">
                  <Hint label="Open dashboard" side="bottom">
                    <Button variant="ghost" size="icon-sm" aria-label="Open dashboard" onClick={() => void api.openDashboard("daily")}>
                      <LayoutDashboard />
                    </Button>
                  </Hint>
                  <Hint
                    label={updateVersion ? `Settings · Update v${updateVersion} available` : "Settings"}
                    shortcut="Ctrl+,"
                    side="bottom"
                    align="end"
                  >
                    <Button variant="ghost" size="icon-sm" aria-label="Settings" className="relative" onClick={() => void api.openDashboard("settings")}>
                      <Settings2 />
                      {updateVersion && (
                        <span
                          aria-hidden="true"
                          className="absolute top-1 right-1 size-1.5 rounded-full bg-focus"
                        />
                      )}
                    </Button>
                  </Hint>
                </div>
              </header>

              {/* Hero timer */}
              <section className="px-5 pt-3 pb-4" aria-label="Timer">
                <div className="flex items-center justify-between gap-3">
                  <div
                    dir="ltr"
                    role="timer"
                    aria-live="off"
                    className={cn("flex items-baseline font-semibold tracking-[-0.045em] tabular select-none transition-colors duration-300", digitColor)}
                  >
                    {isOvertime && <span className="mr-0.5 text-3xl">+</span>}
                    <span className={cn("leading-none", isOvertime ? "text-5xl" : "text-[56px]")}>{mins}</span>
                    <span className={cn("leading-none opacity-35", isOvertime ? "text-5xl" : "text-[56px]")}>:</span>
                    <span className={cn("leading-none", isOvertime ? "text-5xl" : "text-[56px]")}>{secs}</span>
                  </div>

                  {!isAway && (
                    <AnimatePresence mode="popLayout" initial={false}>
                      <motion.div key={controlsKey} {...swap} className={cn("flex items-center", isOvertime || (isBreak && !isPaused) ? "gap-1.5" : "gap-2")}>
                        {isIdle ? (
                          <Button size="lg" className="rounded-full px-5 shadow-lg shadow-black/15 dark:shadow-black/30" onClick={() => void startFocus()}>
                            <Play className="fill-current" />
                            Start focus
                          </Button>
                        ) : (
                          <>
                            {isOvertime ? (
                              <Button size="default" className="rounded-full bg-overtime px-3.5 text-white hover:bg-overtime/90 dark:text-black" onClick={async () => setSnapshot(await api.startBreakNow())}>
                                <Coffee />
                                Start break
                              </Button>
                            ) : isBreak && !isPaused ? (
                              <Button size="default" variant="secondary" className="rounded-full px-3.5" onClick={async () => setSnapshot(await api.skipBreak())}>
                                <SkipForward />
                                Skip
                              </Button>
                            ) : (
                              <Hint label={isPaused ? "Resume" : "Pause"} shortcut="Space" side="bottom">
                                <Button
                                  size="icon-lg"
                                  variant={isPaused ? "default" : "secondary"}
                                  className="rounded-full"
                                  aria-label={isPaused ? "Resume" : "Pause"}
                                  onClick={async () => setSnapshot(await api.togglePause())}
                                >
                                  {isPaused ? <Play className="fill-current" /> : <Pause className="fill-current" />}
                                </Button>
                              </Hint>
                            )}
                            <Hint label={isFree ? "Stop and save" : isBreak ? "End cycle" : "End cycle & save"} side="bottom">
                              <Button
                                size={isOvertime || (isBreak && !isPaused) ? "icon" : "icon-lg"}
                                variant="secondary"
                                className="rounded-full"
                                aria-label={isFree ? "Stop and save session" : isBreak ? "End cycle" : "End cycle and save session"}
                                onClick={async () => {
                                  setSnapshot(await api.stopTimer());
                                  void reloadAll();
                                }}
                              >
                                <Square className="size-3.5 fill-current" />
                              </Button>
                            </Hint>
                            <Hint label="Discard session" side="bottom" align="end">
                              <Button
                                size={isOvertime || (isBreak && !isPaused) ? "icon" : "icon-lg"}
                                variant="ghost"
                                className="rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                aria-label="Discard session"
                                onClick={() => void discardCurrentSession()}
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            </Hint>
                          </>
                        )}
                      </motion.div>
                    </AnimatePresence>
                  )}
                </div>

                {snapshot?.mode === "pomodoro" && (
                  <div className="mt-4 flex items-center gap-2.5">
                    <div
                      role="progressbar"
                      aria-label="Rounds until long break"
                      aria-valuemin={0}
                      aria-valuemax={roundsTotal}
                      aria-valuenow={roundIdx - 1 + roundProgress}
                      className="grid flex-1 gap-1.5"
                      style={{ gridTemplateColumns: `repeat(${roundsTotal}, 1fr)` }}
                    >
                      {Array.from({ length: roundsTotal }).map((_, i) => {
                        const n = i + 1;
                        const fill = n < roundIdx ? 1 : n === roundIdx ? (isOvertime ? 1 : roundProgress) : 0;
                        return (
                          <div key={i} className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
                            <div
                              className={cn(
                                "h-full rounded-full transition-transform duration-500 ease-(--ease-out)",
                                n === roundIdx && isOvertime
                                  ? "bg-overtime"
                                  : n === roundIdx && !isIdle && !isBreak
                                    ? "bg-focus"
                                    : "bg-foreground/70",
                              )}
                              style={{ transform: `scaleX(${fill})`, transformOrigin: "left" }}
                            />
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5 select-none">
                      <Hint label="Fewer rounds" side="bottom">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Decrease rounds"
                          disabled={roundsTotal <= 2}
                          onClick={() => void adjustRounds(-1)}
                          className="text-muted-foreground"
                        >
                          <Minus />
                        </Button>
                      </Hint>
                      <span className="min-w-4 text-center text-xs text-muted-foreground tabular" aria-label={`${roundsTotal} rounds`}>
                        {roundsTotal}
                      </span>
                      <Hint label="More rounds" side="bottom" align="end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Increase rounds"
                          disabled={roundsTotal >= 12}
                          onClick={() => void adjustRounds(1)}
                          className="text-muted-foreground"
                        >
                          <Plus />
                        </Button>
                      </Hint>
                    </div>
                  </div>
                )}

                <div className="mt-3 flex items-center justify-between gap-3 text-[13px] text-muted-foreground">
                  <button
                    type="button"
                    onClick={() => setTab("tasks")}
                    className="flex min-w-0 items-center gap-1.5 rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Target className="size-3.5 shrink-0" />
                    <span className="truncate">{snapshot?.activeTaskTitle ?? "No task linked"}</span>
                  </button>
                  <span className="shrink-0 tabular">{meta}</span>
                </div>
                {!isAway &&
                  (phase === "runningFocus" || phase === "overtimeFocus") &&
                  syncStatus?.pairedDevice && (() => {
                    const guardOn = syncStatus.phoneDistractionGuard;
                    if (!guardOn) {
                      return (
                        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="truncate">Phone distractions ignored</span>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => void api.setPhoneDistractionGuard(true).then(setSyncStatus)}
                          >
                            Turn on
                          </Button>
                        </div>
                      );
                    }
                    return (
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate">
                          {syncStatus.connected
                            ? "Phone distractions count"
                            : `${syncStatus.pairedDevice.name} not connected · Phone not counted`}
                        </span>
                      </div>
                    );
                  })()}
              </section>

              {/* Contextual prompts */}
              <AnimatePresence initial={false}>
                {isAway && (
                  <Prompt key="away">
                    <div className="space-y-0.5">
                      <p className="text-sm font-medium">You were away for {formatDuration(snapshot?.awaySec ?? 0)}</p>
                      <p className="text-xs text-muted-foreground">Resume leaves the away time out.</p>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <Button size="sm" onClick={async () => setSnapshot(await api.resolveAway("resume"))}>
                        Resume
                      </Button>
                      <Button size="sm" variant="secondary" onClick={async () => setSnapshot(await api.resolveAway("count_offline"))}>
                        Count it and resume
                      </Button>
                      <Button size="sm" variant="ghost" onClick={async () => setSnapshot(await api.resolveAway("keep_pre_lock"))}>
                        End session
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        onClick={() => void discardCurrentSession()}
                      >
                        Discard
                      </Button>
                    </div>
                  </Prompt>
                )}
                {isBreakDone && !isAway && (
                  <Prompt key="break-done">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="size-2 shrink-0 rounded-full bg-break break-done-breathe" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium leading-tight">Break complete</p>
                          <p className="text-xs text-muted-foreground">
                            {snapshot?.mode === "pomodoro" && roundIdx > 1
                              ? `Ready for Round ${roundIdx} of ${roundsTotal}.`
                              : "Ready for your next focus round."}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="ghost"
                          className="text-muted-foreground"
                          onClick={async () => setSnapshot(await api.dismissBreakComplete())}
                        >
                          Dismiss
                        </Button>
                        <Button size="xs" onClick={() => void startFocus()}>
                          {snapshot?.mode === "pomodoro" && roundIdx > 1 ? `Round ${roundIdx}` : "Start"}
                        </Button>
                      </div>
                    </div>
                  </Prompt>
                )}
                {snapshot?.showFeelPrompt && snapshot.lastFinishedSessionId && !isAway && !isBreakDone && (
                  <Prompt key="feel">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium">How did that session feel?</p>
                      <div className="flex gap-1">
                        {(
                          [
                            [3, "Flow"],
                            [2, "Steady"],
                            [1, "Scattered"],
                          ] as const
                        ).map(([val, label]) => (
                          <Button
                            key={val}
                            size="xs"
                            variant="secondary"
                            onClick={async () => {
                              await api.submitSubjectiveFeel(snapshot.lastFinishedSessionId!, val);
                              setSnapshot(await api.getTimerState());
                            }}
                          >
                            {label}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </Prompt>
                )}
              </AnimatePresence>

              {/* Tabs */}
              <Tabs value={tab} onValueChange={(v) => setTab(v as PopoverTab)} className="min-h-0 flex-1 gap-0">
                <div className="px-4">
                  <TabsList className="grid w-full grid-cols-3">
                    <TabsTrigger value="session">Today</TabsTrigger>
                    <TabsTrigger value="tasks">
                      Tasks
                      {todayTaskCount > 0 && <span className="text-xs text-muted-foreground tabular">{todayTaskCount}</span>}
                    </TabsTrigger>
                    <TabsTrigger value="analytics">Insights</TabsTrigger>
                  </TabsList>
                </div>
                <TabsContent value="session" className="scroll-fade min-h-0 overflow-y-auto overscroll-contain px-4 pt-3 pb-4">
                  <SessionTab
                    activity={activity}
                    sessionActivity={sessionActivity}
                    settings={settings}
                    tasks={tasks.filter((t) => !hiddenTaskIds.includes(t.id) && (t.status === "today" || t.status === "backlog"))}
                    activeTaskId={snapshot?.activeTaskId ?? null}
                    todayFocusSec={snapshot?.todayFocusSec ?? 0}
                    isIdle={isIdle}
                    isBreak={isBreak}
                    onStartFocus={() => void startFocus()}
                    onRefreshActivity={() => void refreshActivity()}
                    onSelectTask={async (id) => setSnapshot(await api.setActiveTask(id))}
                    onToggleTracking={async () => {
                      if (!settings) return;
                      setSettings(await api.updateSettings({ ...settings, appTrackingEnabled: !settings.appTrackingEnabled }));
                    }}
                  />
                </TabsContent>
                <TabsContent value="tasks" className="flex min-h-0 flex-col px-4 pt-3">
                  <TasksTab
                    tasks={tasks}
                    activeTaskId={snapshot?.activeTaskId ?? null}
                    settings={settings}
                    draftDeadline={draftDeadline}
                    onOpenTaskDeadline={(task) => setDeadlineTarget({ kind: "task", task })}
                    onOpenDraftDeadline={(draftTitle) => setDeadlineTarget({ kind: "draft", title: draftTitle })}
                    onClearDraftDeadline={() => setDraftDeadline(null)}
                    onToggleAutoSort={async () => {
                      if (!settings) return;
                      const next = await api.updateSettings({
                        ...settings,
                        autoSortByDeadline: !settings.autoSortByDeadline,
                      });
                      setSettings(next);
                    }}
                    onTasksUpdated={() => api.getTasks().then(setTasks)}
                    onPendingDeleteChange={setHiddenTaskIds}
                    onStartTask={async (id) => {
                      await startFocus(id);
                      setTab("session");
                    }}
                  />
                </TabsContent>
                <TabsContent value="analytics" className="scroll-fade min-h-0 overflow-y-auto overscroll-contain px-4 pt-3 pb-4">
                  <PulseTab
                    onStartFocus={async () => {
                      await startFocus();
                      setTab("session");
                    }}
                  />
                </TabsContent>
              </Tabs>
              {deadlineTarget && (
                <DeadlineSheet
                  title={deadlineTarget.kind === "task" ? deadlineTarget.task.title : deadlineTarget.title}
                  initial={
                    deadlineTarget.kind === "task"
                      ? taskToDeadlineDraft(deadlineTarget.task, settings)
                      : (draftDeadline ?? defaultDeadlineDraft(settings))
                  }
                  hasExistingDeadline={
                    deadlineTarget.kind === "task"
                      ? deadlineTarget.task.dueAtUtc != null
                      : draftDeadline?.dueAtUtc != null
                  }
                  onClose={() => setDeadlineTarget(null)}
                  onClear={async () => {
                    if (deadlineTarget.kind === "task") {
                      await api.setTaskDeadline({
                        id: deadlineTarget.task.id,
                        dueAtUtc: null,
                        reminderMode: "none",
                        reminderCount: 0,
                        reminderSpacingSec: settings?.defaultReminderSpacingSec ?? 1800,
                        remindAtDue: true,
                        reminderOffsetsSec: [],
                      });
                      void api.getTasks().then(setTasks);
                    } else {
                      setDraftDeadline(null);
                    }
                    setDeadlineTarget(null);
                  }}
                  onSave={async (next) => {
                    if (deadlineTarget.kind === "task") {
                      await api.setTaskDeadline({
                        id: deadlineTarget.task.id,
                        dueAtUtc: next.dueAtUtc,
                        reminderMode: next.reminderMode,
                        reminderCount: next.reminderCount,
                        reminderSpacingSec: next.reminderSpacingSec,
                        remindAtDue: next.remindAtDue,
                        reminderOffsetsSec: next.reminderOffsetsSec,
                      });
                      void api.getTasks().then(setTasks);
                    } else {
                      setDraftDeadline(next);
                    }
                    setDeadlineTarget(null);
                  }}
                />
              )}
              <Toaster position="bottom-center" />
              <PopoverResizeHandle size={panelSize} onSize={setPanelSize} />
            </div>
            <PopoverScaleHandles size={panelSize} scaling={scaling} />
          </div>
        </div>
        </CollisionBoundaryContext>
      </TooltipProvider>
    </MotionConfig>
  );
}

function Prompt({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.2, ease: EASE }}
      className="overflow-hidden px-4"
    >
      <div className="mb-3 rounded-xl border bg-muted/40 p-3">{children}</div>
    </motion.div>
  );
}
