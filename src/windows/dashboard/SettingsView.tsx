import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Download, Plus, Search, Shield, Trash2, Volume1, Volume2, X } from "lucide-react";
import { EmptyState } from "../../components/ui/EmptyState";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ToggleSwitch } from "../../components/ui/ToggleSwitch";
import { Tooltip } from "../../components/ui/Tooltip";
import { api } from "../../lib/api";
import { playChime } from "../../lib/audio";
import type { AppRule, AppSettings } from "../../lib/types";

export function SettingsView() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [rules, setRules] = useState<AppRule[]>([]);
  const [recentExes, setRecentExes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [chimePlayed, setChimePlayed] = useState(false);
  const [exportFlash, setExportFlash] = useState<"json" | "csv" | null>(null);
  const [liveStatus, setLiveStatus] = useState("");
  const chimeTimerRef = useRef<number | null>(null);
  const exportTimerRef = useRef<number | null>(null);

  const [newExe, setNewExe] = useState("");
  const [newPattern, setNewPattern] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newClass, setNewClass] = useState<"focused" | "neutral" | "distracting">("focused");
  const [ruleQuery, setRuleQuery] = useState("");
  const [ruleError, setRuleError] = useState<{ field: "exe" | "pattern"; message: string } | null>(
    null,
  );
  const [pendingDeleteRule, setPendingDeleteRule] = useState<AppRule | null>(null);

  const exeInputRef = useRef<HTMLInputElement | null>(null);
  const patternInputRef = useRef<HTMLInputElement | null>(null);
  const labelInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pendingDeleteRuleRef = useRef<AppRule | null>(null);
  pendingDeleteRuleRef.current = pendingDeleteRule;

  const loadSettings = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    Promise.all([
      api.fetchSettings(),
      api.getAppRules(),
      api.getTodayActivity().catch(() => null),
    ])
      .then(([s, r, act]) => {
        setSettings(s);
        setRules(r);
        if (act?.apps) {
          const uniq = Array.from(new Set(act.apps.map((a) => a.appExe.trim()).filter(Boolean)));
          setRecentExes(uniq);
        }
      })
      .catch((err: unknown) => {
        setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const handleUndoDeleteRule = useCallback(() => {
    if (!pendingDeleteRuleRef.current) return;
    const exe = pendingDeleteRuleRef.current.appExe;
    setPendingDeleteRule(null);
    setLiveStatus(`Restored rule for ${exe}`);
  }, []);

  useEffect(() => {
    loadSettings();
    return () => {
      if (chimeTimerRef.current !== null) window.clearTimeout(chimeTimerRef.current);
      if (exportTimerRef.current !== null) window.clearTimeout(exportTimerRef.current);
      if (pendingDeleteRuleRef.current) {
        void api.removeAppRule(pendingDeleteRuleRef.current.id);
      }
    };
  }, [loadSettings]);

  // Ctrl+Z restores staged rule delete when not typing inside a form field
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "z") return;
      const target = document.activeElement as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (pendingDeleteRuleRef.current) {
        e.preventDefault();
        handleUndoDeleteRule();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndoDeleteRule]);

  const update = async (patch: Partial<AppSettings>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    await api.updateSettings(next);
  };

  const handleSetPillPosition = async (preset: "left" | "center" | "right") => {
    const offset = preset === "left" ? -280 : preset === "right" ? 280 : 0;
    const snapped = await api.setPillOffset(offset, true);
    setSettings((prev) => (prev ? { ...prev, pillOffsetX: snapped } : prev));
    setLiveStatus(`Floating pill aligned to ${preset}`);
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanExe = newExe.trim().toLowerCase();
    const cleanPattern = newPattern.trim();

    if (!cleanExe) {
      setRuleError({ field: "exe", message: "Enter an executable name such as code.exe." });
      exeInputRef.current?.focus();
      return;
    }

    if (cleanPattern) {
      try {
        new RegExp(cleanPattern);
      } catch {
        setRuleError({
          field: "pattern",
          message: "Enter a valid regular expression for title matching.",
        });
        patternInputRef.current?.focus();
        return;
      }
    }

    setRuleError(null);
    await api.saveAppRule({
      id: 0,
      appExe: cleanExe,
      titlePattern: cleanPattern ? cleanPattern : null,
      displayLabel: newLabel.trim() ? newLabel.trim() : null,
      classification: newClass,
      priority: cleanPattern ? 85 : 60,
    });
    setNewExe("");
    setNewPattern("");
    setNewLabel("");
    setRules(await api.getAppRules());
    setLiveStatus(`Added ${newClass} rule for ${cleanExe}`);
  };

  const handleStageDeleteRule = async (rule: AppRule) => {
    if (pendingDeleteRuleRef.current && pendingDeleteRuleRef.current.id !== rule.id) {
      await api.removeAppRule(pendingDeleteRuleRef.current.id);
      setRules(await api.getAppRules());
    }
    setPendingDeleteRule(rule);
    setLiveStatus(`Removed rule for ${rule.appExe}. Press Ctrl+Z or select Undo to restore.`);
  };

  const handleDismissDeleteRule = async () => {
    if (!pendingDeleteRule) return;
    const target = pendingDeleteRule;
    setPendingDeleteRule(null);
    await api.removeAppRule(target.id);
    setRules(await api.getAppRules());
  };

  const activeRules = rules.filter((r) => r.id !== pendingDeleteRule?.id);
  const normalizedQuery = ruleQuery.trim().toLowerCase();
  const visibleRules = normalizedQuery
    ? activeRules.filter(
        (r) =>
          r.appExe.toLowerCase().includes(normalizedQuery) ||
          (r.displayLabel?.toLowerCase().includes(normalizedQuery) ?? false) ||
          (r.titlePattern?.toLowerCase().includes(normalizedQuery) ?? false) ||
          r.classification.toLowerCase().includes(normalizedQuery),
      )
    : activeRules;

  if (loading) {
    return (
      <div aria-busy="true" className="space-y-5 max-w-4xl skeleton-shimmer">
        <span className="sr-only">Loading settings</span>
        <div className="h-12 w-64 rounded-xl bg-white/[0.04]" />
        <div className="h-72 rounded-[20px] bg-white/[0.04]" />
        <div className="h-56 rounded-[20px] bg-white/[0.04]" />
      </div>
    );
  }

  if (loadError || !settings) {
    return (
      <div className="max-w-4xl">
        <EmptyState
          icon={<Shield strokeWidth={1.75} className="w-5 h-5" />}
          title="Could not load settings"
          description={loadError ?? "Local settings store did not respond. Retry to reconnect."}
          actionLabel="Retry"
          onAction={loadSettings}
        />
      </div>
    );
  }

  const pillPosPreset: "left" | "center" | "right" =
    settings.pillOffsetX <= -120
      ? "left"
      : settings.pillOffsetX >= 120
        ? "right"
        : "center";
  const volumePct = Math.round(((settings.soundVolume - 0.1) / 0.9) * 100);

  return (
    <div className="space-y-6 max-w-4xl">
      <div role="status" aria-live="polite" className="sr-only">
        {liveStatus}
      </div>

      <div>
        <h1 className="text-xl font-semibold text-zinc-100">Behavior, tracking &amp; rules</h1>
        <p className="text-[13px] text-[var(--color-text-secondary)]">
          All telemetry, timers, and classification rules stay local on this machine.
        </p>
      </div>

      {/* Group 1: Focus & flow */}
      <section className="space-y-2" aria-labelledby="settings-group-focus">
        <h2
          id="settings-group-focus"
          className="text-xs font-medium text-[var(--color-text-secondary)] px-1"
        >
          Focus &amp; flow
        </h2>
        <div className="p-4 rounded-[20px] card-neutral divide-y divide-white/[0.06]">
          <div className="py-3 first:pt-1 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">Gentle overtime</div>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Chime softly at 00:00 and count up in flow instead of interrupting mid-thought
              </div>
            </div>
            <ToggleSwitch
              label="Gentle overtime"
              checked={settings.gentleOvertime}
              onChange={(val) => void update({ gentleOvertime: val })}
            />
          </div>

          <div className="py-3 flex flex-wrap items-center justify-between gap-4">
            <div>
              <label htmlFor="locus-idle-threshold" className="text-sm font-medium text-white block">
                Idle guard threshold
              </label>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Prompt to keep or trim idle time after no mouse or keyboard input
              </div>
            </div>
            <select
              id="locus-idle-threshold"
              name="idleThresholdSec"
              value={settings.idleThresholdSec}
              onChange={(e) => void update({ idleThresholdSec: Number(e.target.value) })}
              className="px-3 py-1.5 rounded-lg bg-[#111113] border border-[var(--color-border-control)] focus:border-white/75 text-xs text-zinc-100 outline-none transition-colors duration-150 cursor-pointer"
            >
              <option value={180} className="bg-[#161618]">
                3 minutes
              </option>
              <option value={300} className="bg-[#161618]">
                5 minutes
              </option>
              <option value={600} className="bg-[#161618]">
                10 minutes
              </option>
              <option value={0} className="bg-[#161618]">
                Disabled
              </option>
            </select>
          </div>

          <div className="py-3 last:pb-1 flex flex-wrap items-center justify-between gap-4">
            <div>
              <label htmlFor="locus-chime-volume" className="text-sm font-medium text-white block">
                Acoustic chime &amp; volume
              </label>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Soft harmonic chime on session completion
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Volume1
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="w-3.5 h-3.5 text-[var(--color-text-muted)]"
                />
                <input
                  id="locus-chime-volume"
                  name="soundVolume"
                  type="range"
                  aria-label="Chime volume"
                  min={0.1}
                  max={1}
                  step={0.05}
                  disabled={!settings.soundEnabled}
                  value={settings.soundVolume}
                  style={{ ["--range-pct" as string]: `${Math.max(0, Math.min(100, volumePct))}%` }}
                  onChange={(e) => void update({ soundVolume: Number(e.target.value) })}
                  className="w-24 locus-range"
                />
                <Volume2
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="w-3.5 h-3.5 text-[var(--color-text-muted)]"
                />
                <span className="tabular-nums text-xs w-9 text-right text-[var(--color-text-secondary)]">
                  {Math.round(settings.soundVolume * 100)}%
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  playChime("focus_done", settings.soundVolume);
                  setChimePlayed(true);
                  setLiveStatus("Played sample focus chime");
                  if (chimeTimerRef.current !== null) window.clearTimeout(chimeTimerRef.current);
                  chimeTimerRef.current = window.setTimeout(() => setChimePlayed(false), 1200);
                }}
                className="btn-press min-w-[74px] px-2.5 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.12] text-xs text-white flex items-center justify-center gap-1 cursor-pointer"
              >
                {chimePlayed ? (
                  <>
                    <Check
                      key="chime-check"
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className="icon-swap-in w-3.5 h-3.5 text-[var(--color-status-focus)]"
                    />
                    <span>Played</span>
                  </>
                ) : (
                  <>
                    <Volume2 key="chime-vol" aria-hidden="true" strokeWidth={1.75} className="icon-swap-in w-3.5 h-3.5" />
                    <span>Test</span>
                  </>
                )}
              </button>
              <ToggleSwitch
                label="Acoustic chime"
                checked={settings.soundEnabled}
                onChange={(val) => void update({ soundEnabled: val })}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Group 2: App tracking & privacy */}
      <section className="space-y-2" aria-labelledby="settings-group-privacy">
        <h2
          id="settings-group-privacy"
          className="text-xs font-medium text-[var(--color-text-secondary)] px-1"
        >
          App tracking &amp; privacy
        </h2>
        <div className="p-4 rounded-[20px] card-neutral divide-y divide-white/[0.06]">
          <div className="py-3 first:pt-1 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">Local foreground app tracking</div>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Record active app and browser category during focus sessions with zero cloud sync
              </div>
            </div>
            <ToggleSwitch
              label="Local foreground app tracking"
              checked={settings.appTrackingEnabled}
              onChange={(val) => void update({ appTrackingEnabled: val })}
            />
          </div>

          <div className="py-3 last:pb-1 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">Privacy mode</div>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Store only app name and category — omit matched window or tab title hints
              </div>
            </div>
            <ToggleSwitch
              label="Privacy mode"
              checked={settings.privacyMode}
              onChange={(val) => void update({ privacyMode: val })}
            />
          </div>
        </div>
      </section>

      {/* Group 3: Floating pill & system */}
      <section className="space-y-2" aria-labelledby="settings-group-system">
        <h2
          id="settings-group-system"
          className="text-xs font-medium text-[var(--color-text-secondary)] px-1"
        >
          Floating pill &amp; system
        </h2>
        <div className="p-4 rounded-[20px] card-neutral divide-y divide-white/[0.06]">
          <div className="py-3 first:pt-1 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">Floating pill position</div>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Align horizontally along the top edge or drag the pill directly (offset{" "}
                <span className="tabular-nums">{settings.pillOffsetX}px</span>)
              </div>
            </div>
            <SegmentedControl
              ariaLabel="Pill horizontal position"
              size="sm"
              value={pillPosPreset}
              onChange={(val) => void handleSetPillPosition(val)}
              options={[
                { value: "left", label: "Left" },
                { value: "center", label: "Center" },
                { value: "right", label: "Right" },
              ]}
            />
          </div>

          <div className="py-3 flex flex-wrap items-center justify-between gap-4">
            <div>
              <label htmlFor="locus-fullscreen-dodge" className="text-sm font-medium text-white block">
                Fullscreen auto-dodge
              </label>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Automatically hide or dim the floating pill over fullscreen apps or screen-shares
              </div>
            </div>
            <select
              id="locus-fullscreen-dodge"
              name="fullscreenBehavior"
              value={settings.fullscreenBehavior}
              onChange={(e) =>
                void update({
                  fullscreenBehavior: e.target.value as AppSettings["fullscreenBehavior"],
                })
              }
              className="px-3 py-1.5 rounded-lg bg-[#111113] border border-[var(--color-border-control)] focus:border-white/75 text-xs text-zinc-100 outline-none transition-colors duration-150 cursor-pointer"
            >
              <option value="hide" className="bg-[#161618]">
                Hide completely
              </option>
              <option value="dim" className="bg-[#161618]">
                Dim to 35%
              </option>
              <option value="off" className="bg-[#161618]">
                Stay visible
              </option>
            </select>
          </div>

          <div className="py-3 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">Start with Windows</div>
              <div className="text-xs text-[var(--color-text-secondary)]">
                Launch Locus quietly as a floating pill on login
              </div>
            </div>
            <ToggleSwitch
              label="Start with Windows"
              checked={settings.autostartEnabled}
              onChange={(val) => void update({ autostartEnabled: val })}
            />
          </div>

          <div className="py-3 last:pb-1 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-white">Keyboard shortcuts</div>
              <div className="text-xs text-[var(--color-text-secondary)]">
                System-wide hotkeys and navigation shortcuts inside Locus
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--color-text-secondary)]">
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd-chip">Ctrl+Alt+L</kbd>
                <span>Toggle panel</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd-chip">Ctrl+Alt+S</kbd>
                <span>Start/Pause</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd-chip">Ctrl+,</kbd>
                <span>Settings</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd-chip">Ctrl+B</kbd>
                <span>Sidebar</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd-chip">Ctrl+1–5</kbd>
                <span>Views</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="kbd-chip">Ctrl+Z</kbd>
                <span>Undo</span>
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* App Classification Rules */}
      <section className="space-y-2" aria-labelledby="settings-group-rules">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <h2
            id="settings-group-rules"
            className="text-xs font-medium text-[var(--color-text-secondary)]"
          >
            App &amp; browser title rules ({activeRules.length})
          </h2>
          {activeRules.length >= 5 && (
            <div className="relative w-56">
              <Search
                aria-hidden="true"
                strokeWidth={1.75}
                className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Search app classification rules"
                value={ruleQuery}
                onChange={(e) => setRuleQuery(e.target.value)}
                placeholder={`Filter ${activeRules.length} rules…`}
                className={`w-full py-1 pl-8 rounded-lg bg-white/[0.05] border border-[var(--color-border-control)] focus:border-white/75 text-xs text-white placeholder:text-[var(--color-text-muted)] outline-none transition-colors duration-150 ${
                  ruleQuery.length > 0 ? "pr-7" : "pr-2.5"
                }`}
              />
              {ruleQuery.length > 0 && (
                <button
                  type="button"
                  aria-label="Clear rule search"
                  onClick={() => {
                    setRuleQuery("");
                    searchInputRef.current?.focus();
                  }}
                  className="btn-press-icon absolute right-1 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-[var(--color-text-muted)] hover:text-white hover:bg-white/[0.08] cursor-pointer"
                >
                  <X aria-hidden="true" strokeWidth={1.75} className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="p-4 rounded-[20px] card-neutral space-y-3">
          <datalist id="locus-recent-exes">
            {recentExes.map((exe) => (
              <option key={exe} value={exe} />
            ))}
          </datalist>

          <form onSubmit={handleAddRule} noValidate className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 items-end">
              <div>
                <label
                  htmlFor="locus-rule-exe"
                  className="text-[11px] font-medium text-[var(--color-text-secondary)] block mb-1"
                >
                  App executable
                </label>
                <div className="relative">
                  <input
                    ref={exeInputRef}
                    id="locus-rule-exe"
                    name="appExe"
                    type="text"
                    list="locus-recent-exes"
                    value={newExe}
                    onChange={(e) => {
                      setNewExe(e.target.value);
                      if (ruleError?.field === "exe") setRuleError(null);
                    }}
                    placeholder="code.exe"
                    aria-invalid={ruleError?.field === "exe" ? "true" : undefined}
                    aria-describedby={ruleError?.field === "exe" ? "locus-rule-error" : undefined}
                    className={`w-full py-1.5 pl-2.5 rounded-lg bg-white/[0.05] border border-[var(--color-border-control)] focus:border-white/75 text-xs text-white placeholder:text-[var(--color-text-muted)] outline-none transition-colors duration-150 ${
                      newExe.length > 0 ? "pr-7" : "pr-2.5"
                    }`}
                  />
                  {newExe.length > 0 && (
                    <button
                      type="button"
                      aria-label="Clear executable name"
                      onClick={() => {
                        setNewExe("");
                        setRuleError(null);
                        exeInputRef.current?.focus();
                      }}
                      className="btn-press-icon absolute right-1 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-[var(--color-text-muted)] hover:text-white hover:bg-white/[0.08] cursor-pointer"
                    >
                      <X aria-hidden="true" strokeWidth={1.75} className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="locus-rule-pattern"
                  className="text-[11px] font-medium text-[var(--color-text-secondary)] block mb-1"
                >
                  Window title match
                </label>
                <div className="relative">
                  <input
                    ref={patternInputRef}
                    id="locus-rule-pattern"
                    name="titlePattern"
                    type="text"
                    value={newPattern}
                    onChange={(e) => {
                      setNewPattern(e.target.value);
                      if (ruleError?.field === "pattern") setRuleError(null);
                    }}
                    placeholder="YouTube|Reddit"
                    aria-invalid={ruleError?.field === "pattern" ? "true" : undefined}
                    aria-describedby={ruleError?.field === "pattern" ? "locus-rule-error" : undefined}
                    className={`w-full py-1.5 pl-2.5 rounded-lg bg-white/[0.05] border border-[var(--color-border-control)] focus:border-white/75 text-xs text-white placeholder:text-[var(--color-text-muted)] outline-none transition-colors duration-150 ${
                      newPattern.length > 0 ? "pr-7" : "pr-2.5"
                    }`}
                  />
                  {newPattern.length > 0 && (
                    <button
                      type="button"
                      aria-label="Clear title pattern"
                      onClick={() => {
                        setNewPattern("");
                        setRuleError(null);
                        patternInputRef.current?.focus();
                      }}
                      className="btn-press-icon absolute right-1 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-[var(--color-text-muted)] hover:text-white hover:bg-white/[0.08] cursor-pointer"
                    >
                      <X aria-hidden="true" strokeWidth={1.75} className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="locus-rule-label"
                  className="text-[11px] font-medium text-[var(--color-text-secondary)] block mb-1"
                >
                  Display name
                </label>
                <div className="relative">
                  <input
                    ref={labelInputRef}
                    id="locus-rule-label"
                    name="displayLabel"
                    type="text"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder="VS Code"
                    className={`w-full py-1.5 pl-2.5 rounded-lg bg-white/[0.05] border border-[var(--color-border-control)] focus:border-white/75 text-xs text-white placeholder:text-[var(--color-text-muted)] outline-none transition-colors duration-150 ${
                      newLabel.length > 0 ? "pr-7" : "pr-2.5"
                    }`}
                  />
                  {newLabel.length > 0 && (
                    <button
                      type="button"
                      aria-label="Clear display name"
                      onClick={() => {
                        setNewLabel("");
                        labelInputRef.current?.focus();
                      }}
                      className="btn-press-icon absolute right-1 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-[var(--color-text-muted)] hover:text-white hover:bg-white/[0.08] cursor-pointer"
                    >
                      <X aria-hidden="true" strokeWidth={1.75} className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="locus-rule-class"
                  className="text-[11px] font-medium text-[var(--color-text-secondary)] block mb-1"
                >
                  Category
                </label>
                <select
                  id="locus-rule-class"
                  name="classification"
                  value={newClass}
                  onChange={(e) =>
                    setNewClass(e.target.value as "focused" | "neutral" | "distracting")
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#111113] border border-[var(--color-border-control)] focus:border-white/75 text-xs text-white outline-none transition-colors duration-150 cursor-pointer"
                >
                  <option value="focused" className="bg-[#161618]">
                    Focused
                  </option>
                  <option value="neutral" className="bg-[#161618]">
                    Neutral
                  </option>
                  <option value="distracting" className="bg-[#161618]">
                    Distracting
                  </option>
                </select>
              </div>

              <button
                type="submit"
                className="btn-press h-[30px] px-3 rounded-lg bg-white hover:bg-zinc-200 text-[#141416] font-semibold text-xs flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                <span>Add rule</span>
              </button>
            </div>

            {ruleError && (
              <p
                id="locus-rule-error"
                role="alert"
                className="text-[11px] text-[var(--color-status-distracting)]"
              >
                {ruleError.message}
              </p>
            )}
          </form>

          {/* Lossless Undo bar for deleted rule */}
          {pendingDeleteRule && (
            <div
              role="status"
              aria-live="polite"
              className="px-3 py-2 rounded-xl bg-white/[0.06] border border-[var(--color-border-subtle)] flex items-center justify-between gap-2 text-xs"
            >
              <span className="text-white/90 truncate">
                Removed rule for <span className="font-mono">{pendingDeleteRule.appExe}</span>.
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleUndoDeleteRule}
                  className="btn-press px-2.5 py-1 rounded-lg bg-white hover:bg-zinc-200 text-[#141416] font-semibold text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Undo</span>
                  <kbd className="kbd-chip !bg-black/10 !border-black/15 !text-[#141416] !text-[11px] !px-1">
                    Ctrl+Z
                  </kbd>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDismissDeleteRule()}
                  className="btn-press px-2 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white/85 text-[11px] cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {visibleRules.length === 0 ? (
            normalizedQuery ? (
              <EmptyState
                compact
                icon={<Search strokeWidth={1.75} className="w-4 h-4" />}
                title={`No rules match "${ruleQuery.trim()}"`}
                description="Clear the search filter or add a new executable rule above."
                actionLabel="Clear filter"
                onAction={() => setRuleQuery("")}
              />
            ) : (
              <EmptyState
                compact
                icon={<Shield strokeWidth={1.75} className="w-4 h-4" />}
                title="No classification rules configured"
                description="Add a Windows executable (such as code.exe) or browser title regex above to tag apps as Focused, Neutral, or Distracting."
              />
            )
          ) : (
            <div className="scroll-edge-top max-h-60 overflow-y-auto overscroll-contain divide-y divide-white/[0.05]">
              {visibleRules.map((r) => (
                <div key={r.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span className="font-mono text-white/90 shrink-0">{r.appExe}</span>
                    {r.displayLabel && (
                      <span className="text-white/80 shrink-0">{r.displayLabel}</span>
                    )}
                    {r.titlePattern && (
                      <Tooltip
                        content={`/${r.titlePattern}/`}
                        side="top"
                        wrapperClassName="min-w-0 flex-1"
                      >
                        <span className="block font-mono text-[11px] text-[var(--color-text-muted)] truncate">
                          /{r.titlePattern}/
                        </span>
                      </Tooltip>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded capitalize text-[11px] ${
                        r.classification === "focused"
                          ? "bg-[#34d399]/15 text-[var(--color-status-focus)]"
                          : r.classification === "distracting"
                            ? "bg-[#f87171]/15 text-[var(--color-status-distracting)]"
                            : "bg-white/[0.06] text-[var(--color-text-secondary)]"
                      }`}
                    >
                      {r.classification}
                    </span>
                    <Tooltip content="Remove rule" side="top" align="right">
                      <button
                        type="button"
                        aria-label={`Remove rule for ${r.appExe}`}
                        onClick={() => void handleStageDeleteRule(r)}
                        className="btn-press-icon w-7 h-7 rounded-lg flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-status-distracting)] hover:bg-white/[0.06] cursor-pointer"
                      >
                        <Trash2 aria-hidden="true" strokeWidth={1.75} className="w-3.5 h-3.5" />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Data Export */}
      <div className="p-4 rounded-[20px] card-neutral space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-white">Export local data</div>
            <div className="text-xs text-[var(--color-text-secondary)] break-words">
              {exportStatus ?? "Save complete sessions, tasks, and rules to Downloads"}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={async () => {
                setExportError(null);
                try {
                  const p = await api.exportData("json");
                  setExportStatus(`Saved JSON: ${p}`);
                  setExportFlash("json");
                  setLiveStatus("Exported JSON archive to Downloads");
                  if (exportTimerRef.current !== null) window.clearTimeout(exportTimerRef.current);
                  exportTimerRef.current = window.setTimeout(() => setExportFlash(null), 1400);
                } catch (err) {
                  setExportError(
                    err instanceof Error ? err.message : "Could not export JSON archive.",
                  );
                }
              }}
              className="btn-press px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.12] text-xs text-white flex items-center gap-1.5 cursor-pointer"
            >
              {exportFlash === "json" ? (
                <>
                  <Check
                    key="json-check"
                    aria-hidden="true"
                    strokeWidth={1.75}
                    className="icon-swap-in w-3.5 h-3.5 text-[var(--color-status-focus)]"
                  />
                  <span>Saved</span>
                </>
              ) : (
                <>
                  <Download key="json-dl" aria-hidden="true" strokeWidth={1.75} className="icon-swap-in w-3.5 h-3.5" />
                  <span>Export JSON</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={async () => {
                setExportError(null);
                try {
                  const p = await api.exportData("csv");
                  setExportStatus(`Saved CSV: ${p}`);
                  setExportFlash("csv");
                  setLiveStatus("Exported CSV archive to Downloads");
                  if (exportTimerRef.current !== null) window.clearTimeout(exportTimerRef.current);
                  exportTimerRef.current = window.setTimeout(() => setExportFlash(null), 1400);
                } catch (err) {
                  setExportError(
                    err instanceof Error ? err.message : "Could not export CSV archive.",
                  );
                }
              }}
              className="btn-press px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.12] text-xs text-white flex items-center gap-1.5 cursor-pointer"
            >
              {exportFlash === "csv" ? (
                <>
                  <Check
                    key="csv-check"
                    aria-hidden="true"
                    strokeWidth={1.75}
                    className="icon-swap-in w-3.5 h-3.5 text-[var(--color-status-focus)]"
                  />
                  <span>Saved</span>
                </>
              ) : (
                <>
                  <Download key="csv-dl" aria-hidden="true" strokeWidth={1.75} className="icon-swap-in w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </>
              )}
            </button>
          </div>
        </div>
        {exportError && (
          <p role="alert" className="text-[11px] text-[var(--color-status-distracting)]">
            {exportError}
          </p>
        )}
      </div>
    </div>
  );
}
