import { View } from "react-native";
import { useShallow } from "zustand/react/shallow";
import { List, SectionLabel, SettingRow } from "@/components/locus/list";
import { Screen, SubPageHeader } from "@/components/locus/screen";
import { Switch } from "@/components/ui/switch";
import { useLocusStore } from "@/store/useLocusStore";
import { useUpdateStore } from "@/update/useUpdateStore";

/** Settings you rarely change, kept off the main page but needed without a computer. */
export function TimerPrivacyScreen() {
  const { settings, updateSettings, paired } = useLocusStore(
    useShallow((s) => ({ settings: s.settings, updateSettings: s.updateSettings, paired: s.syncStatus.paired })),
  );
  const updatesSupported = useUpdateStore((s) => s.supported);

  return (
    <Screen>
      <SubPageHeader title="Timer and privacy" />

      <View>
        <SectionLabel>{paired ? "Timer, shared with your computer" : "Timer"}</SectionLabel>
        <List>
          <SettingRow title="Gentle overtime" description="When time is up, alert softly and keep counting.">
            <Switch checked={settings.gentleOvertime} onCheckedChange={(v) => updateSettings({ gentleOvertime: v })} />
          </SettingRow>
        </List>
      </View>

      <View>
        <SectionLabel>On this phone</SectionLabel>
        <List>
          <SettingRow title="Track apps" description="Record which app is open while a session runs on this phone.">
            <Switch checked={settings.appTrackingEnabled} onCheckedChange={(v) => updateSettings({ appTrackingEnabled: v })} />
          </SettingRow>
          <SettingRow title="Privacy mode" description="Store only app names and categories.">
            <Switch checked={settings.privacyMode} onCheckedChange={(v) => updateSettings({ privacyMode: v })} />
          </SettingRow>
          {updatesSupported ? (
            <SettingRow
              title="Check for updates on launch"
              description="Look for a newer signed release on GitHub when Locus starts. Turn off to stay fully offline."
            >
              <Switch checked={settings.autoCheckUpdates} onCheckedChange={(v) => updateSettings({ autoCheckUpdates: v })} />
            </SettingRow>
          ) : null}
        </List>
      </View>
    </Screen>
  );
}
