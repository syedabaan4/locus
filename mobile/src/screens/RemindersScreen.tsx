import { Minus, Plus } from "lucide-react-native";
import { View } from "react-native";
import { useShallow } from "zustand/react/shallow";
import { List, SettingRow } from "@/components/locus/list";
import { Screen, SubPageHeader } from "@/components/locus/screen";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { spacingToUnitParts, unitPartsToSec } from "@/format";
import { useLocusStore } from "@/store/useLocusStore";
import type { ReminderMode } from "@/types";

/** How deadlines remind you. All of it is shared with the paired computer. */
export function RemindersScreen() {
  const { settings, updateSettings, paired } = useLocusStore(
    useShallow((s) => ({ settings: s.settings, updateSettings: s.updateSettings, paired: s.syncStatus.paired })),
  );
  const parts = spacingToUnitParts(settings.defaultReminderSpacingSec);

  return (
    <Screen>
      <SubPageHeader title="Deadline reminders" description={paired ? "Shared with your computer." : undefined} />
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
                className="flex-1 shrink"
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
        <SettingRow title="Hold reminders during focus" description="Early reminders wait for a break. Due-time alerts still show.">
          <Switch
            checked={settings.holdRemindersDuringFocus}
            onCheckedChange={(v) => updateSettings({ holdRemindersDuringFocus: v })}
          />
        </SettingRow>
      </List>
    </Screen>
  );
}
