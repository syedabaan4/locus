package app.locus.nativebridge

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

/**
 * Keeps the paired computer's connection going while no screen is open.
 *
 * The connection itself lives in JS. React Native pauses JS timers in the background, so nothing
 * there can retry by itself. This runs a short JS task (`KeepConnected`) when it's worth checking,
 * starting JS first if the process was just created. React Native's own HeadlessJsTaskService isn't
 * used because it holds a wake lock for as long as it lives; this one is held for one task at most.
 */
internal object BackgroundConnection {
  private const val TAG = "LocusBackground"
  private const val PREFS = "locus_background"
  private const val KEY_ENABLED = "enabled"
  private const val KEY_TITLE = "title"
  private const val TASK = "KeepConnected"
  private const val TASK_TIMEOUT_MS = 25_000L
  private const val RETRY_ALARM_MS = 15 * 60_000L

  /** Set by JS. False until it reports otherwise, as after a restart. */
  @Volatile
  var connected = false

  private val main = Handler(Looper.getMainLooper())
  private var wakeLock: PowerManager.WakeLock? = null
  private var busyUntilMs = 0L

  fun isEnabled(context: Context) = prefs(context).getBoolean(KEY_ENABLED, false)

  fun title(context: Context) = prefs(context).getString(KEY_TITLE, null) ?: "Waiting for your computer"

  fun save(context: Context, enabled: Boolean, title: String) {
    prefs(context).edit().putBoolean(KEY_ENABLED, enabled).putString(KEY_TITLE, title).apply()
  }

  /** Checks the connection and restores it if needed. Does nothing while a check is running. */
  fun check(context: Context, reason: String) {
    main.post {
      val now = SystemClock.elapsedRealtime()
      if (!isEnabled(context) || now < busyUntilMs) return@post
      val host = (context.applicationContext as? ReactApplication)?.reactHost ?: return@post
      busyUntilMs = now + TASK_TIMEOUT_MS
      holdAwake(context)
      try {
        val current = host.currentReactContext
        if (current != null) {
          runTask(current, reason)
        } else {
          host.addReactInstanceEventListener(object : ReactInstanceEventListener {
            override fun onReactContextInitialized(context: ReactContext) {
              host.removeReactInstanceEventListener(this)
              main.post { runTask(context, reason) }
            }
          })
          host.start()
        }
      } catch (e: Exception) {
        Log.w(TAG, "Couldn't start the connection check: ${e.message}")
        finish()
      }
    }
  }

  private fun runTask(context: ReactContext, reason: String) {
    try {
      val tasks = HeadlessJsTaskContext.getInstance(context)
      var id = -1
      val listener = object : HeadlessJsTaskEventListener {
        override fun onHeadlessJsTaskStart(taskId: Int) = Unit

        override fun onHeadlessJsTaskFinish(taskId: Int) {
          if (taskId != id) return
          tasks.removeTaskEventListener(this)
          finish()
        }
      }
      tasks.addTaskEventListener(listener)
      val data = Arguments.createMap().apply { putString("reason", reason) }
      id = tasks.startTask(HeadlessJsTaskConfig(TASK, data, TASK_TIMEOUT_MS, true))
    } catch (e: Exception) {
      Log.w(TAG, "Connection check failed: ${e.message}")
      finish()
    }
  }

  private fun finish() {
    busyUntilMs = 0L
    try {
      wakeLock?.takeIf { it.isHeld }?.release()
    } catch (_: Exception) {
    }
  }

  private fun holdAwake(context: Context) {
    val lock = wakeLock ?: (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "locus:connection")
      .also {
        it.setReferenceCounted(false)
        wakeLock = it
      }
    // Longer than a task, so starting JS from nothing fits too
    lock.acquire(TASK_TIMEOUT_MS + 15_000L)
  }

  /** While the computer can't be reached, wake the phone now and then to try again. */
  fun setRetryAlarm(context: Context, on: Boolean) {
    val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val intent = PendingIntent.getBroadcast(
      context,
      4020,
      Intent(context, BackgroundReceiver::class.java).setAction(BackgroundReceiver.ACTION_RETRY),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    if (on) {
      alarms.setAndAllowWhileIdle(
        AlarmManager.ELAPSED_REALTIME_WAKEUP,
        SystemClock.elapsedRealtime() + RETRY_ALARM_MS,
        intent
      )
    } else {
      alarms.cancel(intent)
    }
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}

/** Brings the connection back after the phone restarts or Locus updates, and runs the retry alarm. */
class BackgroundReceiver : BroadcastReceiver() {
  companion object {
    const val ACTION_RETRY = "app.locus.nativebridge.RETRY_CONNECTION"
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (!BackgroundConnection.isEnabled(context)) return
    when (intent.action) {
      Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, ACTION_RETRY ->
        FocusTimerService.keepAlive(context, intent.action == ACTION_RETRY)
    }
  }
}
