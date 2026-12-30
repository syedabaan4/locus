/**
 * Waits for `done`, checking every `everyMs`, for `timeoutMs` at most. In the background JS timers
 * only run during a headless task, so wait inside one.
 */
export async function waitUntil(done: () => boolean, timeoutMs: number, everyMs = 100): Promise<void> {
  const endMs = Date.now() + timeoutMs;
  while (!done() && Date.now() < endMs) await new Promise((r) => setTimeout(r, everyMs));
}
