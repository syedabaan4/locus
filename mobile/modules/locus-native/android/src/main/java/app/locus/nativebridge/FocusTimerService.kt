package app.locus.nativebridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * The one foreground service. It shows the running timer and, when there is none, a quiet notice that
 * keeps the paired computer's connection alive (see [BackgroundConnection]).
 */
class FocusTimerService : Service() {

  companion object {
    const val CHANNEL_TIMER = "locus_focus_timer"
    const val CHANNEL_ALERTS = "locus_alerts"
    const val CHANNEL_CONNECTION = "locus_connection"
    const val NOTIF_ID = 4001
    const val CONNECTION_NOTIF_ID = 4002

    const val ACTION_UPDATE = "app.locus.nativebridge.ACTION_UPDATE_TIMER"
    const val ACTION_STOP_SERVICE = "app.locus.nativebridge.ACTION_STOP_SERVICE"
    const val ACTION_KEEP_ALIVE = "app.locus.nativebridge.ACTION_KEEP_ALIVE"
    const val EXTRA_CHECK = "check"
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
    const val EXTRA_CYCLE = "cycle"
    const val EXTRA_CHIP_TEXT = "chip_text"
    const val EXTRA_MOOD = "mood"
    const val EXTRA_SEQ = "seq"
    const val DISTRACTION_NOTIF_ID = 4060

    /** Whether the timer notification is showing. The service can also run without one. */
    @Volatile
    var isRunning: Boolean = false

    @Volatile
    private var instance: FocusTimerService? = null

    /**
     * Hands a command to the service. Android refuses to start a foreground service from the
     * background, so a service that is already running gets the command directly.
     */
    fun deliver(context: Context, intent: Intent) {
      val running = instance
      if (running != null) {
        Handler(Looper.getMainLooper()).post {
          if (instance === running) running.handle(intent) else start(context, intent)
        }
      } else {
        start(context, intent)
      }
    }

    private fun start(context: Context, intent: Intent) {
      // Nothing to stop, and Android crashes an app whose new foreground service shows nothing
      if (intent.action == ACTION_STOP_SERVICE) return
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (e: Exception) {
        Log.w("LocusBackground", "Couldn't start the service: ${e.message}")
      }
    }

    /** Applies the "Stay connected" setting. [check] also tests the connection straight away. */
    fun keepAlive(context: Context, check: Boolean = false) {
      if (instance == null && !BackgroundConnection.isEnabled(context)) return
      deliver(
        context,
        Intent(context, FocusTimerService::class.java).setAction(ACTION_KEEP_ALIVE).putExtra(EXTRA_CHECK, check)
      )
    }

    @Volatile
    private var lastAppliedSeq: Long = 0L

    fun ensureChannels(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

      // Re-creating updates the name and description; user settings are kept.
      val timerChannel = NotificationChannel(
        CHANNEL_TIMER,
        "Timer",
        NotificationManager.IMPORTANCE_LOW
      ).apply {
        description = "The running timer and its controls"
        setShowBadge(false)
        enableVibration(false)
        setSound(null, null)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      }
      nm.createNotificationChannel(timerChannel)

      val alertChannel = NotificationChannel(
        CHANNEL_ALERTS,
        "Alerts",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "When a session or break ends, distracting apps, and task deadlines"
        enableVibration(true)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      }
      nm.createNotificationChannel(alertChannel)

      val connectionChannel = NotificationChannel(
        CHANNEL_CONNECTION,
        "Connection",
        NotificationManager.IMPORTANCE_MIN
      ).apply {
        description = "Shown while Locus stays connected to your computer in the background"
        setShowBadge(false)
        enableVibration(false)
        setSound(null, null)
        lockscreenVisibility = Notification.VISIBILITY_SECRET
      }
      nm.createNotificationChannel(connectionChannel)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private val main = Handler(Looper.getMainLooper())
  private var watching = false
  private var onWifi = false
  private var failedChecks = 0
  private var lastCheckMs = 0L

  override fun onCreate() {
    super.onCreate()
    ensureChannels(this)
    instance = this
  }

  // A null intent means Android restarted the service after closing Locus.
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int =
    handle(intent ?: Intent(ACTION_KEEP_ALIVE).putExtra(EXTRA_CHECK, true))

  private fun handle(intent: Intent): Int {
    val stayConnected = BackgroundConnection.isEnabled(this)
    val restart = if (stayConnected) START_STICKY else START_NOT_STICKY

    when (intent.action) {
      ACTION_KEEP_ALIVE -> {
        if (!stayConnected) {
          stopWatching()
          if (!isRunning) leaveForeground()
          return START_NOT_STICKY
        }
        if (!isRunning && !showConnection()) return START_NOT_STICKY
        startWatching()
        if (BackgroundConnection.connected) failedChecks = 0
        scheduleCheck()
        if (intent.getBooleanExtra(EXTRA_CHECK, false)) check("start")
        return START_STICKY
      }

      ACTION_STOP_SERVICE -> {
        val seq = intent.getLongExtra(EXTRA_SEQ, 0L)
        if (seq > 0L && seq < lastAppliedSeq) {
          return restart
        }
        if (seq > 0L) {
          lastAppliedSeq = seq
        }
        followCycle(null, null)
        isRunning = false
        LocusNativeModule.stopUsageMonitoring()
        cancelDistractionNotification()
        if (stayConnected && showConnection()) return START_STICKY
        leaveForeground()
        return START_NOT_STICKY
      }

      ACTION_CONTROL -> {
        val control = intent.getStringExtra(EXTRA_CONTROL)
        if (!control.isNullOrBlank()) {
          LocusNativeModule.dispatchAction(control, null)
        }
        return restart
      }

      ACTION_UPDATE -> {
        val seq = intent.getLongExtra(EXTRA_SEQ, 0L)
        if (seq > 0L && seq < lastAppliedSeq) {
          return restart
        }
        if (seq > 0L) {
          lastAppliedSeq = seq
        }
        val monitorUsage = intent.getBooleanExtra(EXTRA_MONITOR_USAGE, false)
        if (!monitorUsage) {
          cancelDistractionNotification()
        }
        val cycle = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) CycleBar.from(intent) else null
        val notification = buildNotification(intent, cycle)
        isRunning = true
        if (!enterForeground(NOTIF_ID, notification)) {
          val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
          nm.notify(NOTIF_ID, notification)
        }
        followCycle(intent, cycle)
        return restart
      }
    }

    return restart
  }

  private fun enterForeground(id: Int, notification: Notification): Boolean {
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      } else {
        startForeground(id, notification)
      }
      // The timer and the connection notice replace each other
      val other = if (id == NOTIF_ID) CONNECTION_NOTIF_ID else NOTIF_ID
      (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(other)
      true
    } catch (e: Exception) {
      Log.w("LocusBackground", "Couldn't enter the foreground: ${e.message}")
      false
    }
  }

