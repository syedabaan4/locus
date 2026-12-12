import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Download, Minus, Plus, RefreshCw, Search, Trash2, Volume2, X } from "lucide-react";
import { toast } from "sonner";
import { ClassificationBadge, CLASSIFICATION_DOT, CLASSIFICATION_LABEL, CLASSIFICATIONS, type Classification } from "@/components/locus/classification";
import { Hint } from "@/components/locus/hint";
import { PageHeader } from "@/components/locus/page-header";
import { StateEmpty } from "@/components/locus/state-empty";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { useUndoableDelete } from "@/hooks/use-undoable-delete";
import { api, onUpdateAvailable, onUpdateProgress } from "@/lib/api";
import { playChime } from "@/lib/audio";
import { spacingToUnitParts, unitPartsToSec } from "@/lib/deadlines";
import type { AppRule, AppSettings, ReminderMode, UpdateInfo, UpdateProgressEvent } from "@/lib/types";
import { cn } from "@/lib/utils";

const SHORTCUTS: Array<[string, string]> = [
  ["Ctrl+Alt+L", "Open or close the panel"],
  ["Ctrl+Alt+S", "Start or pause focus"],
  ["Ctrl+1–5", "Switch dashboard view"],
  ["Ctrl+B", "Toggle sidebar"],
  ["[ ]", "Previous / next period"],
  ["Ctrl+Z", "Undo a delete"],
];

export function SettingsView() {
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
      <div aria-busy="true" className="space-y-6">
        <span className="sr-only">Loading settings</span>
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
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
    <div className="space-y-6">
      <PageHeader title="Settings" description="Changes save automatically." />

      <Card className="gap-0 py-0">
        <SectionHeader title="Focus" />
        <SettingRow title="Gentle overtime" description="When time is up, chime softly and keep counting instead of interrupting you.">
          <Switch checked={settings.gentleOvertime} onCheckedChange={(v) => void update({ gentleOvertime: v })} aria-label="Gentle overtime" />
        </SettingRow>
        <SettingRow title="Idle detection" description="Ask what to do with the time after you've been away from the keyboard.">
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

      <Card className="gap-0 py-0">
        <SectionHeader title="Tasks & reminders" description="Defaults for task deadlines and approaching notifications" />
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
            <SettingRow title="Default count and spacing" description="How many reminders to send before a deadline and how far apart.">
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
          <SettingRow title="Notify at deadline" description="Include a final notification right when a task is due.">
            <Switch
              checked={settings.defaultRemindAtDue}
              onCheckedChange={(v) => void update({ defaultRemindAtDue: v })}
              aria-label="Notify at deadline by default"
            />
          </SettingRow>
        )}
        <SettingRow title="Sort tasks by deadline" description="Automatically float overdue and approaching tasks to the top of the list.">
          <Switch
            checked={settings.autoSortByDeadline}
            onCheckedChange={(v) => void update({ autoSortByDeadline: v })}
            aria-label="Sort tasks by deadline"
          />
        </SettingRow>
        <SettingRow title="Hold early reminders during focus" description="Wait for a break or end of session before showing early reminders. Final due-time alerts still notify.">
          <Switch
            checked={settings.holdRemindersDuringFocus}
            onCheckedChange={(v) => void update({ holdRemindersDuringFocus: v })}
            aria-label="Hold early reminders during focus"
          />
        </SettingRow>
        <SettingRow title="Deadline dot on pill" description="Show a subtle amber or red dot on the pill when a task is approaching or overdue.">
          <Switch
            checked={settings.pillDeadlineIndicator}
            onCheckedChange={(v) => void update({ pillDeadlineIndicator: v })}
            aria-label="Deadline dot on pill"
          />
        </SettingRow>
      </Card>

      <Card className="gap-0 py-0">
        <SectionHeader title="Tracking & privacy" description="App tracking runs locally and is never uploaded" />
        <SettingRow title="Track active apps" description="Record which app is in the foreground during focus sessions to measure distraction.">
          <Switch checked={settings.appTrackingEnabled} onCheckedChange={(v) => void update({ appTrackingEnabled: v })} aria-label="Track active apps" />
        </SettingRow>
        <SettingRow title="Privacy mode" description="Store only app names and categories. Window and tab titles are never saved.">
          <Switch checked={settings.privacyMode} onCheckedChange={(v) => void update({ privacyMode: v })} aria-label="Privacy mode" />
        </SettingRow>
      </Card>

      <Card className="gap-0 py-0">
        <SectionHeader title="Floating pill" />
        <SettingRow title="Position" description="Snap the pill along the top edge, or drag it anywhere.">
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
        <SettingRow title="Pill size" description="Adjust the size of the floating pill.">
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
          description="Tuck into a minimal top-edge notch when idle, or float as a circle."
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
            <ToggleGroupItem value="orb" className="px-3">Orb</ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>
        {settings.idlePillStyle === "notch" && (
          <>
            <SettingRow title="Notch size" description="Adjust the size of the top-edge notch.">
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
              description="Stay tucked as a notch while a timer runs and show progress on the bar."
            >
              <Switch
                checked={settings.notchWhileActive}
                onCheckedChange={(v) => void update({ notchWhileActive: v })}
                aria-label="Keep notch during sessions"
              />
            </SettingRow>
          </>
        )}
        <SettingRow
          title="Colored idle ring"
          description="Tint the idle pill ring with the app icon gradient instead of monochrome white."
        >
          <Switch
            checked={settings.coloredIdleRing}
            onCheckedChange={(v) => void update({ coloredIdleRing: v })}
            aria-label="Colored idle ring"
          />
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
        <SettingRow title="Launch at sign-in" description="Open Locus in the background when you sign in to Windows.">
          <Switch checked={settings.autostartEnabled} onCheckedChange={(v) => void update({ autostartEnabled: v })} aria-label="Launch at sign-in" />
        </SettingRow>
      </Card>

      <RulesCard rules={rules} setRules={setRules} recentExes={recentExes} />

      <UpdatesCard settings={settings} onToggleAutoCheck={(v) => void update({ autoCheckUpdates: v })} />

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Keyboard shortcuts</CardTitle>
            <CardDescription>Global hotkeys work from any app</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {SHORTCUTS.map(([keys, label]) => (
              <div key={keys} className="flex items-center justify-between gap-4 text-sm">
                <span className="text-muted-foreground">{label}</span>
                <KbdGroup>
                  {keys.split(/\+| /).map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </KbdGroup>
              </div>
            ))}
          </CardContent>
        </Card>
        <ExportCard />
      </div>
    </div>
  );
}

