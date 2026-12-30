package app.locus.nativebridge

import android.graphics.Bitmap
import android.graphics.Typeface
import android.view.ContextThemeWrapper
import androidx.core.graphics.Insets
import androidx.test.core.app.ApplicationProvider
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.File
import java.util.Locale
import java.util.TimeZone

/** Every state, lit and on the desk, to compare with notes/lockscreen-mockup.html. */
@RunWith(RobolectricTestRunner::class)
class LockTimerPicturesTest {
  private val file = JSONObject(javaClass.getResource("/lock-states.json")!!.readText())
  private val now = file.getLong("nowMs")
  private val states = file.getJSONObject("states").let { all -> all.keys().asSequence().associateWith { LockState.parse(all.getString(it))!! } }

  @Before
  fun fonts() {
    TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
    useGeist()
  }

  private fun draw(name: String, state: LockState, w: Int, h: Int, dimmed: Boolean, density: Float = 1.5f, top: Int = 40, atMs: Long = now): Bitmap {
    val context = ContextThemeWrapper(ApplicationProvider.getApplicationContext(), android.R.style.Theme_Material_NoActionBar)
    val view = LockTimerView(context)
    view.setInsets(Insets.of(0, (top * density).toInt(), 0, (24 * density).toInt()))
    view.show(state, atMs, animate = false)
    view.setDimmed(dimmed, animate = false)
    return view.picture("full_$name", (w * density).toInt(), (h * density).toInt())
  }

  private fun Bitmap.shows(): Boolean {
    val pixels = IntArray(width * height).also { getPixels(it, 0, width, 0, 0, width, height) }
    return pixels.count { it != pixels[0] } > 500
  }

  @Test
  fun everyStateLitAndDimmed() {
    RuntimeEnvironment.setQualifiers("w413dp-h919dp-hdpi")
    assertTrue(states.size > 15)
    for ((name, state) in states) for (dimmed in listOf(false, true)) {
      val picture = draw("${name}_${if (dimmed) "dim" else "lit"}", state, 413, 919, dimmed)
      assertTrue(name, picture.shows())
      assertEquals(if (dimmed) 0xFF000000.toInt() else 0xFF0A0A0C.toInt(), picture.getPixel(0, 0))
    }
    // After the last thing JS said
    val focus = states.getValue("focusComputerGone")
    val later = now + 900_000
    for (dimmed in listOf(false, true)) draw("ended_${if (dimmed) "dim" else "lit"}", focus.at(later)!!, 413, 919, dimmed, atMs = later)
  }

  @Test
  fun everyScreen() {
    val long = "Rewrite the chapter about lock screens and everything that can go wrong on them"
    val picked = mapOf(
      "focus" to states.getValue("focus").copy(label = long),
      "away" to states.getValue("away"),
      "gone" to states.getValue("overtimeComputerGone").copy(label = long),
      "over" to states.getValue("breakOver"),
      "twelve" to states.getValue("focusTwelveRounds"),
      "one" to states.getValue("focus").let { it.copy(bar = it.bar!!.copy(total = 1, index = 0)) },
      "hours" to states.getValue("flow").copy(clock = LockState.Clock.Up(now - 134 * 60_000 - 8_000)),
      "days" to states.getValue("flow").copy(clock = LockState.Clock.Up(now - 1234 * 60_000L - 8_000))
    )
    for ((w, h) in listOf(413 to 919, 360 to 640, 320 to 568, 673 to 841)) for (scale in listOf(1f, 1.3f, 2f)) {
      RuntimeEnvironment.setQualifiers("w${w}dp-h${h}dp-hdpi")
      RuntimeEnvironment.setFontScale(scale)
      for ((name, state) in picked) for (dimmed in listOf(false, true)) {
        if (scale == 2f && name != "away") continue
        assertTrue(draw("${w}x${h}_${scale}_${name}_${if (dimmed) "dim" else "lit"}", state, w, h, dimmed, top = 24).shows())
      }
    }
  }

  @Test
  fun twelveHourClock() {
    RuntimeEnvironment.setQualifiers("en-rUS-w360dp-h640dp-hdpi")
    Locale.setDefault(Locale.US)
    draw("12h_lit", states.getValue("focus"), 360, 640, false)
    draw("12h_dim", states.getValue("focus"), 360, 640, true)
  }
}

/** The app's own fonts, which its module doesn't have in tests. */
internal fun useGeist() {
  val dir = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "assets/fonts") }.first { it.isDirectory }
  LockFonts.load = { _, name ->
    Typeface.createFromFile(
      File(dir, when (name) {
        "geist_400regular" -> "Geist_400Regular.ttf"
        "geist_500medium" -> "Geist_500Medium.ttf"
        else -> "Geist_600SemiBold.ttf"
      })
    )
  }
}
