package app.locus.nativebridge

import org.json.JSONException
import org.json.JSONObject

/**
 * Everything the lock screen shows, in one piece, and what follows it.
 *
 * JS works it out (`src/lib/lock-state.ts`) but is usually asleep while the phone is locked, so each
 * state carries the [next] one. Always draw [at], never the state itself: it moves on by itself when
 * a countdown ends, so nothing can sit at zero or offer a button for a phase that is over.
 */
internal data class LockState(
  val kind: Kind,
  val clock: Clock,
  /** The task, or the kind of break. Can be empty. */
  val label: String,
  /** Null while counting down: the view says when it ends, in the phone's own time format. */
  val meta: String?,
  /** Null in Flow, which has no planned end. */
  val bar: Bar?,
  val primary: Control?,
  val secondary: Control?,
  val mood: BotMood,
  /** When there is nothing left to show. Null while a session is open. */
  val expiresAtMs: Long?,
  val next: LockState?
) {
  enum class Kind(val json: String) {
    FOCUS("focus"),
    FLOW("flow"),
    OVERTIME("overtime"),
    PAUSED("paused"),
    BREAK("break"),
    BREAK_PAUSED("breakPaused"),
    BREAK_OVER("breakOver"),
    AWAY("away"),

    /** The time is up, and only the computer, which can't be reached, knows what came next. */
    ENDED("ended")
  }

  sealed interface Clock {
    data class Down(val endsAtMs: Long) : Clock
    data class Up(val sinceMs: Long) : Clock
    data class Still(val sec: Int) : Clock
  }

  /** The rounds. A break is one bar of its own. */
  data class Bar(val total: Int, val index: Int, val lengthSec: Int, val doneSec: Int)

  /** [action] is one of the names `runTimerAction` in the store takes. */
  data class Control(val action: String, val label: String)

  val title: String
    get() = when (kind) {
      Kind.FOCUS, Kind.FLOW -> "Focus"
      Kind.OVERTIME -> "Overtime"
      Kind.PAUSED -> "Paused"
      Kind.BREAK -> label.ifBlank { "Break" }
      Kind.BREAK_PAUSED -> "Break paused"
      Kind.BREAK_OVER -> "Break over"
      Kind.AWAY -> "Away"
      Kind.ENDED -> "Time is up"
    }

  /** The state to show at [nowMs], or null when there is nothing to show any more. */
  fun at(nowMs: Long): LockState? {
    var state = this
    while (true) {
      if (state.expiresAtMs != null && nowMs >= state.expiresAtMs) return null
      val clock = state.clock
      if (clock !is Clock.Down || nowMs < clock.endsAtMs) return state
      state = state.next ?: return state.copy(
        kind = Kind.ENDED,
        clock = Clock.Still(0),
        meta = "Time is up",
        bar = state.bar?.let { it.copy(doneSec = it.lengthSec) },
        primary = null,
        secondary = null
      )
    }
  }

  /** When [at] will next give something else, or null if only JS can change it. */
  fun changesAtMs(nowMs: Long): Long? {
    val state = at(nowMs) ?: return null
    return listOfNotNull((state.clock as? Clock.Down)?.endsAtMs, state.expiresAtMs).minOrNull()
  }

  /** Seconds on the clock: left, passed or standing still. Never negative. */
  fun seconds(nowMs: Long): Int = when (clock) {
    // Rounded up, as the countdown on the Focus screen is: 25:00 is shown for its whole first second
    is Clock.Down -> ((clock.endsAtMs - nowMs + 999) / 1000).coerceAtLeast(0).toInt()
    is Clock.Up -> ((nowMs - clock.sinceMs) / 1000).coerceAtLeast(0).toInt()
    is Clock.Still -> clock.sec
  }

  /** How far the current bar has come, 0 to 1. */
  fun fraction(nowMs: Long): Float {
    val bar = bar ?: return 0f
    val done = if (clock is Clock.Down) bar.lengthSec - (clock.endsAtMs - nowMs) / 1000f else bar.doneSec.toFloat()
    return (done / bar.lengthSec).coerceIn(0f, 1f)
  }

  companion object {
    /** Null for anything that can't be read, so a bad message shows the plain notification instead. */
    fun parse(json: String?): LockState? = try {
      json?.let { from(JSONObject(it)) }
    } catch (_: JSONException) {
      null
    }

    private fun from(o: JSONObject): LockState? {
      val kind = Kind.entries.find { it.json == o.getString("kind") } ?: return null
      val c = o.getJSONObject("clock")
      val clock = when (c.getString("mode")) {
        "down" -> Clock.Down(c.getLong("atMs"))
        "up" -> Clock.Up(c.getLong("atMs"))
        "still" -> Clock.Still(c.getInt("sec").coerceAtLeast(0))
        else -> return null
      }
      return LockState(
        kind = kind,
        clock = clock,
        label = o.optString("label"),
        meta = if (o.isNull("meta")) null else o.getString("meta"),
        bar = o.optJSONObject("bar")?.let {
          val total = it.getInt("total").coerceIn(1, 12)
          val length = it.getInt("lengthSec").coerceAtLeast(1)
          Bar(total, it.getInt("index").coerceIn(0, total - 1), length, it.optInt("doneSec").coerceIn(0, length))
        },
        primary = control(o.optJSONObject("primary")),
        secondary = control(o.optJSONObject("secondary")),
        mood = BotMood.of(o.optString("mood")) ?: BotMood.AWAKE,
        expiresAtMs = if (o.isNull("expiresAtMs")) null else o.getLong("expiresAtMs"),
        next = o.optJSONObject("next")?.let(::from)
      )
    }

    private fun control(o: JSONObject?) = o?.let { Control(it.getString("action"), it.getString("label")) }
  }
}
