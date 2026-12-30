package app.locus.nativebridge

import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.graphics.Color
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.lang.ref.WeakReference

/**
 * The timer over the lock screen, an option (see [LockScreenView], which opens it). Android shows it
 * without a PIN, so it can only do what the notification's buttons can.
 *
 * It decides nothing by itself: every [refresh] asks [TimerBoard] for the state and [DeskPolicy] for
 * the rest, and works out when to ask again. Nothing runs while it can't be seen. It closes itself
 * as soon as the timer is gone or the phone is unlocked.
 */
class LockTimerActivity : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private val keyguard by lazy { getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager }
  private val audio by lazy { getSystemService(Context.AUDIO_SERVICE) as AudioManager }

  private var view: LockTimerView? = null
  private var shown: LockState? = null
  private var started = false
  private var resumed = false
  private var charging = false
  private var touchedAtMs = 0L
  private var newStateAtMs = 0L
  private var desk: Desk? = null
  /** It came from a tap on the notification, which may have been on an unlocked phone. */
  private var tapped = false

  private val refreshLater = Runnable { refresh() }

  private val onBoard: () -> Unit = {
    // Also while it can't be seen, so an old timer doesn't flash up when the screen turns on
    if (started) refresh() else if (currentState() == null) close()
  }

  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      when (intent.action) {
        Intent.ACTION_USER_PRESENT -> return close()
        Intent.ACTION_POWER_CONNECTED -> {
          charging = true
          touchedAtMs = SystemClock.elapsedRealtime()
        }
        Intent.ACTION_POWER_DISCONNECTED -> charging = false
      }
      refresh()
    }
  }

  /** A ringing alarm or call has to be readable, so the screen doesn't stay dimmed under it. */
  private val playback by lazy {
    object : AudioManager.AudioPlaybackCallback() {
      override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>?) = refresh()
    }
  }

  // --- Coming and going ---

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    current = WeakReference(this)
    LockScreenView.cancelNotification(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
    }
    // Android can bring it back after closing Locus, when nobody knows the timer yet
    tapped = intent?.getBooleanExtra(EXTRA_TAPPED, false) == true
    if (currentState() == null || !LockScreenView.isEnabled(this)) {
      if (!keyguard.isKeyguardLocked) openLocus()
      return close()
    }
    edgeToEdge()
    sleepLikeTheLockScreen()
    build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(
        OnBackInvokedDispatcher.PRIORITY_DEFAULT, OnBackInvokedCallback { leave() }
      )
    }
    TimerBoard.listen(onBoard)
  }

  private fun build() {
    view = LockTimerView(this).also { view ->
      view.onAction = ::run
      view.onLeave = ::leave
      view.onTouched = ::touched
      ViewCompat.setOnApplyWindowInsetsListener(view) { _, insets ->
        // As if the bars were always there, or everything would jump when it dims
        view.setInsets(
          insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        )
        insets
      }
      setContentView(view)
    }
  }

  override fun onNewIntent(intent: Intent?) {
    super.onNewIntent(intent)
    LockScreenView.cancelNotification(this)
    tapped = intent?.getBooleanExtra(EXTRA_TAPPED, false) == true
  }

  override fun onStart() {
    super.onStart()
    if (isFinishing) return
    started = true
    LockScreenView.cancelNotification(this)
    ContextCompat.registerReceiver(
      this,
      receiver,
      IntentFilter().apply {
        addAction(Intent.ACTION_USER_PRESENT)
        addAction(Intent.ACTION_POWER_CONNECTED)
        addAction(Intent.ACTION_POWER_DISCONNECTED)
        addAction(Intent.ACTION_TIME_CHANGED)
        addAction(Intent.ACTION_TIMEZONE_CHANGED)
      },
      ContextCompat.RECEIVER_NOT_EXPORTED
    )
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) audio.registerAudioPlaybackCallback(playback, main)
    charging = isPluggedIn()
    touchedAtMs = SystemClock.elapsedRealtime()
    refresh(animate = false)
  }

  override fun onResume() {
    super.onResume()
    resumed = true
    if (keyguard.isKeyguardLocked) {
      tapped = false
      return refresh()
    }
    openLocus()
    close()
  }

  /** The notification was tapped on an unlocked phone, and that means Locus itself. */
  private fun openLocus() {
    if (tapped) packageManager.getLaunchIntentForPackage(packageName)?.let(::startActivity)
    tapped = false
  }

  override fun onPause() {
    resumed = false
    super.onPause()
  }

  override fun onStop() {
    if (started) {
      started = false
      main.removeCallbacks(refreshLater)
      unregisterReceiver(receiver)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) audio.unregisterAudioPlaybackCallback(playback)
      view?.rest()
    }
    super.onStop()
  }

  override fun onDestroy() {
    TimerBoard.unlisten(onBoard)
    if (current?.get() === this) current = null
    super.onDestroy()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (view == null) return
    // Folded, or another text size: everything was measured for the old one
    build()
    desk = null
    refresh(animate = false)
  }

  // The unlock screen came up over this one, or went away again
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) touched() else refresh()
  }

  // Android calls this below 13, and also above while the app opts out of the predictive back gesture
  @Deprecated("Deprecated in Java")
  override fun onBackPressed() = leave()

  /**
   * Back or a swipe up shows the normal lock screen, and it stays that way until the screen has been
   * off. Asking Android to unlock from here would lay its fingerprint circle over the timer.
   */
  private fun leave() {
    LockScreenView.dismissed(this)
    close()
  }

  private fun close() {
    if (!isFinishing) finishAndRemoveTask()
  }

  // --- Buttons ---

  private fun touched() {
    touchedAtMs = SystemClock.elapsedRealtime()
    refresh()
  }

  private fun run(control: LockState.Control) {
    // The clock may have moved on since it was drawn
    val now = currentState() ?: return close()
    if (!DeskPolicy.sameButtons(shown, now)) return refresh()
    TimerActions.run(this, control.action)
  }

  // --- What is shown ---

  private fun currentState() = TimerBoard.state?.at(System.currentTimeMillis())

  private fun refresh() = refresh(animate = true)

  private fun refresh(animate: Boolean) {
    main.removeCallbacks(refreshLater)
    val view = view ?: return
    if (!started || isFinishing) return
    val now = System.currentTimeMillis()
    val state = currentState() ?: return close()
    // Never over an unlocked phone, however it was unlocked
    if (resumed && !keyguard.isKeyguardLocked) return close()

    val elapsed = SystemClock.elapsedRealtime()
    if (!DeskPolicy.samePhase(shown, state)) newStateAtMs = elapsed
    shown = state
    val next = DeskPolicy.of(
      state.kind,
      charging,
      interrupted = !hasWindowFocus() || LockScreenView.isBusy(this),
      sinceTouchMs = elapsed - touchedAtMs,
      sinceNewStateMs = elapsed - newStateAtMs,
      litMs = litMs()
    )
    view.show(state, now, animate)
    apply(next, animate)

    val waits = listOfNotNull(
      DeskPolicy.clockChangesInMs(state, now, minutesOnly = next.dimmed),
      state.changesAtMs(now)?.let { it - now },
      next.checkInMs,
      // For the time of day, which also moves the picture a little
      (60_000L - now % 60_000L).takeIf { next.dimmed },
      // A call that doesn't ring tells nobody
      SILENT_CALL_MS.takeIf { next.dimmed }
    )
    // A little late rather than a little early, which would draw the same second twice
    waits.minOrNull()?.let { main.postDelayed(refreshLater, it.coerceAtLeast(0) + 5) }
  }

  private fun apply(next: Desk, animate: Boolean) {
    val before = desk
    desk = next
    view?.setDimmed(next.dimmed, animate)
    if (before?.keepScreenOn != next.keepScreenOn) {
      if (next.keepScreenOn) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
    if (before?.dimmed == next.dimmed) return
    window.attributes = window.attributes.apply {
      screenBrightness = if (next.dimmed) deskBrightness() else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
    }
    WindowCompat.getInsetsController(window, window.decorView).run {
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      if (next.dimmed) hide(WindowInsetsCompat.Type.systemBars()) else show(WindowInsetsCompat.Type.systemBars())
    }
  }

  /** Low, but never brighter than the screen already is in a dark room. */
  private fun deskBrightness(): Float {
    val now = Settings.System.getInt(contentResolver, Settings.System.SCREEN_BRIGHTNESS, 255) / 255f
    return minOf(DESK_BRIGHTNESS, now).coerceAtLeast(0.01f)
  }

  private fun litMs() = orLonger(DeskPolicy.LIT_MS)

  /** For people who told Android they need more time for controls. */
  private fun orLonger(ms: Long): Long {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return ms
    return (getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager)
      .getRecommendedTimeoutMillis(ms.toInt(), AccessibilityManager.FLAG_CONTENT_CONTROLS).toLong()
  }

  /**
   * Untouched, the lock screen goes dark after 10 seconds, but an app over it stays lit for as long as
   * any other app. This is how the lock screen itself asks for less. There is no public name for it, so
   * where it's missing the phone's own time counts. While [Desk.keepScreenOn] is set it does nothing.
   */
  @SuppressLint("PrivateApi", "SoonBlockedPrivateApi")
  private fun sleepLikeTheLockScreen() {
    try {
      val timeout = WindowManager.LayoutParams::class.java.getField("userActivityTimeout")
      window.attributes = window.attributes.apply { timeout.setLong(this, orLonger(DeskPolicy.SLEEP_MS)) }
    } catch (_: ReflectiveOperationException) {
    }
  }

  private fun isPluggedIn(): Boolean {
    val battery = ContextCompat.registerReceiver(
      this, null, IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED
    )
    return (battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
  }

  private fun edgeToEdge() {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    @Suppress("DEPRECATION")
    window.statusBarColor = Color.TRANSPARENT
    @Suppress("DEPRECATION")
    window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
          else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }
    // White icons: the background is black in the light theme too
    WindowCompat.getInsetsController(window, window.decorView).run {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }
  }

  companion object {
    const val EXTRA_TAPPED = "tapped"
    private const val DESK_BRIGHTNESS = 0.1f
    private const val SILENT_CALL_MS = 5_000L

    private var current: WeakReference<LockTimerActivity>? = null

    /** There is one, though it may be behind something else or a dark screen. */
    val isOpen get() = current?.get()?.isFinishing == false

    val isInFront get() = current?.get()?.let { it.started && !it.isFinishing } == true

    fun close() {
      current?.get()?.close()
    }
  }
}
