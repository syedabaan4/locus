package app.locus.nativebridge

import kotlin.math.abs

/** What the timer notification looks like right now. All of them are the same notification. */
internal enum class TimerLook {
  /** Swiped away, until the timer changes. */
  GONE,

  /** Android's own look, with the status bar timer. */
  LIVE,

  /** The break is over and nothing runs: an ordinary notification. */
  NOTICE,

  /** The same as [LIVE], also after a break, on a channel the lock screen doesn't hide. */
  LOCKED;

  val hasBar get() = this == LIVE || this == LOCKED

  companion object {
    /** [state] is the one to show now, or null if JS sent none that could be read. */
    fun of(state: LockState?, locked: Boolean, interactive: Boolean, swiped: Boolean): TimerLook = when {
      swiped -> GONE
      state == null -> LIVE
      // A phone that has just gone dark isn't locked yet, but will be when someone looks at it next
      locked || !interactive -> LOCKED
      state.kind == LockState.Kind.BREAK_OVER -> NOTICE
      else -> LIVE
    }

    /**
     * Whether [b] is still the timer that was swiped away as [a]. JS works the times out again for
     * each update, so they can differ by a moment, and Loco's mood isn't a change of the timer.
     */
    fun isSameTimer(a: LockState?, b: LockState?): Boolean {
      if (a == null || b == null) return a == b
      val sameClock = when (val clock = a.clock) {
        is LockState.Clock.Down -> b.clock is LockState.Clock.Down && isNear(clock.endsAtMs, b.clock.endsAtMs)
        is LockState.Clock.Up -> b.clock is LockState.Clock.Up && isNear(clock.sinceMs, b.clock.sinceMs)
        is LockState.Clock.Still -> clock == b.clock
      }
      return sameClock && a.kind == b.kind && a.label == b.label && a.meta == b.meta &&
        a.primary == b.primary && a.secondary == b.secondary &&
        a.bar?.total == b.bar?.total && a.bar?.index == b.bar?.index
    }

    fun isNear(a: Long, b: Long) = abs(a - b) < 2_000L
  }
}