function UpdatesCard({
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
        ? `Version ${version || updateInfo?.currentVersion || "0.1.0"} — up to date.`
        : `Currently running version ${version || "0.1.0"}.`;

  return (
    <Card className="gap-0 py-0">
      <SectionHeader title="Updates" description="Signed updates fetched directly from GitHub Releases" />
      <SettingRow title="App version" description={statusText}>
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
        title="Check automatically on launch"
        description="Quietly check GitHub Releases for a newer version when Locus starts. Turn off to stay strictly offline."
      >
        <Switch
          checked={settings.autoCheckUpdates}
          onCheckedChange={onToggleAutoCheck}
          aria-label="Check automatically on launch"
        />
      </SettingRow>
    </Card>
  );
}

function SectionHeader({ title, description }: { title: string; description?: string }) {
  return (
    <CardHeader className="border-b py-5 [.border-b]:pb-5">
      <CardTitle>{title}</CardTitle>
      {description && <CardDescription>{description}</CardDescription>}
    </CardHeader>
  );
}

function SettingRow({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-b px-6 py-4 last:border-b-0">
      <div className="min-w-0 max-w-lg space-y-0.5">
        <div className="text-sm font-medium">{title}</div>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  );
}

function RulesCard({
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
    <Card>
      <CardHeader>
        <CardTitle>App rules</CardTitle>
        <CardDescription>Decide which apps and sites count as focused, neutral or distracting</CardDescription>
        {active.length >= 5 && (
          <CardAction>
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
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-5">
        <form onSubmit={add} noValidate className="space-y-2">
          <datalist id="locus-recent-exes">
            {recentExes.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
          <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_9.5rem_auto]">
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
                Window title <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id="rule-pattern"
                placeholder="YouTube|Reddit"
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
          <div className="max-h-80 overflow-y-auto rounded-lg border">
            <Table>
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-4">App</TableHead>
                  <TableHead>Window title</TableHead>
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
      </CardContent>
    </Card>
  );
}

function ExportCard() {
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
    <Card>
      <CardHeader>
        <CardTitle>Your data</CardTitle>
        <CardDescription>Export every session, task and rule to your Downloads folder</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Locus never uploads anything. Exports are plain files you can open in a spreadsheet or keep as a backup.
        </p>
        <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy !== null} onClick={() => void run("json")}>
          <Download />
          Export JSON
        </Button>
        <Button variant="outline" disabled={busy !== null} onClick={() => void run("csv")}>
          <Download />
          Export CSV
        </Button>
        </div>
      </CardContent>
    </Card>
  );
}
