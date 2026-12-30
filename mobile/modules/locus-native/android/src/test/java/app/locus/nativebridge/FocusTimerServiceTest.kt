package app.locus.nativebridge

import android.app.AlarmManager
import android.app.Application
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.os.PowerManager
import androidx.test.core.app.ApplicationProvider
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
import org.robolectric.android.controller.ServiceController
import org.robolectric.shadows.ShadowAlarmManager
import java.time.Duration

/** The service from start to finish, with JS saying nothing unless a test sends an update. */
@RunWith(RobolectricTestRunner::class)
class FocusTimerServiceTest {
  private companion object {
    /** The service remembers the last number, also between tests. */
    var seq = 1_000L
  }

  private val app = ApplicationProvider.getApplicationContext<Application>()
  private val nm = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private val keyguard = shadowOf(app.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager)
  private val power = shadowOf(app.getSystemService(Context.POWER_SERVICE) as PowerManager)
  private val alarms = shadowOf(app.getSystemService(Context.ALARM_SERVICE) as AlarmManager)
  private val main = shadowOf(Looper.getMainLooper())
  private val originalStart = TimerActions.start

  private var now = 1_800_000_000_000L
  private val actions = mutableListOf<String>()
  private lateinit var controller: ServiceController<FocusTimerService>

  @Before
  fun setUp() {
    TimerActions.start = { _, action, done -> actions += action; done(); {} }
    FocusTimerService.clock = { now }
    ShadowAlarmManager.setCanScheduleExactAlarms(true)
    unlocked()
    controller = Robolectric.buildService(FocusTimerService::class.java).create()
  }

  @After
  fun tearDown() {
    main.idle()
    try {
      controller.destroy()
    } catch (_: Exception) {
    }
    main.idle()
    TimerActions.start = originalStart
    FocusTimerService.clock = System::currentTimeMillis
    BackgroundConnection.save(app, false, "")
  }

  // --- The phone ---

  private fun unlocked() {
    keyguard.setKeyguardLocked(false)
    power.turnScreenOn(true)
  }

  private fun say(action: String) {
    app.sendBroadcast(Intent(action))
    main.idle()
  }

  private fun screenOff() {
    power.turnScreenOn(false) // Sends the broadcast as well
    main.idle()
  }

  private fun screenOn(locked: Boolean = true) {
    keyguard.setKeyguardLocked(locked)
    power.turnScreenOn(true)
    main.idle()
  }

  private fun unlock() {
    keyguard.setKeyguardLocked(false)
    say(Intent.ACTION_USER_PRESENT)
  }

  /** Time passes while the phone is awake. */
  private fun awake(ms: Long) {
    var left = ms
    while (left > 0) {
      val step = minOf(left, 1_000L)
      now += step
      main.idleFor(Duration.ofMillis(step))
      left -= step
    }
  }

  /** The phone sleeps through [ms], and the alarm wakes it if it is due by then. */
  private fun sleep(ms: Long, lateMs: Long = 0) {
    val end = now + ms
    while (true) {
      val alarm = alarms.scheduledAlarms.filter { it.triggerAtMs <= end }.minByOrNull { it.triggerAtMs } ?: break
      now = maxOf(now, alarm.triggerAtMs + lateMs)
      alarms.scheduledAlarms.remove(alarm)
      alarmGoesOff()
    }
    now = maxOf(now, end)
  }

  private fun alarmGoesOff() {
    PhaseAlarmReceiver().onReceive(app, Intent())
    main.idle()
  }

  // --- JS ---

  private fun lock(
    kind: String, clock: String, label: String = "Write", primary: String? = "pause", secondary: String? = "stop",
    next: String = "null", expires: Long? = null, bar: String = """{"total":4,"index":1,"lengthSec":1500,"doneSec":0}""",
    meta: String? = null
  ): String {
    fun button(action: String?) = if (action == null) "null" else """{"action":"$action","label":"$action"}"""
    return """{"kind":"$kind","clock":$clock,"label":"$label","meta":${meta?.let { "\"$it\"" }},"bar":$bar,
      "primary":${button(primary)},"secondary":${button(secondary)},"mood":"awake","expiresAtMs":$expires,"next":$next}"""
  }

