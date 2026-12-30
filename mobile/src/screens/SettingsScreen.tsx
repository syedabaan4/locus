import { router } from "expo-router";
import { ChevronRight } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { LinkRow, List, ListRow, SectionLabel, SettingRow } from "@/components/locus/list";
import { PairDesktopSheet } from "@/components/locus/pair-desktop-sheet";
import { PageHeader, Screen } from "@/components/locus/screen";
import { Sheet, SheetOption } from "@/components/locus/sheet";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { locusNative, type LockScreenViewStatus } from "@/native/locusNative";
import { friendlySyncError, offlineHint, syncSummary } from "@/sync/copy";
import { useShallow } from "zustand/react/shallow";
import { Uniwind } from "uniwind";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import { updateStatusText, useUpdateStore } from "@/update/useUpdateStore";
import type { AndroidPermissionsStatus, AppRule, ThemeMode } from "@/types";

const THEMES: [ThemeMode, string][] = [
  ["system", "System"],
  ["dark", "Dark"],
  ["light", "Light"],
];

/** "Instagram, YouTube and 6 more", from the rules that name Android apps. */
function distractingApps(rules: AppRule[]) {
  const names = rules
    .filter((r) => r.classification === "distracting" && r.appExe.includes(".") && !r.appExe.toLowerCase().endsWith(".exe"))
    .map((r) => r.displayLabel ?? r.appExe);
  if (names.length === 0) return "None chosen";
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

export function SettingsScreen() {
  const {
    settings,
    rules,
    syncStatus,
    phoneDistractionGuard,
    stayConnected,
    updateSettings,
    unpairDevice,
    restoreUnpairedDevice,
    syncNow,
    updateSyncManualHost,
    setPhoneDistractionGuard,
    setStayConnected,
  } = useLocusStore(
    useShallow((s) => ({
      settings: s.settings,
      rules: s.rules,
      syncStatus: s.syncStatus,
      phoneDistractionGuard: s.phoneDistractionGuard,
      stayConnected: s.stayConnected,
      updateSettings: s.updateSettings,
      unpairDevice: s.unpairDevice,
      restoreUnpairedDevice: s.restoreUnpairedDevice,
      syncNow: s.syncNow,
      updateSyncManualHost: s.updateSyncManualHost,
      setPhoneDistractionGuard: s.setPhoneDistractionGuard,
      setStayConnected: s.setStayConnected,
    })),
  );
  const update = useUpdateStore(
    useShallow((s) => ({ supported: s.supported, currentVersion: s.currentVersion, available: s.available, upToDate: s.upToDate, phase: s.phase })),
  );
  const [perms, setPerms] = useState<AndroidPermissionsStatus | null>(null);
  const [lockView, setLockView] = useState<LockScreenViewStatus | null>(null);
  const [pairOpen, setPairOpen] = useState(false);
  const [computerOpen, setComputerOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [ipSheetOpen, setIpSheetOpen] = useState(false);
  const [manualHost, setManualHost] = useState("");
  const [manualPort, setManualPort] = useState("48219");
  const [ipError, setIpError] = useState<string | null>(null);
  const [savingIp, setSavingIp] = useState(false);

  const refreshPerms = useCallback(() => {
    void locusNative.getPermissions().then(setPerms).catch(() => undefined);
    void locusNative.getLockScreenView().then(setLockView).catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshPerms();
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") refreshPerms();
    });
    return () => sub.remove();
  }, [refreshPerms]);

  const setLockViewEnabled = (enabled: boolean) => {
    setLockView((v) => v && { ...v, enabled });
    void locusNative.setLockScreenView(enabled).then(refreshPerms).catch(refreshPerms);
  };

  // Computer sessions and phone sessions have their own setting; this switch covers both, and
  // reads as on while either still records.
  const countsPhoneUse = settings.appTrackingEnabled || (syncStatus.paired && phoneDistractionGuard);
  const setCountsPhoneUse = (on: boolean) => {
    updateSettings({ appTrackingEnabled: on });
    if (syncStatus.paired) setPhoneDistractionGuard(on);
  };
  const pairedDevice = syncStatus.paired ? syncStatus.pairedDevice : null;
  const missingPerms = perms ? !perms.notifications || !perms.usageAccess || !perms.exactAlarms : false;

  const openChangeAddress = () => {
    setManualHost(pairedDevice?.lastHost ?? "");
    setManualPort(String(pairedDevice?.lastPort ?? 48219));
    setIpError(null);
    setComputerOpen(false);
    setIpSheetOpen(true);
  };

  const handleSaveIp = async () => {
    const trimmedHost = manualHost.trim();
    const portNum = parseInt(manualPort.trim(), 10);
    if (!trimmedHost) {
      setIpError("Enter the IP address shown in Locus on your computer.");
      return;
    }
    if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
      setIpError("Enter a port between 1 and 65535.");
      return;
    }
    setIpError(null);
    setSavingIp(true);
    try {
      await updateSyncManualHost(trimmedHost, portNum);
      setIpSheetOpen(false);
      useToastStore.getState().show("Address updated");
    } catch (err) {
      setIpError(friendlySyncError(err instanceof Error ? err.message : null) ?? "Couldn't reach that address.");
    } finally {
      setSavingIp(false);
    }
  };

  const handleUnpair = async () => {
    setComputerOpen(false);
    const removed = await unpairDevice();
    if (!removed) return;
    useToastStore.getState().show(`Unpaired ${removed.name}`, {
      actionLabel: "Undo",
      onAction: () => {
        void restoreUnpairedDevice(removed);
      },
    });
  };

  const hint = pairedDevice ? offlineHint(syncStatus) : null;
  // The offline hint already covers "can't reach"; only show errors that say something new.
  const friendlyError = syncStatus.connected ? null : friendlySyncError(syncStatus.lastError);
  const syncError = friendlyError && !friendlyError.startsWith("Couldn't reach") ? friendlyError : null;

  return (
    <Screen>
      <PageHeader title="Settings" description="Changes save automatically." />

      {perms && missingPerms && (
        <View>
          <SectionLabel>Permissions</SectionLabel>
          <List>
            {!perms.notifications && (
              <SettingRow title="Notifications" description="Show the timer in the status bar and remind you of deadlines.">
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
              </SettingRow>
            )}
            {!perms.usageAccess && (
              <SettingRow title="Usage access" description="Lets Locus see which app is open during focus. Stays on your devices.">
                <Button variant="outline" size="sm" onPress={() => void locusNative.openUsageAccessSettings()}>
                  <Text>Allow</Text>
                </Button>
              </SettingRow>
            )}
            {!perms.exactAlarms && (
              <SettingRow title="Exact alarms" description="Deliver deadline reminders on time, even when Locus is closed.">
                <Button variant="outline" size="sm" onPress={() => void locusNative.openExactAlarmSettings()}>
                  <Text>Allow</Text>
                </Button>
              </SettingRow>
            )}
          </List>
        </View>
      )}

      <View>
        <SectionLabel>Computer</SectionLabel>
        {!pairedDevice ? (
          <List>
            <SettingRow
              title="Pair with your computer"
              description="See your computer's timer here and keep tasks and sessions in sync over Wi-Fi."
            >
              <Button variant="outline" size="sm" onPress={() => setPairOpen(true)}>
                <Text>Pair</Text>
              </Button>
            </SettingRow>
          </List>
        ) : (
          <List>
            <ListRow className="py-3.5" onPress={() => setComputerOpen(true)}>
              <View
                key={syncStatus.connected ? "connected" : "offline"}
                className={cn("size-2 shrink-0 rounded-full", syncStatus.connected ? "bg-focus" : "bg-muted-foreground/40")}
              />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-[15px]" numberOfLines={1}>
                  {pairedDevice.name}
                </Text>
                <Text className="text-[13px] leading-5 text-muted-foreground tabular-nums" numberOfLines={1}>
                  {syncSummary(syncStatus)}
                </Text>
                {hint ? <Text className="text-[13px] leading-5 text-muted-foreground">{hint}</Text> : null}
              </View>
              <Icon as={ChevronRight} className="size-4 text-muted-foreground" />
            </ListRow>
            <SettingRow
              title="Stay connected in background"
              description="Shows your computer's timer and new tasks without opening Locus. Keeps a quiet notification on."
            >
              <Switch checked={stayConnected} onCheckedChange={setStayConnected} />
            </SettingRow>
            {stayConnected && perms && !perms.batteryExempt ? (
              <SettingRow
                title="Run while the phone sleeps"
                description="Battery optimisation can cut the connection when the screen is off."
              >
                <Button variant="outline" size="sm" onPress={() => void locusNative.requestBatteryExemption()}>
                  <Text>Allow</Text>
                </Button>
              </SettingRow>
            ) : null}
          </List>
        )}
      </View>

      <View>
        <SectionLabel>Phone distractions</SectionLabel>
        <List>
          <SettingRow
            title="Count phone distractions"
            description={
              countsPhoneUse && perms && !perms.usageAccess
                ? "Needs usage access."
                : "Distracting apps lower a session's quality. Pickups are only shown."
            }
          >
            <Switch checked={countsPhoneUse} onCheckedChange={setCountsPhoneUse} />
          </SettingRow>
          <LinkRow
            title="Distracting apps"
            description={distractingApps(rules)}
            onPress={() => router.push("/app-rules")}
          />
        </List>
      </View>

      <View>
        <SectionLabel>Notifications</SectionLabel>
        <List>
          <SettingRow title="Session and break alerts" description="Notify and vibrate when a session or break ends.">
            <Switch checked={settings.soundEnabled} onCheckedChange={(v) => updateSettings({ soundEnabled: v })} />
          </SettingRow>
          {lockView ? (
            <SettingRow
              title="Full-screen timer when locked"
              description={
                lockView.enabled && !lockView.allowed
                  ? "Android doesn't let Locus cover the lock screen yet."
                  : lockView.enabled && perms && !perms.notifications
                    ? "Can't open while notifications are off."
                    : "Covers the lock screen while a session runs. Stays on, dimmed, while charging."
              }
            >
              <View className="flex-row items-center gap-3">
                {lockView.enabled && !lockView.allowed ? (
                  <Button variant="outline" size="sm" onPress={() => void locusNative.openLockScreenViewSettings()}>
                    <Text>Allow</Text>
                  </Button>
                ) : null}
                <Switch checked={lockView.enabled} onCheckedChange={setLockViewEnabled} />
              </View>
            </SettingRow>
          ) : null}
          <LinkRow title="Deadline reminders" onPress={() => router.push("/reminders")} />
        </List>
      </View>

      <View>
        <SectionLabel>App</SectionLabel>
        <List>
          <LinkRow
            title="Appearance"
            value={THEMES.find(([m]) => m === settings.theme)?.[1]}
            onPress={() => setThemeOpen(true)}
          />
          <LinkRow title="Timer and privacy" onPress={() => router.push("/timer-privacy")} />
          {update.supported ? (
            <SettingRow title="Updates" description={updateStatusText(update)}>
              <UpdateButton />
            </SettingRow>
          ) : null}
        </List>
        <Text className="mt-2 px-1 text-xs leading-5 text-muted-foreground tabular-nums">
          Locus {update.currentVersion ?? ""} for Android.{" "}
          {pairedDevice ? "Data stays on this phone and your paired computer." : "Data stays on this phone."}
        </Text>
      </View>

      {pairedDevice && (
        <Sheet
          open={computerOpen}
          onClose={() => setComputerOpen(false)}
          title={pairedDevice.name}
          description={syncSummary(syncStatus)}
        >
          <View className="gap-3 pb-2">
            {hint ? <Text className="text-[13px] leading-5 text-muted-foreground">{hint}</Text> : null}
            {syncError ? <Text className="text-[13px] leading-5 text-destructive">{syncError}</Text> : null}
            <List>
              <ListRow onPress={syncStatus.syncing ? undefined : () => void syncNow()}>
                <Text className="flex-1 text-[15px]">{syncStatus.syncing ? "Syncing…" : syncStatus.connected ? "Sync now" : "Try to reconnect"}</Text>
              </ListRow>
              <ListRow onPress={openChangeAddress}>
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-[15px]">Change address</Text>
                  <Text className="text-[13px] leading-5 text-muted-foreground tabular-nums" numberOfLines={1}>
                    {pairedDevice.lastHost ? `${pairedDevice.lastHost}:${pairedDevice.lastPort ?? 48219}` : "Found automatically"}
                  </Text>
                </View>
              </ListRow>
              <ListRow onPress={() => void handleUnpair()}>
                <Text className="flex-1 text-[15px] text-destructive">Unpair</Text>
              </ListRow>
            </List>
          </View>
        </Sheet>
      )}

      <Sheet
        open={ipSheetOpen}
        onClose={() => setIpSheetOpen(false)}
        title="Change address"
        description="Only needed if your phone can't find your computer. Use the address shown in Locus on your computer."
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
            <Text className="text-xs text-muted-foreground">IP address</Text>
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

      <Sheet open={themeOpen} onClose={() => setThemeOpen(false)} title="Appearance">
        <View className="pb-2">
          {THEMES.map(([mode, label]) => (
            <SheetOption
              key={mode}
              label={label}
              selected={settings.theme === mode}
              onPress={() => {
                Uniwind.setTheme(mode);
                updateSettings({ theme: mode });
                setThemeOpen(false);
              }}
            />
          ))}
        </View>
      </Sheet>

      <PairDesktopSheet open={pairOpen} onClose={() => setPairOpen(false)} />
    </Screen>
  );
}

function UpdateButton() {
  const { available, phase, check, install, openInstallPermission } = useUpdateStore(
    useShallow((s) => ({
      available: s.available,
      phase: s.phase,
      check: s.check,
      install: s.install,
      openInstallPermission: s.openInstallPermission,
    })),
  );
  if (phase.kind === "needsPermission") {
    return (
      <Button size="sm" onPress={openInstallPermission}>
        <Text>Allow</Text>
      </Button>
    );
  }
  if (phase.kind === "downloading" || phase.kind === "installing") {
    return (
      <Button size="sm" disabled>
        <Text>Updating…</Text>
      </Button>
    );
  }
  if (available) {
    return (
      <Button size="sm" onPress={() => void install()}>
        <Text>{phase.kind === "failed" ? "Try again" : "Update"}</Text>
      </Button>
    );
  }
  return (
    <Button variant="outline" size="sm" disabled={phase.kind === "checking"} onPress={() => void check()}>
      <Text>{phase.kind === "checking" ? "Checking…" : "Check"}</Text>
    </Button>
  );
}
