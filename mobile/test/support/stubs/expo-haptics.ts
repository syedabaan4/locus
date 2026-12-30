import { phone } from "../phone";

export const NotificationFeedbackType = { Success: "success" };
export const ImpactFeedbackStyle = { Light: "light", Medium: "medium" };

/** In the background it fails both ways it can, by throwing and by rejecting. */
let calls = 0;
function vibrate(): Promise<void> {
  if (phone.screenOpen) return Promise.resolve();
  if (calls++ % 2) throw new Error("No vibrator");
  return Promise.reject(new Error("Not allowed in the background"));
}
export const notificationAsync = vibrate;
export const impactAsync = vibrate;