  private fun down(atMs: Long) = """{"mode":"down","atMs":$atMs}"""
  private fun up(atMs: Long) = """{"mode":"up","atMs":$atMs}"""

  private fun breakOver(sinceMs: Long) = lock(
    "breakOver", """{"mode":"still","sec":1500}""", primary = "start_round", secondary = null, expires = sinceMs + 1_800_000L
  )

  /** 25 minutes, then a break of 5, then "Break over" for 30. */
  private fun wholeChain(endsAtMs: Long = now + 1_500_000L) = lock(
    "focus", down(endsAtMs),
    next = lock("break", down(endsAtMs + 300_000L), "Short break", "skip_break", next = breakOver(endsAtMs + 300_000L))
  )

  /** Four rounds of 25 minutes with breaks of 5, and 15 after the last. */
  private fun cycle(current: Int, elapsedSec: Int = 0): String {
    val segments = (0 until 8).joinToString(",") {
      if (it % 2 == 0) """{"kind":"focus","sec":1500}""" else """{"kind":"break","sec":${if (it == 7) 900 else 300}}"""
    }
    return """{"segments":[$segments],"current":$current,"elapsedSec":$elapsedSec}"""
  }

  private fun send(
    lock: String?, title: String = "Focus · Write", baseMs: Long? = now + 1_500_000L, number: Long = ++seq,
    cycle: String? = cycle(2)
  ) {
    val intent = Intent(app, FocusTimerService::class.java).setAction(FocusTimerService.ACTION_UPDATE)
      .putExtra(FocusTimerService.EXTRA_SEQ, number)
      .putExtra(FocusTimerService.EXTRA_TITLE, title)
      .putExtra(FocusTimerService.EXTRA_SUBTITLE, "Round 2 of 4")
      .putExtra(FocusTimerService.EXTRA_HAS_CHRONO, baseMs != null)
      .putExtra(FocusTimerService.EXTRA_CHRONO_BASE, baseMs ?: 0L)
      .putExtra(FocusTimerService.EXTRA_CYCLE, cycle)
      .putExtra(FocusTimerService.EXTRA_LOCK, lock)
    controller.get().onStartCommand(intent, 0, 1)
    main.idle()
  }

  private fun command(action: String, extras: Intent.() -> Unit = {}) {
    controller.get().onStartCommand(Intent(app, FocusTimerService::class.java).setAction(action).apply(extras), 0, 1)
    main.idle()
  }

  private fun stop(number: Long = ++seq) =
    command(FocusTimerService.ACTION_STOP_SERVICE) { putExtra(FocusTimerService.EXTRA_SEQ, number) }

  // --- What shows ---

  private val shown: Notification? get() = shadowOf(nm).getNotification(FocusTimerService.NOTIF_ID)
  private val isLocked get() = shown?.channelId == FocusTimerService.CHANNEL_LOCKED
  /** Where Loco stands, in seconds from the start of the cycle, or null without a bar. */
  private val position get() = shown!!.extras.let {
    val hasBar = it.getString(Notification.EXTRA_TEMPLATE).orEmpty().endsWith("ProgressStyle")
    if (hasBar) it.getInt(Notification.EXTRA_PROGRESS) else null
  }
  private val isPromoted get() = shown!!.let {
    it.extras.getBoolean("android.requestPromotedOngoing") && it.contentView == null && it.bigContentView == null &&
      it.flags and Notification.FLAG_ONGOING_EVENT != 0
  }
  private val title get() = shown?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
  private val labels get() = shown?.actions?.map { it.title.toString() }.orEmpty()
  private val countsDown get() = shown!!.extras.getBoolean(Notification.EXTRA_CHRONOMETER_COUNT_DOWN)
  private fun clearShown() = nm.cancel(FocusTimerService.NOTIF_ID)
  private fun phaseAlarms() = alarms.scheduledAlarms.map { it.triggerAtMs }

