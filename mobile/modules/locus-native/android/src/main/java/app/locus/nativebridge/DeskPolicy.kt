package app.locus.nativebridge

import app.locus.nativebridge.LockState.Kind

/**
 * How the full-screen timer behaves while it's open. Without a charger it's like the lock screen: lit,
 * and Android turns it off after [DeskPolicy.SLEEP_MS]. On a charger it stands on the desk: it stays on, and dims a
 * moment after it was last touched.
 */
internal data class Desk(
  val dimmed: Boolean,
  val keepScreenOn: Boolean,
  /** When to ask again, or null if only a touch, the charger or a new state changes the answer. */
  val checkInMs: Long?
)

internal object DeskPolicy {
  const val LIT_MS = 5_000L
  /** How long it stays lit untouched without a charger, as the normal lock screen does. */
  const val SLEEP_MS = 10_000L

  /**
   * [interrupted] is a call, an alarm or the unlock screen on top. Dimming lowers the brightness of
   * the whole screen, so that would be hard to read.
   */
  fun of(
    kind: Kind,
    charging: Boolean,
    interrupted: Boolean,
    sinceTouchMs: Long,
    sinceNewStateMs: Long,
    litMs: Long = LIT_MS
  ): Desk {
    if (!charging || interrupted) return Desk(dimmed = false, keepScreenOn = false, checkInMs = null)
    val quietMs = minOf(sinceTouchMs, sinceNewStateMs).coerceAtLeast(0)
    val keepOnMs = keepOnMs(kind)
    return Desk(
      dimmed = quietMs >= litMs,
      keepScreenOn = quietMs < keepOnMs,
      checkInMs = listOf(litMs - quietMs, keepOnMs - quietMs).filter { it > 0 }.minOrNull()
    )
  }

  /** A forgotten timer mustn't keep the screen on all night. After this Android turns it off. */
  fun keepOnMs(kind: Kind): Long = when (kind) {
    Kind.FOCUS, Kind.FLOW, Kind.BREAK -> 4 * 60 * 60_000L
    Kind.OVERTIME -> 60 * 60_000L
    Kind.PAUSED, Kind.BREAK_PAUSED, Kind.AWAY, Kind.BREAK_OVER, Kind.ENDED -> 10 * 60_000L
  }

  /**
   * Whether both belong to the same stretch of the session. Another clock isn't a new state: the
   * computer sends its own again and again. Nor are other buttons, which come and go with Wi-Fi.
   */
  fun samePhase(a: LockState?, b: LockState?): Boolean =
    a?.kind == b?.kind && a?.bar?.index == b?.bar?.index && a?.bar?.total == b?.bar?.total

  /** Whether a button that was pressed in [a] still means the same in [b]. */
  fun sameButtons(a: LockState?, b: LockState?): Boolean =
    samePhase(a, b) && a?.primary == b?.primary && a?.secondary == b?.secondary

  /** Where the dimmed picture stands in this minute, in dp, so that nothing burns into the screen. */
  fun shift(nowMs: Long): Pair<Int, Int> = SHIFTS[Math.floorMod(nowMs / 60_000L, SHIFTS.size)]

  private val SHIFTS = listOf(0 to 0, 3 to 2, 5 to 5, 2 to 7, -2 to 5, -5 to 2, -3 to -2, 0 to -4)

  /** How long until the clock shows something else, or null while it stands still. */
  fun clockChangesInMs(state: LockState, nowMs: Long, minutesOnly: Boolean): Long? {
    val seconds = state.seconds(nowMs)
    return when (val clock = state.clock) {
      is LockState.Clock.Still -> null
      is LockState.Clock.Down -> {
        val next = if (minutesOnly) seconds / 60 * 60 - 1 else seconds - 1
        clock.endsAtMs - nowMs - next.coerceAtLeast(0) * 1000L
      }
      is LockState.Clock.Up -> {
        val next = if (minutesOnly) (seconds / 60 + 1) * 60 else seconds + 1
        clock.sinceMs + next * 1000L - nowMs
      }
    }
  }
}
