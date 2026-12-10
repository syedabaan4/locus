import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Check,
  ChevronDown,
  CloudFog,
  Coffee,
  Pause,
  Play,
  Settings,
  SkipForward,
  Smile,
  Square,
  Zap,
} from "lucide-react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import { FocusGlyph } from "../../components/ui/FocusGlyph";
import { Tooltip } from "../../components/ui/Tooltip";
import {
  api,
  onActivityChanged,
  onPopoverVisibility,
  onSettingsChanged,
  onTasksChanged,
} from "../../lib/api";
import { formatClock, formatDuration } from "../../lib/format";
import type {
  AppSettings,
  Preset,
  TaskItem,
  TodayActivitySummary,
} from "../../lib/types";
import { useTimerStore } from "../../stores/useTimerStore";
import { PulseTab } from "./PulseTab";
import { SessionTab } from "./SessionTab";
import { TasksTab } from "./TasksTab";

type PopoverTab = "session" | "tasks" | "analytics";
const EASE_OUT_CUBIC = [0.23, 1, 0.32, 1] as const;

export function PopoverApp() {
  const reducedMotion = useReducedMotion();
  const { snapshot, init, setSnapshot } = useTimerStore();
  const [tab, setTab] = useState<PopoverTab>("session");
  const [presets, setPresets] = useState<Preset[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [activity, setActivity] = useState<TodayActivitySummary | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [popoverVisible, setPopoverVisible] = useState(false);
  const [popoverInstant, setPopoverInstant] = useState(false);
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [customFocusMin, setCustomFocusMin] = useState("40");
  const [customBreakMin, setCustomBreakMin] = useState("8");
  const [customError, setCustomError] = useState<{
    field: "focus" | "break";
    message: string;
  } | null>(null);
  const [liveStatus, setLiveStatus] = useState("");

  const modeMenuRef = useRef<HTMLDivElement | null>(null);
  const modeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const modeItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const customFocusInputRef = useRef<HTMLInputElement | null>(null);
  const customBreakInputRef = useRef<HTMLInputElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const modeMenuOpenRef = useRef(false);
  modeMenuOpenRef.current = modeMenuOpen;
  const customFormOpenRef = useRef(false);
  customFormOpenRef.current = customFormOpen;
  const visibilityEventSeenRef = useRef(false);

  const reloadAll = useCallback(async () => {
    const [p, t, act, s] = await Promise.all([
      api.listPresets(),
      api.getTasks(),
      api.getTodayActivity(),
      api.fetchSettings(),
    ]);
    setPresets(p);
    setTasks(t);
    setActivity(act);
    setSettings(s);
  }, []);

  const phase = snapshot?.phase ?? "idle";
  const isIdle = phase === "idle";
  const isOvertime = phase === "overtimeFocus";
  const isBreak = phase === "runningBreak" || (snapshot?.kind !== "focus" && phase === "paused");
  const isPaused = phase === "paused";
  const isAway = phase === "awayPrompt";

  const timerActionRef = useRef({
    isIdle,
    isAway,
    presetId: snapshot?.presetId ?? null,
    activeTaskId: snapshot?.activeTaskId ?? null,
    customItemIndex: presets.length,
  });
  timerActionRef.current = {
    isIdle,
    isAway,
    presetId: snapshot?.presetId ?? null,
    activeTaskId: snapshot?.activeTaskId ?? null,
    customItemIndex: presets.length,
  };

  useEffect(() => {
    let unTimer: (() => void) | undefined;
    let unTasks: (() => void) | undefined;
    let unAct: (() => void) | undefined;
    let unSet: (() => void) | undefined;
    let unVis: (() => void) | undefined;

    void init().then((fn) => {
      unTimer = fn;
    });
    void reloadAll();

    void onTasksChanged(() => {
      void api.getTasks().then(setTasks);
    }).then((fn) => {
      unTasks = fn;
    });

    void onActivityChanged(() => {
      void api.getTodayActivity().then(setActivity);
    }).then((fn) => {
      unAct = fn;
    });

    void onSettingsChanged((s) => {
      setSettings(s);
    }).then((fn) => {
      unSet = fn;
    });

    void onPopoverVisibility((ev) => {
      visibilityEventSeenRef.current = true;
      setPopoverVisible(ev.open);
      setPopoverInstant(ev.instant);
      if (!ev.open) {
        setModeMenuOpen(false);
        setCustomFormOpen(false);
        setCustomError(null);
      }
    }).then((fn) => {
      unVis = fn;
    });

    void getCurrentWindow()
      .isVisible()
      .then((vis) => {
        if (!visibilityEventSeenRef.current && vis) {
          setPopoverVisible(true);
        }
      })
      .catch(() => {
        // Fallback if window visibility query is unavailable
      });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (customFormOpenRef.current) {
          e.preventDefault();
          setCustomFormOpen(false);
          setCustomError(null);
          requestAnimationFrame(() =>
            modeItemRefs.current[timerActionRef.current.customItemIndex]?.focus(),
          );
          return;
        }
        if (modeMenuOpenRef.current) {
          e.preventDefault();
          setModeMenuOpen(false);
          setCustomFormOpen(false);
          requestAnimationFrame(() => modeTriggerRef.current?.focus());
          return;
        }
        void api.hidePopover();
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      const inEditable = Boolean(
        active &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.tagName === "SELECT" ||
            active.isContentEditable),
      );
      if (inEditable) return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && e.key === ",") {
        e.preventDefault();
        void api.openDashboard("settings");
        return;
      }
      if (mod && !e.altKey && e.key === "1") {
        e.preventDefault();
        setTab("session");
        return;
      }
      if (mod && !e.altKey && e.key === "2") {
        e.preventDefault();
        setTab("tasks");
        return;
      }
      if (mod && !e.altKey && e.key === "3") {
        e.preventDefault();
        setTab("analytics");
        return;
      }

      if (
        (e.code === "Space" || e.key === " ") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !modeMenuOpenRef.current &&
        !customFormOpenRef.current
      ) {
        const isInteractiveControl = Boolean(
          active?.closest(
            'button, a, [role="tab"], [role="switch"], [role="menuitem"], [role="menuitemradio"]',
          ),
        );
        if (isInteractiveControl) return;
        const { isIdle: idleNow, isAway: awayNow, presetId, activeTaskId } = timerActionRef.current;
        if (awayNow) return;
        e.preventDefault();
        if (idleNow) {
          void api.startFocus(presetId, activeTaskId).then(setSnapshot);
        } else {
          void api.togglePause().then(setSnapshot);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      unTimer?.();
      unTasks?.();
      unAct?.();
      unSet?.();
      unVis?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [init, reloadAll, setSnapshot]);

  useEffect(() => {
    if (!modeMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
        setCustomFormOpen(false);
        setCustomError(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [modeMenuOpen]);

  useEffect(() => {
    if (!modeMenuOpen || customFormOpen) return;
    const activeIdx = presets.findIndex((p) => p.id === snapshot?.presetId);
    const targetIdx = activeIdx >= 0 ? activeIdx : 0;
    const raf = requestAnimationFrame(() => modeItemRefs.current[targetIdx]?.focus());
    return () => cancelAnimationFrame(raf);
  }, [modeMenuOpen, customFormOpen, presets, snapshot?.presetId]);

  useEffect(() => {
    if (!customFormOpen) return;
    const raf = requestAnimationFrame(() => customFocusInputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [customFormOpen]);

  const displaySeconds = isOvertime
    ? (snapshot?.overtimeSec ?? 0)
    : snapshot?.remainingSec !== null && snapshot?.remainingSec !== undefined
      ? snapshot.remainingSec
      : (snapshot?.elapsedSec ?? 0);

  const { mins, secs } = formatClock(displaySeconds);
  const activeTasks = tasks.filter((t) => t.status === "today" || t.status === "backlog");

  const handleSelectPreset = async (presetId: string) => {
    const chosen = presets.find((p) => p.id === presetId);
    const next = await api.selectPreset(presetId);
    setSnapshot(next);
    setModeMenuOpen(false);
    setCustomFormOpen(false);
    setCustomError(null);
    if (chosen) {
      setLiveStatus(`Switched focus cadence to ${chosen.mode === "free" ? "Free focus" : chosen.name}`);
    }
    requestAnimationFrame(() => modeTriggerRef.current?.focus());
  };

  const handleSaveCustomPreset = async (e: React.FormEvent) => {
    e.preventDefault();
    const fVal = Number(customFocusMin);
    const bVal = Number(customBreakMin);

    if (!Number.isFinite(fVal) || fVal < 5 || fVal > 180) {
      setCustomError({
        field: "focus",
        message: "Focus length must be 5 to 180 minutes.",
      });
      customFocusInputRef.current?.focus();
      return;
    }

    if (!Number.isFinite(bVal) || bVal < 1 || bVal > 60) {
      setCustomError({
        field: "break",
        message: "Break length must be 1 to 60 minutes.",
      });
      customBreakInputRef.current?.focus();
      return;
    }

    setCustomError(null);
    const fMin = Math.round(fVal);
    const bMin = Math.round(bVal);
    const saved = await api.savePreset({
      id: "",
      name: `${fMin} min focus, ${bMin} break`,
      mode: "pomodoro",
      focusSec: fMin * 60,
      shortBreakSec: bMin * 60,
      longBreakSec: Math.min(45, bMin * 2) * 60,
      roundsBeforeLong: 4,
      allowOvertime: true,
      isDefault: false,
      sortOrder: presets.length,
    });
    const list = await api.listPresets();
    setPresets(list);
    const next = await api.selectPreset(saved.id);
    setSnapshot(next);
    setCustomFormOpen(false);
    setModeMenuOpen(false);
    setLiveStatus(`Switched focus cadence to ${fMin} minutes focus, ${bMin} minutes break`);
    requestAnimationFrame(() => modeTriggerRef.current?.focus());
  };

  const handleModeMenuKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const total = presets.length + 1;
    let nextIdx: number | null = null;
    if (e.key === "ArrowDown") nextIdx = (idx + 1) % total;
    else if (e.key === "ArrowUp") nextIdx = (idx - 1 + total) % total;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = total - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      modeItemRefs.current[nextIdx]?.focus();
    }
  };

  const roundsTotal = Math.max(1, snapshot?.roundsBeforeLong ?? 4);
  const roundIdx = snapshot?.roundIndex ?? 1;
  const completedRounds = Math.max(0, roundIdx - 1);
  const roundProgress = (() => {
    if (isIdle || isBreak) return 0;
    const planned = snapshot?.plannedSec;
    if (!planned || planned <= 0) return 0;
    return Math.min(1, (snapshot?.elapsedSec ?? 0) / planned);
  })();

  const modeBadgeLabel = (() => {
    if (snapshot?.mode === "free") return "Free focus";
    if (isBreak) return snapshot?.kind === "long_break" ? "Long break" : "Short break";
    return `Focus · Round ${roundIdx} of ${roundsTotal}`;
  })();

  const heroControlKey = isIdle
    ? "idle"
    : isOvertime
      ? "overtime"
      : isBreak && !isPaused
        ? "break"
        : "running";

  const heroBtnMotion = reducedMotion
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: { duration: 0.12, ease: EASE_OUT_CUBIC } },
        exit: { opacity: 0, transition: { duration: 0.09, ease: EASE_OUT_CUBIC } },
      }
    : {
        initial: { opacity: 0, scale: 0.95, filter: "blur(2px)" },
        animate: {
          opacity: 1,
          scale: 1,
          filter: "blur(0px)",
          transition: { duration: 0.18, ease: EASE_OUT_CUBIC },
        },
        exit: {
          opacity: 0,
          scale: 0.95,
          filter: "blur(2px)",
          transition: { duration: 0.12, ease: EASE_OUT_CUBIC },
        },
      };

  const tabItems: ReadonlyArray<readonly [PopoverTab, string]> = [
    ["session", "Session"],
    ["tasks", "Tasks"],
    ["analytics", "Analytics"],
  ];
  const activeTabIdx = Math.max(
    0,
    tabItems.findIndex(([k]) => k === tab),
  );
  const leftClipPct = activeTabIdx * (100 / 3);
  const rightClipPct = (2 - activeTabIdx) * (100 / 3);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const len = tabItems.length;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % len;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + len) % len;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = len - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      setTab(tabItems[nextIdx][0]);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="w-full h-full pt-[10px] flex justify-center items-start bg-transparent">
        <div
          data-open={popoverVisible ? "true" : "false"}
          data-instant={popoverInstant ? "true" : "false"}
          className="popover-surface relative flex flex-col items-center"
        >
          {/* Top anchor bridge connecting Popover to Pill */}
          <div
            aria-hidden="true"
            className="-mb-[1px] w-2.5 h-[5px] rounded-t-full bg-[#3a3a3e]/95 border-t border-x border-white/[0.16] z-40"
          />
          <div className="w-[400px] h-[528px] rounded-[26px] popover-glass flex flex-col overflow-hidden relative">
            <div role="status" aria-live="polite" className="sr-only">
              {liveStatus}
            </div>

            {/* 1. Header Bar */}
            <header className="px-6 pt-5 pb-3 flex items-center justify-between gap-2 relative z-30">
              <div className="relative" ref={modeMenuRef}>
                <button
                  ref={modeTriggerRef}
                  type="button"
                  onClick={() => {
                    setModeMenuOpen((v) => !v);
                    if (modeMenuOpen) {
                      setCustomFormOpen(false);
                      setCustomError(null);
                    }
                  }}
                  aria-expanded={modeMenuOpen}
                  aria-haspopup="menu"
                  className="btn-press px-3.5 py-1.5 rounded-full bg-white/[0.12] hover:bg-white/[0.18] flex items-center gap-2 text-[13.5px] font-medium text-white cursor-pointer"
                >
                  {isBreak ? (
                    <Coffee
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className="w-3.5 h-3.5 text-[var(--color-status-break)]"
                    />
                  ) : (
                    <FocusGlyph
                      className={`w-3.5 h-3.5 ${
                        snapshot?.mode === "free"
                          ? "text-[var(--color-status-free)]"
                          : "text-white/95"
                      }`}
                    />
                  )}
                  <span>{modeBadgeLabel}</span>
                  <ChevronDown
                    aria-hidden="true"
                    strokeWidth={1.75}
                    style={{
                      transform: modeMenuOpen ? "rotate(180deg)" : "rotate(0deg)",
                      transition: "transform 180ms var(--ease-out)",
                    }}
                    className="w-3.5 h-3.5 text-white/65"
                  />
                </button>

                {modeMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Focus cadence presets"
                    style={{
                      transformOrigin: "top left",
                      ["--menu-offset-y" as string]: "-4px",
                    }}
                    className="menu-surface absolute left-0 mt-2 w-[258px] rounded-[18px] dropdown-glass p-1.5 z-50"
                  >
                    {presets.map((p, idx) => {
                      const active = p.id === snapshot?.presetId;
                      return (
                        <button
                          key={p.id}
                          ref={(el) => {
                            modeItemRefs.current[idx] = el;
                          }}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onKeyDown={(e) => handleModeMenuKeyDown(e, idx)}
                          onClick={() => void handleSelectPreset(p.id)}
                          className="btn-press w-full px-3 py-2.5 rounded-[12px] text-left text-[13.5px] flex items-center justify-between hover:bg-white/[0.08] text-white/90 cursor-pointer"
                        >
                          <span>{p.mode === "free" ? "Free focus" : p.name}</span>
                          {active && <Check aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 text-white" />}
                        </button>
                      );
                    })}
                    <div role="separator" className="my-1.5 border-t border-white/[0.09]" />
                    {!customFormOpen ? (
                      <button
                        ref={(el) => {
                          modeItemRefs.current[presets.length] = el;
                        }}
                        type="button"
                        role="menuitem"
                        onKeyDown={(e) => handleModeMenuKeyDown(e, presets.length)}
                        onClick={() => {
                          setCustomError(null);
                          setCustomFormOpen(true);
                        }}
                        className="btn-press w-full px-3 py-2.5 rounded-[12px] text-left text-[13.5px] text-white/90 hover:bg-white/[0.08] cursor-pointer"
                      >
                        Custom cadence…
                      </button>
                    ) : (
                      <form onSubmit={handleSaveCustomPreset} noValidate className="p-2 space-y-2.5">
                        <div className="grid grid-cols-2 gap-2">
                          <label className="text-[11px] text-[var(--color-text-secondary)]">
                            Focus (m)
                            <input
                              ref={customFocusInputRef}
                              type="number"
                              min={5}
                              max={180}
                              value={customFocusMin}
                              onChange={(e) => {
                                setCustomFocusMin(e.target.value);
                                if (customError?.field === "focus") setCustomError(null);
                              }}
                              aria-invalid={customError?.field === "focus" ? "true" : undefined}
                              aria-describedby={customError ? "locus-custom-cadence-error" : undefined}
                              className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-white/[0.06] border border-[var(--color-border-control)] text-white text-xs outline-none focus:border-white/60 transition-colors duration-150"
                            />
                          </label>
                          <label className="text-[11px] text-[var(--color-text-secondary)]">
                            Break (m)
                            <input
                              ref={customBreakInputRef}
                              type="number"
                              min={1}
                              max={60}
                              value={customBreakMin}
                              onChange={(e) => {
                                setCustomBreakMin(e.target.value);
                                if (customError?.field === "break") setCustomError(null);
                              }}
                              aria-invalid={customError?.field === "break" ? "true" : undefined}
                              aria-describedby={customError ? "locus-custom-cadence-error" : undefined}
                              className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-white/[0.06] border border-[var(--color-border-control)] text-white text-xs outline-none focus:border-white/60 transition-colors duration-150"
                            />
                          </label>
                        </div>
                        {customError && (
                          <p
                            id="locus-custom-cadence-error"
                            role="alert"
                            className="text-[11px] text-[var(--color-status-distracting)] leading-snug"
                          >
                            {customError.message}
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setCustomFormOpen(false);
                              setCustomError(null);
                              requestAnimationFrame(() =>
                                modeItemRefs.current[presets.length]?.focus(),
                              );
                            }}
                            className="btn-press flex-1 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white/90 text-xs cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="btn-press flex-1 py-1.5 rounded-lg bg-white hover:bg-zinc-200 text-[#141416] font-semibold text-xs cursor-pointer"
                          >
                            Apply
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>

              <Tooltip content="Settings & rules" shortcut="Ctrl+," side="bottom" align="right">
                <button
                  type="button"
                  aria-label="Settings & rules"
                  onClick={() => void api.openDashboard("settings")}
                  className="btn-press-icon w-8 h-8 rounded-full bg-white/[0.08] hover:bg-white/[0.16] flex items-center justify-center text-white/80 hover:text-white cursor-pointer"
                >
                  <Settings aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                </button>
              </Tooltip>
            </header>

            <main className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <h1 className="sr-only">Locus focus timer</h1>

              {/* 2. Hero Timer Row */}
              <div className="px-6 pt-3 pb-4 flex items-center justify-between gap-2">
                <div dir="ltr" className="flex items-baseline tabular-nums select-none">
                  {isOvertime && (
                    <span className="text-[36px] leading-none font-semibold text-amber-300 mr-0.5">+</span>
                  )}
                  <span
                    className={`text-[54px] leading-none font-semibold tracking-[-0.03em] transition-colors duration-200 ${
                      isOvertime
                        ? "text-amber-300"
                        : isBreak
                          ? "text-[#7DD3FC]"
                          : snapshot?.mode === "free"
                            ? "text-[#C7D2FE]"
                            : "text-white"
                    }`}
                  >
                    {mins}
                  </span>
                  <span
                    className={`text-[28px] leading-none font-normal tracking-[-0.01em] ml-0.5 transition-colors duration-200 ${
                      isOvertime
                        ? "text-amber-300/75"
                        : isBreak
                          ? "text-[#7DD3FC]/75"
                          : snapshot?.mode === "free"
                            ? "text-[#C7D2FE]/75"
                            : "text-[var(--color-text-secondary)]"
                    }`}
                  >
                    :{secs}
                  </span>
                </div>

                <div className="flex items-center gap-2.5">
                  {!isAway && (
                    <AnimatePresence mode="popLayout" initial={false}>
                      {isIdle ? (
                        <motion.div
                          key="hero-idle"
                          initial={heroBtnMotion.initial}
                          animate={heroBtnMotion.animate}
                          exit={heroBtnMotion.exit}
                        >
                          <button
                            type="button"
                            onClick={async () => {
                              const next = await api.startFocus(
                                snapshot?.presetId,
                                snapshot?.activeTaskId,
                              );
                              setSnapshot(next);
                            }}
                            className="btn-press h-11 pl-4 pr-5 rounded-full bg-white hover:bg-zinc-200 text-[#141416] font-semibold text-[14px] flex items-center gap-2 shadow-lg cursor-pointer"
                          >
                            <Play aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
                            <span>Start focus</span>
                          </button>
                        </motion.div>
                      ) : (
                        <motion.div
                          key={`hero-${heroControlKey}`}
                          initial={heroBtnMotion.initial}
                          animate={heroBtnMotion.animate}
                          exit={heroBtnMotion.exit}
                          className="flex items-center gap-2.5"
                        >
                          {isOvertime ? (
                            <button
                              type="button"
                              onClick={async () => {
                                const next = await api.startBreakNow();
                                setSnapshot(next);
                              }}
                              className="btn-press h-11 pl-3.5 pr-4 rounded-full bg-amber-300 hover:bg-amber-200 text-[#141416] font-semibold text-[13.5px] flex items-center gap-1.5 cursor-pointer"
                            >
                              <Coffee aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                              <span>Break</span>
                            </button>
                          ) : isBreak && !isPaused ? (
                            <button
                              type="button"
                              onClick={async () => {
                                const next = await api.skipBreak();
                                setSnapshot(next);
                              }}
                              className="btn-press h-11 pl-3.5 pr-4 rounded-full bg-white/[0.09] hover:bg-white/[0.16] border border-white/[0.08] text-white text-[13.5px] font-medium flex items-center gap-1.5 cursor-pointer"
                            >
                              <SkipForward aria-hidden="true" strokeWidth={1.75} className="w-4 h-4" />
                              <span>Skip</span>
                            </button>
                          ) : (
                            <Tooltip content={isPaused ? "Resume focus" : "Pause focus"} side="bottom">
                              <button
                                type="button"
                                aria-label={isPaused ? "Resume focus" : "Pause focus"}
                                onClick={async () => {
                                  const next = await api.togglePause();
                                  setSnapshot(next);
                                }}
                                className="btn-press-icon w-11 h-11 rounded-full bg-white/[0.09] hover:bg-white/[0.16] border border-white/[0.08] flex items-center justify-center text-white cursor-pointer"
                              >
                                {isPaused ? (
                                  <Play aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 fill-current translate-x-[0.5px]" />
                                ) : (
                                  <Pause aria-hidden="true" strokeWidth={1.75} className="w-4 h-4 fill-current" />
                                )}
                              </button>
                            </Tooltip>
                          )}

                          <button
                            type="button"
                            onClick={async () => {
                              const next = await api.stopTimer();
                              setSnapshot(next);
                              void reloadAll();
                            }}
                            className="btn-press h-11 pl-3.5 pr-4 rounded-full bg-white/[0.09] hover:bg-white/[0.16] border border-white/[0.08] text-white text-[14px] font-medium flex items-center gap-2 cursor-pointer"
                          >
                            <Square aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 fill-current" />
                            <span>Stop</span>
                          </button>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  )}
                </div>
              </div>

              {/* 3. Segmented Progress Row + Conditional Banners */}
              <div className="px-6 pb-5 space-y-2.5">
                {snapshot?.mode === "pomodoro" ? (
                  <>
                    <div className="flex items-center justify-between text-[13px] text-[var(--color-text-secondary)] gap-2">
                      <span className="flex items-center gap-1 min-w-0 truncate">
                        <span className="shrink-0 tabular-nums">
                          {completedRounds} of {roundsTotal} done
                        </span>
                        {snapshot?.activeTaskTitle && (
                          <Tooltip
                            content={snapshot.activeTaskTitle}
                            side="top"
                            wrapperClassName="inline-flex min-w-0"
                          >
                            <span className="truncate">· {snapshot.activeTaskTitle}</span>
                          </Tooltip>
                        )}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {isOvertime
                          ? "In overtime flow"
                          : isBreak
                            ? "Recovering"
                            : snapshot?.breakAtLocal
                              ? `Break at ${snapshot.breakAtLocal}`
                              : ""}
                      </span>
                    </div>

                    <div
                      role="progressbar"
                      aria-label="Focus round progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(
                        ((completedRounds + (isBreak ? 0 : roundProgress)) / roundsTotal) * 100,
                      )}
                      className="grid gap-1.5"
                      style={{ gridTemplateColumns: `repeat(${roundsTotal}, 1fr)` }}
                    >
                      {Array.from({ length: roundsTotal }).map((_, idx) => {
                        const rNum = idx + 1;
                        const fill =
                          rNum < roundIdx
                            ? 1
                            : rNum === roundIdx
                              ? isOvertime
                                ? 1
                                : Math.max(0, Math.min(1, roundProgress))
                              : 0;
                        return (
                          <div
                            key={idx}
                            className="h-[7px] rounded-full bg-white/[0.13] overflow-hidden"
                          >
                            <div
                              className={`w-full h-full rounded-full ${
                                isOvertime && rNum === roundIdx ? "bg-amber-300" : "bg-white"
                              }`}
                              style={{
                                transform: `scaleX(${fill.toFixed(4)})`,
                                transformOrigin: "left center",
                                transition: "transform 240ms var(--ease-out)",
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between text-[13px] text-[var(--color-text-secondary)] gap-2">
                    <span className="flex items-center gap-1 min-w-0 truncate">
                      <span className="shrink-0">Free focus</span>
                      {snapshot?.activeTaskTitle && (
                        <Tooltip
                          content={snapshot.activeTaskTitle}
                          side="top"
                          wrapperClassName="inline-flex min-w-0"
                        >
                          <span className="truncate">· {snapshot.activeTaskTitle}</span>
                        </Tooltip>
                      )}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {formatDuration(snapshot?.todayFocusSec ?? 0)} today
                    </span>
                  </div>
                )}

                {isAway && (
                  <div
                    role="region"
                    aria-label="Away recovery options"
                    className="p-2.5 rounded-[16px] bg-white/[0.06] border border-white/[0.12] space-y-2"
                  >
                    <div className="text-xs text-white/90 font-medium px-0.5">
                      You were away for {formatDuration(snapshot?.awaySec ?? 0)}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => setSnapshot(await api.resolveAway("keep_pre_lock"))}
                        className="btn-press flex-1 py-1.5 px-2 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[11px] text-white cursor-pointer"
                      >
                        End &amp; save
                      </button>
                      <button
                        type="button"
                        onClick={async () => setSnapshot(await api.resolveAway("count_offline"))}
                        className="btn-press flex-1 py-1.5 px-2 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[11px] text-white cursor-pointer"
                      >
                        Count away
                      </button>
                      <button
                        type="button"
                        onClick={async () => setSnapshot(await api.resolveAway("resume"))}
                        className="btn-press flex-1 py-1.5 px-2 rounded-full bg-white hover:bg-zinc-200 text-[11px] text-[#141416] font-semibold cursor-pointer"
                      >
                        Resume
                      </button>
                    </div>
                  </div>
                )}

                {snapshot?.showFeelPrompt && snapshot.lastFinishedSessionId && (
                  <div className="px-3 py-2 rounded-[16px] bg-white/[0.06] border border-white/[0.1] flex items-center justify-between gap-2">
                    <span className="text-[11px] text-white/80">How did that feel?</span>
                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          [3, Zap, "Flow"],
                          [2, Smile, "Steady"],
                          [1, CloudFog, "Scattered"],
                        ] as const
                      ).map(([val, Icon, label]) => (
                        <button
                          key={val}
                          type="button"
                          onClick={async () => {
                            await api.submitSubjectiveFeel(snapshot.lastFinishedSessionId!, val);
                            const fresh = await api.getTimerState();
                            setSnapshot(fresh);
                          }}
                          className="btn-press px-2 py-0.5 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-[11px] text-white flex items-center gap-1 cursor-pointer"
                        >
                          <Icon aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* 4. Equal-Width 3-Tab Switcher (Dual-layer CSS clip-path sweep) */}
              <div className="px-4 border-b border-white/[0.08] select-none">
                <div role="tablist" aria-label="Popover sections" className="relative grid grid-cols-3">
                  {tabItems.map(([key, label], idx) => {
                    const active = tab === key;
                    return (
                      <button
                        key={key}
                        id={`popover-tab-${key}`}
                        ref={(el) => {
                          tabRefs.current[idx] = el;
                        }}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        aria-controls={`popover-panel-${key}`}
                        tabIndex={active ? 0 : -1}
                        onKeyDown={(e) => handleTabKeyDown(e, idx)}
                        onClick={() => setTab(key)}
                        className="btn-press py-2.5 text-[13.5px] font-medium text-[var(--color-text-secondary)] hover:text-white rounded-t-xl cursor-pointer"
                      >
                        {label}
                      </button>
                    );
                  })}

                  <div
                    aria-hidden="true"
                    style={{
                      clipPath: `inset(0px ${rightClipPct.toFixed(3)}% 0px ${leftClipPct.toFixed(3)}% round 12px 12px 0px 0px)`,
                    }}
                    className="segmented-clip-layer pointer-events-none absolute inset-0 grid grid-cols-3"
                  >
                    {tabItems.map(([key, label]) => (
                      <span
                        key={key}
                        className="relative py-2.5 text-[13.5px] font-medium text-white bg-white/[0.08] rounded-t-xl text-center"
                      >
                        {label}
                        <span className="absolute bottom-0 inset-x-0 h-[2px] bg-white" />
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* 5. Tab Content */}
              <div
                role="tabpanel"
                id={`popover-panel-${tab}`}
                aria-labelledby={`popover-tab-${tab}`}
                className="scroll-edge-top flex-1 overflow-y-auto overscroll-contain px-6 py-4"
              >
                {tab === "session" && (
                  <SessionTab
                    activity={activity}
                    settings={settings}
                    tasks={activeTasks}
                    activeTaskId={snapshot?.activeTaskId ?? null}
                    activeTaskTitle={snapshot?.activeTaskTitle ?? null}
                    todayFocusSec={snapshot?.todayFocusSec ?? 0}
                    isIdle={isIdle}
                    onStartFocus={async () => {
                      const next = await api.startFocus(snapshot?.presetId, snapshot?.activeTaskId);
                      setSnapshot(next);
                    }}
                    onRefreshActivity={() => void api.getTodayActivity().then(setActivity)}
                    onSelectTask={async (taskId) => {
                      const next = await api.setActiveTask(taskId);
                      setSnapshot(next);
                    }}
                    onToggleTracking={async () => {
                      if (!settings) return;
                      const updated = await api.updateSettings({
                        ...settings,
                        appTrackingEnabled: !settings.appTrackingEnabled,
                      });
                      setSettings(updated);
                      setLiveStatus(
                        updated.appTrackingEnabled
                          ? "Resumed local app tracking"
                          : "Paused local app tracking",
                      );
                    }}
                  />
                )}
                {tab === "tasks" && (
                  <TasksTab
                    tasks={tasks}
                    activeTaskId={snapshot?.activeTaskId ?? null}
                    onTasksUpdated={() => void api.getTasks().then(setTasks)}
                    onStartTask={async (taskId) => {
                      const next = await api.startFocus(snapshot?.presetId, taskId);
                      setSnapshot(next);
                      setTab("session");
                    }}
                  />
                )}
                {tab === "analytics" && (
                  <PulseTab
                    onStartFocus={async () => {
                      const next = await api.startFocus(snapshot?.presetId, snapshot?.activeTaskId);
                      setSnapshot(next);
                      setTab("session");
                    }}
                  />
                )}
              </div>
            </main>
          </div>
        </div>
      </div>
    </MotionConfig>
  );
}
