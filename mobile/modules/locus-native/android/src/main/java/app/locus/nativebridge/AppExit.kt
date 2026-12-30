package app.locus.nativebridge

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.Context
import android.os.Build

/** When Locus was closed. JS sleeps while the phone is locked, so it can't write that down itself. */
internal object AppExit {
  private const val PREFS = "locus_exit"
  private const val KEY_TURNED_OFF = "turnedOffAtMs"

  /** Android keeps no record of apps it closes on the way down. */
  @SuppressLint("ApplySharedPref") // There is no later
  fun phoneTurnsOff(context: Context, nowMs: Long) {
    prefs(context).edit().putLong(KEY_TURNED_OFF, nowMs).commit()
  }

  /**
   * The first time after [sinceMs]. Locus may have been started and closed again since, for an alarm
   * for example, and by then the timer had already stopped. Null if nobody knows.
   */
  fun firstSince(context: Context, sinceMs: Long): Long? {
    val times = mutableListOf(prefs(context).getLong(KEY_TURNED_OFF, 0))
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      val process = context.applicationInfo.processName ?: context.packageName
      manager.getHistoricalProcessExitReasons(context.packageName, 0, 0)
        .filter { it.processName == process }
        .mapTo(times) { it.timestamp }
    }
    return times.filter { it >= sinceMs }.minOrNull()
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
