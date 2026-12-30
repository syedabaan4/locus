package app.locus.nativebridge

import app.locus.nativebridge.LockState.Bar
import app.locus.nativebridge.LockState.Clock
import app.locus.nativebridge.LockState.Control
import app.locus.nativebridge.LockState.Kind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeskPolicyTest {
  private val hour = 3_600_000L

  private fun desk(kind: Kind = Kind.FOCUS, charging: Boolean = true, interrupted: Boolean = false, touch: Long = 0, state: Long = 0) =
    DeskPolicy.of(kind, charging, interrupted, touch, state)

  private fun state(kind: Kind = Kind.FOCUS, clock: Clock = Clock.Down(1_000_000), index: Int = 1, primary: String = "pause") =
    LockState(kind, clock, "Write", null, Bar(4, index, 1500, 0), Control(primary, primary), Control("stop", "Stop"), BotMood.AWAKE, null, null)

  @Test
  fun withoutAChargerItIsAnOrdinaryScreen() {
    for (kind in Kind.entries) for (quiet in listOf(0L, 5_000L, 9 * hour)) {
      assertEquals(Desk(false, false, null), desk(kind, charging = false, touch = quiet, state = quiet))
    }
  }

  @Test
  fun dimsFiveSecondsAfterTheLastTouchOrNewState() {
    assertEquals(Desk(false, true, 5_000), desk())
    assertEquals(Desk(false, true, 1), desk(touch = 4_999, state = hour))
    assertTrue(desk(touch = 5_000, state = hour).dimmed)
    assertFalse(desk(touch = hour, state = 4_999).dimmed)
  }

  @Test
  fun staysLitUnderACallOrTheUnlockScreen() {
    assertEquals(Desk(false, false, null), desk(interrupted = true, touch = hour, state = hour))
  }

  @Test
  fun letsTheScreenGoOffInTheEnd() {
    val limits = mapOf(
      Kind.FOCUS to 4 * hour, Kind.FLOW to 4 * hour, Kind.BREAK to 4 * hour, Kind.OVERTIME to hour,
      Kind.PAUSED to hour / 6, Kind.BREAK_PAUSED to hour / 6, Kind.AWAY to hour / 6,
      Kind.BREAK_OVER to hour / 6, Kind.ENDED to hour / 6
    )
    assertEquals(Kind.entries.toSet(), limits.keys)
    for ((kind, limit) in limits) {
      assertEquals(Desk(true, true, 1), desk(kind, touch = limit - 1, state = 9 * hour))
      // Nothing left to wait for
      assertEquals(Desk(true, false, null), desk(kind, touch = limit, state = 9 * hour))
    }
  }

  @Test
  fun anotherClockOrLostWifiIsNotANewState() {
    val a = state()
    assertTrue(DeskPolicy.samePhase(a, state(clock = Clock.Down(1_000_250))))
    assertTrue(DeskPolicy.samePhase(a, a.copy(primary = null, secondary = null, meta = "Computer not connected")))
    assertFalse(DeskPolicy.samePhase(a, state(Kind.PAUSED)))
    assertFalse(DeskPolicy.samePhase(a, state(index = 2)))
    assertFalse(DeskPolicy.samePhase(null, a))
  }

  @Test
  fun aButtonIsOnlyTheSameInTheSameState() {
    val a = state()
    assertTrue(DeskPolicy.sameButtons(a, state(clock = Clock.Down(1_000_250))))
    assertFalse(DeskPolicy.sameButtons(a, state(index = 2)))
    assertFalse(DeskPolicy.sameButtons(a, a.copy(secondary = null)))
    assertFalse(DeskPolicy.sameButtons(a, state(Kind.OVERTIME)))
  }

  /** Whatever the time, the picture is wrong for no longer than the timer that redraws it. */
  @Test
  fun knowsWhenTheClockShowsSomethingElse() {
    fun shown(s: LockState, now: Long, minutesOnly: Boolean) = s.seconds(now) / if (minutesOnly) 60 else 1
    for (clock in listOf(Clock.Down(1_000_000), Clock.Up(-12_345))) for (minutesOnly in listOf(false, true)) {
      val s = state(clock = clock)
      for (now in listOf(0L, 1L, 999L, 1_000L, 1_001L, 40_000L, 59_999L, 60_000L, 939_999L, 940_000L)) {
        val wait = DeskPolicy.clockChangesInMs(s, now, minutesOnly)!!
        assertTrue("$clock at $now waits $wait", wait in 1..(if (minutesOnly) 61_000L else 1_000L))
        assertEquals(shown(s, now, minutesOnly), shown(s, now + wait - 1, minutesOnly))
        // At its very end a countdown has no next second; the state that follows takes over there
        if (now + wait < 1_000_000) {
          assertTrue("$clock at $now", shown(s, now, minutesOnly) != shown(s, now + wait, minutesOnly))
        }
      }
    }
    assertNull(DeskPolicy.clockChangesInMs(state(clock = Clock.Still(500)), 0, false))
  }

  @Test
  fun movesALittleEveryMinute() {
    val places = (0 until 60).map { DeskPolicy.shift(it * 60_000L) }
    assertTrue(places.zipWithNext().all { (a, b) -> a != b })
    assertTrue(places.all { (x, y) -> x in -5..5 && y in -5..7 })
    assertEquals(DeskPolicy.shift(60_000), DeskPolicy.shift(119_999))
  }

  @Test
  fun everythingFitsOnEveryScreen() {
    for ((w, h) in listOf(413f to 919f, 360f to 640f, 320f to 568f, 412f to 732f, 673f to 841f, 841f to 673f, 360f to 800f)) {
      for (bottom in listOf(0f, 24f, 48f)) for (digits in 2..4) {
        val at = LockLayout.of(w, h, 0f, 24f, 0f, bottom, digits)
        val name = "$w x $h, $bottom, $digits: $at"
        assertTrue(name, at.clock >= 24f)
        assertTrue(name, at.clock + 20 <= at.time)
        assertTrue(name, at.time + at.digit * LockTime.HEIGHT <= at.track - 48 + .1f)
        assertTrue(name, at.track + 8 < at.info)
        assertTrue(name, at.info + 24 < at.controls)
        assertTrue(name, at.controls + 64 <= h - bottom - 17)
        assertTrue(name, at.left >= 28 && at.left + at.width <= w - 28 + .1f)
        assertTrue(name, at.digit > 60)
      }
    }
  }

  @Test
  fun theMockupsScreenHasTheMockupsPlaces() {
    val at = LockLayout.of(413f, 919f, 0f, 40f, 0f, 24f, 2)
    assertEquals(300f, at.digit, .1f)
    assertEquals(100f, at.time, .1f)
    assertEquals(50f, at.clock, .1f)
    assertEquals(672f, at.track, .1f)
    assertEquals(700f, at.info, .1f)
    assertEquals(793f, at.controls, .1f)
    assertEquals(198f, LockLayout.of(413f, 919f, 0f, 40f, 0f, 24f, 3).digit, .1f)
  }
}
