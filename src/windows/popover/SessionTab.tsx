import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Eye, EyeOff, Laptop, Target } from "lucide-react";
import { ContextMenu, type ContextMenuItem } from "../../components/ui/ContextMenu";
import { EmptyState } from "../../components/ui/EmptyState";
import { Tooltip } from "../../components/ui/Tooltip";
import { api } from "../../lib/api";
import { formatDuration } from "../../lib/format";
import type {
  AppSettings,
  TaskItem,
  TodayActivitySummary,
  TodayAppBreakdown,
} from "../../lib/types";

interface SessionTabProps {
  activity: TodayActivitySummary | null;
  settings: AppSettings | null;
  tasks: TaskItem[];
  activeTaskId: string | null;
  activeTaskTitle: string | null;
  todayFocusSec: number;
  isIdle: boolean;
  onStartFocus: () => void;
  onRefreshActivity: () => void;
  onSelectTask: (taskId: string | null) => Promise<void>;
  onToggleTracking: () => void;
}

const NEXT_CLASS: Record<
  "focused" | "neutral" | "distracting",
  "focused" | "neutral" | "distracting"
> = {
  focused: "neutral",
  neutral: "distracting",
  distracting: "focused",
};

const HOVER_BADGE: Record<string, string> = {
  focused: "text-[var(--color-status-focus)] bg-[#34d399]/10 border-[#34d399]/25",
  neutral:
    "text-[var(--color-text-secondary)] bg-white/[0.06] border-[var(--color-border-control)]",
  distracting: "text-[var(--color-status-distracting)] bg-[#f87171]/10 border-[#f87171]/25",
};

