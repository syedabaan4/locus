package app.locus.nativebridge

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager

/**
 * Wakes the phone when a countdown ends, since neither JS nor the service's own timers run while it
 * sleeps. There is one alarm at most. Without the exact alarm permission it can be a few minutes late.
 */
internal object PhaseAlarm {
  /** An alarm can outlive the process, so until one is set or cancelled here, it isn't known. */
  private const val UNKNOWN = -1L

  private var setForMs: Long? = UNKNOWN

  fun set(context: Context, atMs: Long?) {
    if (atMs == setForMs) return
    setForMs = atMs
    val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val intent = PendingIntent.getBroadcast(
      context,
      4021,
      Intent(context, PhaseAlarmReceiver::class.java),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    if (atMs == null) return alarms.cancel(intent)
    val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()
    try {
      if (exact) {
        alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, intent)
        return
      }
    } catch (_: SecurityException) {
      // Taken away just now
    }
    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs, intent)
  }

  /** It has gone off, so the same time may be set again. */
  fun fired() {
    setForMs = UNKNOWN
  }
}

class PhaseAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    PhaseAlarm.fired()
    // Android may put the phone back to sleep as soon as this returns, before the notification is drawn
    (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "locus:phase")
      .acquire(3_000L)
    FocusTimerService.phaseEnded(context)
  }
}