  @Test
  fun lockAndUnlock() {
    send(wholeChain())
    assertFalse(isLocked)
    assertTrue("can have the status bar timer", isPromoted)
    assertTrue(shown!!.flags and Notification.FLAG_ONGOING_EVENT != 0)

    screenOff()
    assertTrue(isLocked)
    assertTrue(FocusTimerService.isOnLockScreen)
    assertTrue("or the lock screen closes it", isPromoted)
    assertEquals(listOf("pause", "stop"), labels)
    screenOn()
    assertTrue(isLocked)
    unlock()
    assertFalse(isLocked)
    assertFalse(FocusTimerService.isOnLockScreen)
    assertTrue(isPromoted)
  }

  @Test
  fun theScreenComesBackBeforeThePhoneLocks() {
    send(wholeChain())
    screenOff()
    screenOn(locked = false)
    assertFalse(isLocked)
  }

  @Test
  fun remembersWhenThePhoneWasTurnedOff() {
    send(wholeChain())
    say(Intent.ACTION_SHUTDOWN)
    assertEquals(now, AppExit.firstSince(app, now - 1_000))
  }

  @Test
  fun aMissedUnlockIsNoticed() {
    send(wholeChain())
    screenOff()
    screenOn()
    keyguard.setKeyguardLocked(false)
    awake(4_000L)
    assertFalse(isLocked)
  }

  @Test
  fun startedWhileLocked() {
    screenOff()
    send(wholeChain())
    assertTrue(isLocked)
  }

  @Test
  fun itIsLeftAloneWhileNothingChanges() {
    send(wholeChain())
    screenOff()
    screenOn()
    clearShown()
    awake(50_000L)
    assertNull("only looked, didn't draw", shown)
    assertTrue(FocusTimerService.isRunning)
    awake(12_000L)
    assertNotNull("the bar has moved", shown)
    clearShown()
    power.turnScreenOn(false)
    awake(180_000L)
    assertNull("nobody is looking", shown)
  }

  @Test
  fun aWholeRoundWithJsSilent() {
    val end = now + 1_500_000L
    send(wholeChain(end))
    assertEquals(listOf(end), phaseAlarms())
    screenOff()

    sleep(1_500_000L)
    assertTrue(isLocked)
    assertEquals("Short break", title)
    assertEquals(listOf("tick"), actions)
    assertEquals(listOf(end + 300_000L), phaseAlarms())

    sleep(300_000L)
    assertTrue(isLocked)
    assertEquals("Break over", title)
    assertTrue("open, or its button would be hidden", isPromoted)
    assertEquals(listOf("start_round"), labels)
    assertEquals(listOf("tick", "tick"), actions)
    assertEquals(listOf(end + 2_100_000L), phaseAlarms())

    screenOn()
    unlock()
    assertFalse(isLocked)
    assertEquals("Break over", title)
    assertEquals(listOf("start_round"), labels)
    assertFalse(isPromoted)
    assertEquals(0, shown!!.flags and Notification.FLAG_ONGOING_EVENT)

    screenOff()
    sleep(1_800_000L)
    assertNull(shown)
    assertNull(TimerBoard.state)
    assertFalse(FocusTimerService.isRunning)
    assertEquals(emptyList<Long>(), phaseAlarms())
    assertTrue(shadowOf(controller.get()).isStoppedBySelf)
  }

  @Test
  fun aCountdownEndsWhileThePhoneIsInUse() {
    send(wholeChain())
    awake(1_500_100L)
    assertEquals("Short break", title)
    assertEquals(now - 100L + 300_000L, shown!!.`when`)
    assertTrue(countsDown)
    assertEquals(listOf("skip_break", "stop"), labels)
    assertTrue(isPromoted)
    assertEquals(listOf("tick"), actions)
    // The alarm for the same moment comes too
    alarmGoesOff()
    alarmGoesOff()
    assertEquals(listOf("tick"), actions)
    assertEquals("Short break", title)
  }

