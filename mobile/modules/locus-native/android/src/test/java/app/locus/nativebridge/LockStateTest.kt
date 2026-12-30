package app.locus.nativebridge

import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class LockStateTest {
  private val end = 1_000_000L

  private val over = """{"kind":"breakOver","clock":{"mode":"still","sec":1500},"label":"","meta":"Break over",
    "bar":{"total":4,"index":1,"lengthSec":1500,"doneSec":0},"primary":{"action":"start_round","label":"Start round 2"},
    "secondary":null,"mood":"awake","expiresAtMs":${end + 300_000 + 1_800_000},"next":null}"""
  private val rest = """{"kind":"break","clock":{"mode":"down","atMs":${end + 300_000}},"label":"Short break","meta":null,
    "bar":{"total":1,"index":0,"lengthSec":300,"doneSec":0},"primary":{"action":"skip_break","label":"Skip break"},
    "secondary":{"action":"stop","label":"Stop"},"mood":"resting","expiresAtMs":null,"next":$over}"""

  private fun focus(next: String) = LockState.parse(
    """{"kind":"focus","clock":{"mode":"down","atMs":$end},"label":"Write","meta":null,
    "bar":{"total":4,"index":0,"lengthSec":1500,"doneSec":0},"primary":{"action":"pause","label":"Pause"},
    "secondary":{"action":"stop","label":"Stop"},"mood":"awake","expiresAtMs":null,"next":$next}"""
  )!!

  @Test
  fun followsTheWholeChainWithoutJs() {
    val state = focus(rest)
    assertEquals(LockState.Kind.FOCUS, state.at(end - 1)?.kind)
    assertEquals(LockState.Kind.BREAK, state.at(end)?.kind)
    assertEquals(LockState.Kind.BREAK_OVER, state.at(end + 300_000)?.kind)
    assertNull(state.at(end + 300_000 + 1_800_000))
    assertEquals(end, state.changesAtMs(0))
    assertEquals(end + 300_000, state.changesAtMs(end))
    assertNull(state.changesAtMs(end + 3_000_000))
  }

  @Test
  fun aCountdownWithNothingAfterItSaysSoAndOffersNothing() {
    val ended = focus("null").at(end + 5)!!
    assertEquals(LockState.Kind.ENDED, ended.kind)
    assertEquals(0, ended.seconds(end + 99_999))
    assertEquals(1f, ended.fraction(end + 99_999), 0f)
    assertNull(ended.primary)
    assertNull(ended.secondary)
  }

  @Test
  fun aSessionOnAComputerThatNeverComesBackLeaves() {
    val state = focus("null").copy(primary = null, secondary = null, expiresAtMs = end + 1_800_000)
    assertEquals(end, state.changesAtMs(0))
    assertEquals(LockState.Kind.ENDED, state.at(end)?.kind)
    assertEquals(end + 1_800_000, state.changesAtMs(end))
    assertNull(state.at(end + 1_800_000))
  }

  @Test
  fun clockAndBarStayInRange() {
    val state = focus(rest)
    assertEquals(1500, state.seconds(end - 1_500_000))
    assertEquals(1, state.seconds(end - 1))
    assertEquals(0, state.seconds(end + 50_000))
    assertEquals(0f, state.fraction(end - 9_999_999), 0f)
    assertEquals(0.5f, state.fraction(end - 750_000), 0.001f)
  }

  @Test
  fun badMessagesAreIgnored() {
    for (bad in listOf(null, "", "{}", "[]", """{"kind":"nope","clock":{"mode":"up","atMs":1}}""", """{"kind":"flow"}""")) {
      assertNull(bad, LockState.parse(bad))
    }
  }

  @Test
  fun drawsPictures() {
    val view = TextView(ApplicationProvider.getApplicationContext()).apply { text = "24:59"; textSize = 40f }
    val bitmap = view.picture("rig", 400)
    val pixels = IntArray(bitmap.width * bitmap.height).also { bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height) }
    assertTrue(pixels.any { it != 0 })
  }
}
