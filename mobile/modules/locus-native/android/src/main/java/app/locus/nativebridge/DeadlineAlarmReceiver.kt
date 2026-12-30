package app.locus.nativebridge

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import androidx.core.app.NotificationCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class DeadlineAlarmReceiver : BroadcastReceiver() {

  companion object {
    const val ACTION_FIRE_DEADLINE = "app.locus.nativebridge.ACTION_FIRE_DEADLINE"
    const val ACTION_SNOOZE_DEADLINE = "app.locus.nativebridge.ACTION_SNOOZE_DEADLINE"

    const val EXTRA_ALARM_ID = "alarm_id"
    const val EXTRA_TASK_ID = "task_id"
    const val EXTRA_TASK_TITLE = "task_title"
    const val EXTRA_DUE_AT_MS = "due_at_ms"
    const val EXTRA_IS_AT_DUE = "is_at_due"
    const val EXTRA_REMAINING_SEC = "remaining_sec"

    private fun formatLeadDuration(sec: Long): String {
      val mins = ((sec.coerceAtLeast(60L) + 30L) / 60L).coerceAtLeast(1L)
      return when {
        mins >= 1440L -> {
          val d = mins / 1440L
          val remH = (mins % 1440L) / 60L
          if (remH > 0) "${d}d ${remH}h" else "${d}d"
        }
        mins >= 60L -> {
          val h = mins / 60L
          val remM = mins % 60L
          if (remM > 0) "${h}h ${remM}m" else "${h}h"
        }
        else -> "${mins}m"
      }
    }

    internal fun postAlertNotification(
      context: Context,
      notifId: Int,
      title: String,
      body: String,
      taskId: String?,
      dueAtMs: Long,
      taskTitle: String?,
      mood: BotMood? = null,
      timeoutMs: Long? = null,
    ) {
      FocusTimerService.ensureChannels(context)
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      }
      val contentPending = if (launchIntent != null) {
        PendingIntent.getActivity(
          context,
          notifId,
          launchIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
      } else {
        null
      }

      val builder = NotificationCompat.Builder(context, FocusTimerService.CHANNEL_ALERTS)
        .setSmallIcon(mood?.statusIcon ?: R.drawable.ic_stat_locus)
        .setContentTitle(title)
        .setContentText(body)
        .setAutoCancel(true)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(NotificationCompat.CATEGORY_REMINDER)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)

      if (timeoutMs != null) builder.setTimeoutAfter(timeoutMs)
      if (mood == BotMood.ANGRY) builder.setLargeIcon(Icon.createWithResource(context, R.drawable.bot_angry_large))
      if (contentPending != null) builder.setContentIntent(contentPending)

      if (!taskId.isNullOrBlank()) {
        val snoozeIntent = Intent(context, DeadlineAlarmReceiver::class.java).apply {
          action = ACTION_SNOOZE_DEADLINE
          putExtra(EXTRA_ALARM_ID, notifId)
          putExtra(EXTRA_TASK_ID, taskId)
          putExtra(EXTRA_TASK_TITLE, taskTitle ?: body)
          putExtra(EXTRA_DUE_AT_MS, dueAtMs)
        }
        val snoozePending = PendingIntent.getBroadcast(
          context,
          notifId + 100_000,
          snoozeIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        builder.addAction(0, "Snooze 15m", snoozePending)
      }

      nm.notify(notifId, builder.build())
    }
  }

  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      ACTION_FIRE_DEADLINE -> {
        val alarmId = intent.getIntExtra(EXTRA_ALARM_ID, 5000)
        val taskId = intent.getStringExtra(EXTRA_TASK_ID)
        val taskTitle = intent.getStringExtra(EXTRA_TASK_TITLE) ?: "Task reminder"
        val dueAtMs = intent.getLongExtra(EXTRA_DUE_AT_MS, 0L)
        val isAtDue = intent.getBooleanExtra(EXTRA_IS_AT_DUE, true)
        val remainingSec = intent.getLongExtra(EXTRA_REMAINING_SEC, 0L)

        val dueTime = if (dueAtMs > 0L) {
          SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(dueAtMs))
        } else {
          ""
        }

        val (title, body) = if (isAtDue || remainingSec <= 0L) {
          "Task due now" to taskTitle
        } else {
          val lead = formatLeadDuration(remainingSec)
          val text = if (dueTime.isNotEmpty()) "$taskTitle — due at $dueTime" else taskTitle
          "Due in $lead" to text
        }

        postAlertNotification(
          context = context,
          notifId = alarmId,
          title = title,
          body = body,
          taskId = taskId,
          dueAtMs = dueAtMs,
          taskTitle = taskTitle,
        )
      }

      ACTION_SNOOZE_DEADLINE -> {
        val alarmId = intent.getIntExtra(EXTRA_ALARM_ID, 5000)
        val taskId = intent.getStringExtra(EXTRA_TASK_ID) ?: return
        val taskTitle = intent.getStringExtra(EXTRA_TASK_TITLE) ?: "Task reminder"
        val dueAtMs = intent.getLongExtra(EXTRA_DUE_AT_MS, 0L)

        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(alarmId)

        val fireAtMs = System.currentTimeMillis() + 15L * 60L * 1000L
        val nextIntent = Intent(context, DeadlineAlarmReceiver::class.java).apply {
          action = ACTION_FIRE_DEADLINE
          putExtra(EXTRA_ALARM_ID, alarmId)
          putExtra(EXTRA_TASK_ID, taskId)
          putExtra(EXTRA_TASK_TITLE, taskTitle)
          putExtra(EXTRA_DUE_AT_MS, dueAtMs)
          putExtra(EXTRA_IS_AT_DUE, true)
          putExtra(EXTRA_REMAINING_SEC, 0L)
        }
        val pending = PendingIntent.getBroadcast(
          context,
          alarmId,
          nextIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAtMs, pending)
          } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAtMs, pending)
          } else {
            am.setExact(AlarmManager.RTC_WAKEUP, fireAtMs, pending)
          }
        } catch (_: SecurityException) {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAtMs, pending)
          } else {
            am.set(AlarmManager.RTC_WAKEUP, fireAtMs, pending)
          }
        }

        LocusNativeModule.dispatchAction("snooze_reminder", taskId)
      }
    }
  }
}
