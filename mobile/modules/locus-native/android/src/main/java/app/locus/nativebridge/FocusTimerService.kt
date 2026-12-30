package app.locus.nativebridge

import android.app.KeyguardManager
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

    /** Android can hide quiet notifications on the lock screen, so there the timer has a channel of its own. */
    const val CHANNEL_LOCKED = "locus_lock_timer"
    const val CHANNEL_ALERTS = "locus_alerts"
    const val CHANNEL_CONNECTION = "locus_connection"
    const val NOTIF_ID = 4001
    const val CONNECTION_NOTIF_ID = 4002

    const val ACTION_UPDATE = "app.locus.nativebridge.ACTION_UPDATE_TIMER"
    const val ACTION_STOP_SERVICE = "app.locus.nativebridge.ACTION_STOP_SERVICE"
    const val ACTION_KEEP_ALIVE = "app.locus.nativebridge.ACTION_KEEP_ALIVE"
    const val EXTRA_CHECK = "check"
    const val ACTION_CONTROL = "app.locus.nativebridge.ACTION_CONTROL"

    /** The user swiped the timer notification away. */
    const val ACTION_SWIPED = "app.locus.nativebridge.ACTION_SWIPED"

    const val EXTRA_CONTROL = "control"
    const val EXTRA_TITLE = "title"
    const val EXTRA_SUBTITLE = "subtitle"
    const val EXTRA_CHRONO_BASE = "chrono_base"
    const val EXTRA_HAS_CHRONO = "has_chrono"
    const val EXTRA_COUNT_DOWN = "count_down"
    const val EXTRA_MONITOR_USAGE = "monitor_usage"
    const val EXTRA_CYCLE = "cycle"
    const val EXTRA_CHIP_TEXT = "chip_text"
    const val EXTRA_MOOD = "mood"
    const val EXTRA_LOCK = "lock"
    const val EXTRA_SEQ = "seq"
    const val DISTRACTION_NOTIF_ID = 4060

    /** Whether the timer notification is showing. The service can also run without one. */
    @Volatile
    var isRunning: Boolean = false

    /** Whether the timer is on the lock screen. */
    @Volatile
    var isOnLockScreen: Boolean = false
      private set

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

    /** The alarm for the end of a countdown went off. Call on the main thread. */
    fun phaseEnded(context: Context) {
      val running = instance
      if (running != null && isRunning) running.show()
      // Android closed Locus in the meantime, so only JS knows what the timer is doing
      else TimerActions.run(context, TimerActions.TICK)
    }

    @Volatile
    private var lastAppliedSeq: Long = 0L

    /** Every button needs a number of its own, or Android takes them for the same intent. */
    private val CONTROL_CODES = listOf(
      "start_break", "skip_break", "pause", "resume", "stop", "start_round", "away_leave_out", "away_count"
    )
    private const val CONTROL_CODE = 4010
    private const val OPEN_CODE = 4000
    private const val SWIPED_CODE = 4030

    /** Tests set the time. */
    internal var clock: () -> Long = System::currentTimeMillis

    private const val BAR_MS = 60_000L
    private const val RECHECK_MS = 3_000L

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

      val lockedChannel = NotificationChannel(
        CHANNEL_LOCKED,
        "Lock screen timer",
        NotificationManager.IMPORTANCE_DEFAULT
      ).apply {
        description = "The timer and its controls while the phone is locked"
        setShowBadge(false)
        enableVibration(false)
        enableLights(false)
        setSound(null, null)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      }
      nm.createNotificationChannel(lockedChannel)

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
  private var inForeground = false
  private val leaveIfUnused = Runnable { if (!inForeground) stopSelf() }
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
        return if (endTimer()) START_STICKY else START_NOT_STICKY
      }

      ACTION_CONTROL -> {
        val control = intent.getStringExtra(EXTRA_CONTROL)
        if (!control.isNullOrBlank()) TimerActions.run(this, control)
        // A tap can start the service anew. JS then says what to show, and it stays until it has.
        if (!inForeground) {
          if (stayConnected) return handle(Intent(ACTION_KEEP_ALIVE))
          main.removeCallbacks(leaveIfUnused)
          main.postDelayed(leaveIfUnused, 30_000L)
        }
        return restart
      }

      ACTION_SWIPED -> {
        if (isRunning) {
          swiped = true
          show()
        } else if (!inForeground) {
          stopSelf()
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
        main.removeCallbacks(leaveIfUnused)
        val state = LockState.parse(intent.getStringExtra(EXTRA_LOCK))
        if (timerIntent == null || !isSameTimer(intent, state)) swiped = false
        timerIntent = intent
        timerCycle = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) CycleBar.from(intent) else null
        shownState = state
        isRunning = true
        TimerBoard.set(state)
        watchScreen(true)
        show(isNew = true)
        return if (isRunning) restart else if (stayConnected) START_STICKY else START_NOT_STICKY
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
      inForeground = true
      true
    } catch (e: Exception) {
      Log.w("LocusBackground", "Couldn't enter the foreground: ${e.message}")
      false
    }
  }

  private fun leaveForeground() {
    inForeground = false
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

  // --- Showing the timer ---

  /** What JS sent last. The state that belongs to it is on [TimerBoard]. */
  private var timerIntent: Intent? = null
  private var timerCycle: CycleBar? = null

  /** What the notification shows, to leave it alone while that stays the same. */
  private var look: TimerLook? = null
  private var shownState: LockState? = null
  /** The bar of [shownState]. */
  private var bar: CycleBar? = null
  private var drawnAtMs = 0L

  private var swiped = false

  /** The end of the last countdown JS was told about. */
  private var tickedForMs = 0L

  private var watchingScreen = false
  private val showAgain = Runnable { show() }

  private val timerScreenReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (!isRunning) return
      when (intent.action) {
        Intent.ACTION_SCREEN_OFF -> {
          show()
          if (isRunning) LockScreenView.onScreenOff(context)
        }
        Intent.ACTION_SCREEN_ON -> {
          show(isBack = true)
          if (isRunning) LockScreenView.onScreenOn(context)
        }
        Intent.ACTION_USER_PRESENT -> {
          show(isBack = true, unlocked = true)
          if (isRunning) LockScreenView.onUnlocked(context)
        }
        Intent.ACTION_SHUTDOWN -> AppExit.phoneTurnsOff(context, clock())
        // The clock was changed
        else -> show(isNew = true)
      }
    }
  }

  private fun watchScreen(on: Boolean) {
    if (on == watchingScreen) return
    watchingScreen = on
    if (!on) return unregisterReceiver(timerScreenReceiver)
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_USER_PRESENT)
      addAction(Intent.ACTION_SHUTDOWN)
      addAction(Intent.ACTION_TIME_CHANGED)
      addAction(Intent.ACTION_TIMEZONE_CHANGED)
    }
    ContextCompat.registerReceiver(this, timerScreenReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  /**
   * Brings the notification in line with the clock and the lock screen. JS is usually asleep while
   * the phone is locked, so this never waits for it. Calling it once too often does nothing.
   *
   * [isNew]: draw it even if it looks the same. [isBack]: someone just turned to the phone.
   */
  private fun show(isNew: Boolean = false, isBack: Boolean = false, unlocked: Boolean = false) {
    val intent = timerIntent ?: return
    val now = clock()
    val sent = TimerBoard.state
    val state = sent?.at(now)
    // A countdown ended. JS has to catch up: the alert, the database and the computer hang on it.
    val ended = (shownState?.clock as? LockState.Clock.Down)?.endsAtMs?.takeIf { now >= it }
    if (ended != null && !TimerLook.isNear(ended, tickedForMs)) {
      tickedForMs = ended
      // What comes next is another timer than the one that was swiped away
      swiped = false
      TimerActions.run(this, TimerActions.TICK)
    } else if (isBack && sent != null && state != sent) {
      // It was told and hasn't answered
      TimerActions.run(this, TimerActions.TICK)
    }

    if (sent != null && state == null) {
      // Android crashes an app whose new foreground service shows nothing, not even for a moment
      if (!inForeground) enterForeground(NOTIF_ID, liveNotification(intent, null, true, now, locked = false))
      endTimer()
      return
    }

    val interactive = (getSystemService(Context.POWER_SERVICE) as PowerManager).isInteractive
    val locked = !unlocked && (getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    var next = TimerLook.of(state, locked, interactive, swiped)
    if (next == TimerLook.LOCKED && !isLockedChannelOn(nm)) {
      next = TimerLook.of(state, locked = false, interactive = true, swiped = false)
    }

    if (isNew || state != shownState) bar = if (state == sent) timerCycle else state?.let { timerCycle?.follow(it) }

    // While nobody is looking, the bar stands still. It catches up when the screen turns on.
    val barIsDue = interactive && (isBack || now - drawnAtMs >= BAR_MS - 500L)
    val changed = isNew || next != look || state != shownState || (barIsDue && next.hasBar && bar?.hasMoved(now) == true)
    look = next
    shownState = state
    if (changed && next != TimerLook.GONE) {
      val notification = when {
        next == TimerLook.NOTICE && state != null -> noticeNotification(intent, state, state == sent)
        else -> liveNotification(intent, state, state == sent, now, locked = next == TimerLook.LOCKED)
      }
      drawnAtMs = now
      if (!isNew || !enterForeground(NOTIF_ID, notification)) nm.notify(NOTIF_ID, notification)
    }
    isOnLockScreen = next == TimerLook.LOCKED && nm.areNotificationsEnabled()
    showAgainLater(next, sent, state, now, interactive)
  }

  /** Whether the user has left the lock screen's channel on. */
  private fun isLockedChannelOn(nm: NotificationManager): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
      nm.getNotificationChannel(CHANNEL_LOCKED)?.importance != NotificationManager.IMPORTANCE_NONE

  private fun showAgainLater(look: TimerLook, sent: LockState?, state: LockState?, nowMs: Long, interactive: Boolean) {
    main.removeCallbacks(showAgain)
    val changesAtMs = sent?.changesAtMs(nowMs)
    PhaseAlarm.set(this, changesAtMs)

    // Without a state, all that is known is when the bar ends. JS has usually moved on just after it.
    val barLeftMs = if (sent == null) timerCycle?.endsAtMs?.let { it - nowMs + 2_000L }?.takeIf { it > 0L } else null
    val barMoves = interactive && look.hasBar && if (sent == null) barLeftMs != null else bar?.endsAtMs != null
    val delayMs = listOfNotNull(
      changesAtMs?.let { it - nowMs },
      barLeftMs,
      if (barMoves) BAR_MS else null,
      // In case Android didn't say that the phone was unlocked
      if (look == TimerLook.LOCKED && interactive) RECHECK_MS else null
    ).minOrNull() ?: return
    main.postDelayed(showAgain, delayMs.coerceAtLeast(50L))
  }

  /** The timer is over. Returns whether the service stays, for the connection. */
  private fun endTimer(): Boolean {
    clearTimer()
    LocusNativeModule.stopUsageMonitoring()
    cancelDistractionNotification()
    if (BackgroundConnection.isEnabled(this) && showConnection()) return true
    leaveForeground()
    return false
  }

  private fun clearTimer() {
    main.removeCallbacks(showAgain)
    watchScreen(false)
    PhaseAlarm.set(this, null)
    timerIntent = null
    timerCycle = null
    look = null
    shownState = null
    swiped = false
    isRunning = false
    isOnLockScreen = false
    bar = null
    TimerBoard.set(null)
  }

  /** Whether an update is about the timer that is already showing, or was swiped away. */
  private fun isSameTimer(intent: Intent, state: LockState?): Boolean {
    // Compared as they are now, as JS may only be catching up with what was already showing
    if (shownState != null || state != null) return TimerLook.isSameTimer(shownState, state?.at(clock()))
    return timerIntent?.getStringExtra(EXTRA_TITLE) == intent.getStringExtra(EXTRA_TITLE)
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
    clearTimer()
    main.removeCallbacks(leaveIfUnused)
    stopWatching()
    if (instance === this) instance = null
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

  /**
   * The timer with its clock, bar and buttons. [isSent] is false once the timer has moved on by itself
   * since JS last said something.
   *
   * Android turns the status bar chip off, and closes it on the lock screen, without a word for a
   * notification that isn't ongoing, has no title, is colorized, or uses custom views.
   */
  private fun liveNotification(intent: Intent, state: LockState?, isSent: Boolean, nowMs: Long, locked: Boolean): Notification {
    val mood = (if (isSent) BotMood.of(intent.getStringExtra(EXTRA_MOOD)) else state?.mood) ?: BotMood.AWAKE
    val builder = (if (isSent || state == null) sent(intent, mood, locked) else movedOn(state, mood, locked))
      .setOngoing(true)
      .setRequestPromotedOngoing(true)
    addButtons(builder, state)
    // Flow has none, and still counts
    bar?.let { builder.setStyle(it.style(this, nowMs, mood)) }
    if (locked) LockScreenView.openIntent(this)?.let(builder::setContentIntent)
    return builder.build()
  }

  private fun sent(intent: Intent, mood: BotMood, locked: Boolean): NotificationCompat.Builder {
    val builder =
      timerBuilder(intent.getStringExtra(EXTRA_TITLE) ?: "Locus", intent.getStringExtra(EXTRA_SUBTITLE) ?: "", mood, locked)
    val chronoBase = intent.getLongExtra(EXTRA_CHRONO_BASE, 0L)
    if (intent.getBooleanExtra(EXTRA_HAS_CHRONO, false) && chronoBase > 0L) {
      showClock(builder, chronoBase, intent.getBooleanExtra(EXTRA_COUNT_DOWN, true))
    }
    // The chip counts along with the clock, or shows a short text without one
    intent.getStringExtra(EXTRA_CHIP_TEXT)?.let { builder.setShortCriticalText(it) }
    return builder
  }

  /** In the same words JS uses. */
  private fun movedOn(state: LockState, mood: BotMood, locked: Boolean): NotificationCompat.Builder {
    val inBreak = state.kind == LockState.Kind.BREAK || state.kind == LockState.Kind.BREAK_OVER
    val title = state.title + if (inBreak || state.label.isBlank()) "" else " · ${state.label}"
    val subtitle = when (state.kind) {
      LockState.Kind.OVERTIME -> "Time is up"
      LockState.Kind.ENDED -> "Open Locus to see what's next"
      LockState.Kind.BREAK_OVER ->
        if (state.bar == null || state.bar.index == 0) "Ready for your next focus round"
        else "Ready for round ${state.bar.index + 1} of ${state.bar.total}"
      else -> state.meta.orEmpty()
    }
    val builder = timerBuilder(title, subtitle, mood, locked)
    when (val clock = state.clock) {
      is LockState.Clock.Down -> showClock(builder, clock.endsAtMs, countDown = true)
      is LockState.Clock.Up -> showClock(builder, clock.sinceMs, countDown = false)
      // The title says it
      is LockState.Clock.Still -> {}
    }
    return builder
  }

  /** The break is over and nothing counts, so this one can be cleared like any other. */
  private fun noticeNotification(intent: Intent, state: LockState, isSent: Boolean): Notification {
    val title = if (isSent) intent.getStringExtra(EXTRA_TITLE) else null
    val subtitle = if (isSent) intent.getStringExtra(EXTRA_SUBTITLE) else null
    val builder = timerBuilder(title ?: state.title, subtitle ?: state.label, state.mood, locked = false)
    addButtons(builder, state)
    return builder.build()
  }

  private fun addButtons(builder: NotificationCompat.Builder, state: LockState?) {
    listOfNotNull(state?.primary, state?.secondary).forEach {
      builder.addAction(0, it.label, controlPendingIntent(it.action))
    }
  }

  private fun timerBuilder(title: String, subtitle: String, mood: BotMood, locked: Boolean): NotificationCompat.Builder {
    val builder = NotificationCompat.Builder(this, if (locked) CHANNEL_LOCKED else CHANNEL_TIMER)
      .setSmallIcon(mood.statusIcon)
      .setContentTitle(title)
      .setOnlyAlertOnce(true)
      // Also keeps an always-on display from lighting up for it. Only the channel decides whether the
      // lock screen shows it.
      .setSilent(true)
      .setShowWhen(false)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .setContentIntent(openAppIntent())
      .setDeleteIntent(swipedIntent())
    if (subtitle.isNotBlank()) builder.setContentText(subtitle)
    return builder
  }

  private fun showClock(builder: NotificationCompat.Builder, baseMs: Long, countDown: Boolean) {
    builder.setShowWhen(true).setUsesChronometer(true).setWhen(baseMs)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      builder.setChronometerCountDown(countDown)
    }
  }

  private fun openAppIntent(): PendingIntent? {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    return PendingIntent.getActivity(
      this,
      OPEN_CODE,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun swipedIntent(): PendingIntent = PendingIntent.getService(
    this,
    SWIPED_CODE,
    Intent(this, FocusTimerService::class.java).setAction(ACTION_SWIPED),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
  )

  private fun controlPendingIntent(control: String): PendingIntent {
    val actionIntent = Intent(this, FocusTimerService::class.java).apply {
      action = ACTION_CONTROL
      putExtra(EXTRA_CONTROL, control)
    }
    return PendingIntent.getService(
      this,
      CONTROL_CODE + CONTROL_CODES.indexOf(control),
      actionIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }
}
