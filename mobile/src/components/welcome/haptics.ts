import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

function play(type: Haptics.AndroidHaptics) {
  if (Platform.OS === "android") void Haptics.performAndroidHapticsAsync(type).catch(() => undefined);
}

/** Loco lands, or passes a stop on the slider. */
export const feelTick = () => play(Haptics.AndroidHaptics.Segment_Tick);
/** Something was switched on or connected. */
export const feelConfirm = () => play(Haptics.AndroidHaptics.Confirm);
