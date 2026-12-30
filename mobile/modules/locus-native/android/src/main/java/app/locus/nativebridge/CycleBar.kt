package app.locus.nativebridge

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import androidx.core.app.NotificationCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.abs

/**
 * The cycle as a bar in the timer notification: one segment per focus round and break, each as long
 * as its planned time. Only Android 16 and up can draw it.
 */
internal class CycleBar private constructor(
  private val cycle: List<Segment>,
  private val place: Int,
  private val elapsedSec: Int,
  /** When the running segment ends, or null while the bar stands still. */
  val endsAtMs: Long?
) {
  private data class Segment(val isBreak: Boolean, val sec: Int)

  private val segments: List<Segment>
  private val current: Int

  init {
    val joined = cycle.toMutableList()
    var at = place
    // Long cycles: join the segments furthest from the current one, which keeps every length right
    while (joined.size > MAX_SEGMENTS) {
      val atStart = at > joined.lastIndex - at
      val first = if (atStart) 0 else joined.lastIndex - 1
      val removed = joined.removeAt(first)
      joined[first] = removed.copy(sec = removed.sec + joined[first].sec)
      if (atStart) at--
    }
    segments = joined
    current = at
  }

  private val startSec = segments.take(current).sumOf { it.sec }
  private val totalSec = segments.sumOf { it.sec }
  private var shownSec = -1

  private fun positionSec(nowMs: Long): Int {
    val length = segments[current].sec
    val elapsed = if (endsAtMs != null) length - (endsAtMs - nowMs) / 1000L else elapsedSec.toLong()
    return startSec + elapsed.coerceIn(0L, length.toLong()).toInt()
  }

  /** Whether the bar would look different from the last one drawn. It's roughly 300 dp wide. */
  fun hasMoved(nowMs: Long): Boolean {
    val position = positionSec(nowMs)
    val ended = position == startSec + segments[current].sec
    return position != shownSec && (ended || abs(position - shownSec) >= totalSec / 300)
  }

  /** The bar for a [state] that came after the one this was made for, while JS was asleep. */
  fun follow(state: LockState): CycleBar? = when (state.kind) {
    LockState.Kind.OVERTIME, LockState.Kind.ENDED -> CycleBar(cycle, place, cycle[place].sec, null)
    LockState.Kind.BREAK -> {
      val next = if (cycle[place].isBreak) place else place + 1
      val clock = state.clock as? LockState.Clock.Down
      if (next in cycle.indices && clock != null) CycleBar(cycle, next, 0, clock.endsAtMs) else null
    }
    LockState.Kind.BREAK_OVER -> {
      // A focus round and its break for each round
      val next = (state.bar?.index ?: -1) * 2
      if (cycle.size > 1 && next in cycle.indices) CycleBar(cycle, next, 0, null) else null
    }
    else -> null
  }

  fun style(context: Context, nowMs: Long, mood: BotMood): NotificationCompat.ProgressStyle {
    // Android adjusts these if they don't stand out from the notification's background
    val night = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    val dark = night == Configuration.UI_MODE_NIGHT_YES
    val focusColor = if (dark) FOCUS_DARK else FOCUS_LIGHT
    val breakColor = if (dark) BREAK_DARK else BREAK_LIGHT
    val aheadColor = if (dark) AHEAD_DARK else AHEAD_LIGHT
    fun colorOf(segment: Segment) = if (segment.isBreak) breakColor else focusColor

    // Android thins and fades whatever is past the position, including the rest of the current segment
    val style = NotificationCompat.ProgressStyle().setStyledByProgress(true)
    segments.forEachIndexed { index, segment ->
      style.addProgressSegment(
        NotificationCompat.ProgressStyle.Segment(segment.sec)
          .setColor(if (index > current) aheadColor else colorOf(segment))
      )
    }
    shownSec = positionSec(nowMs)
    return style
      .setProgress(shownSec)
      .setProgressTrackerIcon(IconCompat.createWithResource(context, mood.picture))
  }

  companion object {
    /** Android draws one plain segment when there are more than this. */
    private const val MAX_SEGMENTS = 10

    // --color-focus, --color-break and --color-muted-foreground in global.css
    private const val FOCUS_DARK = 0xFF44D89F.toInt()
    private const val FOCUS_LIGHT = 0xFF008755.toInt()
    private const val BREAK_DARK = 0xFF68C8F4.toInt()
    private const val BREAK_LIGHT = 0xFF0078AF.toInt()
    private const val AHEAD_DARK = 0xFF9C9EA5.toInt()
    private const val AHEAD_LIGHT = 0xFF5F6065.toInt()

    /** Null when the timer has no planned end (Flow). */
    fun from(intent: Intent): CycleBar? {
      val json = intent.getStringExtra(FocusTimerService.EXTRA_CYCLE) ?: return null
      return try {
        val cycle = JSONObject(json)
        val list = cycle.getJSONArray("segments")
        val segments = List(list.length()) {
          val segment = list.getJSONObject(it)
          Segment(segment.getString("kind") == "break", segment.getInt("sec").coerceAtLeast(1))
        }
        val current = cycle.getInt("current")
        if (current !in segments.indices) return null

        val running = intent.getBooleanExtra(FocusTimerService.EXTRA_HAS_CHRONO, false) &&
          intent.getBooleanExtra(FocusTimerService.EXTRA_COUNT_DOWN, true)
        val endsAtMs = intent.getLongExtra(FocusTimerService.EXTRA_CHRONO_BASE, 0L)
        CycleBar(segments, current, cycle.optInt("elapsedSec"), if (running) endsAtMs else null)
      } catch (_: JSONException) {
        null
      }
    }
  }
}