  private fun leaveForeground() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    stopSelf()
  }

  private fun showConnection(): Boolean {
    val notification = NotificationCompat.Builder(this, CHANNEL_CONNECTION)
      .setSmallIcon(R.drawable.ic_stat_locus)
      .setContentTitle(BackgroundConnection.title(this))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setShowWhen(false)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setVisibility(NotificationCompat.VISIBILITY_SECRET)
      .setContentIntent(openAppIntent())
      .build()
    if (enterForeground(CONNECTION_NOTIF_ID, notification)) return true
    stopSelf()
    return false
  }

  // --- Moving the timer's bar ---

  private var timerIntent: Intent? = null
  private var timerCycle: CycleBar? = null
  private var followingScreen = false

  private val moveBar = Runnable { refreshBar() }

  private val barScreenReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = refreshBar()
  }

  /** JS may be paused, so the service moves the bar itself while the countdown runs. */
  private fun followCycle(intent: Intent?, cycle: CycleBar?) {
    main.removeCallbacks(moveBar)
    val running = cycle?.endsAtMs != null
    timerIntent = if (running) intent else null
    timerCycle = if (running) cycle else null
    if (running != followingScreen) {
      followingScreen = running
      if (running) {
        ContextCompat.registerReceiver(
          this, barScreenReceiver, IntentFilter(Intent.ACTION_SCREEN_ON), ContextCompat.RECEIVER_NOT_EXPORTED
        )
      } else {
        unregisterReceiver(barScreenReceiver)
      }
    }
    scheduleBar()
  }

  /** Once a minute, and just after the end, when JS has usually shown the next phase by itself. */
  private fun scheduleBar() {
    main.removeCallbacks(moveBar)
    val leftMs = (timerCycle?.endsAtMs ?: return) - System.currentTimeMillis()
    if (leftMs > -2_000L) main.postDelayed(moveBar, minOf(60_000L, leftMs + 2_000L))
  }

  private fun refreshBar() {
    val intent = timerIntent ?: return
    val cycle = timerCycle ?: return
    // Nobody is looking. The bar catches up when the screen turns on.
    if (!(getSystemService(Context.POWER_SERVICE) as PowerManager).isInteractive) return
    if (cycle.hasMoved(System.currentTimeMillis())) {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      // Swiped away: don't bring it back until the timer itself changes
      if (nm.activeNotifications.none { it.id == NOTIF_ID }) return followCycle(null, null)
      nm.notify(NOTIF_ID, buildNotification(intent, cycle))
    }
    scheduleBar()
  }

  // --- When to check the connection ---

  private val checkSoon = Runnable {
    check(if (BackgroundConnection.connected) "check" else "retry")
    scheduleCheck()
  }

  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      main.post {
        onWifi = true
        failedChecks = 0
        check("network")
        scheduleCheck()
      }
    }

    override fun onLost(network: Network) {
      main.post {
        onWifi = false
        check("network")
        scheduleCheck()
      }
    }
  }

  private val screenReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (!onWifi || SystemClock.elapsedRealtime() - lastCheckMs < 20_000L) return
      failedChecks = 0
      check("screen")
      scheduleCheck()
    }
  }

  private fun check(reason: String) {
    lastCheckMs = SystemClock.elapsedRealtime()
    BackgroundConnection.check(this, reason)
  }

  /** Every minute while connected. Otherwise from 30 seconds up to 5 minutes apart, and only on Wi-Fi. */
  private fun scheduleCheck() {
    main.removeCallbacks(checkSoon)
    val retrying = watching && onWifi && !BackgroundConnection.connected
    BackgroundConnection.setRetryAlarm(this, retrying)
    if (!watching || !onWifi) return
    val delayMs = if (retrying) {
      minOf(30_000L shl minOf(failedChecks++, 4), 300_000L)
    } else {
      60_000L
    }
    main.postDelayed(checkSoon, delayMs)
  }

  private fun startWatching() {
    if (watching) return
    watching = true
    try {
      val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
      (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager)
        .registerNetworkCallback(request, networkCallback)
    } catch (e: Exception) {
      Log.w("LocusBackground", "Couldn't watch Wi-Fi: ${e.message}")
    }
    ContextCompat.registerReceiver(
      this, screenReceiver, IntentFilter(Intent.ACTION_SCREEN_ON), ContextCompat.RECEIVER_NOT_EXPORTED
    )
  }

  private fun stopWatching() {
    if (!watching) return
    watching = false
    onWifi = false
    main.removeCallbacks(checkSoon)
    BackgroundConnection.setRetryAlarm(this, false)
    try {
      (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager)
        .unregisterNetworkCallback(networkCallback)
    } catch (_: Exception) {
    }
    try {
      unregisterReceiver(screenReceiver)
    } catch (_: Exception) {
    }
  }

  override fun onDestroy() {
    followCycle(null, null)
    stopWatching()
    if (instance === this) instance = null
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

  private fun buildNotification(intent: Intent, cycle: CycleBar?): Notification {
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

    val contentPending = openAppIntent()
    val mood = BotMood.of(intent.getStringExtra(EXTRA_MOOD)) ?: BotMood.AWAKE

    val builder = NotificationCompat.Builder(this, CHANNEL_TIMER)
      .setSmallIcon(mood.statusIcon)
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

    if (cycle != null) builder.setStyle(cycle.style(this, System.currentTimeMillis(), mood))

    // Also in Flow, which has no bar. The status bar chip counts along with the clock above, or
    // shows this text without one. Android turns the chip off without a word for a notification
    // that isn't ongoing, has no title, is colorized, or uses custom views.
    builder.setRequestPromotedOngoing(true)
    intent.getStringExtra(EXTRA_CHIP_TEXT)?.let { builder.setShortCriticalText(it) }

    return builder.build()
  }

  private fun openAppIntent(): PendingIntent? {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    return PendingIntent.getActivity(
      this,
      4000,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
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
