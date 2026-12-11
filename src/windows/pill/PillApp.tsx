import { useEffect, useRef, useState } from "react";
import { ChevronDown, Coffee, Pause, Play, SkipForward } from "lucide-react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import {
  api,
  onChime,
  onPillHover,
  onPopoverVisibility,
  onSettingsChanged,
} from "@/lib/api";
import { playChime } from "@/lib/audio";
import { formatClockFlat } from "@/lib/format";
import type { AppSettings, Preset, TimerPhase } from "@/lib/types";
import { useTimerStore } from "@/stores/useTimerStore";
import {
  AwayGlyph,
  BreakGlyph,
  FocusRingGlyph,
  FreeFocusGlyph,
  IdleRing,
  OvertimeGlyph,
  PausedGlyph,
} from "./PillGlyphs";
import { RollingDigits } from "./RollingDigits";

const EASE_OUT_CUBIC = [0.23, 1, 0.32, 1] as const;

const PILL_SPRING = {
  type: "spring" as const,
  duration: 0.36,
  bounce: 0,
};

export function PillApp() {
  const reducedMotion = useReducedMotion();
  const { snapshot, init, setSnapshot } = useTimerStore();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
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

    void init().then((fn) => {
      unlistenTimer = fn;
    });

    void api.fetchSettings().then((s) => setSettings(s));
    void api.listPresets().then((p) => setPresets(p));

    void onSettingsChanged((s) => setSettings(s)).then((fn) => {
      unlistenSettings = fn;
    });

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
    };
  }, [init]);

  // Refresh presets whenever the active presetId changes (e.g. custom preset created in popover)
  const presetId = snapshot?.presetId ?? "";
  useEffect(() => {
    void api.listPresets().then((p) => setPresets(p));
  }, [presetId]);

  const phase: TimerPhase = snapshot?.phase ?? "idle";

  const isDormant = phase === "idle";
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

  // Target pill geometry synced cleanly with Rust cursor hit-testing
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
      if (isHovered) return sc(108, 28);
      if (popoverOpen) return sc(90, 28);
      return idleStyle === "notch" ? scNotch(40, 7) : sc(26, 26);
    }
    if (notchWhileActive && !isExpanded) {
      return scNotch(40, 7);
    }
    if (isOvertime) {
      return isExpanded ? sc(196, 30) : sc(108, 28);
    }
    if (isBreak) {
      return isExpanded ? sc(184, 30) : sc(100, 28);
    }
    if (isPaused || isAway) {
      return isExpanded ? sc(162, 30) : sc(96, 28);
    }
    // runningFocus
    return isExpanded ? sc(188, 30) : sc(100, 28);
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
    if (snapshot?.mode === "free" || activePreset?.mode === "free") return "Free";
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

  const viewKey = (() => {
    if (isDormant) {
      if (isHovered) return "dormant-hover";
      if (popoverOpen) return "dormant-open";
      return idleStyle === "notch" ? "dormant-notch" : "dormant-orb";
    }
    if (notchWhileActive && !isExpanded) return "active-notch";
    if (isOvertime) return "overtime";
    if (isBreak) return "break";
    if (isAway) return "away";
    if (isPaused) return "paused";
    return "focus";
  })();

  const notchProgress = (() => {
    if (isOvertime || isAway) return 1;
    if (snapshot?.mode === "free" && (isFocus || isPaused)) return 1;
    const planned = snapshot?.plannedSec;
    if (!planned || planned <= 0) return 0.12;
    return Math.min(1, Math.max(0.04, (snapshot?.elapsedSec ?? 0) / planned));
  })();

  const notchFillClass = (() => {
    if (isOvertime || isAway) return "bg-overtime";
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

  const pillTransition = reducedMotion
    ? { duration: 0.14, ease: EASE_OUT_CUBIC }
    : PILL_SPRING;

  const contentMotion = reducedMotion
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: { duration: 0.14, ease: EASE_OUT_CUBIC } },
        exit: { opacity: 0, transition: { duration: 0.1, ease: EASE_OUT_CUBIC } },
      }
    : {
        initial: { opacity: 0, scale: 0.92 },
        animate: {
          opacity: 1,
          scale: 1,
          transition: { duration: 0.19, ease: EASE_OUT_CUBIC },
        },
        exit: {
          opacity: 0,
          scale: 0.92,
          transition: { duration: 0.12, ease: EASE_OUT_CUBIC },
        },
      };

  const controlsMotion = reducedMotion
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: { duration: 0.12, ease: EASE_OUT_CUBIC } },
        exit: { opacity: 0, transition: { duration: 0.09, ease: EASE_OUT_CUBIC } },
      }
    : {
        initial: { opacity: 0, x: 6 },
        animate: {
          opacity: 1,
          x: 0,
          transition: { duration: 0.18, ease: EASE_OUT_CUBIC },
        },
        exit: {
          opacity: 0,
          x: 6,
          transition: { duration: 0.12, ease: EASE_OUT_CUBIC },
        },
      };

  const isNotchCollapsed = viewKey === "dormant-notch" || viewKey === "active-notch";
  const isDormantCollapsed = isNotchCollapsed || viewKey === "dormant-orb";
  const notchBottomRadius = Math.round(7 * notchScale);
  const notchBarWidth = Math.round(24 * notchScale);
  const notchBarHeight = Math.max(1.5, +(2 * notchScale).toFixed(1));

  // Concentric end-cap padding: match right inset to the circular button's top/bottom clearance
  const pillPaddingStyle = isDormantCollapsed
    ? { paddingLeft: 0, paddingRight: 0 }
    : isExpanded
      ? {
          paddingLeft: Math.round(8 * pillScale),
          paddingRight: Math.max(2, (targetHeight - chevBtnPx) / 2),
        }
      : {
          paddingLeft: Math.round(9 * pillScale),
          paddingRight: Math.round(9 * pillScale),
        };

  return (
    <MotionConfig reducedMotion="user">
      <div
        onContextMenu={(e) => e.preventDefault()}
        className={`w-full h-full flex flex-col items-center justify-start overflow-visible transition-opacity duration-200 ${
          dimmed ? "opacity-35 hover:opacity-100" : "opacity-100"
        }`}
      >
        {/* Pill */}
        <motion.div
          initial={false}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => void finishPointer(e, false)}
          onPointerCancel={(e) => void finishPointer(e, true)}
          animate={{
            width: targetWidth,
            height: targetHeight,
            borderTopLeftRadius: isNotchCollapsed ? 0 : targetRadius,
            borderTopRightRadius: isNotchCollapsed ? 0 : targetRadius,
            borderBottomLeftRadius: isNotchCollapsed ? notchBottomRadius : targetRadius,
            borderBottomRightRadius: isNotchCollapsed ? notchBottomRadius : targetRadius,
            y: isDragging ? 12.5 : isNotchCollapsed ? 0 : 14,
          }}
          whileTap={{ scale: 0.96 }}
          transition={pillTransition}
          style={pillPaddingStyle}
          title={isDormant ? "Open Locus (Ctrl+Alt+L)" : "Toggle Locus panel (Ctrl+Alt+L)"}
          className={`relative pill-island flex items-center overflow-hidden select-none ${
            isDragging ? "cursor-grabbing" : "cursor-pointer"
          } ${isDormantCollapsed ? "justify-center" : "justify-between"}`}
        >
        {/* Content for the current state */}
        <AnimatePresence mode="popLayout" initial={false}>
          {viewKey === "dormant-notch" && (
            <motion.div
              key="dormant-notch"
              initial={contentMotion.initial}
              animate={contentMotion.animate}
              exit={contentMotion.exit}
              className="w-full h-full flex items-center justify-center pt-[1px]"
            >
              <span
                style={{
                  width: notchBarWidth,
                  height: notchBarHeight,
                }}
                className="rounded-full bg-white/[0.16]"
              />
            </motion.div>
          )}

          {viewKey === "active-notch" && (
            <motion.div
              key="active-notch"
              initial={contentMotion.initial}
              animate={contentMotion.animate}
              exit={contentMotion.exit}
              className="w-full h-full flex items-center justify-center pt-[1px]"
            >
              <div
                style={{
                  width: notchBarWidth,
                  height: notchBarHeight,
                }}
                className="rounded-full bg-white/[0.14] overflow-hidden"
              >
                <div
                  style={{ width: `${Math.round(notchProgress * 100)}%` }}
                  className={`h-full rounded-full transition-[width,background-color] duration-300 ease-out ${notchFillClass}`}
                />
              </div>
            </motion.div>
          )}

          {viewKey === "dormant-orb" && (
            <motion.div
              key="dormant-orb"
              initial={contentMotion.initial}
              animate={contentMotion.animate}
              exit={contentMotion.exit}
              className="w-full h-full flex items-center justify-center"
            >
              <IdleRing size="orb" scale={pillScale} colored={settings?.coloredIdleRing ?? false} />
            </motion.div>
          )}

          {viewKey === "dormant-open" && (
            <motion.div
              key="dormant-open"
              initial={contentMotion.initial}
              animate={contentMotion.animate}
              exit={contentMotion.exit}
              className="w-full flex items-center justify-between gap-1.5"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <IdleRing active size="compact" scale={pillScale} colored={settings?.coloredIdleRing ?? false} />
                <span style={{ fontSize: labelFontPx }} className="font-medium tracking-tight text-white/85">
                  {presetLabel}
                </span>
              </div>
              <span
                style={{ width: chevBtnPx, height: chevBtnPx }}
                className="rounded-full bg-white/[0.1] flex items-center justify-center text-white/85 shrink-0"
              >
                <ChevronDown
                  aria-hidden="true"
                  strokeWidth={1.75}
                  style={{ width: iconMdPx, height: iconMdPx }}
                  className="rotate-180"
                />
              </span>
            </motion.div>
          )}

          {viewKey === "dormant-hover" && (
            <motion.div
              key="dormant-hover"
              initial={contentMotion.initial}
              animate={contentMotion.animate}
              exit={contentMotion.exit}
              className="w-full flex items-center justify-between gap-1.5"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <IdleRing active size="compact" scale={pillScale} colored={settings?.coloredIdleRing ?? false} />
                <span style={{ fontSize: labelFontPx }}>
                  <RollingDigits
                    value={presetLabel}
                    direction="up"
                    className="font-medium tracking-tight text-white/90"
                  />
                </span>
              </div>

              <button
                type="button"
                data-no-drag="true"
                aria-label="Start focus"
                onClick={(e) => void handleStartFocus(e)}
                title="Start focus"
                style={{ width: btnPx, height: btnPx }}
                className="transition-[transform,background-color,color] duration-150 active:scale-95 rounded-full bg-primary hover:bg-primary/85 text-primary-foreground flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Play
                  aria-hidden="true"
                  strokeWidth={1.75}
                  style={{ width: iconSmPx, height: iconSmPx }}
                  className="fill-current translate-x-[0.5px]"
                />
              </button>
            </motion.div>
          )}

          {viewKey !== "dormant-notch" &&
            viewKey !== "active-notch" &&
            viewKey !== "dormant-orb" &&
            viewKey !== "dormant-open" &&
            viewKey !== "dormant-hover" && (
              <motion.div
                key={viewKey}
                initial={contentMotion.initial}
                animate={contentMotion.animate}
                exit={contentMotion.exit}
                className="w-full flex items-center justify-between gap-1.5 min-w-0"
              >
                {/* State glyph and round dots */}
                <div className="flex items-center gap-1.5 min-w-0 shrink-0">
                  {isFocus && snapshot?.mode === "free" && <FreeFocusGlyph distracted={isDistracted} scale={pillScale} />}
                  {isFocus && snapshot?.mode !== "free" && (
                    <FocusRingGlyph progress={focusProgress} distracted={isDistracted} scale={pillScale} />
                  )}
                  {isOvertime && <OvertimeGlyph scale={pillScale} />}
                  {isBreak && <BreakGlyph scale={pillScale} />}
                  {isPaused && <PausedGlyph scale={pillScale} />}
                  {isAway && <AwayGlyph scale={pillScale} />}

                  {isFocus && snapshot?.mode === "pomodoro" && isExpanded && (
                    <motion.div
                      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                      className="flex items-center gap-[3px] pl-0.5"
                    >
                      {roundsTotal <= 6 ? (
                        Array.from({ length: roundsTotal }).map((_, i) => {
                          const filled = i + 1 <= roundIdx;
                          return (
                            <span
                              key={i}
                              style={{ width: dotPx, height: dotPx }}
                              className={`rounded-full transition-colors duration-300 ${
                                filled
                                  ? isDistracted
                                    ? "bg-distract"
                                    : "bg-focus"
                                  : "bg-white/20"
                              }`}
                            />
                          );
                        })
                      ) : (
                        <span
                          style={{ fontSize: +(10.5 * pillScale).toFixed(1) }}
                          className={`font-medium tabular ${
                            isDistracted ? "text-distract" : "text-white/65"
                          }`}
                        >
                          {roundIdx}/{roundsTotal}
                        </span>
                      )}
                    </motion.div>
                  )}
                </div>

                {/* Clock and controls */}
                <div className="flex items-center gap-1.5 min-w-0 shrink-0">
                  {isAway ? (
                    <span style={{ fontSize: labelFontPx }} className="font-medium tracking-tight text-overtime select-none">
                      Away
                    </span>
                  ) : (
                    <span style={{ fontSize: clockFontPx }}>
                      <RollingDigits
                        value={clockStr}
                        direction={countDirection}
                        className={`font-medium tracking-tight ${clockColorClass}`}
                      />
                    </span>
                  )}

                  <AnimatePresence initial={false}>
                    {isExpanded && (
                      <motion.div
                        key="controls"
                        initial={controlsMotion.initial}
                        animate={controlsMotion.animate}
                        exit={controlsMotion.exit}
                        className="flex items-center gap-0.5 shrink-0"
                      >
                        <span style={{ height: Math.round(12 * pillScale) }} className="w-[1px] bg-white/15 mr-0.5" />

                        {isOvertime && (
                          <button
                            type="button"
                            data-no-drag="true"
                            aria-label="Take break now"
                            onClick={(e) => void handleBreakNow(e)}
                            title="Take break now"
                            style={{ width: btnPx, height: btnPx }}
                            className="transition-[transform,background-color,color] duration-150 active:scale-95 rounded-full flex items-center justify-center text-overtime hover:brightness-110 hover:bg-white/14 cursor-pointer"
                          >
                            <Coffee aria-hidden="true" strokeWidth={1.75} style={{ width: iconMdPx, height: iconMdPx }} />
                          </button>
                        )}

                        {isBreak && (
                          <button
                            type="button"
                            data-no-drag="true"
                            aria-label="Skip break"
                            onClick={(e) => void handleSkipBreak(e)}
                            title="Skip break"
                            style={{ width: btnPx, height: btnPx }}
                            className="transition-[transform,background-color,color] duration-150 active:scale-95 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/14 cursor-pointer"
                          >
                            <SkipForward aria-hidden="true" strokeWidth={1.75} style={{ width: iconMdPx, height: iconMdPx }} />
                          </button>
                        )}

                        {!isAway && (
                          <button
                            type="button"
                            data-no-drag="true"
                            aria-label={isPaused ? "Resume" : "Pause"}
                            onClick={(e) => void handleTogglePause(e)}
                            title={isPaused ? "Resume" : "Pause"}
                            style={{ width: btnPx, height: btnPx }}
                            className="transition-[transform,background-color,color] duration-150 active:scale-95 rounded-full flex items-center justify-center text-white/90 hover:text-white hover:bg-white/14 cursor-pointer"
                          >
                            {isPaused ? (
                              <Play aria-hidden="true" strokeWidth={1.75} style={{ width: iconSmPx, height: iconSmPx }} className="fill-current translate-x-[0.5px]" />
                            ) : (
                              <Pause aria-hidden="true" strokeWidth={1.75} style={{ width: iconSmPx, height: iconSmPx }} className="fill-current" />
                            )}
                          </button>
                        )}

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
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
        </AnimatePresence>
      </motion.div>

    </div>
    </MotionConfig>
  );
}
