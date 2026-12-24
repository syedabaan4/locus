import { View } from "react-native";
import { CLASSIFICATION_DOT, CLASSIFICATION_LABEL } from "@/components/locus/classification";
import { Text } from "@/components/ui/text";
import { formatDuration } from "@/format";
import { cn } from "@/lib/utils";
import type { PhoneUse } from "@/types";

const MAX_APPS = 3;

/**
 * How long the phone has been left alone, over the session so far as one line that breaks wherever
 * the phone was used. `showApps` is off for sessions run on the phone, where Activity lists them.
 */
export function PhoneUseLine({ use, focusSec, showApps }: { use: PhoneUse; focusSec: number; showApps: boolean }) {
  const touched = use.pickups > 0 || use.marks.length > 0;
  // Under a minute it says nothing useful yet.
  if (!touched && focusSec < 60) return null;

  const lastSec = use.marks.reduce((max, m) => Math.max(max, m.endSec), 0);
  // The timer and Android's usage events can disagree by a moment
  const totalSec = Math.max(focusSec, lastSec, 1);
  const untouchedSec = Math.floor(totalSec - lastSec);
  const summary = [
    use.pickups > 0 ? `${use.pickups} ${use.pickups === 1 ? "pickup" : "pickups"}` : null,
    use.phoneSec > 0 ? `${formatDuration(use.phoneSec)} on it` : null,
  ].filter(Boolean);
  const apps = showApps ? use.apps.slice(0, MAX_APPS) : [];
  const moreApps = showApps ? use.apps.length - apps.length : 0;

  return (
    <View className="mb-3 gap-3 border-b border-border pt-2 pb-5">
      <View className="flex-row items-baseline justify-between gap-3">
        <Text className="shrink text-[15px] text-muted-foreground tabular-nums">
          {untouchedSec < 60 ? (
            "Phone used just now"
          ) : (
            <>
              Phone untouched for <Text className="text-[15px] font-semibold">{formatDuration(untouchedSec)}</Text>
            </>
          )}
        </Text>
        {summary.length > 0 && (
          <Text className="text-[13px] text-muted-foreground tabular-nums">{summary.join(" · ")}</Text>
        )}
      </View>

      <View
        className="h-1.5 overflow-hidden rounded-full bg-focus"
        accessible={false}
        importantForAccessibility="no-hide-descendants"
      >
        {use.marks.map((m, i) => (
          <View
            key={i}
            // The background-coloured edges are the break in the line
            className={cn(
              "absolute inset-y-0 border-x-2 border-background",
              m.classification === "distracting" ? "bg-distract" : "bg-muted-foreground",
            )}
            style={{
              left: `${(m.startSec / totalSec) * 100}%`,
              width: `${((m.endSec - m.startSec) / totalSec) * 100}%`,
              minWidth: 7,
            }}
          />
        ))}
      </View>

      {apps.length > 0 && (
        <View className="flex-row flex-wrap gap-x-4 gap-y-1">
          {apps.map((app) => (
            <View
              key={`${app.appExe}:${app.appName}`}
              className="flex-row items-center gap-1.5"
              accessible
              accessibilityLabel={`${app.appName}, ${CLASSIFICATION_LABEL[app.classification]}, ${formatDuration(app.durationSec)}`}
            >
              <View className={cn("size-1.5 rounded-full", CLASSIFICATION_DOT[app.classification])} />
              <Text className="max-w-40 text-xs text-muted-foreground" numberOfLines={1}>
                {app.appName}
              </Text>
              <Text className="text-xs tabular-nums">{formatDuration(app.durationSec)}</Text>
            </View>
          ))}
          {moreApps > 0 && <Text className="text-xs text-muted-foreground">{moreApps} more</Text>}
        </View>
      )}
    </View>
  );
}
