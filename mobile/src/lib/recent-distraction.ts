/** Coming back to Locus this soon after a distracting app still counts as coming from it. */
const RECENT_MS = 15_000;

let lastSeenAtMs = 0;

/** A distracting app is open during focus. Called on every usage tick while it is. */
export function noteDistraction(nowMs: number): void {
  lastSeenAtMs = nowMs;
}

/** Whether a distracting app was open just now. Says yes once per visit. */
export function takeDistraction(): boolean {
  const recent = Date.now() - lastSeenAtMs < RECENT_MS;
  lastSeenAtMs = 0;
  return recent;
}
