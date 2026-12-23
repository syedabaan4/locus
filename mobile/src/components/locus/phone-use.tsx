import { View } from "react-native";
import { CLASSIFICATION_DOT, CLASSIFICATION_LABEL } from "@/components/locus/classification";
import { StatCard, StatGrid } from "@/components/locus/stat";
import { Text } from "@/components/ui/text";
import { formatDuration } from "@/format";
import { cn } from "@/lib/utils";
import type { PhoneUse } from "@/types";

const MAX_APPS = 4;

/**
 * What the phone did to this session: pickups, time on it and which apps.
 * `showApps` is off for sessions run on the phone, where Activity already lists them.
 */
export function PhoneUseCard({ use, focusSec, showApps }: { use: PhoneUse; focusSec: number; showApps: boolean }) {
  const untouched = use.pickups === 0 && use.phoneSec === 0;
  if (untouched) {
    // Under a minute it says nothing useful yet.
    if (focusSec < 60) return null;
    return (
      <View className="mb-5 rounded-xl border border-border bg-card px-4 py-3.5">
        <Text className="text-sm tabular-nums">Phone untouched for {formatDuration(focusSec)}</Text>
      </View>
    );
  }
  const apps = showApps ? use.apps.slice(0, MAX_APPS) : [];
  return (
    <View className="mb-5 gap-3 rounded-xl border border-border bg-card p-4">
      <Text className="text-sm font-medium">Phone this session</Text>
      <StatGrid>
        <StatCard first label="Pickups" value={String(use.pickups)} />
        <StatCard label="On phone" value={formatDuration(use.phoneSec)} />
        <StatCard
          label="Distracting"
          value={formatDuration(use.distractedSec)}
          tone={use.distractedSec > 0 ? "distract" : "default"}
        />
      </StatGrid>
      {apps.length > 0 ? (
        <View className="border-t border-border pt-1">
          {apps.map((app) => (
            <View
              key={app.appExe}
              className="min-h-9 flex-row items-center gap-3"
              accessible
              accessibilityLabel={`${app.appName}, ${CLASSIFICATION_LABEL[app.classification]}, ${formatDuration(app.durationSec)}`}
            >
              <View className={cn("size-1.5 rounded-full", CLASSIFICATION_DOT[app.classification])} />
              <Text className="flex-1 text-sm" numberOfLines={1}>
                {app.appName}
              </Text>
              <Text className="text-[13px] text-muted-foreground tabular-nums">{formatDuration(app.durationSec)}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
