import { Check, Minus, Plus, Search, Trash2, X } from "lucide-react-native";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AppState, Pressable, View } from "react-native";
import { CLASSIFICATION_DOT, CLASSIFICATION_LABEL, CLASSIFICATIONS } from "@/components/locus/classification";
import { List, ListRow, SectionLabel } from "@/components/locus/list";
import { PairDesktopSheet } from "@/components/locus/pair-desktop-sheet";
import { PageHeader, Screen } from "@/components/locus/screen";
import { Sheet, SheetOption } from "@/components/locus/sheet";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatDateShort, formatTimeOfDay, localDateStr, spacingToUnitParts, unitPartsToSec } from "@/format";
import { cn } from "@/lib/utils";
import { classifyApp } from "@/db/queries";
import { locusNative, type InstalledAppInfo } from "@/native/locusNative";
import { useShallow } from "zustand/react/shallow";
import { Uniwind } from "uniwind";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import type { AndroidPermissionsStatus, AppRule, ReminderMode, ThemeMode } from "@/types";

const RULES_PAGE = 25;

export function SettingsScreen() {
  const {
    settings,
    rules,
    syncStatus,
    phoneDistractionGuard,
    updateSettings,
    saveRule,
    removeRule,
    unpairDevice,
    restoreUnpairedDevice,
    syncNow,
    updateSyncManualHost,
    setPhoneDistractionGuard,
  } = useLocusStore(
    useShallow((s) => ({
      settings: s.settings,
      rules: s.rules,
      syncStatus: s.syncStatus,
      phoneDistractionGuard: s.phoneDistractionGuard,
      updateSettings: s.updateSettings,
      saveRule: s.saveRule,
      removeRule: s.removeRule,
      unpairDevice: s.unpairDevice,
      restoreUnpairedDevice: s.restoreUnpairedDevice,
      syncNow: s.syncNow,
      updateSyncManualHost: s.updateSyncManualHost,
      setPhoneDistractionGuard: s.setPhoneDistractionGuard,
    })),
  );
  const [perms, setPerms] = useState<AndroidPermissionsStatus | null>(null);
  const [ruleQuery, setRuleQuery] = useState("");
  const [ruleLimit, setRuleLimit] = useState(RULES_PAGE);
  const [editingRule, setEditingRule] = useState<AppRule | null>(null);
  const [appPickerOpen, setAppPickerOpen] = useState(false);
  const [installedApps, setInstalledApps] = useState<InstalledAppInfo[]>([]);
  const [loadingApps, setLoadingApps] = useState(false);
  const [appPickerQuery, setAppPickerQuery] = useState("");
  const [appPickerLimit, setAppPickerLimit] = useState(40);
  const [pairOpen, setPairOpen] = useState(false);
  const [ipSheetOpen, setIpSheetOpen] = useState(false);
  const [manualHost, setManualHost] = useState("");
  const [manualPort, setManualPort] = useState("48219");
  const [ipError, setIpError] = useState<string | null>(null);
  const [savingIp, setSavingIp] = useState(false);

  const refreshPerms = useCallback(() => {
    void locusNative.getPermissions().then(setPerms).catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshPerms();
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") refreshPerms();
    });
    return () => sub.remove();
  }, [refreshPerms]);

  const parts = spacingToUnitParts(settings.defaultReminderSpacingSec);
  const q = ruleQuery.trim().toLowerCase();
  const matching = q
    ? rules.filter((r) => [r.displayLabel ?? "", r.appExe, r.classification].some((f) => f.toLowerCase().includes(q)))
    : rules;
  const shownRules = matching.slice(0, ruleLimit);

  const pickerQ = appPickerQuery.trim().toLowerCase();
  const filteredApps = pickerQ
    ? installedApps.filter((a) =>
        [a.appName, a.packageName].some((f) => f.toLowerCase().includes(pickerQ)),
      )
    : installedApps;
  const shownInstalledApps = filteredApps.slice(0, appPickerLimit);

  const openAppPicker = async () => {
    setAppPickerQuery("");
    setAppPickerLimit(40);
    setAppPickerOpen(true);
    if (!locusNative.hasInstalledAppsApi) {
      setInstalledApps([]);
      setLoadingApps(false);
      return;
    }
    setLoadingApps(true);
    try {
      const apps = await locusNative.listInstalledApps();
      setInstalledApps(apps);
    } finally {
      setLoadingApps(false);
    }
  };

  const deleteRule = (r: AppRule) => {
    const backup = { ...r };
    removeRule(r.id);
    useToastStore.getState().show(`Removed rule for ${r.displayLabel ?? r.appExe}`, {
      actionLabel: "Undo",
      onAction: () => saveRule({ ...backup, id: 0 }),
    });
  };

  const pairedDevice = syncStatus.paired ? syncStatus.pairedDevice : null;
  const lastSyncedText = formatLastSynced(syncStatus.lastSyncedAtUtc ?? pairedDevice?.lastSyncedAtUtc);
  const syncConnLabel = syncStatus.connected
    ? "Connected"
    : !syncStatus.onWifi
      ? "Connect to Wi-Fi to sync"
      : "Offline";
  const syncSubtitle = lastSyncedText ? `${syncConnLabel} · ${lastSyncedText}` : syncConnLabel;

  const openUpdateIp = () => {
    setManualHost(pairedDevice?.lastHost ?? "");
    setManualPort(String(pairedDevice?.lastPort ?? 48219));
    setIpError(null);
    setIpSheetOpen(true);
  };

  const handleSaveIp = async () => {
    const trimmedHost = manualHost.trim();
    const portNum = parseInt(manualPort.trim(), 10);
    if (!trimmedHost) {
      setIpError("Enter the desktop IP address.");
      return;
    }
    if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
      setIpError("Enter a valid port number.");
      return;
    }
    setIpError(null);
    setSavingIp(true);
    try {
      await updateSyncManualHost(trimmedHost, portNum);
      setIpSheetOpen(false);
      useToastStore.getState().show("Updated desktop IP");
    } catch (err) {
      setIpError(err instanceof Error ? err.message : "Could not update IP.");
    } finally {
      setSavingIp(false);
    }
  };

  const handleUnpair = async () => {
    const removed = await unpairDevice();
    if (!removed) return;
    useToastStore.getState().show(`Unpaired ${removed.name}`, {
      actionLabel: "Undo",
      onAction: () => {
        void restoreUnpairedDevice(removed);
      },
    });
  };

  return (
    <Screen>
      <PageHeader title="Settings" description="Changes save automatically." />

      {perms && (
        <View>
          <SectionLabel>Permissions</SectionLabel>
          <List>
            <SettingRow title="Notifications" description="Live timer in the status bar and deadline reminders.">
              {perms.notifications ? (
                <Allowed />
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onPress={async () => {
                    setPerms(await locusNative.requestNotificationPermission());
                    setTimeout(refreshPerms, 800);
                  }}
                >
                  <Text>Allow</Text>
                </Button>
              )}
            </SettingRow>
            <SettingRow title="Usage access" description="Detect distracting apps during focus. Stays on this device.">
              {perms.usageAccess ? (
                <Allowed />
              ) : (
                <Button variant="outline" size="sm" onPress={() => void locusNative.openUsageAccessSettings()}>
                  <Text>Open settings</Text>
                </Button>
              )}
            </SettingRow>
            {!perms.exactAlarms && (
              <SettingRow title="Exact alarms" description="Fire deadline reminders on the minute, even when Locus is closed.">
                <Button variant="outline" size="sm" onPress={() => void locusNative.openExactAlarmSettings()}>
                  <Text>Open settings</Text>
                </Button>
              </SettingRow>
            )}
          </List>
        </View>
      )}

      <View>
        <SectionLabel>Sync</SectionLabel>
        {!pairedDevice ? (
          <List>
            <SettingRow title="Desktop sync" description="Sync tasks, deadlines, sessions, and live timer over local Wi-Fi.">
              <Button variant="outline" size="sm" onPress={() => setPairOpen(true)}>
                <Text>Pair</Text>
              </Button>
            </SettingRow>
          </List>
        ) : (
          <List>
            <ListRow className="py-3.5">
              <View
                key={syncStatus.connected ? "connected" : "offline"}
                className={cn("size-2 shrink-0 rounded-full", syncStatus.connected ? "bg-focus" : "bg-muted-foreground/40")}
              />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-[15px]" numberOfLines={1}>
                  {pairedDevice.name}
                </Text>
                <Text className="text-[13px] leading-5 text-muted-foreground tabular-nums" numberOfLines={1}>
                  {syncSubtitle}
                </Text>
              </View>
              <Button
                variant="outline"
                size="sm"
                disabled={syncStatus.syncing || !syncStatus.connected}
                onPress={() => void syncNow()}
              >
                <Text>{syncStatus.syncing ? "Syncing…" : "Sync now"}</Text>
              </Button>
            </ListRow>
            <SettingRow
              title="Phone distraction guard"
              description="Watch for distracting phone apps during PC focus sessions. Synced."
            >
              <Switch checked={phoneDistractionGuard} onCheckedChange={setPhoneDistractionGuard} />
            </SettingRow>
            <View>
              <ListRow className="min-h-0 justify-between py-2.5">
                <Button variant="outline" size="sm" onPress={openUpdateIp}>
                  <Text>Update IP</Text>
                </Button>
                <Button variant="ghost" size="sm" onPress={() => void handleUnpair()}>
                  <Text className="text-destructive">Unpair</Text>
                </Button>
              </ListRow>
              {syncStatus.lastError ? (
                <Text className="px-4 pb-3 text-xs text-destructive">{syncStatus.lastError}</Text>
              ) : null}
            </View>
          </List>
        )}
      </View>

      <View>
        <SectionLabel>General</SectionLabel>
        <List>
          <View className="gap-3 px-4 py-3.5">
            <View className="gap-0.5">
              <Text className="text-[15px]">Appearance</Text>
              <Text className="text-[13px] leading-5 text-muted-foreground">Theme for the app.</Text>
            </View>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={settings.theme}
              onValueChange={(v) => {
                if (v === "system" || v === "dark" || v === "light") {
                  Uniwind.setTheme(v);
                  updateSettings({ theme: v as ThemeMode });
                }
              }}
            >
              {(
                [
                  ["system", "System"],
                  ["dark", "Dark"],
                  ["light", "Light"],
                ] as const
              ).map(([m, label], i) => (
                <ToggleGroupItem
                  key={m}
                  value={m}
                  isFirst={i === 0}
                  isLast={i === 2}
                  className={cn("flex-1 shrink", i > 0 && "border-l-0")}
                >
                  <Text>{label}</Text>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </View>
        </List>
      </View>

      <View>
        <SectionLabel>Focus</SectionLabel>
        <List>
          <SettingRow title="Gentle overtime" description="When time is up, alert softly and keep counting.">
            <Switch checked={settings.gentleOvertime} onCheckedChange={(v) => updateSettings({ gentleOvertime: v })} />
          </SettingRow>
          <SettingRow title="Completion alerts" description="Notify and vibrate when a session or break ends.">
            <Switch checked={settings.soundEnabled} onCheckedChange={(v) => updateSettings({ soundEnabled: v })} />
          </SettingRow>
        </List>
      </View>

      <View>
        <SectionLabel>Tasks and reminders</SectionLabel>
        <List>
          <View className="gap-3 px-4 py-3.5">
            <View className="gap-0.5">
              <Text className="text-[15px]">Default reminders</Text>
              <Text className="text-[13px] leading-5 text-muted-foreground">Pre-filled when you add a deadline.</Text>
            </View>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={settings.defaultReminderMode}
              onValueChange={(v) => v && updateSettings({ defaultReminderMode: v as ReminderMode })}
            >
              {(
                [
                  ["spaced", "Spaced"],
                  ["custom", "Custom"],
                  ["none", "Off"],
                ] as const
              ).map(([m, label], i) => (
                <ToggleGroupItem
                  key={m}
                  value={m}
                  isFirst={i === 0}
                  isLast={i === 2}
                  className={cn("flex-1 shrink", i > 0 && "border-l-0")}
                >
                  <Text>{label}</Text>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {settings.defaultReminderMode === "spaced" && (
              <View className="flex-row items-center gap-2">
                <View className="flex-row items-center rounded-md border border-input">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    accessibilityLabel="Fewer reminders"
                    onPress={() => updateSettings({ defaultReminderCount: Math.max(0, settings.defaultReminderCount - 1) })}
                  >
                    <Icon as={Minus} className="size-3.5" />
                  </Button>
                  <Text className="min-w-6 text-center text-sm tabular-nums">{settings.defaultReminderCount}</Text>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    accessibilityLabel="More reminders"
                    onPress={() => updateSettings({ defaultReminderCount: Math.min(10, settings.defaultReminderCount + 1) })}
                  >
                    <Icon as={Plus} className="size-3.5" />
                  </Button>
                </View>
                {settings.defaultReminderCount > 0 && (
                  <>
                    <Text className="text-sm text-muted-foreground">every</Text>
                    <Input
                      keyboardType="number-pad"
                      value={String(parts.value)}
                      onChangeText={(t) =>
                        updateSettings({ defaultReminderSpacingSec: unitPartsToSec(Math.max(1, parseInt(t, 10) || 1), parts.unit) })
                      }
                      className="h-9 w-14 text-center tabular-nums"
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      onPress={() => {
                        const next = parts.unit === "min" ? "hr" : parts.unit === "hr" ? "day" : "min";
                        updateSettings({ defaultReminderSpacingSec: unitPartsToSec(parts.value, next) });
                      }}
                    >
                      <Text>{parts.unit === "min" ? "minutes" : parts.unit === "hr" ? "hours" : "days"}</Text>
                    </Button>
                  </>
                )}
              </View>
            )}
          </View>
          {settings.defaultReminderMode !== "none" && (
            <SettingRow title="Notify at deadline" description="A final alert when a task is due.">
              <Switch checked={settings.defaultRemindAtDue} onCheckedChange={(v) => updateSettings({ defaultRemindAtDue: v })} />
            </SettingRow>
          )}
          <SettingRow title="Sort by deadline" description="Keep overdue and upcoming tasks at the top.">
            <Switch checked={settings.autoSortByDeadline} onCheckedChange={(v) => updateSettings({ autoSortByDeadline: v })} />
          </SettingRow>
          <SettingRow title="Hold reminders during focus" description="Early reminders wait for a break. Due-time alerts still show.">
            <Switch
              checked={settings.holdRemindersDuringFocus}
              onCheckedChange={(v) => updateSettings({ holdRemindersDuringFocus: v })}
            />
          </SettingRow>
        </List>
      </View>

      <View>
        <SectionLabel>Privacy</SectionLabel>
        <List>
          <SettingRow title="Track apps" description="Record which app is in front during focus to measure distraction.">
            <Switch checked={settings.appTrackingEnabled} onCheckedChange={(v) => updateSettings({ appTrackingEnabled: v })} />
          </SettingRow>
          <SettingRow title="Privacy mode" description="Store only app names and categories.">
            <Switch checked={settings.privacyMode} onCheckedChange={(v) => updateSettings({ privacyMode: v })} />
          </SettingRow>
        </List>
      </View>

      <View className="gap-3">
        <SectionLabel
          right={
            <View className="flex-row items-center gap-2.5">
              <Text className="text-xs text-muted-foreground tabular-nums">{rules.length}</Text>
              <Button variant="outline" size="sm" onPress={() => void openAppPicker()}>
                <Text>Add app</Text>
              </Button>
            </View>
          }
        >
          App rules
        </SectionLabel>
        <View className="-mt-2 flex-row items-center rounded-md border border-input bg-input/30 pl-3">
          <Icon as={Search} className="size-4 text-muted-foreground" />
          <Input
            value={ruleQuery}
            onChangeText={(t) => {
              setRuleQuery(t);
              setRuleLimit(RULES_PAGE);
            }}
            placeholder="Search apps"
            className="flex-1 border-0 bg-transparent"
          />
          {ruleQuery ? (
            <Button variant="ghost" size="icon-sm" accessibilityLabel="Clear search" onPress={() => setRuleQuery("")}>
              <Icon as={X} className="size-4 text-muted-foreground" />
            </Button>
          ) : null}
        </View>
        {shownRules.length === 0 ? (
          <Text className="px-1 py-4 text-center text-[13px] text-muted-foreground">No rules match “{ruleQuery.trim()}”.</Text>
        ) : (
          <List>
            {shownRules.map((r) => (
              <ListRow key={r.id} className="min-h-0 py-2.5 pr-2">
                <View className="min-w-0 flex-1">
                  <Text className="text-[15px]" numberOfLines={1}>
                    {r.displayLabel ?? r.appExe}
                  </Text>
                  <Text className="font-mono text-[11px] text-muted-foreground" numberOfLines={1}>
                    {r.appExe}
                  </Text>
                </View>
                <Pressable
                  onPress={() => setEditingRule(r)}
                  className="h-8 flex-row items-center gap-1.5 rounded-full bg-secondary px-3 active:bg-accent"
                  accessibilityLabel={`${r.displayLabel ?? r.appExe}: ${CLASSIFICATION_LABEL[r.classification]}. Change category`}
                >
                  <View className={cn("size-1.5 rounded-full", CLASSIFICATION_DOT[r.classification])} />
                  <Text className="text-xs font-medium">{CLASSIFICATION_LABEL[r.classification]}</Text>
                </Pressable>
                <Button variant="ghost" size="icon-sm" accessibilityLabel={`Delete rule for ${r.displayLabel ?? r.appExe}`} onPress={() => deleteRule(r)}>
                  <Icon as={Trash2} className="size-4 text-muted-foreground" />
                </Button>
              </ListRow>
            ))}
          </List>
        )}
        {matching.length > shownRules.length && (
          <Button variant="ghost" size="sm" onPress={() => setRuleLimit((n) => n + RULES_PAGE)}>
            <Text className="text-muted-foreground tabular-nums">Show {Math.min(RULES_PAGE, matching.length - shownRules.length)} more</Text>
          </Button>
        )}
      </View>

      <View>
        <SectionLabel>About</SectionLabel>
        <List>
          <SettingRow title="Locus for Android" description="All data stays on this device.">
            <Text className="text-[13px] text-muted-foreground tabular-nums">v0.2.1</Text>
          </SettingRow>
        </List>
      </View>

      <Sheet
        open={appPickerOpen}
        onClose={() => setAppPickerOpen(false)}
        title="Add app rule"
        description="Pick an installed app to set its category."
      >
        <View className="gap-3 pb-2">
          <View className="flex-row items-center rounded-md border border-input bg-input/30 pl-3">
            <Icon as={Search} className="size-4 text-muted-foreground" />
            <Input
              value={appPickerQuery}
              onChangeText={(t) => {
                setAppPickerQuery(t);
                setAppPickerLimit(40);
              }}
              placeholder="Search installed apps"
              className="flex-1 border-0 bg-transparent"
            />
            {appPickerQuery ? (
              <Button
                variant="ghost"
                size="icon-sm"
                accessibilityLabel="Clear search"
                onPress={() => setAppPickerQuery("")}
              >
                <Icon as={X} className="size-4 text-muted-foreground" />
              </Button>
            ) : null}
          </View>
          {loadingApps ? (
            <Text className="py-6 text-center text-[13px] text-muted-foreground">Loading apps…</Text>
          ) : shownInstalledApps.length === 0 ? (
            <Text className="px-1 py-6 text-center text-[13px] text-muted-foreground">
              {!locusNative.hasInstalledAppsApi
                ? "Rebuild and reinstall the Android app to load installed apps."
                : pickerQ
                  ? `No apps match “${appPickerQuery.trim()}”.`
                  : "No apps found."}
            </Text>
          ) : (
            <List>
              {shownInstalledApps.map((app) => {
                const effectiveCls = classifyApp(
                  rules,
                  app.packageName,
                  app.appName,
                  app.isGame,
                ).classification;
                return (
                  <ListRow
                    key={app.packageName}
                    className="min-h-0 py-2.5 pr-3"
                    onPress={() => {
                      const lower = app.packageName.toLowerCase();
                      const existing = rules.find(
                        (r) => r.appExe.toLowerCase() === lower && !r.titlePattern,
                      );
                      setAppPickerOpen(false);
                      setEditingRule(
                        existing
                          ? { ...existing }
                          : {
                              id: 0,
                              appExe: lower,
                              titlePattern: null,
                              displayLabel: app.appName,
                              classification: effectiveCls,
                              priority: 60,
                            },
                      );
                    }}
                  >
                    <View className="min-w-0 flex-1">
                      <Text className="text-[15px]" numberOfLines={1}>
                        {app.appName}
                        {app.isGame ? (
                          <Text className="text-[13px] text-muted-foreground"> · Game</Text>
                        ) : null}
                      </Text>
                      <Text className="font-mono text-[11px] text-muted-foreground" numberOfLines={1}>
                        {app.packageName}
                      </Text>
                    </View>
                    <View className="flex-row items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1">
                      <View className={cn("size-1.5 rounded-full", CLASSIFICATION_DOT[effectiveCls])} />
                      <Text className="text-xs font-medium">{CLASSIFICATION_LABEL[effectiveCls]}</Text>
                    </View>
                  </ListRow>
                );
              })}
            </List>
          )}
          {filteredApps.length > shownInstalledApps.length && (
            <Button variant="ghost" size="sm" onPress={() => setAppPickerLimit((n) => n + 40)}>
              <Text className="text-muted-foreground tabular-nums">
                Show {Math.min(40, filteredApps.length - shownInstalledApps.length)} more
              </Text>
            </Button>
          )}
        </View>
      </Sheet>

      <Sheet
        open={editingRule != null}
        onClose={() => setEditingRule(null)}
        title={editingRule?.displayLabel ?? editingRule?.appExe ?? ""}
        description="Category for this app"
      >
        {editingRule &&
          CLASSIFICATIONS.map((c) => (
            <SheetOption
              key={c}
              label={CLASSIFICATION_LABEL[c]}
              selected={editingRule.classification === c}
              leading={<View className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />}
              trailing={editingRule.classification === c ? <Icon as={Check} className="size-4" /> : undefined}
              onPress={() => {
                const isNew = editingRule.id === 0;
                saveRule({ ...editingRule, classification: c });
                if (isNew) {
                  useToastStore
                    .getState()
                    .show(`Added rule for ${editingRule.displayLabel ?? editingRule.appExe}`);
                }
                setEditingRule(null);
              }}
            />
          ))}
      </Sheet>

      <Sheet
        open={ipSheetOpen}
        onClose={() => setIpSheetOpen(false)}
        title="Update desktop IP"
        description="Use if automatic discovery fails."
        footer={
          <>
            <Button variant="secondary" className="flex-1" onPress={() => setIpSheetOpen(false)}>
              <Text>Cancel</Text>
            </Button>
            <Button className="flex-1" disabled={savingIp} onPress={() => void handleSaveIp()}>
              <Text>{savingIp ? "Saving…" : "Save"}</Text>
            </Button>
          </>
        }
      >
        <View className="gap-3 pb-2">
          <View className="gap-1.5">
            <Text className="text-xs text-muted-foreground">Desktop IP</Text>
            <Input
              value={manualHost}
              onChangeText={setManualHost}
              placeholder="192.168.1.42"
              keyboardType="numbers-and-punctuation"
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
          <View className="gap-1.5">
            <Text className="text-xs text-muted-foreground">Port</Text>
            <Input
              value={manualPort}
              onChangeText={setManualPort}
              placeholder="48219"
              keyboardType="number-pad"
              className="tabular-nums"
            />
          </View>
          {ipError ? <Text className="text-xs text-destructive">{ipError}</Text> : null}
        </View>
      </Sheet>

      <PairDesktopSheet open={pairOpen} onClose={() => setPairOpen(false)} />
    </Screen>
  );
}

function formatLastSynced(utcSec: number | null | undefined): string | null {
  if (!utcSec || utcSec <= 0) return null;
  const d = new Date(utcSec * 1000);
  if (localDateStr(d) === localDateStr()) {
    return `Synced ${formatTimeOfDay(utcSec)}`;
  }
  return `Synced ${formatDateShort(utcSec)}`;
}

function SettingRow({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <ListRow className="py-3.5">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-[15px]">{title}</Text>
        {description ? <Text className="text-[13px] leading-5 text-muted-foreground">{description}</Text> : null}
      </View>
      {children}
    </ListRow>
  );
}

function Allowed() {
  return (
    <View className="flex-row items-center gap-1">
      <Icon as={Check} className="size-3.5 text-focus" />
      <Text className="text-[13px] text-muted-foreground">Allowed</Text>
    </View>
  );
}
