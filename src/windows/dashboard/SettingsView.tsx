import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AppWindow,
  ChevronDown,
  Download,
  Keyboard,
  ListChecks,
  Minus,
  PanelTop,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Timer,
  Trash2,
  Volume2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { toast } from "sonner";
import { ClassificationBadge, CLASSIFICATION_DOT, CLASSIFICATION_LABEL, CLASSIFICATIONS, type Classification } from "@/components/locus/classification";
import { Hint } from "@/components/locus/hint";
import { StateEmpty } from "@/components/locus/state-empty";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useUndoableDelete } from "@/hooks/use-undoable-delete";
import { api, onSyncStatus, onUpdateAvailable, onUpdateProgress } from "@/lib/api";
import { playChime } from "@/lib/audio";
import { spacingToUnitParts, unitPartsToSec } from "@/lib/deadlines";
import { applyTheme } from "@/lib/theme";
import type { AppRule, AppSettings, ReminderMode, SyncStatus, ThemeMode, UpdateInfo, UpdateProgressEvent } from "@/lib/types";
import { cn } from "@/lib/utils";

const SHORTCUTS: Array<[string, string]> = [
  ["Ctrl+Alt+L", "Open or close the panel"],
  ["Ctrl+Alt+S", "Start or pause focus"],
  ["Ctrl+Alt+N", "Save a thought to Backlog"],
  ["Ctrl+1–5", "Switch dashboard view"],
  ["Ctrl+B", "Toggle sidebar"],
  ["[ ]", "Previous / next period"],
  ["Ctrl+Z", "Undo a delete"],
];

type SectionId = "general" | "focus" | "pill" | "tasks" | "sync" | "rules" | "privacy" | "shortcuts";

