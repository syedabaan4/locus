package app.locus.nativebridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TimerLookTest {
  private val yesNo = listOf(true, false)

  private fun state(kind: LockState.Kind) = LockState(
    kind, LockState.Clock.Up(1_000L), "Write", null, null, null, null, BotMood.AWAKE, null, null
  )

  @Test
  fun everyCombination() {
    for (state in LockState.Kind.entries.map(::state) + null) for (locked in yesNo) for (interactive in yesNo) {
      val name = "${state?.kind} locked=$locked interactive=$interactive"
      assertEquals(name, TimerLook.GONE, TimerLook.of(state, locked, interactive, swiped = true))
      val expected = when {
        state == null -> TimerLook.LIVE
        locked || !interactive -> TimerLook.LOCKED
        state.kind == LockState.Kind.BREAK_OVER -> TimerLook.NOTICE
        else -> TimerLook.LIVE
      }
      assertEquals(name, expected, TimerLook.of(state, locked, interactive, swiped = false))
    }
  }

  @Test
  fun theSameTimerMayBeOffByAMoment() {
    val a = state(LockState.Kind.FLOW)
    assertTrue(TimerLook.isSameTimer(a, a.copy(clock = LockState.Clock.Up(1_900L), mood = BotMood.ANGRY)))
    assertFalse(TimerLook.isSameTimer(a, a.copy(clock = LockState.Clock.Up(5_000L))))
    assertFalse(TimerLook.isSameTimer(a, a.copy(clock = LockState.Clock.Down(1_000L))))
    assertFalse(TimerLook.isSameTimer(a, a.copy(label = "Read")))
    assertFalse(TimerLook.isSameTimer(a, state(LockState.Kind.PAUSED)))
    assertFalse(TimerLook.isSameTimer(a, null))
    assertTrue(TimerLook.isSameTimer(null, null))
  }
}
