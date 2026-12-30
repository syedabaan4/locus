package app.locus.nativebridge

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Opens and closes the full-screen timer on the lock screen ([LockTimerActivity]), an option that is
 * off by default. [FocusTimerService] calls these on the main thread while a timer runs.
 *
 * Android lets an app open a screen by itself in two ways, and both are used. If Locus was on screen
 * when the phone was locked, it may simply start one, which is then there on waking. Otherwise it
 * takes a full-screen notification, the way alarms open, once the screen is on.
 */
internal object LockScreenView {
  const val NOTIF_ID = 4003
  const val CHANNEL = "locus_lock_screen"

  private const val PREFS = "locus_lock_screen"
  private const val KEY_ENABLED = "full_screen"
  private const val TAG = "LocusLockScreen"

  /** Android locks the phone a moment after it turns the screen off. */
  private const val LOCKING_MS = 700L
  /** A view that is already open gets this long to come back by itself when the screen turns on. */
  private const val COMING_BACK_MS = 400L
  private const val NOTIFICATION_MS = 3_000L

  private val main = Handler(Looper.getMainLooper())

  /** Set by Back, until the screen turns off. */
  private var wasDismissed = false
  private var screenOff: BroadcastReceiver? = null

  fun isEnabled(context: Context) =
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ENABLED, false)

  fun setEnabled(context: Context, enabled: Boolean) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, enabled).apply()
    // Settings calls this from JS's own thread
    val app = context.applicationContext
    if (!enabled) if (Looper.myLooper() == Looper.getMainLooper()) reset(app) else main.post { if (!isEnabled(app)) reset(app) }
  }

  /** Whether Android lets Locus open it by itself. Settings asks for this when the option is turned on. */
  fun canOpen(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE || notifications(context).canUseFullScreenIntent()

  fun openPermissionSettings(context: Context) {
    val intents = listOfNotNull(
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.fromParts("package", context.packageName, null))
      } else null,
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
    )
    for (intent in intents) {
      try {
        return context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (e: Exception) {
        Log.w(TAG, "No such settings page: ${e.message}")
      }
    }
  }

  fun onScreenOff(context: Context) {
    val app = context.applicationContext
    forgetDismissed(app)
    main.removeCallbacksAndMessages(null)
    // One that was posted just before would keep the next from counting as new
    cancelNotification(app)
    if (!canShow(app, locked = false) || LockTimerActivity.isOpen) return
    if (isLocked(app)) startBehindDarkScreen(app)
    else main.postDelayed({ startBehindDarkScreen(app) }, LOCKING_MS)
  }

  /**
   * Doesn't wake the screen. Android only allows this while Locus was the app on screen and ignores it
   * otherwise, so there is nothing to find out first; [onScreenOn] then does it the other way.
   */
  private fun startBehindDarkScreen(app: Context) {
    val screenIsOn = (app.getSystemService(Context.POWER_SERVICE) as PowerManager).isInteractive
    if (screenIsOn || !canShow(app) || LockTimerActivity.isOpen) return
    try {
      app.startActivity(viewIntent(app))
    } catch (e: Exception) {
      Log.w(TAG, "Couldn't open the full-screen timer: ${e.message}")
    }
  }

  fun onScreenOn(context: Context) {
    val app = context.applicationContext
    main.removeCallbacksAndMessages(null)
    if (LockTimerActivity.isOpen) main.postDelayed({ openByNotification(app) }, COMING_BACK_MS) else openByNotification(app)
  }

  private fun openByNotification(app: Context) {
    if (wasDismissed || LockTimerActivity.isInFront || !canShow(app)) return
    val manager = notifications(app)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, "Full-screen timer", NotificationManager.IMPORTANCE_HIGH).apply {
          description = "Opens the timer over the lock screen"
          setShowBadge(false)
          enableVibration(false)
          setSound(null, null)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
      )
      // Turned down by the user. Android would show it as an ordinary notification, or not at all.
      if (manager.getNotificationChannel(CHANNEL).importance < NotificationManager.IMPORTANCE_HIGH) return
    }
    // Without the permission it would pop up over the lock screen for a minute instead
    if (!canOpen(app) || !NotificationManagerCompat.from(app).areNotificationsEnabled()) return
    val open = pendingIntent(app, tapped = false)
    val notification = NotificationCompat.Builder(app, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_locus)
      .setContentTitle("Timer")
      .setContentIntent(open)
      .setFullScreenIntent(open, true)
      // Not setSilent, which counts as unimportant and opens nothing. The channel has no sound.
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setShowWhen(false)
      .setTimeoutAfter(NOTIFICATION_MS)
      .build()
    try {
      manager.notify(NOTIF_ID, notification)
    } catch (e: Exception) {
      Log.w(TAG, "Couldn't post the full-screen notification: ${e.message}")
    }
    // Android's own timeout can come late, and is missing below 8
    main.postDelayed({ cancelNotification(app) }, NOTIFICATION_MS)
  }

  fun onUnlocked(context: Context) = reset(context.applicationContext)

  /** For a tap on the timer notification while the phone is locked. Null when the option is off. */
  fun openIntent(context: Context): PendingIntent? =
    if (isEnabled(context)) pendingIntent(context.applicationContext, tapped = true) else null

  // --- For LockTimerActivity ---

  /** The user went back to the normal lock screen. Listens itself, as the service may stop meanwhile. */
  fun dismissed(context: Context) {
    val app = context.applicationContext
    forgetDismissed(app)
    wasDismissed = true
    screenOff = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) = forgetDismissed(app)
    }
    ContextCompat.registerReceiver(app, screenOff, IntentFilter(Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  fun cancelNotification(context: Context) = notifications(context).cancel(NOTIF_ID)

  /** A call or an alarm, which need the screen more. */
  fun isBusy(context: Context): Boolean {
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    if (audio.mode != AudioManager.MODE_NORMAL) return true
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    return audio.activePlaybackConfigurations.any {
      it.audioAttributes.usage == AudioAttributes.USAGE_ALARM ||
        it.audioAttributes.usage == AudioAttributes.USAGE_NOTIFICATION_RINGTONE
    }
  }

  // ---

  private fun reset(app: Context) {
    main.removeCallbacksAndMessages(null)
    forgetDismissed(app)
    cancelNotification(app)
    LockTimerActivity.close()
  }

  private fun forgetDismissed(app: Context) {
    wasDismissed = false
    screenOff?.let(app::unregisterReceiver)
    screenOff = null
  }

  /** [locked] false leaves out whether the phone is locked, for the moment before it is. */
  private fun canShow(app: Context, locked: Boolean = true): Boolean =
    isEnabled(app) && TimerBoard.state?.at(System.currentTimeMillis()) != null && (!locked || isLocked(app)) && !isBusy(app)

  private fun isLocked(app: Context) = (app.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked

  private fun notifications(context: Context) =
    context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun viewIntent(app: Context) = Intent(app, LockTimerActivity::class.java)
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)

  // Android's own screens send these, and may open things from the background; Locus needn't lend its right
  private fun pendingIntent(app: Context, tapped: Boolean): PendingIntent = PendingIntent.getActivity(
    app,
    if (tapped) NOTIF_ID + 1 else NOTIF_ID,
    viewIntent(app).putExtra(LockTimerActivity.EXTRA_TAPPED, tapped),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
  )
}