  @Test
  fun theBarGoesOnWithJsSilent() {
    val end = now + 1_500_000L
    send(wholeChain(end), cycle = cycle(0))
    screenOff()
    assertEquals(0, position)
    sleep(1_500_000L)
    assertEquals("the break begins", 1500, position)
    now += 120_000L
    screenOn()
    assertEquals(1620, position)
    sleep(180_000L)
    assertEquals("Break over", title)
    assertEquals("Ready for round 2 of 4", shown!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals("where round 2 begins", 1800, position)
  }

  @Test
  fun afterTheLastBreakTheBarStartsAgain() {
    val first = """{"total":4,"index":0,"lengthSec":1500,"doneSec":0}"""
    val end = now + 900_000L
    val over = lock("breakOver", """{"mode":"still","sec":1500}""", bar = first, primary = "start_round", secondary = null, expires = end + 1_800_000L)
    send(lock("break", down(end), "Long break", "skip_break", next = over), baseMs = end, cycle = cycle(7))
    screenOff()
    assertEquals(7800 - 900, position)
    sleep(900_000L)
    assertEquals("Break over", title)
    assertEquals(0, position)
  }

  @Test
  fun aLongCycleKeepsItsLengthsWhenItMovesOn() {
    val segments = (0 until 24).joinToString(",") { """{"kind":"${if (it % 2 == 0) "focus" else "break"}","sec":${if (it % 2 == 0) 1500 else 300}}""" }
    send(wholeChain(), cycle = """{"segments":[$segments],"current":12,"elapsedSec":0}""")
    screenOff()
    assertEquals(6 * 1800, position)
    sleep(1_500_000L)
    assertEquals(6 * 1800 + 1500, position)
  }

  @Test
  fun flowHasNoBarAndStaysOpen() {
    send(lock("flow", up(now), bar = "null"), cycle = null)
    screenOff()
    assertTrue(isLocked)
    assertTrue(isPromoted)
    assertNull(position)
    assertEquals(listOf("pause", "stop"), labels)
  }

  /** The states the app really sends, each followed to its end on a locked phone with JS silent. */
  @Test
  fun everyStateTheAppSends() {
    val file = org.json.JSONObject(javaClass.classLoader!!.getResource("lock-states.json")!!.readText())
    val states = file.getJSONObject("states")
    now = file.getLong("nowMs")
    screenOff()
    for (name in states.keys()) {
      if (states.isNull(name)) continue
      now = file.getLong("nowMs")
      val json = states.getJSONObject(name).toString()
      send(json)
      val sent = LockState.parse(json)!!
      for (step in 0..5) {
        val state = sent.at(now) ?: break
        val at = "$name, step $step: ${state.kind}"
        assertTrue(at, isLocked && isPromoted)
        assertEquals(at, listOfNotNull(state.primary, state.secondary).map { it.label }, labels)
        assertTrue("$at stays for good without a button", labels.isNotEmpty() || state.changesAtMs(now) != null)
        assertEquals(at, listOfNotNull(sent.changesAtMs(now)), phaseAlarms())
        sleep((sent.changesAtMs(now) ?: break) - now)
      }
      if (sent.at(now) == null) assertNull(name, shown)
      controller.destroy()
      controller = Robolectric.buildService(FocusTimerService::class.java).create()
    }
  }

  @Test
  fun overtimeCountsUpFromTheEnd() {
    val end = now + 60_000L
    send(lock("focus", down(end), next = lock("overtime", up(end), primary = "start_break")))
    awake(70_000L)
    assertEquals("Overtime · Write", title)
    assertEquals(end, shown!!.`when`)
    assertFalse(countsDown)
    assertEquals(listOf("start_break", "stop"), labels)
  }

  @Test
  fun aCountdownWithNothingAfterIt() {
    send(lock("focus", down(now + 60_000L)))
    awake(61_000L)
    assertEquals("Time is up · Write", title)
    assertEquals(emptyList<String>(), labels)
    assertFalse(shown!!.extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER))
    screenOff()
    assertTrue(isLocked)
    assertEquals(emptyList<Long>(), phaseAlarms())
  }

