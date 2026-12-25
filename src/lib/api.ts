import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppRule,
  AppSettings,
  DailyAnalytics,
  FiredReminderEvent,
  MonthlyAnalytics,
  PairedDeviceInfo,
  PairingSessionInfo,
  PatternAnalytics,
  PopoverSize,
  Preset,
  ReminderMode,
  SessionFinish,
  SyncStatus,
  TaskItem,
  TimerSnapshot,
  TodayActivitySummary,
  UpdateInfo,
  UpdateProgressEvent,
  WeeklyAnalytics,
} from "./types";

export const api = {
  getTimerState: () => invoke<TimerSnapshot>("get_timer_state"),
  startFocus: (presetId?: string | null, taskId?: string | null) =>
    invoke<TimerSnapshot>("start_focus", { presetId: presetId ?? null, taskId: taskId ?? null }),
  pauseTimer: () => invoke<TimerSnapshot>("pause_timer"),
  resumeTimer: () => invoke<TimerSnapshot>("resume_timer"),
  togglePause: () => invoke<TimerSnapshot>("toggle_pause"),
  stopTimer: () => invoke<TimerSnapshot>("stop_timer"),
  discardSession: () => invoke<TimerSnapshot>("discard_session"),
  restoreDiscardedSession: () => invoke<TimerSnapshot>("restore_discarded_session"),
  startBreakNow: () => invoke<TimerSnapshot>("start_break_now"),
  skipBreak: () => invoke<TimerSnapshot>("skip_break"),
  dismissBreakComplete: () => invoke<TimerSnapshot>("dismiss_break_complete"),
  resolveAway: (action: "resume" | "count_offline") =>
    invoke<TimerSnapshot>("resolve_away", { action }),
  selectPreset: (presetId: string) => invoke<TimerSnapshot>("select_preset", { presetId }),
  setRounds: (rounds: number) => invoke<TimerSnapshot>("set_rounds", { rounds }),
  setActiveTask: (taskId: string | null) => invoke<TimerSnapshot>("set_active_task", { taskId }),
  submitSubjectiveFeel: (sessionId: string, feel: 1 | 2 | 3) =>
    invoke<void>("submit_subjective_feel", { sessionId, feel }),
  listPresets: () => invoke<Preset[]>("list_presets"),
  savePreset: (preset: Preset) => invoke<Preset>("save_preset", { preset }),
  removePreset: (id: string) => invoke<void>("remove_preset", { id }),

  getTasks: (status?: string | null) =>
    invoke<TaskItem[]>("get_tasks", { status: status ?? null }),
  addTask: (
    title: string,
    tag?: string | null,
    status?: string | null,
  ) =>
    invoke<TaskItem>("add_task", {
      title,
      tag: tag ?? null,
      status: status ?? null,
    }),
  editTask: (payload: {
    id: string;
    title?: string;
    notes?: string;
    tag?: string | null;
    status?: string;
  }) => invoke<TaskItem>("edit_task", payload),
  setTaskDeadline: (payload: {
    id: string;
    dueAtUtc: number | null;
    reminderMode: ReminderMode;
    reminderCount: number;
    reminderSpacingSec: number;
    remindAtDue: boolean;
    reminderOffsetsSec: number[];
  }) => invoke<TaskItem>("set_task_deadline", payload),
  snoozeTaskReminder: (id: string, snoozeSec: number) =>
    invoke<void>("snooze_task_reminder", { id, snoozeSec }),
  reorderTaskList: (orderedIds: string[]) => invoke<void>("reorder_task_list", { orderedIds }),
  removeTask: (id: string) => invoke<void>("remove_task", { id }),

  getTodayActivity: () => invoke<TodayActivitySummary>("get_today_activity"),
  getSessionActivity: () => invoke<TodayActivitySummary>("get_session_activity"),
  getDailyView: (date: string) => invoke<DailyAnalytics>("get_daily_view", { date }),
  getWeeklyView: (weekStart: string) => invoke<WeeklyAnalytics>("get_weekly_view", { weekStart }),
  getMonthlyView: (yearMonth: string) =>
    invoke<MonthlyAnalytics>("get_monthly_view", { yearMonth }),
  getPatternsView: () => invoke<PatternAnalytics>("get_patterns_view"),
  removeSession: (sessionId: string) => invoke<void>("remove_session", { sessionId }),

  fetchSettings: () => invoke<AppSettings>("fetch_settings"),
  updateSettings: (settings: AppSettings) => invoke<AppSettings>("update_settings", { settings }),
  getAppRules: () => invoke<AppRule[]>("get_app_rules"),
  saveAppRule: (rule: AppRule) => invoke<AppRule>("save_app_rule", { rule }),
  reclassifyApp: (
    appExe: string,
    displayLabel: string | null,
    classification: "focused" | "neutral" | "distracting",
    scope?: "session" | "always" | "reset",
  ) => invoke<void>("reclassify_app", { appExe, displayLabel, classification, scope: scope ?? "always" }),
  removeAppRule: (id: number) => invoke<void>("remove_app_rule", { id }),
  exportData: (format: "json" | "csv") => invoke<string>("export_data", { format }),
  /** Saves the weekly recap's picture to Downloads and returns where it went. */
  saveWeekPicture: (weekStart: string, pngBase64: string) =>
    invoke<string>("save_week_picture", { weekStart, pngBase64 }),

  togglePopover: () => invoke<boolean>("toggle_popover"),
  hidePopover: () => invoke<void>("hide_popover"),
  setPillOffset: (offsetX: number, persist: boolean) =>
    invoke<number>("set_pill_offset", { offsetX, persist }),
  /** `heldOpen`: the pill is open without being hovered, so clicks must reach it in notch mode. */
  setPillHitWidth: (width: number, heldOpen: boolean) =>
    invoke<void>("set_pill_hit_width", { width, heldOpen }),
  /** Gives the pill the keyboard, then sends the event `onCaptureOpen` listens for. */
  openCapture: () => invoke<void>("open_capture"),
  /** Hands the keyboard back to the app that had it. */
  closeCapture: () => invoke<void>("close_capture"),
  showPillMenu: (notchShown: boolean) => invoke<void>("show_pill_menu", { notchShown }),
  getPopoverSize: () => invoke<PopoverSize>("get_popover_size"),
  setPopoverHeight: (height: number, persist: boolean) =>
    invoke<PopoverSize>("set_popover_height", { height, persist }),
  beginPopoverScale: () => invoke<void>("begin_popover_scale"),
  setPopoverScale: (scale: number) => invoke<PopoverSize>("set_popover_scale", { scale }),
  setPillDragging: (dragging: boolean) => invoke<void>("set_pill_dragging", { dragging }),
  getDashboardTab: () => invoke<string>("get_dashboard_tab"),
  openDashboard: (tab?: string | null) =>
    invoke<void>("open_dashboard", { tab: tab ?? null }),

  getAppVersion: () => invoke<string>("get_app_version"),
  getCachedUpdate: () => invoke<UpdateInfo | null>("get_cached_update"),
  checkForUpdate: () => invoke<UpdateInfo>("check_for_update"),
  installUpdate: () => invoke<void>("install_update"),

  getSyncStatus: () => invoke<SyncStatus>("get_sync_status"),
  startPairing: () => invoke<PairingSessionInfo>("start_pairing"),
  cancelPairing: () => invoke<void>("cancel_pairing"),
  unpairDevice: (deviceId?: string | null) =>
    invoke<PairedDeviceInfo | null>("unpair_device", { deviceId: deviceId ?? null }),
  restoreUnpairedDevice: (device: PairedDeviceInfo) =>
    invoke<void>("restore_unpaired_device", { device }),
  triggerSyncNow: () => invoke<void>("trigger_sync_now"),
  setSyncDeviceName: (name: string) => invoke<SyncStatus>("set_sync_device_name", { name }),
  setPhoneDistractionGuard: (enabled: boolean) =>
    invoke<SyncStatus>("set_phone_distraction_guard", { enabled }),
};

