import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Coffee, Pause, Pencil, Play, SkipForward, X } from "lucide-react";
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
import { ActiveBot, IdleBot } from "./PillBot";
import { PillButton } from "./PillButton";
import { RollingDigits } from "./RollingDigits";
import {
  FADE_EASE as EASE_OUT_CUBIC,
  FADE_EASE_CSS,
  REDUCED_MS,
  SHELL_EASE_CSS,
  SHELL_MS,
  SHELL_SPRING,
  SPRING_OMEGA,
  SPRING_OMEGA_REDUCED,
  createSpring,
  snapSpring,
  stepSpring,
} from "./pillMotion";
import { useBotMood } from "./useBotMood";
import { finishSummary, useSessionFinish } from "./useSessionFinish";
import { useThoughtCapture } from "./useThoughtCapture";

/** The pill's stage is 340px wide, and the shadow needs some of it. */
const MAX_PILL_W = 320;
/** The space after each button in the active pill. */
const BTN_GAP = 2;

type PillViewKey = "notch" | "dormant-orb" | "dormant-bar" | "active";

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
  const capture = useThoughtCapture();
  const capturing = capture.open;
  const sessionFinish = useSessionFinish(phase);
  // A thought being typed comes first; a finish still running shows once it is saved
  const finish = capturing || capture.saved ? null : sessionFinish;
  const takenOver = capturing || capture.saved !== null || finish !== null;
  const isDormant = phase === "idle" && !isBreakDone && !takenOver;
  const isOvertime = phase === "overtimeFocus";
  const isBreak = phase === "runningBreak";
  const isPaused = phase === "paused";
  const isAway = phase === "awayPrompt";
  const isFocus = phase === "runningFocus";
  const isExpanded = isHovered || popoverOpen || takenOver;
  // A finish, or a thought being typed or just saved, takes the buttons' place
  const showControls = isExpanded && !takenOver;
  const saveFailed = capturing && capture.failed;
  const showClock = !finish && !capture.saved && !(capturing && phase === "idle");
  const isDistracted = isFocus && !capturing && snapshot?.currentAppClassification === "distracting";
  const bot = useBotMood(
    snapshot,
    isDistracted,
    finish,
    capturing || capture.saved !== null,
    capture.saved?.at ?? capture.added,
  );
  const dimmed = snapshot?.fullscreenDimmed ?? false;

  const pillScale = Math.min(1.4, Math.max(0.85, settings?.pillScale ?? 1));
  const notchScale = Math.min(2.0, Math.max(0.7, settings?.notchScale ?? 1));
  const idleStyle = settings?.idlePillStyle ?? "notch";
  const notchWhileActive = idleStyle === "notch" && (settings?.notchWhileActive ?? false);
  // Keep button and icon sizes even integers so icons sit on exact integer margins inside
  // circular buttons and buttons sit on exact margins inside the even-height pill bar.
  const btnPx = Math.round((18 * pillScale) / 2) * 2;
  const chevBtnPx = btnPx;
  const iconSmPx = Math.round((9 * pillScale) / 2) * 2;
  const iconMdPx = Math.round((11.5 * pillScale) / 2) * 2;
  const clockFontPx = +(12.5 * pillScale).toFixed(1);
  // Even integer line-height so centered digits sit on an exact integer Y inside the even-height pill bar
  const clockLineHeightPx = Math.round((clockFontPx * 1.24) / 2) * 2;
  const labelFontPx = +(12 * pillScale).toFixed(1);
  // Whole device pixels, or neighbouring dots come out different widths
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const dotPx = Math.round(3.5 * pillScale * dpr) / dpr;
  const dotGapPx = Math.round(3 * dpr) / dpr;

  const isPomodoro = (finish?.mode ?? snapshot?.mode) === "pomodoro";
  const showPomodoroDots =
    !takenOver && isPomodoro && (isFocus || isBreakDone || (isPaused && snapshot?.kind === "focus"));

  // Round floating widths/heights to even integers so centered half-widths land on exact pixel
  // boundaries when settled at any pillScale/notchScale.
  const sc = (w: number, h: number) => ({
    width: Math.round((w * pillScale) / 2) * 2,
    height: Math.round((h * pillScale) / 2) * 2,
  });
  const scNotch = (w: number, h: number) => ({
    width: Math.round((w * notchScale) / 2) * 2,
    height: Math.round(h * notchScale),
  });

  const activePadX = Math.round(9 * pillScale);
  // Even, like the bar's height, so the bot's canvas sits on whole pixels and stays sharp
  const glyphSlotPx = Math.round((15 * pillScale) / 2) * 2;
  const dotsLeft = activePadX + glyphSlotPx + Math.round(7 * pillScale);
  const roundsTotal = Math.min(12, Math.max(2, finish?.roundsTotal ?? snapshot?.roundsBeforeLong ?? 4));
  const roundIdx = finish?.roundIndex ?? snapshot?.roundIndex ?? 1;

  // The summary's own size sets the pill's width, read before the first frame it appears in
  const finishTextRef = useRef<HTMLDivElement | null>(null);
  const finishDotsRef = useRef<HTMLDivElement | null>(null);
  const [finishSize, setFinishSize] = useState({ text: 0, dots: 0 });
  useLayoutEffect(() => {
    if (!finish && !capture.saved) return;
    setFinishSize({
      text: finishTextRef.current?.offsetWidth ?? 0,
      dots: finishDotsRef.current?.offsetWidth ?? 0,
    });
  }, [finish, capture.saved, pillScale]);

  const finishLayout = (() => {
    if (!finish && !capture.saved) return null;
    const { main, detail } = finish
      ? finishSummary(finish)
      : {
          main: "Saved to Backlog",
          // On a large pill the full line wouldn't fit
          detail: !capture.saved?.hint ? null : pillScale > 1.15 ? "Ctrl+Alt+N" : "Ctrl+Alt+N works too",
        };
    const fit = (dots: boolean) => {
      const left = dotsLeft + (dots ? finishSize.dots + Math.round(9 * pillScale) : 0);
      return { main, detail, dots, left, width: Math.ceil((left + finishSize.text + 12 * pillScale) / 2) * 2 };
    };
    const withDots = fit(finish !== null && isPomodoro);
    // A long line on a large pill needs the dots' room
    return withDots.width <= MAX_PILL_W ? withDots : fit(false);
  })();
  const showDots = finishLayout ? finishLayout.dots : showPomodoroDots && isExpanded;

  // Target pill geometry synced cleanly with Rust cursor hit-testing
  // All floating pill bars share a uniform 28px height so icons/text never shift vertically on hover
  const { width: targetWidth, height: targetHeight } = (() => {
    if (finishLayout) return { width: finishLayout.width, height: sc(28, 28).height };
    if (capturing) return { width: Math.min(MAX_PILL_W, sc(300, 28).width), height: sc(28, 28).height };
    if (isDormant) {
      if (popoverOpen) return sc(98, 28);
      if (isHovered) return sc(128, 28);
      return idleStyle === "notch" ? scNotch(40, 7) : sc(26, 26);
    }
    if (notchWhileActive && !isExpanded) {
      return scNotch(40, 7);
    }
    if (isOvertime) {
      return isExpanded ? sc(220, 28) : sc(108, 28);
    }
    if (isBreak) {
      return isExpanded ? sc(208, 28) : sc(100, 28);
    }
    if (isBreakDone) {
      return isExpanded ? sc(showPomodoroDots ? 228 : 200, 28) : sc(104, 28);
    }
    if (isAway) {
      return isExpanded ? sc(186, 28) : sc(96, 28);
    }
    if (isPaused) {
      return isExpanded ? sc(showPomodoroDots ? 222 : 196, 28) : sc(100, 28);
    }
    // runningFocus
    return isExpanded ? sc(showPomodoroDots ? 222 : 196, 28) : sc(100, 28);
  })();

  const targetRadius = targetHeight / 2;

  useEffect(() => {
    void api.setPillHitWidth(targetWidth, takenOver);
  }, [targetWidth, takenOver]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current.active) return;
    if (capturing) {
      // Anywhere on the pill keeps the cursor in the box
      if (e.target !== capture.inputRef.current) {
        e.preventDefault();
        capture.inputRef.current?.focus();
      }
      return;
    }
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

  const clockColorClass = (() => {
    if (isOvertime) return "text-overtime";
    if (isBreak) return "text-break";
    if (isPaused) return "text-muted-foreground";
    if (isAway) return "text-overtime";
    if (isDistracted) return "text-distract";
    return "text-focus";
  })();

  // Single persistent "active" viewKey for all active floating states so Pause/Resume/Overtime
  // never unmounts or remounts the clock, chevron, glyph, or dots
  const viewKey: PillViewKey = (() => {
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

  const handleCapture = (e: React.MouseEvent) => {
    e.stopPropagation();
    void api.openCapture();
  };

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

  const widthMotion = reducedMotion
    ? { duration: REDUCED_MS / 1000, ease: EASE_OUT_CUBIC }
    : SHELL_SPRING;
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

  const pillBarH = sc(28, 28).height;
  const dormantHoverW = sc(128, 28).width;
  const dormantOpenW = sc(98, 28).width;
  const dormantBarH = pillBarH;
  const dormantPadL = Math.round(8 * pillScale);
  const dormantPadR = Math.max(2, (dormantBarH - chevBtnPx) / 2);
  const targetDormantW = popoverOpen ? dormantOpenW : dormantHoverW;

  // Smaller than the idle bar's button, so the gap around it sits closer to the bot's side padding
  const activeChevPx = Math.round(7 * pillScale) * 2;
  const activeControlsRightInset = (pillBarH - activeChevPx) / 2;
  const activeChevIconPx = Math.round(activeChevPx * 0.35) * 2;
  const activeControlsCount = isAway ? 2 : isOvertime || isBreak || isBreakDone ? 4 : 3;
  // Icons fill their buttons by different amounts, so equal button gaps look uneven. The pencil
  // shifts towards or away from its neighbours until the gaps you see match.
  const pencilTuckL = isBreakDone ? Math.round(btnPx * 0.2) : isOvertime || isBreak ? Math.round(btnPx * 0.13) : 0;
  const pencilTuckR = Math.round(btnPx * (isAway || isBreakDone ? -0.1 : 0.25));
  // The empty edge between a button and its icon. The filled start button has none, so it gets
  // the same space as a margin.
  const iconEdgePx = (btnPx - iconSmPx) / 2;
  const activeControlsWidth =
    5 + activeChevPx + (activeControlsCount - 1) * (btnPx + 2) - pencilTuckL - pencilTuckR + (isBreakDone ? iconEdgePx : 0);
  // The divider's margin plus the empty edge of the button after it, so it sits midway
  const dividerGap = 4 + iconEdgePx;
  const activeClockRightInset = showControls
    ? activeControlsRightInset + activeControlsWidth + dividerGap
    : activePadX;
  const targetActiveLayoutW = viewKey === "active" ? targetWidth : sc(222, 28).width;
  // Clock right edge relative to pill center: stays almost stationary on focus expand (+41 -> +42)
  // and glides cleanly on phase switches without fighting shell width expansion.
  const targetClockRightX = targetActiveLayoutW / 2 - activeClockRightInset;

  const pillY = isDragging ? 12.5 : isNotchCollapsed ? 0 : 14;
  const targetRTop = isNotchCollapsed ? 0 : targetRadius;
  const targetRBot = isNotchCollapsed ? notchBottomRadius : targetRadius;

  // ── Unified critically-damped spring engine ─────────────────────────────────
  // Drives shell width, height, y, corner radii, inner layout widths, and clock X
  // in ONE requestAnimationFrame tick so main-thread geometry and GPU transforms
  // never drift out of phase, never overshoot by 1px, and preserve momentum on interrupt.
  const shellOuterRef = useRef<HTMLDivElement | null>(null);
  const shellSurfaceRef = useRef<HTMLDivElement | null>(null);
  const dormantInnerRef = useRef<HTMLDivElement | null>(null);
  const activeInnerRef = useRef<HTMLDivElement | null>(null);
  const activeClockRef = useRef<HTMLDivElement | null>(null);

  const springsRef = useRef({
    w: createSpring(targetWidth),
    h: createSpring(targetHeight),
    y: createSpring(pillY),
    rTop: createSpring(targetRTop),
    rBot: createSpring(targetRBot),
    dormantW: createSpring(targetDormantW),
    activeW: createSpring(targetActiveLayoutW),
    clockRightX: createSpring(targetClockRightX),
  });
  const rafRef = useRef<number>(0);
  const lastFrameRef = useRef<number>(0);
  const hydratedRef = useRef<boolean>(false);
  const prevViewKeyRef = useRef<PillViewKey>(viewKey);
  const omegaRef = useRef<number>(reducedMotion ? SPRING_OMEGA_REDUCED : SPRING_OMEGA);
  omegaRef.current = reducedMotion ? SPRING_OMEGA_REDUCED : SPRING_OMEGA;

  const pillBarHRef = useRef(pillBarH);
  pillBarHRef.current = pillBarH;

  const applyDom = useCallback(() => {
    const s = springsRef.current;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const snapPx = (v: number) => Math.round(v * dpr) / dpr;
    const halfBarH = pillBarHRef.current / 2;

    const shellOuter = shellOuterRef.current;
    const shellSurface = shellSurfaceRef.current;
    if (shellOuter) {
      const dw = snapPx(s.w.value);
      const dh = snapPx(s.h.value);
      shellOuter.style.width = `${dw}px`;
      shellOuter.style.height = `${dh}px`;
      shellOuter.style.transform = `translate3d(${-dw / 2}px, ${s.y.value}px, 0)`;
    }
    if (shellSurface) {
      const rt = Math.max(0, s.rTop.value);
      const rb = Math.max(0, s.rBot.value);
      shellSurface.style.borderRadius = `${rt}px ${rt}px ${rb}px ${rb}px`;
    }
    const dormantInner = dormantInnerRef.current;
    if (dormantInner) {
      const dw = snapPx(s.dormantW.value);
      dormantInner.style.width = `${dw}px`;
      dormantInner.style.transform = `translate3d(${-dw / 2}px, ${-halfBarH}px, 0)`;
    }
    const activeInner = activeInnerRef.current;
    const activeClock = activeClockRef.current;
    if (activeInner) {
      const aw = snapPx(s.activeW.value);
      activeInner.style.width = `${aw}px`;
      activeInner.style.transform = `translate3d(${-aw / 2}px, ${-halfBarH}px, 0)`;
      if (activeClock) {
        const clockTx = -(aw / 2 - s.clockRightX.value);
        activeClock.style.transform = `translate3d(${clockTx}px, 0, 0)`;
      }
    }
  }, []);

  const ensureLoop = useCallback(() => {
    if (rafRef.current) return;
    lastFrameRef.current = 0;
    const tick = (now: number) => {
      const dt = lastFrameRef.current ? Math.min(0.032, (now - lastFrameRef.current) / 1000) : 1 / 120;
      lastFrameRef.current = now;
      const omega = omegaRef.current;
      const s = springsRef.current;
      let moving = false;
      if (stepSpring(s.w, dt, omega)) moving = true;
      if (stepSpring(s.h, dt, omega)) moving = true;
      if (stepSpring(s.y, dt, omega)) moving = true;
      if (stepSpring(s.rTop, dt, omega)) moving = true;
      if (stepSpring(s.rBot, dt, omega)) moving = true;
      if (stepSpring(s.dormantW, dt, omega)) moving = true;
      if (stepSpring(s.activeW, dt, omega)) moving = true;
      if (stepSpring(s.clockRightX, dt, omega)) moving = true;
      applyDom();
      if (moving) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = 0;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [applyDom]);

  useEffect(() => {
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, []);

  useLayoutEffect(() => {
    const s = springsRef.current;
    const isHydrated = settings !== null && snapshot !== null;
    const prevView = prevViewKeyRef.current;
    prevViewKeyRef.current = viewKey;

    if (!hydratedRef.current) {
      if (isHydrated) hydratedRef.current = true;
      snapSpring(s.w, targetWidth);
      snapSpring(s.h, targetHeight);
      snapSpring(s.y, pillY);
      snapSpring(s.rTop, targetRTop);
      snapSpring(s.rBot, targetRBot);
      snapSpring(s.dormantW, targetDormantW);
      snapSpring(s.activeW, targetActiveLayoutW);
      snapSpring(s.clockRightX, targetClockRightX);
      applyDom();
      return;
    }

    s.w.target = targetWidth;
    s.h.target = targetHeight;
    s.y.target = pillY;
    s.rTop.target = targetRTop;
    s.rBot.target = targetRBot;

    if (viewKey === "dormant-bar") {
      if (prevView !== "dormant-bar") {
        snapSpring(s.dormantW, targetDormantW);
      } else {
        s.dormantW.target = targetDormantW;
      }
    }

    if (viewKey === "active") {
      if (prevView !== "active") {
        snapSpring(s.activeW, targetActiveLayoutW);
        snapSpring(s.clockRightX, targetClockRightX);
      } else {
        s.activeW.target = targetActiveLayoutW;
        s.clockRightX.target = targetClockRightX;
      }
    }

    applyDom();
    ensureLoop();
  }, [
    settings,
    snapshot,
    viewKey,
    targetWidth,
    targetHeight,
    pillY,
    targetRTop,
    targetRBot,
    targetDormantW,
    targetActiveLayoutW,
    targetClockRightX,
    applyDom,
    ensureLoop,
  ]);

  const breakDoneLabel =
    isExpanded && snapshot?.mode === "pomodoro" && roundIdx > 1
      ? `Round ${roundIdx}`
      : "Ready";

  const pencilButton = (hitLeft: number, hitRight: number) => (
    <PillButton
      aria-label="Save a thought"
      onClick={handleCapture}
      title="Save a thought (Ctrl+Alt+N)"
      size={btnPx}
      hitLeft={hitLeft}
      hitRight={hitRight}
      style={{ pointerEvents: "auto" }}
      className="transition-[transform,background-color,color] group-active:scale-95 text-white/85 group-hover:text-white group-hover:bg-white/14"
    >
      <Pencil aria-hidden="true" strokeWidth={1.75} style={{ width: iconSmPx, height: iconSmPx }} />
    </PillButton>
  );
  // The tucked pencil can overlap its neighbours. The click areas then meet halfway.
  const pencilHitL = Math.min(0, BTN_GAP - pencilTuckL) / 2;
  const pencilSpaceR = BTN_GAP - pencilTuckR;
  const pencilHitR = pencilSpaceR < 0 ? pencilSpaceR / 2 : pencilSpaceR;
  // Room for what's beside the box: about 0.62em a digit, and 4.7em for "Not saved"
  const captureBesideW = saveFailed
    ? Math.ceil(labelFontPx * 4.7)
    : showClock
      ? Math.ceil((isAway ? 4 : clockStr.length) * clockFontPx * 0.62)
      : 0;
  const captureRight = captureBesideW
    ? activePadX + captureBesideW + Math.round(8 * pillScale)
    : Math.round(12 * pillScale);

  return (
    <MotionConfig reducedMotion="user">
      <div
        onContextMenu={(e) => {
          e.preventDefault();
          if (!isDragging && !capturing) void api.showPillMenu(isNotchCollapsed);
        }}
        className={`w-full h-full relative overflow-visible transition-opacity duration-200 ${
          dimmed ? "opacity-35 hover:opacity-100" : "opacity-100"
        }`}
      >
        {/* Pill — anchored at horizontal stage center (50%); width, height, y, and radii update on one RAF spring */}
        <div
          ref={shellOuterRef}
          style={{
            position: "absolute",
            left: "50%",
            top: 0,
            willChange: "transform",
          }}
        >
        <div
          ref={shellSurfaceRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => void finishPointer(e, false)}
          onPointerCancel={(e) => void finishPointer(e, true)}
          title={capturing ? undefined : isDormant ? "Open Locus (Ctrl+Alt+L)" : "Toggle Locus panel (Ctrl+Alt+L)"}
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
              style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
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
                    transform: `scaleX(${isDormant ? 0 : notchProgress}) translateZ(0)`,
                    transformOrigin: "left center",
                    willChange: "transform",
                    transition: `transform ${reducedMotion ? REDUCED_MS : 320}ms ${FADE_EASE_CSS}, background-color 300ms ease`,
                  }}
                  className={`w-full h-full rounded-full ${notchFillClass}`}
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
              style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
              className="absolute inset-0 flex items-center justify-center"
            >
              <IdleBot size="orb" scale={pillScale} />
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
              style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
              className="absolute inset-0"
            >
              <div
                ref={dormantInnerRef}
                style={{
                  position: "absolute",
                  left: "50%",
                  top: "50%",
                  height: dormantBarH,
                  paddingLeft: dormantPadL,
                  paddingRight: dormantPadR,
                  willChange: "transform",
                }}
                className="flex items-center justify-between gap-1.5"
              >
                <div className="flex items-center gap-1.5 shrink-0">
                  <div className="relative flex items-center justify-center shrink-0">
                    <IdleBot size="compact" scale={pillScale} />
                    {deadlineDotClass && (
                      <span
                        aria-hidden="true"
                        style={{ width: pillDeadlineDotPx, height: pillDeadlineDotPx }}
                        className={`absolute -top-[1px] -right-[1px] rounded-full ring-[1.5px] ring-black/80 ${deadlineDotClass}`}
                      />
                    )}
                  </div>
                  <span
                    style={{ fontSize: clockFontPx, lineHeight: `${clockLineHeightPx}px` }}
                    className="inline-flex shrink-0 items-center whitespace-nowrap"
                  >
                    <RollingDigits
                      value={presetLabel}
                      direction="up"
                      className="font-medium tracking-tight text-white/90"
                    />
                  </span>
                </div>

                <div className="flex h-full shrink-0 items-center gap-0.5">
                {!popoverOpen && pencilButton(2, 2)}
                {/* Single persistent circular action slot — pure-opacity crossfade on permanent GPU layers (zero snap) */}
                <div style={{ width: btnPx }} className="relative h-full shrink-0">
                  <PillButton
                    inert={popoverOpen}
                    aria-label="Start focus"
                    onClick={(e) => void handleStartFocus(e)}
                    title="Start focus"
                    size={btnPx}
                    hitRight={dormantPadR}
                    style={{
                      opacity: popoverOpen ? 0 : 1,
                      transform: "translate3d(0, 0, 0)",
                      willChange: "opacity",
                      transition: `opacity 160ms ${FADE_EASE_CSS}`,
                    }}
                    className="transition-[background-color] bg-primary group-hover:bg-primary/85 group-active:bg-primary/75 text-primary-foreground"
                  >
                    <Play
                      aria-hidden="true"
                      strokeWidth={1.75}
                      style={{ width: iconSmPx, height: iconSmPx }}
                      className="fill-current translate-x-[0.5px]"
                    />
                  </PillButton>

                  <span
                    aria-hidden={!popoverOpen || undefined}
                    style={{
                      width: chevBtnPx,
                      height: chevBtnPx,
                      top: (dormantBarH - chevBtnPx) / 2,
                      opacity: popoverOpen ? 1 : 0,
                      transform: "translate3d(0, 0, 0)",
                      willChange: "opacity",
                      pointerEvents: "none",
                      transition: `opacity 160ms ${FADE_EASE_CSS}`,
                    }}
                    className="absolute left-0 rounded-full bg-white/[0.11] flex items-center justify-center text-white/90"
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
              </div>
            </motion.div>
          )}

          {viewKey === "active" && (
              <motion.div
                key="active"
                initial={pillContentMotion.initial}
                animate={pillContentMotion.animate}
                exit={pillContentMotion.exit}
                style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
                className="absolute inset-0"
              >
                <div
                  ref={activeInnerRef}
                  style={{
                    position: "absolute",
                    left: "50%",
                    top: "50%",
                    height: pillBarH,
                    paddingLeft: activePadX,
                    paddingRight: activePadX,
                    willChange: "transform",
                  }}
                  className="flex items-center"
                >
                  {/* Uniform glyph slot; the bot stays mounted and changes mood with the phase */}
                  <div
                    style={{ width: glyphSlotPx, height: glyphSlotPx }}
                    className="relative flex items-center justify-center shrink-0"
                  >
                    <ActiveBot {...bot} watch={capturing ? Math.min(1, capture.text.length / 32) : null} distracted={isDistracted} box={glyphSlotPx} scale={pillScale} />
                    {deadlineDotClass && (
                      <span
                        aria-hidden="true"
                        style={{ width: pillDeadlineDotPx, height: pillDeadlineDotPx }}
                        className={`absolute -top-[1px] -right-[1px] rounded-full ring-[1.5px] ring-black/80 ${deadlineDotClass}`}
                      />
                    )}
                  </div>

                  {/* Round dots: stay mounted in pomodoro mode and fade, so phase changes never cut them */}
                  {isPomodoro && (
                    <div
                      ref={finishDotsRef}
                      style={{
                        left: dotsLeft,
                        gap: dotGapPx,
                        opacity: showDots ? 1 : 0,
                        transform: "translate3d(0, 0, 0)",
                        willChange: "opacity",
                        transition:
                          showDots
                            ? `opacity 170ms ${FADE_EASE_CSS} ${reducedMotion ? 0 : 60}ms`
                            : `opacity 90ms ${FADE_EASE_CSS}`,
                      }}
                      className="pointer-events-none absolute top-0 bottom-0 flex items-center"
                    >
                      {roundsTotal <= 6 ? (
                        Array.from({ length: roundsTotal }).map((_, i) => {
                          const n = i + 1;
                          // The current round stays dim until its session ends
                          const isCurrent = n === roundIdx;
                          const dotClass = finish
                            ? n <= roundIdx
                              ? `bg-focus ${isCurrent ? "round-done" : ""}`
                              : "bg-white/20"
                            : isBreakDone
                            ? n < roundIdx
                              ? "bg-white/65"
                              : isCurrent
                                ? "bg-break break-done-breathe"
                                : "bg-white/20"
                            : n <= roundIdx
                              ? isPaused
                                ? isCurrent
                                  ? "bg-white/30"
                                  : "bg-white/55"
                                : isDistracted
                                  ? isCurrent
                                    ? "bg-distract/45"
                                    : "bg-distract"
                                  : isCurrent
                                    ? "bg-focus/45"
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
                            finish
                              ? "text-focus"
                              : isBreakDone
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

                  {/* How the session went, for a few seconds after it ends */}
                  <AnimatePresence initial={false}>
                    {finishLayout && (
                      <motion.div
                        key={finish ? "finish" : "saved"}
                        ref={finishTextRef}
                        role="status"
                        initial={{ opacity: 0 }}
                        animate={{
                          opacity: 1,
                          transition: { duration: 0.2, delay: reducedMotion ? 0 : 0.12, ease: EASE_OUT_CUBIC },
                        }}
                        exit={swapMotion.exit}
                        style={{
                          left: finishLayout.left,
                          gap: Math.round(6 * pillScale),
                          fontSize: labelFontPx,
                          transform: "translate3d(0, 0, 0)",
                          willChange: "opacity",
                        }}
                        className="pointer-events-none absolute top-0 bottom-0 flex items-center whitespace-nowrap leading-none font-medium tracking-tight select-none"
                      >
                        <span className="text-white/90">{finishLayout.main}</span>
                        {finishLayout.detail && <span className="text-white/55">{finishLayout.detail}</span>}
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* The box for a stray thought */}
                  <AnimatePresence initial={false}>
                    {capturing && (
                      <motion.div
                        key="capture"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1, transition: { duration: 0.16, delay: 0.05, ease: EASE_OUT_CUBIC } }}
                        exit={swapMotion.exit}
                        style={{
                          left: dotsLeft,
                          right: captureRight,
                          transform: "translate3d(0, 0, 0)",
                          willChange: "opacity",
                        }}
                        className="absolute top-0 bottom-0 flex items-center"
                      >
                        <input
                          ref={capture.inputRef}
                          value={capture.text}
                          onChange={capture.onChange}
                          onKeyDown={capture.onKeyDown}
                          onScroll={capture.onScroll}
                          aria-label="Save a thought"
                          aria-invalid={capture.failed || undefined}
                          placeholder={capture.added > 0 ? "Saved. Add another" : "Save a thought"}
                          autoComplete="off"
                          spellCheck={false}
                          maxLength={200}
                          style={{ fontSize: labelFontPx, height: pillBarH }}
                          className="w-full min-w-0 cursor-text select-text bg-transparent font-medium tracking-tight text-white/90 outline-none placeholder:text-white/45"
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Clock — positioned in center-relative screen space on the exact same RAF tick as shell width */}
                  <div
                    ref={activeClockRef}
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      right: 0,
                      opacity: capturing && !saveFailed ? 0.6 : 1,
                      transition: `opacity 160ms ${FADE_EASE_CSS}`,
                      willChange: "transform, opacity",
                    }}
                    className="pointer-events-none"
                  >
                    <AnimatePresence initial={false}>
                      {saveFailed ? (
                        <motion.span
                          key="not-saved"
                          role="alert"
                          initial={swapMotion.initial}
                          animate={swapMotion.animate}
                          exit={swapMotion.exit}
                          style={{
                            fontSize: labelFontPx,
                            transform: "translate3d(0, 0, 0)",
                            willChange: "opacity",
                          }}
                          className="absolute right-0 top-0 bottom-0 inline-flex items-center whitespace-nowrap leading-none font-medium tracking-tight text-distract select-none"
                        >
                          Not saved
                        </motion.span>
                      ) : !showClock ? null : isAway ? (
                        <motion.span
                          key="away"
                          initial={swapMotion.initial}
                          animate={swapMotion.animate}
                          exit={swapMotion.exit}
                          style={{
                            fontSize: labelFontPx,
                            transform: "translate3d(0, 0, 0)",
                            willChange: "opacity",
                          }}
                          className="absolute right-0 top-0 bottom-0 inline-flex items-center whitespace-nowrap leading-none font-medium tracking-tight text-overtime select-none"
                        >
                          Away
                        </motion.span>
                      ) : isBreakDone ? (
                        <motion.span
                          key={`break-done-${breakDoneLabel}`}
                          initial={swapMotion.initial}
                          animate={swapMotion.animate}
                          exit={swapMotion.exit}
                          style={{
                            fontSize: labelFontPx,
                            transform: "translate3d(0, 0, 0)",
                            willChange: "opacity",
                          }}
                          className={`absolute right-0 top-0 bottom-0 inline-flex items-center whitespace-nowrap leading-none font-medium tracking-tight text-break select-none ${
                            isExpanded ? "" : "break-done-breathe"
                          }`}
                        >
                          {breakDoneLabel}
                        </motion.span>
                      ) : (
                        <motion.span
                          key="clock"
                          initial={swapMotion.initial}
                          animate={swapMotion.animate}
                          exit={swapMotion.exit}
                          style={{
                            fontSize: clockFontPx,
                            lineHeight: `${clockLineHeightPx}px`,
                            transform: "translate3d(0, 0, 0)",
                            willChange: "opacity",
                          }}
                          className="absolute right-0 top-0 bottom-0 inline-flex items-center whitespace-nowrap"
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
                    // Hidden buttons would still take Tab, then Enter, while a thought is typed
                    inert={!showControls}
                    style={{
                      right: activeControlsRightInset,
                      opacity: showControls ? 1 : 0,
                      transform: "translate3d(0, 0, 0)",
                      willChange: "opacity",
                      transition: showControls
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
                        style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
                        className="flex h-full shrink-0 overflow-hidden"
                      >
                      <PillButton
                        aria-label="Take break now"
                        onClick={(e) => void handleBreakNow(e)}
                        title="Take break now"
                        size={btnPx}
                        hitRight={BTN_GAP}
                        className="transition-[transform,background-color,color] group-active:scale-95 text-overtime group-hover:brightness-110 group-hover:bg-white/14"
                      >
                        <Coffee aria-hidden="true" strokeWidth={1.75} style={{ width: iconMdPx, height: iconMdPx }} />
                      </PillButton>
                      </motion.div>
                    )}

                    {isBreak && (
                      <motion.div
                        key="skip-break"
                        initial={{ width: 0, opacity: 0 }}
                        animate={{ width: btnPx + 2, opacity: 1 }}
                        exit={{ width: 0, opacity: 0 }}
                        transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                        style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
                        className="flex h-full shrink-0 overflow-hidden"
                      >
                      <PillButton
                        aria-label="Skip break"
                        onClick={(e) => void handleSkipBreak(e)}
                        title="Skip break"
                        size={btnPx}
                        hitRight={BTN_GAP}
                        className="transition-[transform,background-color,color] group-active:scale-95 text-white/85 group-hover:text-white group-hover:bg-white/14"
                      >
                        <SkipForward aria-hidden="true" strokeWidth={1.75} style={{ width: iconMdPx, height: iconMdPx }} />
                      </PillButton>
                      </motion.div>
                    )}
                    {isBreakDone && (
                      <>
                        <motion.div
                          key="start-next"
                          initial={{ width: 0, opacity: 0 }}
                          animate={{ width: iconEdgePx + btnPx + 2, opacity: 1 }}
                          exit={{ width: 0, opacity: 0 }}
                          transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                          style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
                          className="flex h-full shrink-0 overflow-hidden"
                        >
                          <PillButton
                            aria-label={snapshot?.mode === "pomodoro" && roundIdx > 1 ? `Start round ${roundIdx}` : "Start focus"}
                            onClick={(e) => void handleStartFocus(e)}
                            title={snapshot?.mode === "pomodoro" && roundIdx > 1 ? `Start round ${roundIdx}` : "Start focus"}
                            size={btnPx}
                            hitLeft={iconEdgePx}
                            hitRight={BTN_GAP}
                            style={{ marginLeft: 0 }}
                            className="transition-[transform,background-color,filter] group-active:scale-95 bg-focus group-hover:brightness-110 text-black"
                          >
                            <Play aria-hidden="true" strokeWidth={1.75} style={{ width: iconSmPx, height: iconSmPx }} className="fill-current translate-x-[0.5px]" />
                          </PillButton>
                        </motion.div>
                        <motion.div
                          key="dismiss-break"
                          initial={{ width: 0, opacity: 0 }}
                          animate={{ width: btnPx + 2, opacity: 1 }}
                          exit={{ width: 0, opacity: 0 }}
                          transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                          style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
                          className="flex h-full shrink-0 overflow-hidden"
                        >
                          <PillButton
                            aria-label="Dismiss to idle"
                            onClick={(e) => void handleDismissBreakComplete(e)}
                            title="Dismiss to idle"
                            size={btnPx}
                            hitRight={BTN_GAP}
                            className="transition-[transform,background-color,color] group-active:scale-95 text-white/55 group-hover:text-white group-hover:bg-white/14"
                          >
                            <X aria-hidden="true" strokeWidth={1.85} style={{ width: iconMdPx, height: iconMdPx }} />
                          </PillButton>
                        </motion.div>
                      </>
                    )}
                    </AnimatePresence>

                    {/* On top of its neighbours, but only the button itself takes presses */}
                    <span
                      style={{
                        marginLeft: -pencilTuckL,
                        marginRight: BTN_GAP - pencilTuckR,
                        transition: reducedMotion ? undefined : `margin ${SHELL_MS}ms ${SHELL_EASE_CSS}`,
                      }}
                      className="pointer-events-none relative z-10 flex h-full shrink-0"
                    >
                      {pencilButton(pencilHitL, pencilHitR)}
                    </span>

                    <AnimatePresence initial={false}>
                    {!isAway && !isBreakDone && (
                      <motion.div
                        key="pause"
                        initial={{ width: 0, opacity: 0 }}
                        animate={{ width: btnPx + 2, opacity: 1 }}
                        exit={{ width: 0, opacity: 0 }}
                        transition={{ width: widthMotion, opacity: { duration: 0.14, ease: EASE_OUT_CUBIC } }}
                        style={{ transform: "translate3d(0, 0, 0)", willChange: "opacity" }}
                        className="flex h-full shrink-0 overflow-hidden"
                      >
                      <PillButton
                        aria-label={isPaused ? "Resume" : "Pause"}
                        onClick={(e) => void handleTogglePause(e)}
                        title={isPaused ? "Resume" : "Pause"}
                        size={btnPx}
                        hitRight={BTN_GAP}
                        className="transition-[transform,background-color,color] group-active:scale-95 text-white/90 group-hover:text-white group-hover:bg-white/14"
                      >
                        <Play
                          aria-hidden="true"
                          strokeWidth={1.75}
                          style={{
                            width: iconSmPx,
                            height: iconSmPx,
                            opacity: isPaused ? 1 : 0,
                            transform: "translate3d(0.5px, 0, 0)",
                            willChange: "opacity",
                            transition: `opacity 140ms ${FADE_EASE_CSS}`,
                          }}
                          className="absolute fill-current"
                        />
                        <Pause
                          aria-hidden="true"
                          strokeWidth={1.75}
                          style={{
                            width: iconSmPx,
                            height: iconSmPx,
                            opacity: isPaused ? 0 : 1,
                            transform: "translate3d(0, 0, 0)",
                            willChange: "opacity",
                            transition: `opacity 140ms ${FADE_EASE_CSS}`,
                          }}
                          className="absolute fill-current"
                        />
                      </PillButton>
                      </motion.div>
                    )}
                    </AnimatePresence>

                    <span
                      style={{ width: activeChevPx, height: activeChevPx }}
                      className="shrink-0 rounded-full bg-white/[0.11] hover:bg-white/[0.2] flex items-center justify-center text-white/90 transition-colors"
                    >
                      <span
                        style={{
                          width: activeChevIconPx,
                          height: activeChevIconPx,
                          transform: popoverOpen ? "rotate(180deg) translateZ(0)" : "rotate(0deg) translateZ(0)",
                          willChange: "transform",
                        }}
                        className="flex items-center justify-center transition-transform duration-200 ease-[var(--ease-out)]"
                      >
                        <ChevronDown aria-hidden="true" strokeWidth={2.5} style={{ width: activeChevIconPx, height: activeChevIconPx }} />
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
            transform: isNotchCollapsed ? "scale3d(1, 1, 1)" : "scale3d(0.6, 0.6, 1)",
            willChange: "transform, opacity",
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