  @Test
  fun jsRepeatingAnEndedCountdownIsNotToldAgainAndAgain() {
    val state = lock("focus", down(now + 60_000L))
    send(state)
    awake(61_000L)
    repeat(5) { send(state) }
    assertEquals(listOf("tick"), actions)
    // But it is each time someone looks
    screenOff()
    screenOn()
    assertEquals(listOf("tick", "tick"), actions)
  }

  @Test
  fun aLateAlarmSkipsWhatIsOver() {
    ShadowAlarmManager.setCanScheduleExactAlarms(false)
    send(wholeChain())
    assertEquals(1, phaseAlarms().size)
    screenOff()
    // Ten minutes late: the break is over as well
    sleep(1_500_000L, lateMs = 600_000L)
    assertEquals("Break over", title)
    assertEquals(listOf("tick"), actions)
  }

  @Test
  fun wokenLongAfterEverythingIsOver() {
    send(wholeChain())
    screenOff()
    now += 10 * 3_600_000L
    screenOn()
    assertNull(shown)
    assertFalse(FocusTimerService.isRunning)
    assertEquals(listOf("tick"), actions)
  }

  @Test
  fun anUpdateThatIsAlreadyOver() {
    send(breakOver(now - 1_800_001L))
    assertNull(shown)
    assertFalse(FocusTimerService.isRunning)
    assertTrue(shadowOf(controller.get()).isStoppedBySelf)
  }

  @Test
  fun swipedAwayUntilTheTimerChanges() {
    val end = now + 1_500_000L
    val state = wholeChain(end)
    send(state)
    screenOff()
    screenOn()
    assertNotNull(shown!!.deleteIntent)
    assertEquals(
      FocusTimerService.ACTION_SWIPED, shadowOf(shown!!.deleteIntent as PendingIntent).savedIntent.action
    )
    clearShown()
    command(FocusTimerService.ACTION_SWIPED)
    assertNull(shown)
    assertFalse(FocusTimerService.isOnLockScreen)

    unlock()
    screenOff()
    screenOn()
    awake(120_000L)
    // The same timer, with its times worked out anew
    send(wholeChain(end + 700L))
    assertNull(shown)
    assertTrue("the timer itself goes on", FocusTimerService.isRunning)
    assertEquals(1, phaseAlarms().size)

    send(lock("paused", """{"mode":"still","sec":1380}""", primary = "resume", meta = "Paused"))
    assertTrue(isLocked)
  }

  @Test
  fun swipedAwayOnlyUntilTheNextPhase() {
    val end = now + 60_000L
    send(wholeChain(end))
    screenOff()
    screenOn()
    clearShown()
    command(FocusTimerService.ACTION_SWIPED)
    awake(61_000L)
    assertTrue("the break is something new", isLocked)
    assertEquals(LockState.Kind.BREAK, TimerBoard.state?.at(now)?.kind)

    // Swiped before JS caught up, which then sends the same break
    clearShown()
    command(FocusTimerService.ACTION_SWIPED)
    send(lock("break", down(end + 300_000L), "Short break", "skip_break", next = breakOver(end + 300_000L)))
    assertNull(shown)
    awake(300_000L)
    assertTrue(isLocked)
  }

  @Test
  fun staleMessagesAreIgnored() {
    send(wholeChain())
    val old = seq - 1
    send(lock("flow", up(now)), title = "Old", number = old)
    assertEquals("Focus · Write", title)
    assertEquals(LockState.Kind.FOCUS, TimerBoard.state?.kind)
    stop(number = old)
    assertNotNull(shown)
    assertTrue(FocusTimerService.isRunning)
  }

