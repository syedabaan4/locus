import { useEffect, useRef, useState } from "react";
import { ChevronDown, Coffee, Pause, Play, SkipForward, X } from "lucide-react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import {
  api,
  onChime,
  onPillHover,
  onPopoverVisibility,
  onSettingsChanged,
  onTasksChanged,
} from "@/lib/api";
import { playChime } from "@/lib/audio";
import { getOverallDeadlineUrgency } from "@/lib/deadlines";
import { formatClockFlat } from "@/lib/format";
import type { AppSettings, Preset, TaskItem, TimerPhase } from "@/lib/types";
import { useTimerStore } from "@/stores/useTimerStore";
import {
  AwayGlyph,
  BreakDoneGlyph,
  BreakGlyph,
  FocusRingGlyph,
  FreeFocusGlyph,
  IdleRing,
  OvertimeGlyph,
  PausedGlyph,
} from "./PillGlyphs";
import { RollingDigits } from "./RollingDigits";
import {
  FADE_EASE as EASE_OUT_CUBIC,
  FADE_EASE_CSS,
  REDUCED_MS,
  SHELL_EASE_CSS,
  SHELL_MS,
  springEase,
} from "./pillMotion";

export function PillApp() {
  const reducedMotion = useReducedMotion();
  const { snapshot, init, setSnapshot } = useTimerStore();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const settingsRef = useRef<AppSettings | null>(null);
  settingsRef.current = settings;

  const dragRef = useRef<{
    active: boolean;
    startScreenX: number;
    baseOffset: number;
    moved: boolean;
  }>({ active: false, startScreenX: 0, baseOffset: 0, moved: false });

  useEffect(() => {
    let unlistenTimer: (() => void) | undefined;
    let unlistenChime: (() => void) | undefined;
    let unlistenSettings: (() => void) | undefined;
    let unlistenVisibility: (() => void) | undefined;
    let unlistenHover: (() => void) | undefined;
    let unlistenTasks: (() => void) | undefined;

    void init().then((fn) => {
      unlistenTimer = fn;
    });

    void api.fetchSettings().then((s) => setSettings(s));
    void api.listPresets().then((p) => setPresets(p));
    void api.getTasks().then((t) => setTasks(t));

    void onSettingsChanged((s) => setSettings(s)).then((fn) => {
      unlistenSettings = fn;
    });

    void onTasksChanged(() => {
      void api.getTasks().then((t) => setTasks(t));
    }).then((fn) => {
      unlistenTasks = fn;
    });

    const clockId = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30_000);

    void onPopoverVisibility((ev) => setPopoverOpen(ev.open)).then((fn) => {
      unlistenVisibility = fn;
    });

    void onPillHover((hovered) => setIsHovered(hovered)).then((fn) => {
      unlistenHover = fn;
    });

    void onChime((kind) => {
      const s = settingsRef.current;
      if (s?.soundEnabled ?? true) {
        playChime(kind, s?.soundVolume ?? 0.65);
      }
    }).then((fn) => {
      unlistenChime = fn;
    });

    return () => {
      unlistenTimer?.();
      unlistenChime?.();
      unlistenSettings?.();
      unlistenVisibility?.();
      unlistenHover?.();
      unlistenTasks?.();
      window.clearInterval(clockId);
    };
  }, [init]);

  // Refresh presets whenever the active presetId changes (e.g. custom preset created in popover)
  const presetId = snapshot?.presetId ?? "";
  useEffect(() => {
    void api.listPresets().then((p) => setPresets(p));
  }, [presetId]);

  const phase: TimerPhase = snapshot?.phase ?? "idle";

  const isBreakDone = phase === "idle" && (snapshot?.breakComplete ?? false);
  const isDormant = phase === "idle" && !isBreakDone;
  const isOvertime = phase === "overtimeFocus";
  const isBreak = phase === "runningBreak";
  const isPaused = phase === "paused";
  const isAway = phase === "awayPrompt";
  const isFocus = phase === "runningFocus";
  const isExpanded = isHovered || popoverOpen;
  const isDistracted = isFocus && snapshot?.currentAppClassification === "distracting";
  const dimmed = snapshot?.fullscreenDimmed ?? false;

  const pillScale = Math.min(1.4, Math.max(0.85, settings?.pillScale ?? 1));
  const notchScale = Math.min(2.0, Math.max(0.7, settings?.notchScale ?? 1));
  const idleStyle = settings?.idlePillStyle ?? "notch";
  const notchWhileActive = idleStyle === "notch" && (settings?.notchWhileActive ?? false);
  const btnPx = Math.round(18 * pillScale);
  const chevBtnPx = btnPx;
  const iconSmPx = Math.round(9 * pillScale);
  const iconMdPx = Math.round(11 * pillScale);
  const clockFontPx = +(12.5 * pillScale).toFixed(1);
  const labelFontPx = +(12 * pillScale).toFixed(1);
  const dotPx = +(3.5 * pillScale).toFixed(1);

  const showPomodoroDots =
    snapshot?.mode === "pomodoro" && (isFocus || isBreakDone || (isPaused && snapshot?.kind === "focus"));

  // Target pill geometry synced cleanly with Rust cursor hit-testing
  // All floating pill bars share a uniform 28px height so icons/text never shift vertically on hover
  const { width: targetWidth, height: targetHeight } = (() => {
    const sc = (w: number, h: number) => ({
      width: Math.round(w * pillScale),
      height: Math.round(h * pillScale),
    });
    const scNotch = (w: number, h: number) => ({
      width: Math.round(w * notchScale),
      height: Math.round(h * notchScale),
    });
    if (isDormant) {
      if (popoverOpen) return sc(98, 28);
      if (isHovered) return sc(108, 28);
      return idleStyle === "notch" ? scNotch(40, 7) : sc(26, 26);
    }
    if (notchWhileActive && !isExpanded) {
      return scNotch(40, 7);
    }
    if (isOvertime) {
      return isExpanded ? sc(196, 28) : sc(108, 28);
    }
    if (isBreak) {
      return isExpanded ? sc(184, 28) : sc(100, 28);
    }
    if (isBreakDone) {
      return isExpanded ? sc(showPomodoroDots ? 204 : 176, 28) : sc(104, 28);
    }
    if (isAway) {
      return isExpanded ? sc(162, 28) : sc(96, 28);
    }
    if (isPaused) {
      return isExpanded ? sc(showPomodoroDots ? 188 : 162, 28) : sc(100, 28);
    }
    // runningFocus
    return isExpanded ? sc(188, 28) : sc(100, 28);
  })();

  const targetRadius = Math.round(targetHeight / 2);

  useEffect(() => {
    void api.setPillHitWidth(targetWidth);
  }, [targetWidth]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current.active) return;
    if ((e.target as HTMLElement).closest("button[data-no-drag='true']")) {
      return;
    }
    void api.setPillDragging(true);
    dragRef.current = {
      active: true,
      startScreenX: e.screenX,
      baseOffset: settings?.pillOffsetX ?? 0,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.screenX - dragRef.current.startScreenX;
    if (Math.abs(dx) > 5) {
      dragRef.current.moved = true;
      setIsDragging(true);
      const next = Math.round(dragRef.current.baseOffset + dx);
      void api.setPillOffset(next, false);
    }
  };

  const finishPointer = async (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (!dragRef.current.active) return;
    const wasMoved = dragRef.current.moved;
    const dx = e.screenX - dragRef.current.startScreenX;
    const base = dragRef.current.baseOffset;
    dragRef.current.active = false;
    setIsDragging(false);
    void api.setPillDragging(false);

    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }

    if (cancelled) return;

    if (wasMoved) {
      const finalOffset = await api.setPillOffset(Math.round(base + dx), true);
      setSettings((prev) => (prev ? { ...prev, pillOffsetX: finalOffset } : prev));
    } else {
      await api.togglePopover();
    }
  };

  const activePreset = presets.find((p) => p.id === snapshot?.presetId);
  const presetLabel = (() => {
    if (snapshot?.mode === "free" || activePreset?.mode === "free") return "Flow";
    const sec = activePreset?.focusSec ?? 1500;
    return `${Math.max(1, Math.round(sec / 60))}m`;
  })();

  const clockStr = isOvertime
    ? `+${formatClockFlat(snapshot?.overtimeSec ?? 0)}`
    : formatClockFlat(
        snapshot?.remainingSec !== null && snapshot?.remainingSec !== undefined
          ? snapshot.remainingSec
          : (snapshot?.elapsedSec ?? 0),
      );

  const countDirection: "down" | "up" =
    isOvertime || (snapshot?.mode === "free" && snapshot?.kind === "focus") ? "up" : "down";

  const focusProgress = (() => {
    const planned = snapshot?.plannedSec;
    if (!planned || planned <= 0) return 0.12;
    return Math.min(1, Math.max(0.03, (snapshot?.elapsedSec ?? 0) / planned));
  })();

  const roundsTotal = Math.min(12, Math.max(2, snapshot?.roundsBeforeLong ?? 4));
  const roundIdx = snapshot?.roundIndex ?? 1;

  const clockColorClass = (() => {
    if (isOvertime) return "text-overtime";
    if (isBreak) return "text-break";
    if (isPaused) return "text-muted-foreground";
    if (isAway) return "text-overtime";
    if (isDistracted) return "text-distract";
    return "text-focus";
  })();

  const glyphKey = isAway
    ? "away"
    : isBreakDone
      ? "break-done"
      : isPaused
        ? "paused"
        : isBreak
          ? "break"
          : isOvertime
            ? "overtime"
            : snapshot?.mode === "free"
              ? "flow"
              : "focus";

  // Single persistent "active" viewKey for all active floating states so Pause/Resume/Overtime
  // never unmounts or remounts the clock, chevron, glyph, or dots
  const viewKey = (() => {
    if (isDormant) {
      if (popoverOpen || isHovered) return "dormant-bar";
      return idleStyle === "notch" ? "notch" : "dormant-orb";
    }
    if (notchWhileActive && !isExpanded) return "notch";
    return "active";
  })();

  const notchProgress = (() => {
    if (isOvertime || isAway || isBreakDone) return 1;
    if (snapshot?.mode === "free" && (isFocus || isPaused)) return 1;
    const planned = snapshot?.plannedSec;
    if (!planned || planned <= 0) return 0.12;
    return Math.min(1, Math.max(0.04, (snapshot?.elapsedSec ?? 0) / planned));
  })();

  const notchFillClass = (() => {
    if (isOvertime || isAway) return "bg-overtime";
    if (isBreakDone) return "bg-break break-done-breathe";
    if (isBreak) return "bg-break";
    if (isPaused) return "bg-white/45";
    if (isDistracted) return "bg-distract";
    return "bg-focus";
  })();

  const handleStartFocus = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = await api.startFocus(
      snapshot?.presetId ?? null,
      snapshot?.activeTaskId ?? null,
    );
    setSnapshot(next);
  };

  const handleTogglePause = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = await api.togglePause();
    setSnapshot(next);
  };

  const handleBreakNow = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = await api.startBreakNow();
    setSnapshot(next);
  };

  const handleSkipBreak = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = await api.skipBreak();
    setSnapshot(next);
  };

  const handleDismissBreakComplete = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = await api.dismissBreakComplete();
    setSnapshot(next);
  };

  const shellDurationMs = reducedMotion ? REDUCED_MS : SHELL_MS;
  const shellEase = reducedMotion ? FADE_EASE_CSS : SHELL_EASE_CSS;
  const shellTransitionCss = `width ${shellDurationMs}ms ${shellEase}, height ${shellDurationMs}ms ${shellEase}, border-radius ${shellDurationMs}ms ${shellEase}, transform ${shellDurationMs}ms ${shellEase}`;
  const widthMotion = reducedMotion
    ? { duration: REDUCED_MS / 1000, ease: EASE_OUT_CUBIC }
    : { duration: SHELL_MS / 1000, ease: springEase };
  const swapMotion = {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: { duration: 0.16, ease: EASE_OUT_CUBIC } },
    exit: { opacity: 0, transition: { duration: 0.1, ease: EASE_OUT_CUBIC } },
  };

  // Pure-opacity choreography (no scale() on inner content) with persistent translate3d(0,0,0)
  // so Chromium/WebView2 never promotes/demotes GPU layers at opacity=1 (eliminating SVG/text snaps)
  const notchContentMotion = reducedMotion
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: { duration: 0.12, ease: EASE_OUT_CUBIC } },
        exit: { opacity: 0, transition: { duration: 0.08, ease: EASE_OUT_CUBIC } },
      }
    : {
        initial: { opacity: 0 },
        animate: {
          opacity: 1,
          transition: { duration: 0.16, delay: 0.045, ease: EASE_OUT_CUBIC },
        },
        exit: {
          opacity: 0,
          transition: { duration: 0.07, ease: EASE_OUT_CUBIC },
        },
      };

  const pillContentMotion = reducedMotion
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: { duration: 0.12, ease: EASE_OUT_CUBIC } },
        exit: { opacity: 0, transition: { duration: 0.08, ease: EASE_OUT_CUBIC } },
      }
    : {
        initial: { opacity: 0 },
        animate: {
          opacity: 1,
          transition: { duration: 0.18, delay: 0.04, ease: EASE_OUT_CUBIC },
        },
        exit: {
          opacity: 0,
          transition: { duration: 0.08, ease: EASE_OUT_CUBIC },
        },
      };

  const isNotchCollapsed = viewKey === "notch";
  const notchBottomRadius = Math.round(7 * notchScale);
  // Keep bar width even to match notchWidth (40 * 0.05k is always even) so left/right margins are exact integers
  const notchBarWidth = Math.round((24 * notchScale) / 2) * 2;
  const notchBarHeight = Math.max(1.5, +(2 * notchScale).toFixed(1));
  const deadlineUrgency =
    (settings?.pillDeadlineIndicator ?? true) ? getOverallDeadlineUrgency(tasks, nowSec) : "none";
  const deadlineDotClass =
    deadlineUrgency === "overdue"
      ? "bg-distract"
      : deadlineUrgency === "approaching"
        ? "bg-overtime"
        : null;
  const deadlineFillClass =
    deadlineUrgency === "overdue"
      ? "fill-distract"
      : deadlineUrgency === "approaching"
        ? "fill-overtime"
        : null;
  const notchDeadlineSvgPx = Math.max(6, Math.round(7 * notchScale));
  const pillDeadlineDotPx = Math.max(4, Math.round(4.5 * pillScale));

  const pillBarH = Math.round(28 * pillScale);
  const glyphSlotPx = Math.round(15 * pillScale);
  const dormantHoverW = Math.round(108 * pillScale);
  const dormantOpenW = Math.round(98 * pillScale);
  const dormantBarH = pillBarH;
  const dormantPadL = Math.round(8 * pillScale);
  const dormantPadR = Math.max(2, (dormantBarH - chevBtnPx) / 2);

  const activePadX = Math.round(9 * pillScale);
  const activeControlsRightInset = Math.max(2, (pillBarH - chevBtnPx) / 2);
  const activeControlsCount = isAway ? 1 : isOvertime || isBreak || isBreakDone ? 3 : 2;
  const activeControlsWidth =
    3 + activeControlsCount * btnPx + (activeControlsCount - 1) * 2;
  const activeClockReserve = Math.max(
    0,
    activeControlsRightInset + activeControlsWidth + Math.round(6 * pillScale) - activePadX,
  );
  const activeExpandedWidth = (() => {
    const base = isOvertime
      ? 196
      : isBreakDone
        ? showPomodoroDots
          ? 204
          : 176
        : isBreak
          ? 184
          : isAway
            ? 162
            : isPaused
              ? showPomodoroDots
                ? 188
                : 162
              : 188;
    return Math.round(base * pillScale);
  })();
  const pillY = isDragging ? 12.5 : isNotchCollapsed ? 0 : 14;
  const pillBorderRadius = isNotchCollapsed
    ? `0px 0px ${notchBottomRadius}px ${notchBottomRadius}px`
    : `${targetRadius}px`;

  return (
    <MotionConfig reducedMotion="user">
      <div
        onContextMenu={(e) => e.preventDefault()}
        className={`w-full h-full flex flex-col items-center justify-start overflow-visible transition-opacity duration-200 ${
          dimmed ? "opacity-35 hover:opacity-100" : "opacity-100"
        }`}
      >
        {/* Pill — single synchronized CSS timeline so width, height, radius, y, and inner transforms finish on the exact same frame */}
        <div
          style={{
            width: targetWidth,
            height: targetHeight,
            transform: `translate3d(0, ${pillY}px, 0)`,
            transition: shellTransitionCss,
          }}
          className="relative"
        >
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => void finishPointer(e, false)}
          onPointerCancel={(e) => void finishPointer(e, true)}
          style={{
            borderRadius: pillBorderRadius,
            transition: `border-radius ${shellDurationMs}ms ${shellEase}`,
          }}
          title={isDormant ? "Open Locus (Ctrl+Alt+L)" : "Toggle Locus panel (Ctrl+Alt+L)"}
          className={`relative size-full pill-island overflow-hidden select-none ${
            isDragging ? "cursor-grabbing" : "cursor-pointer"
          }`}
        >
        {/* Content layers — absolutely stacked on permanent GPU layers (translate3d(0,0,0)) */}
        <AnimatePresence initial={false}>
          {viewKey === "notch" && (
            <motion.div
              key="notch"
              initial={notchContentMotion.initial}
              animate={notchContentMotion.animate}
              exit={notchContentMotion.exit}
              style={{ transform: "translate3d(0, 0, 0)" }}
              className="absolute inset-0 flex items-center justify-center pt-[1px]"
            >
              <div
                style={{
                  width: notchBarWidth,
                  height: notchBarHeight,
                }}
                className={`rounded-full overflow-hidden transition-colors duration-300 ${
                  isDormant ? "bg-white/[0.16]" : "bg-white/[0.14]"
                }`}
              >
                <div
                  style={{
                    width: `${isDormant ? 0 : Math.round(notchProgress * 100)}%`,
                    transition: `width ${reducedMotion ? REDUCED_MS : 320}ms ${FADE_EASE_CSS}, background-color 300ms ease`,
                  }}
                  className={`h-full rounded-full ${notchFillClass}`}
                />
              </div>
            </motion.div>
          )}

          {viewKey === "dormant-orb" && (
            <motion.div
              key="dormant-orb"
              initial={notchContentMotion.initial}
              animate={notchContentMotion.animate}
              exit={notchContentMotion.exit}
              style={{ transform: "translate3d(0, 0, 0)" }}
              className="absolute inset-0 flex items-center justify-center"
            >
              <IdleRing size="orb" scale={pillScale} colored={settings?.coloredIdleRing ?? false} />
              {deadlineDotClass && (
                <span
                  aria-hidden="true"
                  style={{
                    width: pillDeadlineDotPx,
                    height: pillDeadlineDotPx,
                    top: Math.round(3.5 * pillScale),
                    right: Math.round(3.5 * pillScale),
                  }}
                  className={`absolute rounded-full ring-[1.5px] ring-black/80 ${deadlineDotClass}`}
                />
              )}
            </motion.div>
          )}

          {viewKey === "dormant-bar" && (
            <motion.div
              key="dormant-bar"
              initial={pillContentMotion.initial}
              animate={pillContentMotion.animate}
              exit={pillContentMotion.exit}
              style={{ transform: "translate3d(0, 0, 0)" }}
              className="absolute inset-0 flex items-center justify-center"
            >
              <div
                style={{
                  width: popoverOpen ? dormantOpenW : dormantHoverW,
                  height: dormantBarH,
                  paddingLeft: dormantPadL,
                  paddingRight: dormantPadR,
                  transition: `width ${shellDurationMs}ms ${shellEase}`,
                }}
                className="shrink-0 flex items-center justify-between gap-1.5"
              >
                <div className="flex items-center gap-1.5 shrink-0">
                  <div className="relative flex items-center justify-center shrink-0">
                    <IdleRing active size="compact" scale={pillScale} colored={settings?.coloredIdleRing ?? false} />
                    {deadlineDotClass && (
                      <span
                        aria-hidden="true"
                        style={{ width: pillDeadlineDotPx, height: pillDeadlineDotPx }}
                        className={`absolute -top-[1px] -right-[1px] rounded-full ring-[1.5px] ring-black/80 ${deadlineDotClass}`}
                      />
                    )}
                  </div>
                  <span style={{ fontSize: clockFontPx }} className="inline-flex shrink-0 items-center whitespace-nowrap leading-none translate-y-[0.05em]">
                    <RollingDigits
                      value={presetLabel}
                      direction="up"
                      className="font-medium tracking-tight text-white/90"
                    />
                  </span>
                </div>

                {/* Single persistent circular action slot — pure-opacity crossfade on permanent GPU layers (zero snap) */}
                <div
                  style={{ width: btnPx, height: btnPx }}
                  className="relative shrink-0"
                >
                  <button
                    type="button"
                    data-no-drag="true"
                    tabIndex={popoverOpen ? -1 : 0}
                    aria-hidden={popoverOpen || undefined}
                    aria-label="Start focus"
                    onClick={(e) => void handleStartFocus(e)}
                    title="Start focus"
                    style={{
                      width: btnPx,
                      height: btnPx,
                      opacity: popoverOpen ? 0 : 1,
                      transform: "translate3d(0, 0, 0)",
                      pointerEvents: popoverOpen ? "none" : "auto",
                      transition: `opacity 160ms ${FADE_EASE_CSS}, background-color 150ms ease`,
                    }}
                    className="absolute inset-0 rounded-full bg-primary hover:bg-primary/85 active:bg-primary/75 text-primary-foreground flex items-center justify-center cursor-pointer"
                  >
                    <Play
                      aria-hidden="true"
                      strokeWidth={1.75}
                      style={{ width: iconSmPx, height: iconSmPx }}
                      className="fill-current translate-x-[0.5px]"
                    />
                  </button>

                  <span
                    aria-hidden={!popoverOpen || undefined}
                    style={{
                      width: chevBtnPx,
                      height: chevBtnPx,
                      opacity: popoverOpen ? 1 : 0,
                      transform: "translate3d(0, 0, 0)",
                      pointerEvents: "none",
                      transition: `opacity 160ms ${FADE_EASE_CSS}`,
                    }}
                    className="absolute inset-0 rounded-full bg-white/[0.11] flex items-center justify-center text-white/90"
                  >
                    <ChevronDown
                      aria-hidden="true"
                      strokeWidth={1.75}
                      style={{ width: iconMdPx, height: iconMdPx }}
                      className="rotate-180"
                    />
                  </span>
                </div>
              </div>
            </motion.div>
          )}

          {viewKey === "active" && (
              <motion.div
                key="active"
                initial={pillContentMotion.initial}
                animate={pillContentMotion.animate}
                exit={pillContentMotion.exit}
                style={{ transform: "translate3d(0, 0, 0)" }}
                className="absolute inset-0 flex items-center justify-center"
              >
                <div
                  style={{
                    width: notchWhileActive ? activeExpandedWidth : "100%",
                    height: pillBarH,
                    paddingLeft: activePadX,
                    paddingRight: activePadX,
                  }}
                  className="relative shrink-0 flex items-center justify-between gap-1.5"
                >
                  {/* Uniform 15x15 glyph slot so switching Focus/Paused/Break never shifts layout */}
                  <div
                    style={{ width: glyphSlotPx, height: glyphSlotPx }}
                    className="relative flex items-center justify-center shrink-0"
                  >
                    <AnimatePresence initial={false}>
                      <motion.span
                        key={glyphKey}
                        initial={swapMotion.initial}
                        animate={swapMotion.animate}
                        exit={swapMotion.exit}
                        style={{ transform: "translate3d(0, 0, 0)" }}
                        className="absolute inset-0 flex items-center justify-center"
                      >
                        {glyphKey === "flow" && <FreeFocusGlyph distracted={isDistracted} scale={pillScale} />}
                        {glyphKey === "focus" && (
                          <FocusRingGlyph progress={focusProgress} distracted={isDistracted} scale={pillScale} />
                        )}
                        {glyphKey === "overtime" && <OvertimeGlyph scale={pillScale} />}
                        {glyphKey === "break" && <BreakGlyph scale={pillScale} />}
                        {glyphKey === "break-done" && <BreakDoneGlyph scale={pillScale} />}
                        {glyphKey === "paused" && <PausedGlyph scale={pillScale} />}
                        {glyphKey === "away" && <AwayGlyph scale={pillScale} />}
                      </motion.span>
                    </AnimatePresence>
                    {deadlineDotClass && (
                      <span
                        aria-hidden="true"
                        style={{ width: pillDeadlineDotPx, height: pillDeadlineDotPx }}
                        className={`absolute -top-[1px] -right-[1px] rounded-full ring-[1.5px] ring-black/80 ${deadlineDotClass}`}
                      />
                    )}
                  </div>

                  {/* Round dots: stay mounted in pomodoro mode and fade, so phase changes never cut them */}
                  {snapshot?.mode === "pomodoro" && (
                    <div
                      style={{
                        left: activePadX + glyphSlotPx + Math.round(7 * pillScale),
                        opacity: showPomodoroDots && isExpanded ? 1 : 0,
                        transform: "translate3d(0, 0, 0)",
                        transition:
                          showPomodoroDots && isExpanded
                            ? `opacity 170ms ${FADE_EASE_CSS} ${reducedMotion ? 0 : 60}ms`
                            : `opacity 90ms ${FADE_EASE_CSS}`,
                      }}
                      className="pointer-events-none absolute top-0 bottom-0 flex items-center gap-[3px]"
                    >
                      {roundsTotal <= 6 ? (
                        Array.from({ length: roundsTotal }).map((_, i) => {
                          const n = i + 1;
                          const dotClass = isBreakDone
                            ? n < roundIdx
                              ? "bg-white/65"
                              : n === roundIdx
                                ? "bg-break break-done-breathe"
                                : "bg-white/20"
                            : n <= roundIdx
                              ? isPaused
                                ? "bg-white/45"
                                : isDistracted
                                  ? "bg-distract"
                                  : "bg-focus"
                              : "bg-white/20";
                          return (
                            <span
                              key={i}
                              style={{ width: dotPx, height: dotPx }}
                              className={`rounded-full transition-colors duration-300 ${dotClass}`}
                            />
                          );
                        })
                      ) : (
                        <span
                          style={{ fontSize: +(10.5 * pillScale).toFixed(1) }}
                          className={`font-medium tabular whitespace-nowrap transition-colors duration-200 ${
                            isBreakDone
                              ? "text-break"
                              : isPaused
                                ? "text-white/45"
                                : isDistracted
                                  ? "text-distract"
                                  : "text-white/65"
                          }`}
                        >
                          {roundIdx}/{roundsTotal}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Clock — pure GPU translate3d synced to the exact same 220ms curve as the pill shell */}
                  <div
                    style={{
                      transform: `translate3d(${isExpanded ? -activeClockReserve : 0}px, 0, 0)`,
                      transition: `transform ${shellDurationMs}ms ${shellEase}`,
                    }}
                    className="relative flex items-center shrink-0"
                  >
                    <AnimatePresence initial={false} mode="popLayout" anchorX="right">
                      {isAway ? (
                        <motion.span
                          key="away"
                          initial={swapMotion.initial}
                          animate={swapMotion.animate}
                          exit={swapMotion.exit}
                          style={{ fontSize: labelFontPx }}
                          className="inline-flex items-center leading-none font-medium tracking-tight text-overtime select-none"
                        >
                          Away
                        </motion.span>
                      ) : isBreakDone ? (
                        <motion.span
                          key="break-done"
                          initial={swapMotion.initial}
                          animate={swapMotion.animate}
                          exit={swapMotion.exit}
                          style={{ fontSize: labelFontPx }}
                          className={`inline-flex items-center whitespace-nowrap leading-none font-medium tracking-tight text-break select-none ${
                            isExpanded ? "" : "break-done-breathe"
                          }`}
                        >
                          {isExpanded && snapshot?.mode === "pomodoro" && roundIdx > 1
                            ? `Round ${roundIdx}`
                            : "Ready"}
                        </motion.span>
                      ) : (
                        <motion.span
                          key="clock"
                          initial={swapMotion.initial}
                          animate={swapMotion.animate}
                          exit={swapMotion.exit}
                          style={{ fontSize: clockFontPx }}
                          className="inline-flex items-center leading-none translate-y-[0.05em]"
                        >
                          <RollingDigits
                            value={clockStr}
                            direction={countDirection}
                            className={`font-medium tracking-tight transition-colors duration-200 ${clockColorClass}`}
                          />
                        </motion.span>
                      )}
                    </AnimatePresence>
                  </div>

                  {/* Right-anchored controls overlay — persistent GPU layer (zero promotion/demotion snap) */}
                  <div
                    style={{
                      right: activeControlsRightInset,
                      opacity: isExpanded ? 1 : 0,
                      transform: "translate3d(0, 0, 0)",
                      pointerEvents: isExpanded ? "auto" : "none",
                      transition: isExpanded
                        ? `opacity 170ms ${FADE_EASE_CSS} ${reducedMotion ? 0 : 60}ms`
                        : `opacity 80ms ${FADE_EASE_CSS}`,
                    }}
                    className="absolute top-0 bottom-0 flex items-center shrink-0"
                  >
                    <span style={{ height: Math.round(12 * pillScale) }} className="w-[1px] bg-white/15 mr-1" />

                    <AnimatePresence initial={false}>
                    {isOvertime && (
                      <motion.div
                        key="break-now"
                        initial={{ width: 0, opacity: 0 }}
                        animate={{ width: btnPx + 2, opacity: 1 }}
                        exit={{ width: 0, opacity: 0 }}
                        transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                        className="flex shrink-0 overflow-hidden"
                      >
                      <button
                        type="button"
                        data-no-drag="true"
                        aria-label="Take break now"
                        onClick={(e) => void handleBreakNow(e)}
                        title="Take break now"
                        style={{ width: btnPx, height: btnPx }}
                        className="shrink-0 transition-[transform,background-color,color] duration-150 active:scale-95 rounded-full flex items-center justify-center text-overtime hover:brightness-110 hover:bg-white/14 cursor-pointer"
                      >
                        <Coffee aria-hidden="true" strokeWidth={1.75} style={{ width: iconMdPx, height: iconMdPx }} />
                      </button>
                      </motion.div>
                    )}

                    {isBreak && (
                      <motion.div
                        key="skip-break"
                        initial={{ width: 0, opacity: 0 }}
                        animate={{ width: btnPx + 2, opacity: 1 }}
                        exit={{ width: 0, opacity: 0 }}
                        transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                        className="flex shrink-0 overflow-hidden"
                      >
                      <button
                        type="button"
                        data-no-drag="true"
                        aria-label="Skip break"
                        onClick={(e) => void handleSkipBreak(e)}
                        title="Skip break"
                        style={{ width: btnPx, height: btnPx }}
                        className="shrink-0 transition-[transform,background-color,color] duration-150 active:scale-95 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/14 cursor-pointer"
                      >
                        <SkipForward aria-hidden="true" strokeWidth={1.75} style={{ width: iconMdPx, height: iconMdPx }} />
                      </button>
                      </motion.div>
                    )}
                    {isBreakDone && (
                      <>
                        <motion.div
                          key="start-next"
                          initial={{ width: 0, opacity: 0 }}
                          animate={{ width: btnPx + 2, opacity: 1 }}
                          exit={{ width: 0, opacity: 0 }}
                          transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                          className="flex shrink-0 overflow-hidden"
                        >
                          <button
                            type="button"
                            data-no-drag="true"
                            aria-label={snapshot?.mode === "pomodoro" && roundIdx > 1 ? `Start Round ${roundIdx}` : "Start focus"}
                            onClick={(e) => void handleStartFocus(e)}
                            title={snapshot?.mode === "pomodoro" && roundIdx > 1 ? `Start Round ${roundIdx}` : "Start focus"}
                            style={{ width: btnPx, height: btnPx }}
                            className="shrink-0 transition-[transform,background-color,filter] duration-150 active:scale-95 rounded-full bg-focus hover:brightness-110 text-black flex items-center justify-center cursor-pointer"
                          >
                            <Play aria-hidden="true" strokeWidth={1.75} style={{ width: iconSmPx, height: iconSmPx }} className="fill-current translate-x-[0.5px]" />
                          </button>
                        </motion.div>
                        <motion.div
                          key="dismiss-break"
                          initial={{ width: 0, opacity: 0 }}
                          animate={{ width: btnPx + 2, opacity: 1 }}
                          exit={{ width: 0, opacity: 0 }}
                          transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                          className="flex shrink-0 overflow-hidden"
                        >
                          <button
                            type="button"
                            data-no-drag="true"
                            aria-label="Dismiss to idle"
                            onClick={(e) => void handleDismissBreakComplete(e)}
                            title="Dismiss to idle"
                            style={{ width: btnPx, height: btnPx }}
                            className="shrink-0 transition-[transform,background-color,color] duration-150 active:scale-95 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-white/14 cursor-pointer"
                          >
                            <X aria-hidden="true" strokeWidth={1.85} style={{ width: iconMdPx, height: iconMdPx }} />
                          </button>
                        </motion.div>
                      </>
                    )}
                    </AnimatePresence>

                    <AnimatePresence initial={false}>
                    {!isAway && !isBreakDone && (
                      <motion.div
                        key="pause"
                        initial={{ width: 0, opacity: 0 }}
                        animate={{ width: btnPx + 2, opacity: 1 }}
                        exit={{ width: 0, opacity: 0 }}
                        transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                        className="flex shrink-0 overflow-hidden"
                      >
                      <button
                        type="button"
                        data-no-drag="true"
                        aria-label={isPaused ? "Resume" : "Pause"}
                        onClick={(e) => void handleTogglePause(e)}
                        title={isPaused ? "Resume" : "Pause"}
                        style={{ width: btnPx, height: btnPx }}
                        className="relative shrink-0 transition-[transform,background-color,color] duration-150 active:scale-95 rounded-full flex items-center justify-center text-white/90 hover:text-white hover:bg-white/14 cursor-pointer"
                      >
                        <Play
                          aria-hidden="true"
                          strokeWidth={1.75}
                          style={{ width: iconSmPx, height: iconSmPx, opacity: isPaused ? 1 : 0, transition: `opacity 140ms ${FADE_EASE_CSS}` }}
                          className="absolute fill-current translate-x-[0.5px]"
                        />
                        <Pause
                          aria-hidden="true"
                          strokeWidth={1.75}
                          style={{ width: iconSmPx, height: iconSmPx, opacity: isPaused ? 0 : 1, transition: `opacity 140ms ${FADE_EASE_CSS}` }}
                          className="absolute fill-current"
                        />
                      </button>
                      </motion.div>
                    )}
                    </AnimatePresence>

                    <span
                      style={{ width: chevBtnPx, height: chevBtnPx }}
                      className="rounded-full bg-white/[0.11] hover:bg-white/[0.2] flex items-center justify-center text-white/90 transition-colors"
                    >
                      <span
                        style={{ transform: popoverOpen ? "rotate(180deg)" : "rotate(0deg)" }}
                        className="inline-flex items-center justify-center transition-transform duration-200 ease-[var(--ease-out)]"
                      >
                        <ChevronDown aria-hidden="true" strokeWidth={1.75} style={{ width: iconMdPx, height: iconMdPx }} />
                      </span>
                    </span>
                  </div>
                </div>
              </motion.div>
            )}
        </AnimatePresence>
      </div>

      {/* Protruding sticky deadline dot attached to the lower-right curve of the collapsed notch */}
      {deadlineFillClass && (
        <svg
          aria-hidden="true"
          width={notchDeadlineSvgPx}
          height={notchDeadlineSvgPx}
          viewBox="0 0 12 12"
          style={{
            right: -Math.round(notchDeadlineSvgPx * 0.3),
            bottom: -Math.round(notchDeadlineSvgPx * 0.25),
            opacity: isNotchCollapsed ? 1 : 0,
            transform: isNotchCollapsed ? "scale(1)" : "scale(0.6)",
            transition: isNotchCollapsed
              ? `opacity 150ms ${FADE_EASE_CSS} ${reducedMotion ? 0 : 110}ms, transform 180ms ${FADE_EASE_CSS} ${reducedMotion ? 0 : 110}ms`
              : `opacity 70ms ${FADE_EASE_CSS}, transform 70ms ${FADE_EASE_CSS}`,
          }}
          className="pointer-events-none absolute block"
        >
          <circle cx="6" cy="6" r="5.6" fill="oklch(0.13 0.004 275)" />
          <circle cx="6" cy="6" r="3.6" className={deadlineFillClass} />
        </svg>
      )}
      </div>

    </div>
    </MotionConfig>
  );
}
