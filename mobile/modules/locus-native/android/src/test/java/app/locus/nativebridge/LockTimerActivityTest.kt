package app.locus.nativebridge

import android.animation.ValueAnimator
import android.app.Application
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Bundle
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ApplicationProvider
import app.locus.nativebridge.LockState.Bar
import app.locus.nativebridge.LockState.Clock
import app.locus.nativebridge.LockState.Control
import app.locus.nativebridge.LockState.Kind
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowChoreographer
import org.robolectric.shadows.ShadowNotificationManager
import java.time.Duration

/** Robolectric doesn't know this permission yet. */
@Implements(NotificationManager::class)
class FullScreenIntents : ShadowNotificationManager() {
  @Implementation
  protected fun canUseFullScreenIntent() = allowed

  companion object {
    var allowed = true
  }
}

/** The full-screen timer against Android's own activity code: everything that could leave it stuck. */
@RunWith(RobolectricTestRunner::class)
// Instrumented, so that System.currentTimeMillis() in Locus follows the test's clock as well
@Config(shadows = [FullScreenIntents::class], instrumentedPackages = ["app.locus.nativebridge"])
class LockTimerActivityTest {
  private val app: Application = ApplicationProvider.getApplicationContext()
  private val keyguard = app.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
  private val power = app.getSystemService(Context.POWER_SERVICE) as PowerManager
  private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val notifications = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private val ran = mutableListOf<String>()
  private val realStart = TimerActions.start
  private var controller: ActivityController<LockTimerActivity>? = null

  /** Locus sees the test's clock as the time of day; this class isn't instrumented itself. */
  private val now get() = SystemClock.uptimeMillis()
  private val activity get() = controller!!.get()
  private val view get() = activity.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as LockTimerView

  private val pause = Control("pause", "Pause")
  private val stop = Control("stop", "Stop")

  private fun state(
    kind: Kind = Kind.FOCUS,
    clock: Clock = Clock.Down(now + 1_002_000),
    primary: Control? = pause,
    secondary: Control? = stop,
    index: Int = 1,
    expiresAtMs: Long? = null,
    next: LockState? = null
  ) = LockState(kind, clock, "Write", null, Bar(4, index, 1500, 0), primary, secondary, BotMood.AWAKE, expiresAtMs, next)

  private val paused get() = state(Kind.PAUSED, Clock.Still(1_002), Control("resume", "Resume"))
  private val away get() = state(Kind.AWAY, Clock.Up(now), Control("away_leave_out", "Leave it out"), Control("away_count", "Count it"))
  private val breakOver get() = state(Kind.BREAK_OVER, Clock.Still(1_500), Control("start_round", "Start round 3"), null, index = 2, expiresAtMs = now + 1_800_000)