  @Test
  fun stopping() {
    send(wholeChain())
    screenOff()
    stop()
    assertNull(shown)
    assertNull(TimerBoard.state)
    assertFalse(FocusTimerService.isOnLockScreen)
    assertEquals(emptyList<Long>(), phaseAlarms())
    // Nothing of it is left to bring it back
    screenOn()
    awake(120_000L)
    assertNull(shown)
  }

  @Test
  fun theConnectionNoticeTakesOver() {
    BackgroundConnection.save(app, true, "Connected to PC")
    send(breakOver(now))
    assertEquals("Focus · Write", title)
    screenOff()
    sleep(1_800_000L)
    assertNull(shown)
    assertNotNull(shadowOf(nm).getNotification(FocusTimerService.CONNECTION_NOTIF_ID))
    assertFalse(shadowOf(controller.get()).isStoppedBySelf)
  }

  @Test
  fun buttonsRunInJs() {
    send(wholeChain())
    for (action in listOf("pause", "resume", "stop", "start_break", "skip_break", "start_round", "away_leave_out", "away_count")) {
      command(FocusTimerService.ACTION_CONTROL) { putExtra(FocusTimerService.EXTRA_CONTROL, action) }
    }
    assertEquals(8, actions.size)
    assertNotNull(shown)
  }

  @Test
  fun aButtonAfterLocusWasRestarted() {
    command(FocusTimerService.ACTION_CONTROL) { putExtra(FocusTimerService.EXTRA_CONTROL, "pause") }
    assertEquals(listOf("pause"), actions)
    assertFalse("JS gets time to say what to show", shadowOf(controller.get()).isStoppedBySelf)
    awake(31_000L)
    assertTrue(shadowOf(controller.get()).isStoppedBySelf)
  }

  @Test
  fun anAlarmAfterLocusWasRestarted() {
    alarmGoesOff()
    assertEquals(listOf("tick"), actions)
    assertNull(shown)
  }

  @Test
  fun notificationsNotAllowed() {
    shadowOf(nm).setNotificationsEnabled(false)
    send(wholeChain())
    screenOff()
    assertFalse(FocusTimerService.isOnLockScreen)
    sleep(1_500_000L)
    assertEquals(listOf("tick"), actions)
    shadowOf(nm).setNotificationsEnabled(true)
  }

  @Test
  fun withItsChannelOffTheUsualOneShows() {
    nm.deleteNotificationChannel(FocusTimerService.CHANNEL_LOCKED)
    nm.createNotificationChannel(NotificationChannel(FocusTimerService.CHANNEL_LOCKED, "Off", NotificationManager.IMPORTANCE_NONE))
    send(wholeChain())
    screenOff()
    assertFalse(isLocked)
    assertNotNull(shown)
  }

  @Test
  fun aMessageWithoutALockState() {
    send(null)
    assertFalse(isLocked)
    screenOff()
    screenOn()
    assertFalse(isLocked)
    assertEquals("Focus · Write", title)
    assertEquals(emptyList<Long>(), phaseAlarms())
  }

  @Test
  fun theLockScreenMakesNoSound() {
    FocusTimerService.ensureChannels(app)
    val channel = nm.getNotificationChannel(FocusTimerService.CHANNEL_LOCKED)
    assertEquals(NotificationManager.IMPORTANCE_DEFAULT, channel.importance)
    assertNull(channel.sound)
    assertFalse(channel.shouldVibrate())
    assertFalse(channel.canShowBadge())
    assertEquals(Notification.VISIBILITY_PUBLIC, channel.lockscreenVisibility)
  }

  @Test
  fun anAlertBesideTheTimerLeavesByItself() {
    DeadlineAlarmReceiver.postAlertNotification(app, 5001, "Time for a break", "", null, 0L, null, timeoutMs = 10_000L)
    assertEquals(10_000L, shadowOf(nm).getNotification(5001).timeoutAfter)
  }
}
