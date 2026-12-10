import { useEffect, useRef, useState } from "react";
import { ChevronDown, Coffee, Pause, Play, SkipForward } from "lucide-react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import {
  api,
  onChime,
  onPillHover,
  onPopoverVisibility,
  onSettingsChanged,
} from "../../lib/api";
import { playChime } from "../../lib/audio";
import { formatClockFlat } from "../../lib/format";
import type { AppSettings, Preset, TimerPhase } from "../../lib/types";
import { useTimerStore } from "../../stores/useTimerStore";
import {
  AwayBeaconGlyph,
  DormantOrbCore,
  FocusRingGlyph,
  FocusWaveGlyph,
  OvertimeBoltGlyph,
  PausedBadgeGlyph,
  SteamingCoffeeGlyph,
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
  const [phasePulseKey, setPhasePulseKey] = useState(0);

  const settingsRef = useRef<AppSettings | null>(null);
  settingsRef.current = settings;
  const prevPhaseRef = useRef<TimerPhase | null>(null);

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

  // Trigger a subtle radial liquid sheen pulse on phase changes
  useEffect(() => {
    if (prevPhaseRef.current !== null && prevPhaseRef.current !== phase) {
      setPhasePulseKey((k) => k + 1);
    }
    prevPhaseRef.current = phase;
  }, [phase]);

  const isDormant = phase === "idle";
  const isOvertime = phase === "overtimeFocus";
  const isBreak = phase === "runningBreak";
  const isPaused = phase === "paused";
  const isAway = phase === "awayPrompt";
  const isFocus = phase === "runningFocus";
  const isExpanded = isHovered || popoverOpen;
  const isDistracted = isFocus && snapshot?.currentAppClassification === "distracting";
  const dimmed = snapshot?.fullscreenDimmed ?? false;

  // Target pill geometry synced cleanly with Rust cursor hit-testing
  const { width: targetWidth, height: targetHeight } = (() => {
    if (isDormant) {
      if (isHovered) return { width: 156, height: 38 };
      if (popoverOpen) return { width: 116, height: 38 };
      return { width: 38, height: 38 };
    }
    if (isOvertime) {
      return isExpanded ? { width: 266, height: 40 } : { width: 188, height: 38 };
    }
    if (isBreak) {
      return isExpanded ? { width: 250, height: 40 } : { width: 178, height: 38 };
    }
    if (isPaused || isAway) {
      return isExpanded ? { width: 236, height: 40 } : { width: 172, height: 38 };
    }
    // runningFocus
    return isExpanded ? { width: 242, height: 40 } : { width: 178, height: 38 };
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

  const roundsTotal = Math.min(6, Math.max(1, snapshot?.roundsBeforeLong ?? 4));
  const roundIdx = snapshot?.roundIndex ?? 1;

  const breakTone: "short" | "long" = snapshot?.kind === "long_break" ? "long" : "short";

  const clockColorClass = (() => {
    if (isOvertime) return "text-[#FDE68A]";
    if (isBreak) return breakTone === "long" ? "text-[#7DD3FC]" : "text-[#BAE6FD]";
    if (isPaused) return "text-zinc-300";
    if (isAway) return "text-amber-200";
    if (isDistracted) return "text-[#FDA4AF]";
    if (snapshot?.mode === "free") return "text-[#C7D2FE]";
    return "text-[#6EE7B7]";
  })();

  const accentFlashColor = (() => {
    if (isOvertime) return "rgba(251, 191, 36, 0.24)";
    if (isBreak) return "rgba(56, 189, 248, 0.22)";
    if (isFocus) return snapshot?.mode === "free" ? "rgba(129, 140, 248, 0.24)" : "rgba(52, 211, 153, 0.22)";
    return "rgba(129, 140, 248, 0.2)";
  })();

  const borderTintStyle = (() => {
    if (isDistracted) return { borderColor: "rgba(248, 113, 113, 0.48)" };
    if (isOvertime) return { borderColor: "rgba(245, 185, 66, 0.38)" };
    if (isAway) return { borderColor: "rgba(245, 185, 66, 0.34)" };
    if (isBreak) return { borderColor: "rgba(56, 189, 248, 0.34)" };
    if (isFocus && snapshot?.mode === "free") return { borderColor: "rgba(165, 180, 252, 0.36)" };
    if (isFocus) return { borderColor: "rgba(52, 211, 153, 0.34)" };
    if (isPaused) return { borderColor: "rgba(255, 255, 255, 0.22)" };
    return undefined;
  })();

  const viewKey = (() => {
    if (isDormant) {
      if (isHovered) return "dormant-hover";
      if (popoverOpen) return "dormant-open";
      return "dormant-orb";
    }
    if (isOvertime) return "overtime";
    if (isBreak) return "break";
    if (isAway) return "away";
    if (isPaused) return "paused";
    return "focus";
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
        initial: { opacity: 0, scale: 0.92, filter: "blur(2.5px)" },
        animate: {
          opacity: 1,
          scale: 1,
          filter: "blur(0px)",
          transition: { duration: 0.19, ease: EASE_OUT_CUBIC },
        },
        exit: {
          opacity: 0,
          scale: 0.92,
          filter: "blur(2.5px)",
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
        initial: { opacity: 0, x: 6, filter: "blur(2.5px)" },
        animate: {
          opacity: 1,
          x: 0,
          filter: "blur(0px)",
          transition: { duration: 0.18, ease: EASE_OUT_CUBIC },
        },
        exit: {
          opacity: 0,
          x: 6,
          filter: "blur(2.5px)",
          transition: { duration: 0.12, ease: EASE_OUT_CUBIC },
        },
      };

  return (
    <MotionConfig reducedMotion="user">
      <div
        onContextMenu={(e) => e.preventDefault()}
        className={`w-full h-full pt-[10px] flex flex-col items-center justify-start overflow-visible transition-opacity duration-200 ${
          dimmed ? "opacity-35 hover:opacity-100 pill-ambient-dimmed" : "opacity-100"
        }`}
      >
        {/* Main Obsidian Dynamic Island */}
        <motion.div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => void finishPointer(e, false)}
          onPointerCancel={(e) => void finishPointer(e, true)}
          animate={{
            width: targetWidth,
            height: targetHeight,
            borderRadius: targetRadius,
            y: isDragging ? -1.5 : 0,
          }}
          whileTap={{ scale: 0.96 }}
          transition={pillTransition}
          style={borderTintStyle}
          title={isDormant ? "Open Locus (Ctrl+Alt+L)" : "Toggle Locus panel (Ctrl+Alt+L)"}
          className={`relative pill-island flex items-center justify-between overflow-hidden select-none ${
            isDragging ? "cursor-grabbing" : "cursor-pointer"
          } ${isHovered || popoverOpen ? "pill-island-elevated" : ""} ${
            targetWidth <= 42 ? "px-0 justify-center" : "pl-3 pr-2"
          }`}
        >
        {/* Phase transition ambient bloom */}
        <AnimatePresence>
          {phasePulseKey > 0 && !reducedMotion && (
            <motion.span
              key={`flash-${phasePulseKey}`}
              initial={{ opacity: 0.65 }}
              animate={{ opacity: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.45, ease: EASE_OUT_CUBIC }}
              style={{
                background: `radial-gradient(ellipse at 50% 0%, ${accentFlashColor} 0%, transparent 72%)`,
              }}
              className="pointer-events-none absolute inset-0"
            />
          )}
        </AnimatePresence>

        {/* Internal Content Morph */}
        <AnimatePresence mode="popLayout" initial={false}>
          {viewKey === "dormant-orb" && (
            <motion.div
              key="dormant-orb"
              initial={contentMotion.initial}
              animate={contentMotion.animate}
              exit={contentMotion.exit}
              className="w-full h-full flex items-center justify-center"
            >
              <DormantOrbCore />
            </motion.div>
          )}

          {viewKey === "dormant-open" && (
            <motion.div
              key="dormant-open"
              initial={contentMotion.initial}
              animate={contentMotion.animate}
              exit={contentMotion.exit}
              className="w-full flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2 min-w-0">
                <DormantOrbCore active />
                <span className="text-[12.5px] font-medium tracking-tight text-white/85">
                  {presetLabel}
                </span>
              </div>
              <span className="w-[22px] h-[22px] rounded-full bg-white/[0.1] flex items-center justify-center text-white/85 shrink-0">
                <ChevronDown aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 rotate-180" />
              </span>
            </motion.div>
          )}

          {viewKey === "dormant-hover" && (
            <motion.div
              key="dormant-hover"
              initial={contentMotion.initial}
              animate={contentMotion.animate}
              exit={contentMotion.exit}
              className="w-full flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2 min-w-0">
                <DormantOrbCore active />
                <RollingDigits
                  value={presetLabel}
                  direction="up"
                  className="text-[13px] font-medium tracking-tight text-white/90"
                />
              </div>

              <button
                type="button"
                data-no-drag="true"
                aria-label="Start focus"
                onClick={(e) => void handleStartFocus(e)}
                title="Start focus"
                className="btn-press-icon w-[24px] h-[24px] rounded-full bg-white hover:bg-zinc-200 text-[#050507] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Play aria-hidden="true" strokeWidth={1.75} className="w-3 h-3 fill-current translate-x-[0.5px]" />
              </button>
            </motion.div>
          )}

          {viewKey !== "dormant-orb" &&
            viewKey !== "dormant-open" &&
            viewKey !== "dormant-hover" && (
              <motion.div
                key={viewKey}
                initial={contentMotion.initial}
                animate={contentMotion.animate}
                exit={contentMotion.exit}
                className="w-full flex items-center justify-between gap-2 min-w-0"
              >
                {/* Left Morphing Micro-Glyph + Optional Round Pips */}
                <div className="flex items-center gap-2 min-w-0 shrink-0">
                  {isFocus && snapshot?.mode === "free" && <FocusWaveGlyph calm={!isExpanded} />}
                  {isFocus && snapshot?.mode !== "free" && (
                    <FocusRingGlyph progress={focusProgress} distracted={isDistracted} />
                  )}
                  {isOvertime && <OvertimeBoltGlyph />}
                  {isBreak && <SteamingCoffeeGlyph tone={breakTone} />}
                  {isPaused && <PausedBadgeGlyph />}
                  {isAway && <AwayBeaconGlyph />}

                  {isFocus && snapshot?.mode === "pomodoro" && isExpanded && (
                    <motion.div
                      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                      className="flex items-center gap-[3.5px] pl-0.5"
                    >
                      {Array.from({ length: roundsTotal }).map((_, i) => {
                        const filled = i + 1 <= roundIdx;
                        return (
                          <span
                            key={i}
                            className={`w-[4px] h-[4px] rounded-full transition-colors duration-300 ${
                              filled
                                ? isDistracted
                                  ? "bg-rose-300"
                                  : "bg-emerald-300"
                                : "bg-white/22"
                            }`}
                          />
                        );
                      })}
                    </motion.div>
                  )}
                </div>

                {/* Right Counter + Hover/Open Action Cluster */}
                <div className="flex items-center gap-2 min-w-0 shrink-0">
                  {isAway ? (
                    <span className="text-[13px] font-medium tracking-tight text-amber-200 select-none">
                      Away
                    </span>
                  ) : (
                    <RollingDigits
                      value={clockStr}
                      direction={countDirection}
                      className={`text-[14px] font-medium tracking-tight ${clockColorClass}`}
                    />
                  )}

                  <AnimatePresence initial={false}>
                    {isExpanded && (
                      <motion.div
                        key="controls"
                        initial={controlsMotion.initial}
                        animate={controlsMotion.animate}
                        exit={controlsMotion.exit}
                        className="flex items-center gap-1 shrink-0"
                      >
                        <span className="w-[1px] h-3.5 bg-white/15 mr-0.5" />

                        {isOvertime && (
                          <button
                            type="button"
                            data-no-drag="true"
                            aria-label="Take break now"
                            onClick={(e) => void handleBreakNow(e)}
                            title="Take break now"
                            className="btn-press-icon w-[24px] h-[24px] rounded-full flex items-center justify-center text-amber-200 hover:text-amber-100 hover:bg-white/14 cursor-pointer"
                          >
                            <Coffee aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {isBreak && (
                          <button
                            type="button"
                            data-no-drag="true"
                            aria-label="Skip break"
                            onClick={(e) => void handleSkipBreak(e)}
                            title="Skip break"
                            className="btn-press-icon w-[24px] h-[24px] rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/14 cursor-pointer"
                          >
                            <SkipForward aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {!isAway && (
                          <button
                            type="button"
                            data-no-drag="true"
                            aria-label={isPaused ? "Resume" : "Pause"}
                            onClick={(e) => void handleTogglePause(e)}
                            title={isPaused ? "Resume" : "Pause"}
                            className="btn-press-icon w-[24px] h-[24px] rounded-full flex items-center justify-center text-white/90 hover:text-white hover:bg-white/14 cursor-pointer"
                          >
                            {isPaused ? (
                              <Play aria-hidden="true" strokeWidth={1.75} className="w-3 h-3 fill-current translate-x-[0.5px]" />
                            ) : (
                              <Pause aria-hidden="true" strokeWidth={1.75} className="w-3 h-3 fill-current" />
                            )}
                          </button>
                        )}

                        <span className="w-[22px] h-[22px] rounded-full bg-white/[0.11] hover:bg-white/[0.2] flex items-center justify-center text-white/90 transition-colors">
                          <span
                            style={{ transform: popoverOpen ? "rotate(180deg)" : "rotate(0deg)" }}
                            className="inline-flex items-center justify-center transition-transform duration-200 ease-[var(--ease-out)]"
                          >
                            <ChevronDown aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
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

      {/* Detached Floating Ambient Shadow */}
      <motion.div
        animate={{
          width: Math.round(targetWidth * 0.78),
          height: 11,
          opacity: isDragging ? 0.6 : targetWidth <= 42 ? 0.72 : 0.88,
          y: isDragging ? 2 : 0,
        }}
        transition={pillTransition}
        className="pill-ambient-shadow pointer-events-none mt-[5px] rounded-full"
      />
    </div>
    </MotionConfig>
  );
}