  @Before
  fun setUp() {
    FullScreenIntents.allowed = true
    // Otherwise every frame moves the clock on by itself
    ShadowChoreographer.setPaused(true)
    ShadowChoreographer.setFrameDelay(Duration.ofMillis(16))
    shadowOf(app).grantPermissions("${app.packageName}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
    TimerActions.start = { _, action, done ->
      ran += action
      done();
      {}
    }
    LockScreenView.setEnabled(app, true)
    shadowOf(keyguard).setKeyguardLocked(true)
    shadowOf(power).turnScreenOn(true)
    charge(false)
    TimerBoard.set(state())
    drainStarted()
  }

  @After
  fun tearDown() {
    LockScreenView.setEnabled(app, false)
    controller?.let { if (!activity.isDestroyed) runCatching { it.pause().stop().destroy() } }
    TimerBoard.set(null)
    TimerActions.start = realStart
    idle()
  }

  // --- Helpers ---

  /** Lets time pass. Each call to the looper gives animations one frame, so the end goes in small steps. */
  private fun idle(ms: Long = 0) {
    val looper = shadowOf(Looper.getMainLooper())
    val steps = minOf(ms, 640) / 16
    looper.idleFor(Duration.ofMillis(ms - steps * 16))
    repeat(steps.toInt()) { looper.idleFor(Duration.ofMillis(16)) }
  }

  private fun charge(on: Boolean) {
    app.sendStickyBroadcast(Intent(Intent.ACTION_BATTERY_CHANGED).putExtra(BatteryManager.EXTRA_PLUGGED, if (on) 2 else 0))
    app.sendBroadcast(Intent(if (on) Intent.ACTION_POWER_CONNECTED else Intent.ACTION_POWER_DISCONNECTED))
    idle()
  }

  private fun drainStarted(): List<Intent> = generateSequence { shadowOf(app).nextStartedActivity }.toList()

  private fun open(intent: Intent = Intent(app, LockTimerActivity::class.java), saved: Bundle? = null) {
    controller = Robolectric.buildActivity(LockTimerActivity::class.java, intent).create(saved)
    if (!activity.isFinishing) {
      controller!!.start().resume().visible()
      idle(32) // The first frame
      if (!activity.isFinishing) controller!!.windowFocusChanged(true)
    }
    idle()
  }

  private fun screenOff() {
    shadowOf(power).turnScreenOn(false)
    controller?.takeIf { !activity.isDestroyed }?.windowFocusChanged(false)?.pause()?.stop()
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    LockScreenView.onScreenOff(app)
    idle()
  }

  private fun screenOn(comesBack: Boolean = true) {
    shadowOf(power).turnScreenOn(true)
    LockScreenView.onScreenOn(app)
    if (comesBack && controller != null && !activity.isFinishing) controller!!.restart().resume().windowFocusChanged(true)
    idle()
  }

  private fun posted(): Notification? = shadowOf(notifications).getNotification(LockScreenView.NOTIF_ID)

  private fun flag(flag: Int) = activity.window.attributes.flags and flag != 0
  private val keepsOn get() = flag(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  private val brightness get() = activity.window.attributes.screenBrightness

  private fun <T : View> child(type: Class<T>, action: String? = null): T =
    (0 until view.childCount).map(view::getChildAt).filterIsInstance(type)
      .first { action == null || (it as LockButton).control?.action == action }

  private fun touch(action: Int, x: Float, y: Float) {
    val t = SystemClock.uptimeMillis()
    MotionEvent.obtain(t, t, action, x, y, 0).also(view::dispatchTouchEvent).recycle()
    idle()
  }

  private fun View.centre() = left + width / 2f to top + height / 2f

  private fun down(v: View) = v.centre().let { (x, y) -> touch(MotionEvent.ACTION_DOWN, x, y) }
  private fun up(v: View) = v.centre().let { (x, y) -> touch(MotionEvent.ACTION_UP, x, y) }

  private fun tap(v: View) {
    down(v)
    up(v)
  }

  private fun swipeUp(dp: Float = 200f, stepMs: Long = 100) {
    val d = app.resources.displayMetrics.density
    val x = view.width / 2f
    val y = view.height * .8f
    touch(MotionEvent.ACTION_DOWN, x, y)
    for (i in 1..5) {
      idle(stepMs)
      touch(MotionEvent.ACTION_MOVE, x, y - dp * d * i / 5)
    }
    touch(MotionEvent.ACTION_UP, x, y - dp * d)
  }

  private fun assertClosed() {
    assertTrue("still open", activity.isFinishing)
    assertFalse(LockTimerActivity.isOpen)
  }

  // --- Opening ---

  @Test
  fun wakingOpensItOnceWithAFullScreenNotification() {
    screenOff()
    assertNull("must not wake a dark screen", posted())
    screenOn()
    val n = posted()!!
    assertNotNull(n.fullScreenIntent)
    assertEquals(LockScreenView.CHANNEL, n.channelId)
    // Anything that marks it as silent makes Android refuse to open it
    assertNull(n.group)
    assertEquals(Notification.GROUP_ALERT_ALL, n.groupAlertBehavior)
    assertEquals(3_000L, n.timeoutAfter)
    val channel = notifications.getNotificationChannel(LockScreenView.CHANNEL)
    assertEquals(NotificationManager.IMPORTANCE_HIGH, channel.importance)
    assertNull(channel.sound)
    assertFalse(channel.shouldVibrate())

    open()
    assertNull("gone as soon as it's open", posted())
    assertFalse(activity.isFinishing)
  }

  @Test
  fun aNotificationAndroidDoesNotOpenGoesAway() {
    screenOn()
    assertNotNull(posted())
    idle(3_100)
    assertNull(posted())
  }

  @Test
  fun opensOnlyWhenItShould() {
    fun refuses(why: String) {
      screenOff()
      screenOn()
      assertNull(why, posted())
      assertEquals(why, emptyList<Intent>(), drainStarted())
    }
    LockScreenView.setEnabled(app, false)
    refuses("off")
    LockScreenView.setEnabled(app, true)

    TimerBoard.set(null)
    refuses("no timer")
    TimerBoard.set(breakOver.copy(expiresAtMs = now - 1))
    refuses("over")
    TimerBoard.set(state())

    shadowOf(keyguard).setKeyguardLocked(false)
    refuses("not locked")
    shadowOf(keyguard).setKeyguardLocked(true)

    for (mode in listOf(AudioManager.MODE_RINGTONE, AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION)) {
      audio.mode = mode
      refuses("audio mode $mode")
    }
    audio.mode = AudioManager.MODE_NORMAL
    for (usage in listOf(AudioAttributes.USAGE_ALARM, AudioAttributes.USAGE_NOTIFICATION_RINGTONE)) {
      play(usage)
      refuses("playing $usage")
    }
    // Music is fine
    play(AudioAttributes.USAGE_MEDIA)
    screenOn()
    assertNotNull(posted())
  }

  @Test
  fun neverLeavesAPopUpWhenAndroidWouldNotOpenIt() {
    FullScreenIntents.allowed = false
    assertFalse(LockScreenView.canOpen(app))
    screenOn()
    assertNull(posted())
    FullScreenIntents.allowed = true
    assertTrue(LockScreenView.canOpen(app))
    shadowOf(notifications).setNotificationsEnabled(false)
    screenOn()
    assertNull(posted())
  }

  private fun play(usage: Int) = shadowOf(audio)
    .setActivePlaybackConfigurationsFor(listOf(AudioAttributes.Builder().setUsage(usage).build()), true)

  @Test
  fun startsBehindTheDarkScreenAndLeavesTheRestToAndroid() {
    screenOff()
    val started = drainStarted().single()
    assertEquals(LockTimerActivity::class.java.name, started.component!!.className)
    assertTrue(started.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    // Already there on waking, so nothing else opens it
    open()
    screenOff()
    assertEquals(emptyList<Intent>(), drainStarted())
    screenOn()
    idle(1_000)
    assertNull(posted())
  }

  @Test
  fun waitsForAPhoneThatLocksAMomentLater() {
    shadowOf(keyguard).setKeyguardLocked(false)
    screenOff()
    assertEquals(emptyList<Intent>(), drainStarted())
    shadowOf(keyguard).setKeyguardLocked(true)
    idle(800)
    assertEquals(1, drainStarted().size)
  }

  @Test
  fun doesNotStartOnceTheScreenIsBackOn() {
    shadowOf(keyguard).setKeyguardLocked(false)
    screenOff()
    shadowOf(keyguard).setKeyguardLocked(true)
    screenOn()
    idle(800)
    assertEquals(emptyList<Intent>(), drainStarted())
  }

  @Test
  fun screenOffAndOnManyTimes() {
    open()
    repeat(20) {
      screenOff()
      assertFalse(LockTimerActivity.isInFront)
      screenOn()
      idle(500)
      assertFalse(activity.isFinishing)
      assertTrue(LockTimerActivity.isInFront)
      assertNull(posted())
      assertEquals(emptyList<Intent>(), drainStarted())
    }
  }

  @Test
  fun aViewThatDoesNotComeBackIsOpenedAgain() {
    open()
    screenOff()
    screenOn(comesBack = false)
    assertNull(posted())
    idle(500)
    assertNotNull(posted())
  }

  @Test
  fun twoWakesInARowPostOne() {
    screenOn()
    screenOn()
    assertEquals(1, shadowOf(notifications).allNotifications.size)
    open()
    screenOn(comesBack = false)
    idle(1_000)
    assertNull(posted())
  }

  @Test
  fun afterBackItWaitsForTheScreenToGoOffAndOn() {
    open()
    activity.onBackPressed()
    assertClosed()
    controller!!.pause().stop().destroy()
    screenOn()
    idle(1_000)
    assertNull("came straight back", posted())
    // The service may be gone by now, so only the broadcast tells
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    idle()
    controller = null
    screenOn()
    assertNotNull(posted())
  }

  @Test
  fun turningTheSettingOffClosesIt() {
    open()
    LockScreenView.setEnabled(app, false)
    assertClosed()
    assertNull(LockScreenView.openIntent(app))
  }

  @Test
  fun turningTheSettingOffFromJsClosesItToo() {
    screenOn()
    open()
    Thread { LockScreenView.setEnabled(app, false) }.apply { start(); join() }
    idle()
    assertClosed()
    assertNull(posted())
  }

  @Test
  fun settingsPagesOpen() {
    LockScreenView.openPermissionSettings(app)
    val intent = drainStarted().single()
    assertEquals(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, intent.action)
    assertEquals("package:${app.packageName}", intent.dataString)
  }

  // --- Closing ---

  @Test
  fun closesWhenUnlocked() {
    open()
    shadowOf(keyguard).setKeyguardLocked(false)
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    idle()
    assertClosed()
  }

  @Test
  fun closesWithinASecondEvenIfNobodySaysItWasUnlocked() {
    open()
    shadowOf(keyguard).setKeyguardLocked(false)
    idle(1_100)
    assertClosed()
  }

  @Test
  fun unlockedBehindSomethingElseItIsGone() {
    open()
    controller!!.windowFocusChanged(false).pause().stop()
    LockScreenView.onUnlocked(app)
    assertClosed()
  }

  @Test
  fun neverShowsOnAnUnlockedPhone() {
    shadowOf(keyguard).setKeyguardLocked(false)
    open()
    assertClosed()
    assertEquals(emptyList<Intent>(), drainStarted())
  }

  @Test
  fun aTapOnAnUnlockedPhoneOpensLocus() {
    val launch = Intent(Intent.ACTION_MAIN).setPackage(app.packageName).addCategory(Intent.CATEGORY_LAUNCHER)
    val main = android.content.ComponentName(app.packageName, "app.locus.Main")
    shadowOf(app.packageManager).addActivityIfNotPresent(main)
    shadowOf(app.packageManager).addIntentFilterForActivity(
      main, android.content.IntentFilter(launch.action).apply { addCategory(Intent.CATEGORY_LAUNCHER); addCategory(Intent.CATEGORY_DEFAULT) }
    )
    val tapped = shadowOf(LockScreenView.openIntent(app)!!).savedIntent
    shadowOf(keyguard).setKeyguardLocked(false)
    open(tapped)
    assertClosed()
    assertEquals(main, shadowOf(activity).nextStartedActivity?.component)
    // The timer may have ended just then
    TimerBoard.set(null)
    open(tapped)
    assertClosed()
    assertEquals(main, shadowOf(activity).nextStartedActivity?.component)
  }

  @Test
  fun aTapOnTheLockScreenOnlyOpensTheView() {
    open(shadowOf(LockScreenView.openIntent(app)!!).savedIntent)
    assertFalse(activity.isFinishing)
    shadowOf(keyguard).setKeyguardLocked(false)
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    idle()
    assertClosed()
    assertEquals(emptyList<Intent>(), drainStarted())
  }

  @Test
  fun closesWhenTheTimerEnds() {
    open()
    TimerBoard.set(null)
    idle()
    assertClosed()
  }

  @Test
  fun closesWhenTheTimerEndsBehindADarkScreen() {
    open()
    screenOff()
    TimerBoard.set(null)
    idle()
    assertClosed()
  }

  @Test
  fun closesByItselfWhenThereIsNothingLeftToShow() {
    TimerBoard.set(breakOver.copy(expiresAtMs = now + 4_000))
    open()
    idle(3_900)
    assertFalse(activity.isFinishing)
    idle(200)
    assertClosed()
  }

  @Test
  fun closesWhenAndroidRestoresItWithoutATimer() {
    TimerBoard.set(null)
    open(saved = Bundle())
    assertClosed()
    // Destroying it without ever having shown it is fine
    controller!!.destroy()
  }

  @Test
  fun swipingUpShowsTheNormalLockScreen() {
    open()
    swipeUp()
    assertClosed()
    assertTrue("nothing asks for the PIN or a finger", keyguard.isKeyguardLocked)
    LockScreenView.onScreenOn(app)
    assertNull("stays away while the screen is on", posted())
  }

  @Test
  fun aFastShortSwipeDoesToo() {
    open()
    swipeUp(dp = 60f, stepMs = 8)
    assertClosed()
  }

  @Test
  fun theHandleDoesToo() {
    open()
    tap(child(LockHandle::class.java))
    assertClosed()
  }

  @Test
  fun afterAShortSwipeEverythingIsBackInPlace() {
    open()
    swipeUp(dp = 30f)
    idle(1_000)
    assertEquals(0f, child(LockTime::class.java).translationY, 0f)
    tap(child(LockPill::class.java, "pause"))
    assertEquals(listOf("pause"), ran)
  }

  // --- Buttons ---

  @Test
  fun aTapRunsItsActionOnce() {
    open()
    val pill = child(LockPill::class.java, "pause")
    tap(pill)
    tap(pill)
    assertEquals(listOf("pause"), ran)
    // Even if JS never answers
    idle(LockTimerView.SECOND_TAP_MS + 10)
    tap(pill)
    assertEquals(listOf("pause", "pause"), ran)
  }

  @Test
  fun aSecondTapDoesNotHitTheButtonTheFirstOneBrought() {
    open()
    val pill = child(LockPill::class.java, "pause")
    tap(pill)
    TimerBoard.set(paused)
    idle(100)
    tap(child(LockPill::class.java, "resume"))
    assertEquals(listOf("pause"), ran)
    idle(700)
    tap(child(LockPill::class.java, "resume"))
    assertEquals(listOf("pause", "resume"), ran)
  }

  @Test
  fun aNewStateTakesTheButtonFromUnderTheFinger() {
    open()
    val pill = child(LockPill::class.java, "pause")
    down(pill)
    TimerBoard.set(state(Kind.OVERTIME, Clock.Up(now), Control("start_break", "Start break")))
    idle()
    up(pill)
    assertEquals(emptyList<String>(), ran)
  }

  @Test
  fun aSlightlyDifferentClockDoesNot() {
    open()
    val pill = child(LockPill::class.java, "pause")
    down(pill)
    TimerBoard.set(state(clock = Clock.Down(now + 1_001_600)))
    idle()
    up(pill)
    assertEquals(listOf("pause"), ran)
  }

  @Test
  fun aRoundThatEndsByItselfTakesItsButtonsAlong() {
    val end = now + 2_000
    TimerBoard.set(state(clock = Clock.Down(end), next = state(Kind.OVERTIME, Clock.Up(end), Control("start_break", "Start break"))))
    open()
    down(child(LockStop::class.java))
    idle(700)
    up(child(LockStop::class.java))
    val pill = child(LockPill::class.java, "pause")
    idle(700)
    down(pill)
    idle(700)
    assertEquals("start_break", pill.control?.action)
    up(pill)
    assertEquals(emptyList<String>(), ran)
  }

  @Test
  fun stopHasToBeHeld() {
    open()
    val button = child(LockStop::class.java)
    down(button)
    idle(700)
    up(button)
    idle(500)
    assertEquals(emptyList<String>(), ran)
    down(button)
    idle(790)
    assertEquals(emptyList<String>(), ran)
    idle(20)
    assertEquals(listOf("stop"), ran)
    idle(2_000)
    up(button)
    assertEquals("only once", listOf("stop"), ran)
  }

  @Test
  fun stopLetsGoWhenTheFingerSlidesOffOrTheScreenGoesDark() {
    open()
    val button = child(LockStop::class.java)
    down(button)
    touch(MotionEvent.ACTION_MOVE, 5f, button.centre().second)
    idle(1_000)
    down(button)
    screenOff()
    idle(1_000)
    assertEquals(emptyList<String>(), ran)
  }

  @Test
  fun screenReadersPressEveryButton() {
    open()
    val button = child(LockStop::class.java)
    assertEquals("Stop", button.contentDescription)
    assertTrue(button.performAccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, null))
    assertEquals(listOf("stop"), ran)
    idle(700)
    assertTrue(child(LockPill::class.java, "pause").performAccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, null))
    assertEquals(listOf("stop", "pause"), ran)
    val node = child(LockTime::class.java).createAccessibilityNodeInfo()
    assertTrue(node.contentDescription.toString(), node.contentDescription.startsWith("16 minutes left, Write, Until "))
  }

  @Test
  fun awayOffersBothAnswersAndNoStop() {
    TimerBoard.set(away)
    open()
    assertNull(child(LockStop::class.java).control)
    assertEquals(0, child(LockStop::class.java).width)
    tap(child(LockPill::class.java, "away_count"))
    idle(700)
    tap(child(LockPill::class.java, "away_leave_out"))
    assertEquals(listOf("away_count", "away_leave_out"), ran)
  }

  @Test
  fun withoutButtonsThereIsNothingToPress() {
    TimerBoard.set(state(primary = null, secondary = null))
    open()
    for (i in 0 until view.childCount) (view.getChildAt(i) as? LockButton)?.let { assertEquals(0, it.width) }
    tap(child(LockInfo::class.java))
    assertEquals(emptyList<String>(), ran)
  }

  // --- On the desk ---

  @Test
  fun withoutAChargerItNeverDimsOrStaysOn() {
    open()
    idle(4 * 3_600_000L / 60)
    assertFalse(view.dimmed)
    assertFalse(keepsOn)
    assertEquals(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE, brightness, 0f)
  }

  @Test
  fun untouchedItGoesDarkAsSoonAsTheLockScreen() {
    open()
    val timeout = WindowManager.LayoutParams::class.java.getField("userActivityTimeout")
    assertEquals(DeskPolicy.SLEEP_MS, timeout.getLong(activity.window.attributes))
    charge(true)
    idle(5_100)
    charge(false)
    assertEquals("still after dimming", DeskPolicy.SLEEP_MS, timeout.getLong(activity.window.attributes))
  }

  @Test
  fun onAChargerItDimsAfterFiveSecondsAndATapOnlyWakesIt() {
    charge(true)
    open()
    assertTrue(keepsOn)
    idle(4_900)
    assertFalse(view.dimmed)
    idle(200)
    assertTrue(view.dimmed)
    assertTrue(keepsOn)
    assertTrue(brightness in 0.01f..0.1f)
    idle(1_000)
    val pill = child(LockPill::class.java, "pause")
    assertEquals(View.INVISIBLE, pill.visibility)

    tap(pill)
    assertFalse(view.dimmed)
    assertEquals("the tap that wakes it presses nothing", emptyList<String>(), ran)
    idle(32)
    assertEquals(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE, brightness, 0f)
    tap(pill)
    assertEquals(listOf("pause"), ran)
    idle(5_100)
    assertTrue(view.dimmed)
  }

  @Test
  fun aTapWhileItIsStillFadingPressesNothingEither() {
    charge(true)
    open()
    idle(5_050)
    assertTrue(view.dimmed)
    tap(child(LockPill::class.java, "pause"))
    assertEquals(emptyList<String>(), ran)
  }

  @Test
  fun theChargerCountsAtOnce() {
    open()
    idle(20_000)
    charge(true)
    assertTrue(keepsOn)
    idle(5_100)
    assertTrue(view.dimmed)
    charge(false)
    assertFalse(view.dimmed)
    assertFalse(keepsOn)
    assertEquals(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE, brightness, 0f)
  }

  @Test
  fun aNewStateLightsItUpForFiveSeconds() {
    charge(true)
    val end = now + 60_000
    TimerBoard.set(state(clock = Clock.Down(end), next = breakOver))
    open()
    idle(30_000)
    assertTrue(view.dimmed)
    // Nothing is new about another clock for the same round
    TimerBoard.set(state(clock = Clock.Down(end + 200), next = breakOver))
    idle()
    assertTrue(view.dimmed)
    idle(30_300)
    assertEquals("start_round", child(LockPill::class.java, "start_round").control?.action)
    assertFalse(view.dimmed)
    idle(5_100)
    assertTrue(view.dimmed)
  }

  @Test
  fun aForgottenTimerLetsTheScreenGoOff() {
    charge(true)
    TimerBoard.set(paused)
    open()
    idle(599_000)
    assertTrue(keepsOn)
    idle(2_000)
    assertFalse(keepsOn)
    // Another look starts it again
    tap(child(LockTime::class.java))
    assertTrue(keepsOn)
  }

  @Test
  fun aRunningTimerStaysForFourHours() {
    charge(true)
    TimerBoard.set(state(Kind.FLOW, Clock.Up(now)))
    open()
    idle(4 * 3_600_000L - 1_000)
    assertTrue(keepsOn)
    assertTrue(view.dimmed)
    idle(2_000)
    assertFalse(keepsOn)
  }

  @Test
  fun aCallOrTheUnlockScreenIsNotDimmed() {
    charge(true)
    open()
    idle(10_000)
    assertTrue(view.dimmed)
    audio.mode = AudioManager.MODE_RINGTONE
    play(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
    idle()
    assertFalse(view.dimmed)
    assertFalse(keepsOn)
    audio.mode = AudioManager.MODE_NORMAL
    play(AudioAttributes.USAGE_MEDIA)
    idle()
    assertTrue(view.dimmed)

    // One that doesn't ring
    audio.mode = AudioManager.MODE_RINGTONE
    idle(5_100)
    assertFalse(view.dimmed)
    audio.mode = AudioManager.MODE_NORMAL
    idle(5_100)
    assertTrue(view.dimmed)

    controller!!.windowFocusChanged(false)
    idle(10_000)
    assertFalse(view.dimmed)
    controller!!.windowFocusChanged(true)
    idle(5_100)
    assertTrue(view.dimmed)
  }

  @Test
  fun screenReadersCanWakeIt() {
    charge(true)
    open()
    idle(6_000)
    assertTrue(view.dimmed)
    assertTrue(child(LockTime::class.java).performAccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, null))
    assertFalse(view.dimmed)
  }

  // --- Quiet ---

  @Test
  fun nothingRunsWhileItCannotBeSeen() {
    charge(true)
    TimerBoard.set(breakOver)
    open()
    screenOff()
    idle(4_000)
    assertEquals(Duration.ZERO, shadowOf(Looper.getMainLooper()).nextScheduledTaskTime)
    assertEquals(emptyList<Any>(), shadowOf(app).registeredReceivers.filter { it.broadcastReceiver.javaClass.name.contains("LockTimerActivity") })
    screenOn()
    assertFalse(view.dimmed)
  }

  @Test
  fun withAnimationsRemovedEverythingJustJumps() {
    ValueAnimator::class.java.getMethod("setDurationScale", Float::class.javaPrimitiveType).invoke(null, 0f)
    charge(true)
    TimerBoard.set(breakOver)
    open()
    // Nothing breathes: the next thing to happen is dimming
    idle(1_000)
    val next = shadowOf(Looper.getMainLooper()).nextScheduledTaskTime.toMillis() - SystemClock.uptimeMillis()
    assertTrue("something runs in $next ms", next > 1_000)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(4_010))
    assertTrue(view.dimmed)
    assertEquals(View.INVISIBLE, child(LockPill::class.java, "start_round").visibility)
    tap(child(LockTime::class.java))
    TimerBoard.set(state())
    idle(16)
    val button = child(LockStop::class.java)
    down(button)
    idle(700)
    assertEquals("still has to be held", emptyList<String>(), ran)
    idle(120)
    assertEquals(listOf("stop"), ran)
  }

  @Test
  fun foldingOrAnotherTextSizeRebuildsIt() {
    charge(true)
    open()
    idle(6_000)
    val old = view
    activity.onConfigurationChanged(activity.resources.configuration)
    assertTrue(old !== view)
    assertTrue(view.dimmed)
    idle(100)
    tap(child(LockTime::class.java))
    idle(32)
    tap(child(LockPill::class.java, "pause"))
    assertEquals(listOf("pause"), ran)
  }

  @Test
  @Config(sdk = [26, 28, 31])
  fun worksOnOlderAndroids() {
    assertTrue(LockScreenView.canOpen(app))
    LockScreenView.openPermissionSettings(app)
    assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, drainStarted().single().action)
    screenOn()
    assertNotNull(posted())
    charge(true)
    open()
    assertNull(posted())
    idle(5_600)
    assertTrue(view.dimmed)
    tap(child(LockTime::class.java))
    idle(32)
    tap(child(LockPill::class.java, "pause"))
    assertEquals(listOf("pause"), ran)
    activity.onBackPressed()
    assertClosed()
  }
}
