package app.locus.nativebridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

class FocusTimerService : Service() {

  companion object {
    const val CHANNEL_TIMER = "locus_focus_timer"
    const val CHANNEL_ALERTS = "locus_alerts"
    const val NOTIF_ID = 4001

    const val ACTION_UPDATE = "app.locus.nativebridge.ACTION_UPDATE_TIMER"
    const val ACTION_STOP_SERVICE = "app.locus.nativebridge.ACTION_STOP_SERVICE"
    const val ACTION_CONTROL = "app.locus.nativebridge.ACTION_CONTROL"

    const val EXTRA_CONTROL = "control"
    const val EXTRA_TITLE = "title"
    const val EXTRA_SUBTITLE = "subtitle"
    const val EXTRA_CHRONO_BASE = "chrono_base"
    const val EXTRA_HAS_CHRONO = "has_chrono"
    const val EXTRA_COUNT_DOWN = "count_down"
    const val EXTRA_SHOW_PAUSE = "show_pause"
    const val EXTRA_SHOW_RESUME = "show_resume"
    const val EXTRA_SHOW_START_BREAK = "show_start_break"
    const val EXTRA_SHOW_SKIP_BREAK = "show_skip_break"
    const val EXTRA_SHOW_STOP = "show_stop"
    const val EXTRA_MONITOR_USAGE = "monitor_usage"
    const val EXTRA_SEQ = "seq"
    const val DISTRACTION_NOTIF_ID = 4060

    @Volatile
    var isRunning: Boolean = false

    @Volatile
    private var lastAppliedSeq: Long = 0L

    fun ensureChannels(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

      if (nm.getNotificationChannel(CHANNEL_TIMER) == null) {
        val timerChannel = NotificationChannel(
          CHANNEL_TIMER,
          "Active Focus Timer",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "Ongoing timer countdown and focus controls"
          setShowBadge(false)
          enableVibration(false)
          setSound(null, null)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        nm.createNotificationChannel(timerChannel)
      }

      if (nm.getNotificationChannel(CHANNEL_ALERTS) == null) {
        val alertChannel = NotificationChannel(
          CHANNEL_ALERTS,
          "Session & Deadline Alerts",
          NotificationManager.IMPORTANCE_HIGH
        ).apply {
          description = "Session completion alerts and task deadline reminders"
          enableVibration(true)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        nm.createNotificationChannel(alertChannel)
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    ensureChannels(this)

    when (intent?.action) {
      ACTION_STOP_SERVICE -> {
        val seq = intent.getLongExtra(EXTRA_SEQ, 0L)
        if (seq > 0L && seq < lastAppliedSeq) {
          return START_NOT_STICKY
        }
        if (seq > 0L) {
          lastAppliedSeq = seq
        }
        isRunning = false
        LocusNativeModule.stopUsageMonitoring()
        cancelDistractionNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
          stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
          @Suppress("DEPRECATION")
          stopForeground(true)
        }
        stopSelf()
        return START_NOT_STICKY
      }

      ACTION_CONTROL -> {
        val control = intent.getStringExtra(EXTRA_CONTROL)
        if (!control.isNullOrBlank()) {
          LocusNativeModule.dispatchAction(control, null)
        }
        return START_NOT_STICKY
      }

      ACTION_UPDATE -> {
        val seq = intent.getLongExtra(EXTRA_SEQ, 0L)
        if (seq > 0L && seq < lastAppliedSeq) {
          return START_NOT_STICKY
        }
        if (seq > 0L) {
          lastAppliedSeq = seq
        }
        val monitorUsage = intent.getBooleanExtra(EXTRA_MONITOR_USAGE, false)
        if (!monitorUsage) {
          cancelDistractionNotification()
        }
        val notification = buildNotification(intent)
        try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
              NOTIF_ID,
              notification,
              ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
          } else {
            startForeground(NOTIF_ID, notification)
          }
          isRunning = true
        } catch (_: Exception) {
          val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
          nm.notify(NOTIF_ID, notification)
        }
        return START_NOT_STICKY
      }
    }

    return START_NOT_STICKY
  }

  override fun onDestroy() {
    isRunning = false
    LocusNativeModule.setUsageMonitoring(applicationContext, false)
    cancelDistractionNotification()
    super.onDestroy()
  }

  private fun cancelDistractionNotification() {
    try {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.cancel(DISTRACTION_NOTIF_ID)
    } catch (_: Exception) {
    }
  }

  private fun buildNotification(intent: Intent): Notification {
    val title = intent.getStringExtra(EXTRA_TITLE) ?: "Locus"
    val subtitle = intent.getStringExtra(EXTRA_SUBTITLE) ?: ""
    val hasChrono = intent.getBooleanExtra(EXTRA_HAS_CHRONO, false)
    val chronoBase = intent.getLongExtra(EXTRA_CHRONO_BASE, 0L)
    val countDown = intent.getBooleanExtra(EXTRA_COUNT_DOWN, true)

    val showPause = intent.getBooleanExtra(EXTRA_SHOW_PAUSE, false)
    val showResume = intent.getBooleanExtra(EXTRA_SHOW_RESUME, false)
    val showStartBreak = intent.getBooleanExtra(EXTRA_SHOW_START_BREAK, false)
    val showSkipBreak = intent.getBooleanExtra(EXTRA_SHOW_SKIP_BREAK, false)
    val showStop = intent.getBooleanExtra(EXTRA_SHOW_STOP, false)

    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val contentPending = if (launchIntent != null) {
      PendingIntent.getActivity(
        this,
        4000,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    } else {
      null
    }

    val smallIcon = if (applicationInfo.icon != 0) {
      applicationInfo.icon
    } else {
      android.R.drawable.ic_lock_idle_alarm
    }

    val builder = NotificationCompat.Builder(this, CHANNEL_TIMER)
      .setSmallIcon(smallIcon)
      .setContentTitle(title)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)

    if (subtitle.isNotBlank()) builder.setContentText(subtitle)
    if (contentPending != null) builder.setContentIntent(contentPending)

    if (hasChrono && chronoBase > 0L) {
      builder.setShowWhen(true)
      builder.setUsesChronometer(true)
      builder.setWhen(chronoBase)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        builder.setChronometerCountDown(countDown)
      }
    } else {
      builder.setShowWhen(false)
      builder.setUsesChronometer(false)
    }

    if (showStartBreak) {
      builder.addAction(0, "Start break", controlPendingIntent("start_break", 4010))
    } else if (showSkipBreak) {
      builder.addAction(0, "Skip break", controlPendingIntent("skip_break", 4011))
    } else if (showPause) {
      builder.addAction(0, "Pause", controlPendingIntent("pause", 4012))
    } else if (showResume) {
      builder.addAction(0, "Resume", controlPendingIntent("resume", 4013))
    }

    if (showStop) {
      builder.addAction(0, "Stop", controlPendingIntent("stop", 4014))
    }

    return builder.build()
  }

  private fun controlPendingIntent(control: String, requestCode: Int): PendingIntent {
    val actionIntent = Intent(this, FocusTimerService::class.java).apply {
      action = ACTION_CONTROL
      putExtra(EXTRA_CONTROL, control)
    }
    return PendingIntent.getService(
      this,
      requestCode,
      actionIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }
}