const SECTIONS: Array<{ id: SectionId; label: string; icon: LucideIcon }> = [
  { id: "general", label: "General", icon: SlidersHorizontal },
  { id: "focus", label: "Focus", icon: Timer },
  { id: "pill", label: "Pill", icon: PanelTop },
  { id: "tasks", label: "Tasks", icon: ListChecks },
  { id: "sync", label: "Sync", icon: Smartphone },
  { id: "rules", label: "App rules", icon: AppWindow },
  { id: "privacy", label: "Privacy & data", icon: ShieldCheck },
  { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
];

function isSectionId(v: string | null): v is SectionId {
  return SECTIONS.some((s) => s.id === v);
}

// Remember the open section while the dashboard stays open, so returning to Settings lands where you were.
let lastSection: SectionId = (() => {
  const fromUrl = import.meta.env.DEV ? new URLSearchParams(window.location.search).get("section") : null;
  return isSectionId(fromUrl) ? fromUrl : "general";
})();

// Lets the dashboard open Settings at a section, whether or not Settings is showing yet.
let showSection: ((id: SectionId) => void) | null = null;

export function openSettingsSection(id: string) {
  if (!isSectionId(id)) return;
  lastSection = id;
  showSection?.(id);
}

export function SettingsView() {
  const [section, setSectionState] = useState<SectionId>(lastSection);
  const setSection = (v: string) => {
    if (!isSectionId(v)) return;
    lastSection = v;
    setSectionState(v);
  };
  useEffect(() => {
    showSection = setSectionState;
    return () => {
      showSection = null;
    };
  }, []);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [rules, setRules] = useState<AppRule[]>([]);
  const [recentExes, setRecentExes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    Promise.all([api.fetchSettings(), api.getAppRules(), api.getTodayActivity().catch(() => null)])
      .then(([s, r, act]) => {
        setSettings(s);
        setRules(r);
        if (act?.apps) setRecentExes(Array.from(new Set(act.apps.map((a) => a.appExe.trim()).filter(Boolean))));
      })
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const update = async (patch: Partial<AppSettings>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    await api.updateSettings(next);
  };

  if (loading) {
    return (
      <div aria-busy="true" className="flex items-start gap-10">
        <span className="sr-only">Loading settings</span>
        <div className="w-44 shrink-0 space-y-5">
          <Skeleton className="h-12 w-36" />
          <Skeleton className="h-60" />
        </div>
        <div className="min-w-0 flex-1 space-y-4">
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-80 rounded-xl" />
        </div>
      </div>
    );
  }

  if (loadError || !settings) {
    return (
      <StateEmpty
        title="Couldn't load settings"
        description={loadError ?? undefined}
      >
        <Button variant="outline" onClick={load}>
          Try again
        </Button>
      </StateEmpty>
    );
  }

  const pillPos = settings.pillOffsetX <= -120 ? "left" : settings.pillOffsetX >= 120 ? "right" : "center";

  return (
    <TabsPrimitive.Root
      orientation="vertical"
      value={section}
      onValueChange={setSection}
      className="flex items-start gap-5 lg:gap-8"
    >
      {/* Below lg the dashboard sidebar leaves little room, so the section list folds to icons */}
      <div className="sticky top-2 w-8 shrink-0 space-y-4 lg:w-44">
        <h1 className="sr-only">Settings</h1>
        <TabsPrimitive.List aria-label="Settings sections" className="flex flex-col gap-0.5">
          {SECTIONS.map((s) => (
            <Tooltip key={s.id}>
              <TooltipTrigger asChild>
                <TabsPrimitive.Trigger
                  value={s.id}
                  aria-label={s.label}
                  // TooltipTrigger prevents default on focus, which stops Radix's own arrow-key activation
                  onFocus={() => setSection(s.id)}
                  className="flex h-8 items-center justify-center gap-2.5 rounded-md text-left text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=active]:bg-muted data-[state=active]:text-foreground lg:justify-start lg:px-2.5 [&_svg]:size-4 [&_svg]:shrink-0"
                >
                  <s.icon aria-hidden="true" />
                  <span className="hidden lg:inline">{s.label}</span>
                </TabsPrimitive.Trigger>
              </TooltipTrigger>
              <TooltipContent side="right" className="lg:hidden">
                {s.label}
              </TooltipContent>
            </Tooltip>
          ))}
        </TabsPrimitive.List>
        <p className="hidden px-2.5 text-xs text-muted-foreground lg:block">Changes save automatically.</p>
      </div>

      <div className="@container min-w-0 flex-1">
        <SectionPanel value="general" title="General">
          <Card className="gap-0 py-0">
        <SettingRow title="Appearance" description="Theme for the popover and dashboard. The pill and notch stay dark.">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={settings.theme}
            onValueChange={(v) => {
              if (v === "system" || v === "dark" || v === "light") {
                applyTheme(v);
                void update({ theme: v as ThemeMode });
              }
            }}
            aria-label="Appearance"
          >
            <ToggleGroupItem value="system" className="px-3">System</ToggleGroupItem>
            <ToggleGroupItem value="dark" className="px-3">Dark</ToggleGroupItem>
            <ToggleGroupItem value="light" className="px-3">Light</ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>
        <SettingRow title="Launch at sign-in" description="Open Locus in the background when you sign in to Windows.">
          <Switch checked={settings.autostartEnabled} onCheckedChange={(v) => void update({ autostartEnabled: v })} aria-label="Launch at sign-in" />
        </SettingRow>
        <SettingRow title="Full-screen apps" description="What the pill does when a game, video or screen share is full screen.">
          <Select
            value={settings.fullscreenBehavior}
            onValueChange={(v) => void update({ fullscreenBehavior: v as AppSettings["fullscreenBehavior"] })}
          >
            <SelectTrigger className="w-40" aria-label="Full-screen behavior">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="hide">Hide it</SelectItem>
              <SelectItem value="dim">Dim it</SelectItem>
              <SelectItem value="off">Keep it visible</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
            <UpdateRows settings={settings} onToggleAutoCheck={(v) => void update({ autoCheckUpdates: v })} />
          </Card>
        </SectionPanel>

        <SectionPanel value="focus" title="Focus">
          <Card className="gap-0 py-0">
        <SettingRow title="Gentle overtime" description="When time is up, chime softly and keep counting instead of interrupting you.">
          <Switch checked={settings.gentleOvertime} onCheckedChange={(v) => void update({ gentleOvertime: v })} aria-label="Gentle overtime" />
        </SettingRow>
        <SettingRow title="Idle detection" description="Pause when you're away from the keyboard, and ask whether to count it.">
          <Select value={String(settings.idleThresholdSec)} onValueChange={(v) => void update({ idleThresholdSec: Number(v) })}>
            <SelectTrigger className="w-40" aria-label="Idle detection threshold">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="180">After 3 minutes</SelectItem>
              <SelectItem value="300">After 5 minutes</SelectItem>
              <SelectItem value="600">After 10 minutes</SelectItem>
              <SelectItem value="0">Never</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow title="Completion chime" description="A soft tone when a session or break ends.">
          <div className="flex items-center gap-4">
            <div className={cn("flex items-center gap-3 transition-opacity", !settings.soundEnabled && "pointer-events-none opacity-40")}>
              <Slider
                className="w-28"
                min={0.1}
                max={1}
                step={0.05}
                value={[settings.soundVolume]}
                onValueChange={([v]) => setSettings((s) => (s ? { ...s, soundVolume: v } : s))}
                onValueCommit={([v]) => void update({ soundVolume: v })}
                aria-label="Chime volume"
                disabled={!settings.soundEnabled}
              />
              <span className="w-9 text-right text-sm text-muted-foreground tabular">{Math.round(settings.soundVolume * 100)}%</span>
              <Hint label="Play a sample">
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Play sample chime"
                  onClick={() => playChime("focus_done", settings.soundVolume)}
                >
                  <Volume2 />
                </Button>
              </Hint>
            </div>
            <Switch checked={settings.soundEnabled} onCheckedChange={(v) => void update({ soundEnabled: v })} aria-label="Completion chime" />
          </div>
        </SettingRow>
          </Card>
        </SectionPanel>

        <SectionPanel value="pill" title="Pill">
          <Card className="gap-0 py-0">
        <SettingRow title="Position" description="Where it sits on the top edge. You can also drag it.">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={pillPos}
            onValueChange={async (v) => {
              if (!v) return;
              const snapped = await api.setPillOffset(v === "left" ? -280 : v === "right" ? 280 : 0, true);
              setSettings((s) => (s ? { ...s, pillOffsetX: snapped } : s));
            }}
            aria-label="Pill position"
          >
            <ToggleGroupItem value="left" className="px-3">Left</ToggleGroupItem>
            <ToggleGroupItem value="center" className="px-3">Center</ToggleGroupItem>
            <ToggleGroupItem value="right" className="px-3">Right</ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>
        <SettingRow title="Pill size" description="Size of the floating pill.">
          <div className="flex items-center gap-3">
            <Slider
              className="w-28"
              min={0.85}
              max={1.4}
              step={0.05}
              value={[settings.pillScale]}
              onValueChange={([v]) => {
                if (v !== settings.pillScale) void update({ pillScale: v });
              }}
              onValueCommit={([v]) => void update({ pillScale: v })}
              aria-label="Pill size"
            />
            <span className="w-10 text-right text-sm text-muted-foreground tabular">
              {Math.round(settings.pillScale * 100)}%
            </span>
          </div>
        </SettingRow>
        <SettingRow
          title="Idle style"
          description="A slim notch, or Loco in a small circle, when idle."
        >
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={settings.idlePillStyle}
            onValueChange={(v) => {
              if (v === "notch" || v === "orb") void update({ idlePillStyle: v });
            }}
            aria-label="Idle pill style"
          >
            <ToggleGroupItem value="notch" className="px-3">Notch</ToggleGroupItem>
            <ToggleGroupItem value="orb" className="px-3">Loco</ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>
        {settings.idlePillStyle === "notch" && (
          <>
            <SettingRow title="Notch size" description="Size of the top-edge notch.">
              <div className="flex items-center gap-3">
                <Slider
                  className="w-28"
                  min={0.7}
                  max={2.0}
                  step={0.05}
                  value={[settings.notchScale]}
                  onValueChange={([v]) => {
                    if (v !== settings.notchScale) void update({ notchScale: v });
                  }}
                  onValueCommit={([v]) => void update({ notchScale: v })}
                  aria-label="Notch size"
                />
                <span className="w-10 text-right text-sm text-muted-foreground tabular">
                  {Math.round(settings.notchScale * 100)}%
                </span>
              </div>
            </SettingRow>
            <SettingRow
              title="Keep notch during sessions"
              description="Show timer progress on the notch instead."
            >
              <Switch
                checked={settings.notchWhileActive}
                onCheckedChange={(v) => void update({ notchWhileActive: v })}
                aria-label="Keep notch during sessions"
              />
            </SettingRow>
          </>
        )}
          </Card>
        </SectionPanel>

        <SectionPanel value="tasks" title="Tasks">
          <Card className="gap-0 py-0">
        <SettingRow title="Default reminder schedule" description="Pre-filled when you add a deadline to a task.">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={settings.defaultReminderMode}
            onValueChange={(v) => {
              if (v === "spaced" || v === "custom" || v === "none") {
                void update({ defaultReminderMode: v as ReminderMode });
              }
            }}
            aria-label="Default reminder schedule"
          >
            <ToggleGroupItem value="spaced" className="px-3">Spaced</ToggleGroupItem>
            <ToggleGroupItem value="custom" className="px-3">Custom</ToggleGroupItem>
            <ToggleGroupItem value="none" className="px-3">Off</ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>
        {settings.defaultReminderMode === "spaced" && (() => {
          const parts = spacingToUnitParts(settings.defaultReminderSpacingSec);
          return (
            <SettingRow title="Default count and spacing" description="How many reminders, and how far apart.">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-xs"
                    aria-label="Fewer default reminders"
                    disabled={settings.defaultReminderCount <= 0}
                    onClick={() => void update({ defaultReminderCount: Math.max(0, settings.defaultReminderCount - 1) })}
                  >
                    <Minus />
                  </Button>
                  <span className="w-7 text-center text-sm font-medium tabular">{settings.defaultReminderCount}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-xs"
                    aria-label="More default reminders"
                    disabled={settings.defaultReminderCount >= 10}
                    onClick={() => void update({ defaultReminderCount: Math.min(10, settings.defaultReminderCount + 1) })}
                  >
                    <Plus />
                  </Button>
                </div>
                {settings.defaultReminderCount > 0 && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">every</span>
                    <Input
                      type="number"
                      min={1}
                      max={parts.unit === "day" ? 7 : parts.unit === "hr" ? 168 : 1440}
                      value={parts.value}
                      onChange={(e) => {
                        const v = Math.max(1, Number(e.target.value) || 1);
                        void update({ defaultReminderSpacingSec: unitPartsToSec(v, parts.unit) });
                      }}
                      aria-label="Default reminder spacing value"
                      className="h-8 w-16 text-center tabular"
                    />
                    <Select
                      value={parts.unit}
                      onValueChange={(u) =>
                        void update({
                          defaultReminderSpacingSec: unitPartsToSec(parts.value, u as "min" | "hr" | "day"),
                        })
                      }
                    >
                      <SelectTrigger className="h-8 w-20" aria-label="Default reminder spacing unit">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align="end">
                        <SelectItem value="min">min</SelectItem>
                        <SelectItem value="hr">hr</SelectItem>
                        <SelectItem value="day">day</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            </SettingRow>
          );
        })()}
        {settings.defaultReminderMode === "custom" && (
          <SettingRow title="Default lead times" description="Which offsets are pre-selected in custom reminder mode.">
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: "15m", sec: 900 },
                { label: "30m", sec: 1800 },
                { label: "1h", sec: 3600 },
                { label: "3h", sec: 10800 },
                { label: "1d", sec: 86400 },
              ].map((opt) => {
                const active = settings.defaultReminderOffsetsSec.includes(opt.sec);
                return (
                  <Button
                    key={opt.sec}
                    type="button"
                    size="xs"
                    variant={active ? "default" : "outline"}
                    onClick={() => {
                      const next = active
                        ? settings.defaultReminderOffsetsSec.filter((x) => x !== opt.sec)
                        : [...settings.defaultReminderOffsetsSec, opt.sec].sort((a, b) => b - a);
                      void update({ defaultReminderOffsetsSec: next });
                    }}
                  >
                    {opt.label}
                  </Button>
                );
              })}
            </div>
          </SettingRow>
        )}
        {settings.defaultReminderMode !== "none" && (
          <SettingRow title="Notify at deadline" description="A final notification when a task is due.">
            <Switch
              checked={settings.defaultRemindAtDue}
              onCheckedChange={(v) => void update({ defaultRemindAtDue: v })}
              aria-label="Notify at deadline by default"
            />
          </SettingRow>
        )}
        <SettingRow title="Sort tasks by deadline" description="Keep overdue and upcoming tasks at the top.">
          <Switch
            checked={settings.autoSortByDeadline}
            onCheckedChange={(v) => void update({ autoSortByDeadline: v })}
            aria-label="Sort tasks by deadline"
          />
        </SettingRow>
        <SettingRow title="Hold early reminders during focus" description="Wait for a break. Due-time alerts still show.">
          <Switch
            checked={settings.holdRemindersDuringFocus}
            onCheckedChange={(v) => void update({ holdRemindersDuringFocus: v })}
            aria-label="Hold early reminders during focus"
          />
        </SettingRow>
        <SettingRow title="Deadline dot on pill" description="Amber when a task is due soon, red when overdue.">
          <Switch
            checked={settings.pillDeadlineIndicator}
            onCheckedChange={(v) => void update({ pillDeadlineIndicator: v })}
            aria-label="Deadline dot on pill"
          />
        </SettingRow>
          </Card>
        </SectionPanel>

        <SyncPanel />

        <RulesPanel rules={rules} setRules={setRules} recentExes={recentExes} />

        <SectionPanel value="privacy" title="Privacy & data">
          <Card className="gap-0 py-0">
        <SettingRow title="Track active apps" description="Record which app is in the foreground during focus sessions to measure distraction.">
          <Switch checked={settings.appTrackingEnabled} onCheckedChange={(v) => void update({ appTrackingEnabled: v })} aria-label="Track active apps" />
        </SettingRow>
        <SettingRow title="Privacy mode" description="Store only app names and categories. Window and tab titles are never saved.">
          <Switch checked={settings.privacyMode} onCheckedChange={(v) => void update({ privacyMode: v })} aria-label="Privacy mode" />
        </SettingRow>
            <ExportRow />
          </Card>
        </SectionPanel>

        <SectionPanel value="shortcuts" title="Shortcuts">
          <Card className="gap-0 py-0">
            {SHORTCUTS.map(([keys, label]) => (
              <div key={keys} className="flex items-center justify-between gap-4 border-b px-6 py-3 text-sm last:border-b-0">
                <span>{label}</span>
                <KbdGroup>
                  {keys.split(/\+| /).map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </KbdGroup>
              </div>
            ))}
          </Card>
          <p className="px-1 text-sm text-muted-foreground">Ctrl+Alt shortcuts work from any app.</p>
        </SectionPanel>
      </div>
    </TabsPrimitive.Root>
  );
}

function SectionPanel({
  value,
  title,
  actions,
  children,
}: {
  value: SectionId;
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <TabsPrimitive.Content value={value} className="animate-enter space-y-4 outline-none">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {actions}
      </div>
      {children}
    </TabsPrimitive.Content>
  );
}

function UpdateRows({
  settings,
  onToggleAutoCheck,
}: {
  settings: AppSettings;
  onToggleAutoCheck: (enabled: boolean) => void;
}) {
  const [version, setVersion] = useState<string>("");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgressEvent | null>(null);
  const [checkedUpToDate, setCheckedUpToDate] = useState(false);

  useEffect(() => {
    void api.getAppVersion().then(setVersion).catch(() => undefined);
    void api.getCachedUpdate().then((info) => info && setUpdateInfo(info)).catch(() => undefined);
    let unsubAvail: (() => void) | undefined;
    let unsubProg: (() => void) | undefined;
    void onUpdateAvailable((info) => {
      setUpdateInfo(info);
      setCheckedUpToDate(false);
    }).then((fn) => {
      unsubAvail = fn;
    });
    void onUpdateProgress((ev) => setProgress(ev)).then((fn) => {
      unsubProg = fn;
    });
    return () => {
      unsubAvail?.();
      unsubProg?.();
    };
  }, []);

  const checkNow = async () => {
    setChecking(true);
    setCheckedUpToDate(false);
    try {
      const info = await api.checkForUpdate();
      setUpdateInfo(info);
      if (!info.available) {
        setCheckedUpToDate(true);
        toast("Locus is up to date", { duration: 2500 });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  const installNow = async () => {
    setInstalling(true);
    setProgress({ stage: "downloading", downloadedBytes: 0, totalBytes: null });
    try {
      await api.installUpdate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setInstalling(false);
      setProgress(null);
    }
  };

  const pct =
    progress?.stage === "downloading" && progress.totalBytes && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100))
      : null;

  const statusText = installing
    ? progress?.stage === "restarting"
      ? "Restarting Locus…"
      : progress?.stage === "installing"
        ? "Installing update…"
        : pct !== null
          ? `Downloading update (${pct}%)…`
          : "Downloading update…"
    : updateInfo?.available && updateInfo.version
      ? `Version ${updateInfo.version} is available.`
      : checkedUpToDate
        ? `Version ${version || updateInfo?.currentVersion || "0.1.0"} is up to date.`
        : `Currently running version ${version || "0.1.0"}.`;

  return (
    <>
      <SettingRow title="Updates" description={statusText}>
        <div className="flex items-center gap-2">
          {updateInfo?.available && !installing && (
            <Button size="sm" onClick={() => void installNow()}>
              <Download />
              Install & restart
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={checking || installing}
            onClick={() => void checkNow()}
          >
            <RefreshCw className={cn(checking && "animate-spin")} />
            {checking ? "Checking…" : "Check for updates"}
          </Button>
        </div>
      </SettingRow>
      <SettingRow
        title="Check for updates on launch"
        description="Look for a newer signed release on GitHub when Locus starts. Turn off to stay fully offline."
      >
        <Switch
          checked={settings.autoCheckUpdates}
          onCheckedChange={onToggleAutoCheck}
          aria-label="Check for updates on launch"
        />
      </SettingRow>
    </>
  );
}

function SettingRow({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b px-6 py-3 last:border-b-0">
      <div className="min-w-0 max-w-lg flex-[1_1_10rem] space-y-0.5">
        <div className="text-sm font-medium">{title}</div>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  );
}

function formatLastSynced(ts: number | null | undefined, nowSec: number): string {
  if (!ts || ts <= 0) return "Never synced";
  const diff = Math.max(0, nowSec - ts);
  if (diff < 60) return "Synced just now";
  if (diff < 3600) return `Synced ${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `Synced ${Math.floor(diff / 3600)}h ago`;
  return `Synced ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(ts * 1000))}`;
}

function SyncPanel() {
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deviceNameDraft, setDeviceNameDraft] = useState("");
  const editingNameRef = useRef(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [startingPair, setStartingPair] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const fetchStatus = useCallback(() => {
    setLoadError(null);
    void api
      .getSyncStatus()
      .then((s) => {
        setSyncStatus(s);
        if (!editingNameRef.current) {
          setDeviceNameDraft(s.deviceName);
        }
      })
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : String(err)));
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchStatus();
    let unsub: (() => void) | undefined;
    void onSyncStatus((s) => {
      if (cancelled) return;
      setSyncStatus(s);
      if (!editingNameRef.current) {
        setDeviceNameDraft(s.deviceName);
      }
      if (!s.pairing) {
        setManualOpen(false);
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
      } else {
        unsub = fn;
      }
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [fetchStatus]);

  const hasPairing = Boolean(syncStatus?.pairing);
  useEffect(() => {
    setNowSec(Math.floor(Date.now() / 1000));
    const ms = hasPairing ? 1000 : 30000;
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), ms);
    return () => window.clearInterval(id);
  }, [hasPairing]);

  const commitDeviceName = async () => {
    editingNameRef.current = false;
    if (!syncStatus) return;
    const trimmed = deviceNameDraft.trim();
    if (!trimmed) {
      setDeviceNameDraft(syncStatus.deviceName);
      return;
    }
    if (trimmed === syncStatus.deviceName) return;
    try {
      const next = await api.setSyncDeviceName(trimmed);
      setSyncStatus(next);
      setDeviceNameDraft(next.deviceName);
    } catch (err) {
      setDeviceNameDraft(syncStatus.deviceName);
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartPairing = async () => {
    setStartingPair(true);
    try {
      const pairing = await api.startPairing();
      setNowSec(Math.floor(Date.now() / 1000));
      setManualOpen(false);
      setSyncStatus((prev) => (prev ? { ...prev, pairing, serverRunning: true, lastError: null } : prev));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingPair(false);
    }
  };

  const handleCancelPairing = async () => {
    try {
      await api.cancelPairing();
      setManualOpen(false);
      setSyncStatus((prev) => (prev ? { ...prev, pairing: null } : prev));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSyncNow = async () => {
    try {
      await api.triggerSyncNow();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUnpair = async () => {
    const dev = syncStatus?.pairedDevice;
    if (!dev) return;
    try {
      const removed = await api.unpairDevice(dev.deviceId);
      setSyncStatus((prev) =>
        prev ? { ...prev, pairedDevice: null, connected: false, syncing: false } : prev,
      );
      toast(`Unpaired ${dev.name}`, {
        duration: 6000,
        action: removed
          ? {
              label: "Undo",
              onClick: () => {
                void api.restoreUnpairedDevice(removed).catch((err: unknown) => {
                  toast.error(err instanceof Error ? err.message : String(err));
                });
              },
            }
          : undefined,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleGuard = async (enabled: boolean) => {
    try {
      const next = await api.setPhoneDistractionGuard(enabled);
      setSyncStatus(next);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const computerNameRow = (
    <SettingRow title="This computer" description="Name shown on your paired phone.">
      <Input
        value={deviceNameDraft}
        onFocus={() => {
          editingNameRef.current = true;
        }}
        onChange={(e) => setDeviceNameDraft(e.target.value)}
        onBlur={() => void commitDeviceName()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.currentTarget.blur();
          } else if (e.key === "Escape" && syncStatus) {
            setDeviceNameDraft(syncStatus.deviceName);
            editingNameRef.current = false;
            e.currentTarget.blur();
          }
        }}
        maxLength={40}
        className="h-8 w-48"
        aria-label="This computer name"
      />
    </SettingRow>
  );

  return (
    <SectionPanel value="sync" title="Sync">
      {loadError ? (
        <StateEmpty compact title="Couldn't load sync status" description={loadError}>
          <Button variant="outline" size="sm" onClick={fetchStatus}>
            Try again
          </Button>
        </StateEmpty>
      ) : !syncStatus ? (
        <Skeleton className="h-36 rounded-xl" />
      ) : syncStatus.pairing ? (
        (() => {
          const pairing = syncStatus.pairing;
          const remainingSec = Math.max(0, pairing.expiresAtUtc - nowSec);
          const mins = Math.floor(remainingSec / 60);
          const secs = String(remainingSec % 60).padStart(2, "0");
          return (
            <Card className="px-6 py-5">
              <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
                <img
                  src={"data:image/svg+xml;utf8," + encodeURIComponent(pairing.qrSvg)}
                  alt="Pairing QR code"
                  className="size-40 shrink-0 rounded-lg bg-white p-1.5"
                />
                <div className="min-w-0 flex-1 space-y-2.5">
                  <p className="text-sm">
                    On your phone, open Locus, go to Settings and tap Pair, then scan this code.
                  </p>
                  <p className="text-xs text-muted-foreground tabular">
                    {remainingSec > 0 ? `Expires in ${mins}:${secs}` : "This code has expired. Cancel and pair again for a new one."}
                  </p>
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setManualOpen((o) => !o)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Can&apos;t scan? Type the code instead
                      <ChevronDown className={cn("size-3.5 transition-transform", manualOpen && "rotate-180")} />
                    </button>
                    {manualOpen && (
                      <div className="space-y-1 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-muted-foreground">Address</span>
                          <span className="font-mono select-all">
                            {pairing.ips[0] ?? "127.0.0.1"}:{pairing.port}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-muted-foreground">Code</span>
                          <span className="font-mono tracking-wider select-all">{pairing.pairCode}</span>
                        </div>
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    If your phone can&apos;t connect, allow Locus through Windows Firewall for private networks.
                  </p>
                  <div className="pt-0.5">
                    <Button size="sm" variant="outline" onClick={() => void handleCancelPairing()}>
                      Cancel
                    </Button>
                  </div>
                </div>
              </div>
            </Card>
          );
        })()
      ) : syncStatus.pairedDevice ? (
        <>
          <Card className="gap-0 py-0">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b px-6 py-3">
              <div className="min-w-0 flex-[1_1_10rem] space-y-0.5">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      syncStatus.connected ? "bg-focus" : "bg-muted-foreground/40",
                    )}
                  />
                  <span className="truncate text-sm font-medium">{syncStatus.pairedDevice.name}</span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {syncStatus.syncing ? "Syncing…" : syncStatus.connected ? "Connected" : "Not connected"} ·{" "}
                  {formatLastSynced(
                    syncStatus.lastSyncedAtUtc ?? syncStatus.pairedDevice.lastSyncedAtUtc,
                    nowSec,
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={syncStatus.syncing || !syncStatus.connected}
                  onClick={() => void handleSyncNow()}
                >
                  {syncStatus.syncing ? "Syncing…" : "Sync now"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => void handleUnpair()}
                >
                  Unpair
                </Button>
              </div>
            </div>
            <SettingRow
              title="Count phone distractions"
              description={`Distracting apps on ${syncStatus.pairedDevice.name} count against focus on this computer.`}
            >
              <Switch
                checked={syncStatus.phoneDistractionGuard}
                onCheckedChange={(v) => void handleToggleGuard(v)}
                aria-label="Count phone distractions"
              />
            </SettingRow>
            {computerNameRow}
          </Card>
          <p className="px-1 text-xs text-muted-foreground" title={syncStatus.lastError ?? undefined}>
            {syncStatus.connected
              ? "Syncs over your Wi-Fi only. Nothing goes to the cloud."
              : `Open Locus on ${syncStatus.pairedDevice.name} and keep both on the same Wi-Fi.`}
          </p>
        </>
      ) : (
        <>
          <Card className="gap-0 py-0">
            {computerNameRow}
            <SettingRow
              title="Pair phone"
              description="See this computer's timer on your Android phone and keep tasks and sessions in sync."
            >
              <Button size="sm" disabled={startingPair} onClick={() => void handleStartPairing()}>
                {startingPair ? "Starting…" : "Pair phone"}
              </Button>
            </SettingRow>
          </Card>
          <p className="px-1 text-xs text-muted-foreground">
            Syncs over your Wi-Fi only, encrypted. Nothing goes to the cloud.
          </p>
        </>
      )}
    </SectionPanel>
  );
}

function RulesPanel({
  rules,
  setRules,
  recentExes,
}: {
  rules: AppRule[];
  setRules: (r: AppRule[]) => void;
  recentExes: string[];
}) {
  const [exe, setExe] = useState("");
  const [pattern, setPattern] = useState("");
  const [label, setLabel] = useState("");
  const [cls, setCls] = useState<Classification>("focused");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<{ field: "exe" | "pattern"; message: string } | null>(null);

  const refresh = useCallback(() => void api.getAppRules().then(setRules), [setRules]);
  const del = useUndoableDelete<AppRule>({
    getId: (r) => r.id,
    describe: (r) => `rule for ${r.displayLabel ?? r.appExe}`,
    commit: (r) => api.removeAppRule(r.id),
    onCommitted: refresh,
  });

  const active = rules.filter((r) => !del.isPending(r));
  const q = query.trim().toLowerCase();
  const visible = q
    ? active.filter((r) =>
        [r.appExe, r.displayLabel ?? "", r.titlePattern ?? "", r.classification].some((f) => f.toLowerCase().includes(q)),
      )
    : active;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanExe = exe.trim().toLowerCase();
    const cleanPattern = pattern.trim();
    if (!cleanExe) {
      setError({ field: "exe", message: "Enter an app executable, like code.exe." });
      return;
    }
    if (cleanPattern) {
      try {
        new RegExp(cleanPattern);
      } catch {
        setError({ field: "pattern", message: "That title pattern isn't a valid regular expression." });
        return;
      }
    }
    setError(null);
    await api.saveAppRule({
      id: 0,
      appExe: cleanExe,
      titlePattern: cleanPattern || null,
      displayLabel: label.trim() || null,
      classification: cls,
      priority: cleanPattern ? 85 : 60,
    });
    setExe("");
    setPattern("");
    setLabel("");
    refresh();
    toast.success(`Added rule for ${label.trim() || cleanExe}`);
  };

  return (
    <SectionPanel
      value="rules"
      title="App rules"
      actions={
        active.length >= 5 && (
            <InputGroup className="w-56">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${active.length} rules`}
                aria-label="Search rules"
              />
              {query && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => setQuery("")}>
                    <X />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
        )
      }
    >
      <p className="-mt-2 text-sm text-muted-foreground">
        Which apps and sites count as focused, neutral or distracting.
      </p>
      <Card className="gap-5 px-6 py-5">
        <form onSubmit={add} noValidate className="space-y-2">
          <datalist id="locus-recent-exes">
            {recentExes.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
          <div className="grid items-end gap-3 @lg:grid-cols-2 @4xl:grid-cols-[1fr_1fr_1fr_9.5rem_auto]">
            <div className="space-y-1.5">
              <Label htmlFor="rule-exe">App</Label>
              <Input
                id="rule-exe"
                list="locus-recent-exes"
                placeholder="code.exe"
                value={exe}
                onChange={(e) => {
                  setExe(e.target.value);
                  if (error?.field === "exe") setError(null);
                }}
                aria-invalid={error?.field === "exe" || undefined}
                className="font-mono text-[13px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rule-pattern">
                Title or site <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id="rule-pattern"
                placeholder="YouTube|x.com"
                value={pattern}
                onChange={(e) => {
                  setPattern(e.target.value);
                  if (error?.field === "pattern") setError(null);
                }}
                aria-invalid={error?.field === "pattern" || undefined}
                className="font-mono text-[13px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rule-label">
                Display name <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input id="rule-label" placeholder="VS Code" value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rule-class">Counts as</Label>
              <Select value={cls} onValueChange={(v) => setCls(v as Classification)}>
                <SelectTrigger id="rule-class" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CLASSIFICATIONS.map((c) => (
                    <SelectItem key={c} value={c}>
                      <span className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />
                      {CLASSIFICATION_LABEL[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button type="submit">
              <Plus />
              Add rule
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error.message}
            </p>
          )}
        </form>

        <Separator />

        {visible.length === 0 ? (
          q ? (
            <StateEmpty compact title={`No rules match “${query.trim()}”`}>
              <Button variant="outline" size="sm" onClick={() => setQuery("")}>
                Clear search
              </Button>
            </StateEmpty>
          ) : (
            <StateEmpty
              compact
              title="No rules yet"
              description="Add an app above. Use a window title pattern to treat specific sites differently, like YouTube in Chrome."
            />
          )
        ) : (
          <div className="max-h-[max(8rem,calc(100svh-30rem))] overflow-y-auto rounded-lg border">
            <Table>
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-4">App</TableHead>
                  <TableHead>Title or site</TableHead>
                  <TableHead>Counts as</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((r) => (
                  <TableRow key={r.id} className="group">
                    <TableCell className="pl-4">
                      <div className="flex flex-col">
                        <span className="font-medium">{r.displayLabel ?? r.appExe}</span>
                        {r.displayLabel && <span className="font-mono text-xs text-muted-foreground">{r.appExe}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-56">
                      {r.titlePattern ? (
                        <code className="inline-block max-w-full truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground" title={r.titlePattern}>
                          {r.titlePattern}
                        </code>
                      ) : (
                        <span className="text-muted-foreground">Any</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <ClassificationBadge value={r.classification} />
                    </TableCell>
                    <TableCell className="pr-3 text-right">
                      <Hint label="Delete rule" side="left">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Delete rule for ${r.appExe}`}
                          className="text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100"
                          onClick={() => void del.stage(r)}
                        >
                          <Trash2 />
                        </Button>
                      </Hint>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>
    </SectionPanel>
  );
}

function ExportRow() {
  const [busy, setBusy] = useState<"json" | "csv" | null>(null);
  const run = async (format: "json" | "csv") => {
    setBusy(format);
    try {
      const path = await api.exportData(format);
      toast.success(`Exported ${format.toUpperCase()}`, { description: path });
    } catch (err) {
      toast.error("Export failed", { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <SettingRow
      title="Export data"
      description="Save every session, task and rule to your Downloads folder, for a spreadsheet or a backup."
    >
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void run("json")}>
          <Download />
          JSON
        </Button>
        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void run("csv")}>
          <Download />
          CSV
        </Button>
      </div>
    </SettingRow>
  );
}
