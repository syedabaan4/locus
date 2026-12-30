package app.locus.nativebridge

import android.os.Looper
import android.os.PowerManager
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
class TimerActionsTest {
  private val context = ApplicationProvider.getApplicationContext<android.app.Application>()
  private val original = TimerActions.start
  private val started = mutableListOf<String>()
  private val open = mutableListOf<() -> Unit>()
  private var givenUp = 0

  @Before
  fun setUp() {
    TimerActions.start = { _, action, done ->
      started += action
      open += done
      { givenUp++ }
    }
  }

  @After
  fun tearDown() {
    // Leave nothing running for the next test
    repeat(20) { idle(30) }
    TimerActions.start = original
  }

  private fun idle(sec: Long = 0) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(sec))
  private fun lock(): PowerManager.WakeLock? = 
    TimerActions.javaClass.getDeclaredField("wakeLock").apply { isAccessible = true }.get(TimerActions) as PowerManager.WakeLock?

  @Test
  fun oneAtATimeInOrder() {
    listOf("pause", "resume", "stop").forEach { TimerActions.run(context, it) }
    assertEquals(listOf("pause"), started)
    assertTrue(lock()!!.isHeld)
    open[0](); open[0](); idle()
    assertEquals(listOf("pause", "resume"), started)
    open[1](); idle()
    assertEquals(listOf("pause", "resume", "stop"), started)
    assertTrue(lock()!!.isHeld)
    open[2](); idle()
    assertFalse(lock()!!.isHeld)
  }

  @Test
  fun aTaskThatNeverAnswersDoesNotBlockTheNext() {
    TimerActions.run(context, "pause")
    TimerActions.run(context, "stop")
    idle(44)
    assertEquals(listOf("pause"), started)
    idle(2)
    assertEquals(listOf("pause", "stop"), started)
    assertEquals(1, givenUp)
    // Its late answer must not end the one after it
    open[0](); idle()
    assertTrue(lock()!!.isHeld)
    open[1](); idle()
    assertFalse(lock()!!.isHeld)
  }

  @Test
  fun aTickIsLeftOutOnlyIfSomethingElseWillTick() {
    TimerActions.run(context, TimerActions.TICK)
    TimerActions.run(context, TimerActions.TICK)
    TimerActions.run(context, TimerActions.TICK)
    open[0](); idle()
    assertEquals(listOf("tick", "tick"), started)
    open[1](); idle()
    assertEquals(2, started.size)
  }

  @Test
  fun withoutReactItJustEnds() {
    TimerActions.start = original
    TimerActions.run(context, "pause"); idle()
    assertFalse(lock()!!.isHeld)
  }
}