export function onTimerState(cb: (snap: TimerSnapshot) => void): Promise<UnlistenFn> {
  return listen<TimerSnapshot>("locus:timer-state", (e) => cb(e.payload));
}

export function onSessionFinished(cb: (finish: SessionFinish) => void): Promise<UnlistenFn> {
  return listen<SessionFinish>("locus:session-finished", (e) => cb(e.payload));
}

export function onChime(cb: (kind: string) => void): Promise<UnlistenFn> {
  return listen<string>("locus:chime", (e) => cb(e.payload));
}

export function onTasksChanged(cb: () => void): Promise<UnlistenFn> {
  return listen("locus:tasks-changed", () => cb());
}

export function onActivityChanged(cb: () => void): Promise<UnlistenFn> {
  return listen("locus:activity-changed", () => cb());
}

export function onSessionsChanged(cb: () => void): Promise<UnlistenFn> {
  return listen("locus:sessions-changed", () => cb());
}

export function onSettingsChanged(cb: (s: AppSettings) => void): Promise<UnlistenFn> {
  return listen<AppSettings>("locus:settings-changed", (e) => cb(e.payload));
}

export interface PopoverVisibilityEvent {
  open: boolean;
  instant: boolean;
}

export function onPopoverVisibility(
  cb: (ev: PopoverVisibilityEvent) => void,
): Promise<UnlistenFn> {
  return listen<PopoverVisibilityEvent | boolean>("locus:popover-visibility", (e) => {
    if (typeof e.payload === "boolean") {
      cb({ open: e.payload, instant: false });
    } else {
      cb(e.payload);
    }
  });
}

export function onCaptureOpen(cb: (ev: { viaShortcut: boolean }) => void): Promise<UnlistenFn> {
  return listen<{ viaShortcut: boolean }>("locus:capture-open", (e) => cb(e.payload));
}

export function onPillHover(cb: (hovered: boolean) => void): Promise<UnlistenFn> {
  return listen<boolean>("locus:pill-hover", (e) => cb(e.payload));
}

export function onDashboardTab(cb: (tab: string) => void): Promise<UnlistenFn> {
  return listen<string>("locus:dashboard-tab", (e) => cb(e.payload));
}

export function onReminderFired(cb: (ev: FiredReminderEvent) => void): Promise<UnlistenFn> {
  return listen<FiredReminderEvent>("locus:reminder-fired", (e) => cb(e.payload));
}

export function onUpdateAvailable(cb: (info: UpdateInfo) => void): Promise<UnlistenFn> {
  return listen<UpdateInfo>("locus:update-available", (e) => cb(e.payload));
}

export function onUpdateProgress(cb: (ev: UpdateProgressEvent) => void): Promise<UnlistenFn> {
  return listen<UpdateProgressEvent>("locus:update-progress", (e) => cb(e.payload));
}

export function onPresetsChanged(cb: () => void): Promise<UnlistenFn> {
  return listen("locus:presets-changed", () => cb());
}

export function onSyncStatus(cb: (status: SyncStatus) => void): Promise<UnlistenFn> {
  return listen<SyncStatus>("locus:sync-status", (e) => cb(e.payload));
}

export function onSyncToast(cb: (msg: string) => void): Promise<UnlistenFn> {
  return listen<string>("locus:sync-toast", (e) => cb(e.payload));
}