export function SessionTab({
  activity,
  settings,
  tasks,
  activeTaskId,
  activeTaskTitle,
  todayFocusSec,
  isIdle,
  onStartFocus,
  onRefreshActivity,
  onSelectTask,
  onToggleTracking,
}: SessionTabProps) {
  const [taskPickerOpen, setTaskPickerOpen] = useState(false);
  const [appMenuState, setAppMenuState] = useState<{
    app: TodayAppBreakdown;
    x: number;
    y: number;
  } | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const pickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pickerItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!taskPickerOpen) return;
    const activeIdx =
      activeTaskId === null
        ? 0
        : Math.max(0, tasks.findIndex((t) => t.id === activeTaskId) + 1);
    const raf = requestAnimationFrame(() => pickerItemRefs.current[activeIdx]?.focus());
    return () => cancelAnimationFrame(raf);
  }, [taskPickerOpen, tasks, activeTaskId]);

  const closeAppMenu = useCallback(() => setAppMenuState(null), []);

  useEffect(() => {
    if (!taskPickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setTaskPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setTaskPickerOpen(false);
        requestAnimationFrame(() => pickerTriggerRef.current?.focus());
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [taskPickerOpen]);

  const trackingOn = settings?.appTrackingEnabled ?? true;
  const privacyModeOn = settings?.privacyMode ?? false;
  const totalTracked = activity?.totalTrackedSec ?? 0;
  const focusedPct = Math.round(activity?.focusedPct ?? 100);

  const focusedWidth =
    totalTracked > 0 ? ((activity?.focusedSec ?? 0) / totalTracked) * 100 : 100;
  const neutralWidth =
    totalTracked > 0 ? ((activity?.neutralSec ?? 0) / totalTracked) * 100 : 0;
  const distractingWidth =
    totalTracked > 0 ? ((activity?.distractingSec ?? 0) / totalTracked) * 100 : 0;

  const pickerCount = 1 + tasks.length;
  const handlePickerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowDown") nextIdx = (idx + 1) % pickerCount;
    else if (e.key === "ArrowUp") nextIdx = (idx - 1 + pickerCount) % pickerCount;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = pickerCount - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      pickerItemRefs.current[nextIdx]?.focus();
    }
  };

  const appMenuItems: ContextMenuItem[] = appMenuState
    ? (["focused", "neutral", "distracting"] as const).map((cls) => ({
        id: cls,
        label:
          cls === "focused"
            ? "Mark as Focused"
            : cls === "neutral"
              ? "Mark as Neutral"
              : "Mark as Distracting",
        checked: appMenuState.app.classification === cls,
        onSelect: () => {
          void api
            .reclassifyApp(appMenuState.app.appExe, appMenuState.app.appName, cls)
            .then(() => onRefreshActivity());
        },
      }))
    : [];

  return (
    <div className="flex flex-col justify-between min-h-full">
      <div className="space-y-3">
        {/* Focus Header */}
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-[21px] font-semibold tracking-[-0.02em] text-white tabular-nums">
            {totalTracked > 0
              ? `${focusedPct}% focused`
              : todayFocusSec > 0
                ? `${formatDuration(todayFocusSec)} focused`
                : "Ready to focus"}
          </div>

          <div className="flex items-center gap-1.5">
            {trackingOn && privacyModeOn && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-white/[0.06] text-[var(--color-text-muted)]">
                Titles hidden
              </span>
            )}
            <Tooltip
              content={
                trackingOn
                  ? privacyModeOn
                    ? "Pause app tracking (titles hidden)"
                    : "Pause app tracking"
                  : "Resume app tracking"
              }
              side="top"
              align="right"
            >
              <button
                type="button"
                aria-label={trackingOn ? "Pause app tracking" : "Resume app tracking"}
                onClick={onToggleTracking}
                className="btn-press-icon w-7 h-7 rounded-lg flex items-center justify-center text-[var(--color-text-muted)] hover:text-white hover:bg-white/[0.06] cursor-pointer"
              >
                {trackingOn ? (
                  <Eye aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                ) : (
                  <EyeOff aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                )}
              </button>
            </Tooltip>
            <span className="text-[13.5px] text-[var(--color-text-secondary)]">today</span>
          </div>
        </div>

        {/* Clean Ratio Bar */}
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={focusedPct}
          aria-label={`Today's focus split: ${focusedPct}% focused`}
          className="h-[7px] rounded-full bg-white/[0.1] overflow-hidden flex"
        >
          <div
            className="h-full bg-[var(--color-status-focus)] transition-[width] duration-[240ms] ease-[var(--ease-out)]"
            style={{ width: `${focusedWidth}%` }}
          />
          <div
            className="h-full bg-white/30 transition-[width] duration-[240ms] ease-[var(--ease-out)]"
            style={{ width: `${neutralWidth}%` }}
          />
          <div
            className="h-full bg-[var(--color-status-distracting)] transition-[width] duration-[240ms] ease-[var(--ease-out)]"
            style={{ width: `${distractingWidth}%` }}
          />
        </div>

        {/* Clean App Rows or Blank State */}
        {!activity || activity.apps.length === 0 ? (
          <div className="pt-1">
            {!trackingOn ? (
              <EmptyState
                compact
                icon={<EyeOff strokeWidth={1.75} className="w-4 h-4" />}
                title="App tracking is off"
                description="Timers and task logs still record locally. Turn tracking on to see where attention goes."
                actionLabel="Enable tracking"
                onAction={onToggleTracking}
              />
            ) : isIdle ? (
              <EmptyState
                compact
                icon={<Laptop strokeWidth={1.75} className="w-4 h-4" />}
                title="No session activity yet"
                description="Start a focus session to record local app focus time and distraction splits."
                actionLabel="Start focus"
                onAction={onStartFocus}
              />
            ) : (
              <EmptyState
                compact
                icon={<Laptop strokeWidth={1.75} className="w-4 h-4" />}
                title="Listening for active apps"
                description="Switch to any workspace or browser window to see live session activity here."
              />
            )}
          </div>
        ) : (
          <div className="pt-1 space-y-0.5">
            {activity.apps.slice(0, 6).map((app) => (
              <div
                key={`${app.appExe}:${app.appName}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setAppMenuState({ app, x: e.clientX, y: e.clientY });
                }}
                className="px-2 -mx-2 py-2.5 rounded-xl hover:bg-white/[0.05] flex items-center justify-between gap-2.5 transition-colors group"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  {app.iconDataUri ? (
                    <img
                      src={app.iconDataUri}
                      alt=""
                      aria-hidden="true"
                      className="w-[18px] h-[18px] rounded-[4px] bg-white/[0.04] shrink-0 object-contain outline outline-1 -outline-offset-1 outline-white/12"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="w-[18px] h-[18px] rounded-[4px] bg-white/10 text-[11px] font-semibold text-white/80 flex items-center justify-center shrink-0"
                    >
                      {app.appName.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <Tooltip
                    content={app.appName}
                    side="top"
                    wrapperClassName="min-w-0 flex-1"
                  >
                    <span className="block text-[14px] text-white/90 truncate">{app.appName}</span>
                  </Tooltip>
                  <Tooltip
                    content={`Set category to ${NEXT_CLASS[app.classification]}`}
                    side="top"
                  >
                    <button
                      type="button"
                      aria-label={`Reclassify ${app.appName}, currently ${app.classification}`}
                      onClick={async () => {
                        await api.reclassifyApp(
                          app.appExe,
                          app.appName,
                          NEXT_CLASS[app.classification],
                        );
                        onRefreshActivity();
                      }}
                      className={`touch-reveal btn-press opacity-0 group-hover:opacity-100 focus-visible:opacity-100 px-1.5 py-0.5 rounded text-[11px] border capitalize shrink-0 cursor-pointer ${
                        HOVER_BADGE[app.classification] ?? HOVER_BADGE.neutral
                      }`}
                    >
                      {app.classification}
                    </button>
                  </Tooltip>
                </div>

                <div className="flex items-center gap-3 text-[13.5px] tabular-nums shrink-0">
                  <span className="text-[var(--color-text-secondary)]">
                    {formatDuration(app.durationSec)}
                  </span>
                  <span className="text-white/90 font-medium w-9 text-right">
                    {Math.round(app.percentage)}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Quiet Task Link Footer */}
      <div ref={pickerRef} className="pt-2.5 mt-2 border-t border-white/[0.07] relative">
        <button
          ref={pickerTriggerRef}
          type="button"
          aria-expanded={taskPickerOpen}
          aria-haspopup="menu"
          onClick={() => setTaskPickerOpen((v) => !v)}
          className="btn-press w-full py-1.5 flex items-center justify-between text-[12px] text-[var(--color-text-secondary)] hover:text-white cursor-pointer"
        >
          <span className="flex items-center gap-1.5 truncate min-w-0">
            <Target aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {activeTaskTitle ? `Working on: ${activeTaskTitle}` : "Link a task to this session"}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            strokeWidth={1.75}
            style={{
              transform: taskPickerOpen ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 180ms var(--ease-out)",
            }}
            className="w-3.5 h-3.5 shrink-0"
          />
        </button>

        {taskPickerOpen && (
          <div
            role="menu"
            aria-label="Session task options"
            style={{
              transformOrigin: "bottom center",
              ["--menu-offset-y" as string]: "4px",
            }}
            className="menu-surface absolute bottom-8 left-0 right-0 max-h-40 overflow-y-auto overscroll-contain rounded-[16px] dropdown-glass p-1.5 z-40"
          >
            <button
              ref={(el) => {
                pickerItemRefs.current[0] = el;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={activeTaskId === null}
              onKeyDown={(e) => handlePickerKeyDown(e, 0)}
              onClick={async () => {
                await onSelectTask(null);
                setTaskPickerOpen(false);
                requestAnimationFrame(() => pickerTriggerRef.current?.focus());
              }}
              className="btn-press w-full px-2.5 py-1.5 rounded-[10px] text-left text-xs text-[var(--color-text-secondary)] hover:bg-white/[0.07] flex items-center justify-between gap-2 cursor-pointer"
            >
              <span>Unassigned focus</span>
              {activeTaskId === null && (
                <Check aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 text-white shrink-0" />
              )}
            </button>
            {tasks.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-[var(--color-text-muted)]">
                Add tasks in the Tasks tab to link them here.
              </div>
            ) : (
              tasks.map((t, idx) => (
                <button
                  key={t.id}
                  ref={(el) => {
                    pickerItemRefs.current[idx + 1] = el;
                  }}
                  type="button"
                  role="menuitemradio"
                  aria-checked={t.id === activeTaskId}
                  onKeyDown={(e) => handlePickerKeyDown(e, idx + 1)}
                  onClick={async () => {
                    await onSelectTask(t.id);
                    setTaskPickerOpen(false);
                    requestAnimationFrame(() => pickerTriggerRef.current?.focus());
                  }}
                  className="btn-press w-full px-2.5 py-1.5 rounded-[10px] text-left text-xs text-white/90 hover:bg-white/[0.07] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="truncate">{t.title}</span>
                  {t.id === activeTaskId && (
                    <Check aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5 text-white shrink-0" />
                  )}
                </button>
              ))
            )}
          </div>
        )}
      </div>

      <ContextMenu
        open={appMenuState !== null}
        x={appMenuState?.x ?? 0}
        y={appMenuState?.y ?? 0}
        ariaLabel={appMenuState ? `Category options for ${appMenuState.app.appName}` : "App options"}
        items={appMenuItems}
        onClose={closeAppMenu}
      />
    </div>
  );
}
