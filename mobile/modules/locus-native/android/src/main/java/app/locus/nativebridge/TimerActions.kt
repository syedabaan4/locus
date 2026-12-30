package app.locus.nativebridge

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PowerManager

/**
 * Runs a timer button in JS (`runTimerAction` in the store), as a background task: a plain event is
 * lost when JS isn't running, and JS timers stand still behind a locked screen.
 *
 * One at a time and in order. A connection check that is running doesn't hold them up.
 */
internal object TimerActions {
  /** Brings JS up to date with the clock, as when a countdown has ended. */
  const val TICK = "tick"

  private const val TASK = "TimerAction"
  /** Mostly it takes a moment. A computer that doesn't answer, and then saving, can take this long. */
  private const val TASK_TIMEOUT_MS = 30_000L

  /** Long enough to start JS from nothing as well. After that the next one gets its turn. */
  private const val GIVE_UP_MS = TASK_TIMEOUT_MS + 15_000L

  private val main = Handler(Looper.getMainLooper())
  private val waiting = ArrayDeque<String>()
  private var running = false
  private var wakeLock: PowerManager.WakeLock? = null

  /** Starts one task and returns how to give up on it. Tests replace it. */
  internal var start: (Context, String, () -> Unit) -> (() -> Unit) = { context, action, done ->
    JsTasks.run(context, TASK, mapOf("action" to action), TASK_TIMEOUT_MS, done)
  }

  fun run(context: Context, action: String) {
    val app = context.applicationContext
    if (Looper.myLooper() == Looper.getMainLooper()) add(app, action) else main.post { add(app, action) }
  }

  private fun add(app: Context, action: String) {
    // One tick catches up on everything, and every button ticks first
    if (action == TICK && waiting.isNotEmpty()) return
    waiting += action
    holdAwake(app)
    if (!running) next(app)
  }

  private fun next(app: Context) {
    val action = waiting.removeFirstOrNull()
    running = action != null
    if (action == null) {
      try {
        wakeLock?.takeIf { it.isHeld }?.release()
      } catch (_: Exception) {
      }
      return
    }
    holdAwake(app)
    var over = false
    var giveUp: (() -> Unit)? = null
    val tooLate = Runnable {
      if (over) return@Runnable
      over = true
      giveUp?.invoke()
      next(app)
    }
    main.postDelayed(tooLate, GIVE_UP_MS)
    giveUp = start(app, action) {
      if (!over) {
        over = true
        main.removeCallbacks(tooLate)
        main.post { next(app) }
      }
    }
  }

  private fun holdAwake(app: Context) {
    val lock = wakeLock ?: (app.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "locus:action")
      .also {
        it.setReferenceCounted(false)
        wakeLock = it
      }
    lock.acquire(GIVE_UP_MS + 1_000L)
  }
}
