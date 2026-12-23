package app.locus.nativebridge

import android.app.KeyguardManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject

/** Putting the phone down and picking it up again this quickly is still one pickup. */
private const val SAME_PICKUP_MS = 5_000L

/**
 * How long an app has to be in front to count as used. The app left open last time shows for a
 * moment on the way to another one.
 */
private const val APP_USED_MS = 5_000L

/** How far before the range to look for the phone's state at its start. */
private const val LOOKBACK_MS = 7_200_000L

internal enum class PhoneEventType { SCREEN_ON, SCREEN_OFF, LOCKED, UNLOCKED, APP_OPENED, APP_CLOSED }

/** Launchers, the keyboard and other parts of the system are SYSTEM. */
internal enum class PhoneAppKind { LOCUS, SYSTEM, OTHER }

internal data class PhoneEvent(
  val type: PhoneEventType,
  val atMs: Long,
  val app: PhoneAppKind = PhoneAppKind.SYSTEM,
  val pkg: String = "",
  val activity: String? = null,
)

/**
 * One time the phone was picked up. It counts if another app was used, or if the phone was locked
 * again without using anything, Locus included.
 */
internal data class Pickup(
  val unlockedAtMs: Long,
  val otherAppAtMs: Long?,
  val glanced: Boolean,
)

/**
 * The pickups in [events], which must be in order and end at [endMs]. Nothing here is taken back as
 * later events come in, so a count made while the phone is in use only ever grows.
 *
 * [events] should reach back before the time that matters: a phone that is already unlocked at the
 * first event isn't being picked up.
 */
internal fun findPickups(events: List<PhoneEvent>, hasLockScreen: Boolean, endMs: Long): List<Pickup> {
  class Open(val unlockedAtMs: Long) {
    var otherAppAtMs: Long? = null
    var glanced = false
  }

  val pickups = mutableListOf<Open>()
  var current: Open? = null
  // Null until the events say
  var unlocked: Boolean? = null
  var putDownMs: Long? = null
  var foreground: PhoneEvent? = null
  // Since the last unlock
  var usedLocus = false
  var usedOther = false
  var otherSinceMs: Long? = null

  fun settleOther(nowMs: Long) {
    val since = otherSinceMs ?: return
    if (nowMs - since < APP_USED_MS) return
    usedOther = true
    val pickup = current ?: return
    if (pickup.otherAppAtMs == null) pickup.otherAppAtMs = since
  }

  fun inFront(app: PhoneAppKind, nowMs: Long) {
    if (app == PhoneAppKind.LOCUS) usedLocus = true
    if (app != PhoneAppKind.OTHER) {
      otherSinceMs = null
    } else if (otherSinceMs == null) {
      otherSinceMs = nowMs
    }
  }

  fun lock(nowMs: Long) {
    if (unlocked == false) return
    if (putDownMs == null) putDownMs = nowMs
    if (!usedLocus && !usedOther) current?.glanced = true
    current = null
    unlocked = false
    otherSinceMs = null
    foreground = null
  }

  fun unlock(nowMs: Long) {
    if (unlocked == true) {
      // Already unlocked, unless it was put down and the lock itself went unreported
      if (putDownMs == null) return
      val stillInFront = foreground
      lock(nowMs)
      foreground = stillInFront
    }
    val sincePutDown = putDownMs?.let { nowMs - it }
    if (unlocked == false && sincePutDown != null && sincePutDown <= SAME_PICKUP_MS) {
      // Nothing to carry on with means it was picked up before the first event
      current = pickups.lastOrNull()
    } else {
      current = Open(nowMs).also { pickups.add(it) }
    }
    unlocked = true
    putDownMs = null
    usedLocus = false
    usedOther = false
    otherSinceMs = null
    // Android can open the app underneath just before it reports the unlock
    val front = foreground
    if (front != null) inFront(front.app, nowMs)
  }

  for (ev in events) {
    settleOther(ev.atMs)
    when (ev.type) {
      PhoneEventType.SCREEN_ON -> if (!hasLockScreen) unlock(ev.atMs)
      PhoneEventType.SCREEN_OFF -> {
        otherSinceMs = null
        foreground = null
        if (unlocked != false) putDownMs = ev.atMs
        if (!hasLockScreen) lock(ev.atMs)
      }
      PhoneEventType.LOCKED -> lock(ev.atMs)
      PhoneEventType.UNLOCKED -> if (hasLockScreen) unlock(ev.atMs)
      PhoneEventType.APP_OPENED -> {
        foreground = ev
        // Apps can also open over the lock screen, such as the camera
        if (unlocked == true) {
          putDownMs = null
          inFront(ev.app, ev.atMs)
        }
      }
      PhoneEventType.APP_CLOSED -> {
        val front = foreground
        if (
          front != null && front.pkg == ev.pkg &&
          (front.activity == null || ev.activity == null || front.activity == ev.activity)
        ) {
          foreground = null
        }
      }
    }
  }
  settleOther(endMs)

  return pickups.map { Pickup(it.unlockedAtMs, it.otherAppAtMs, it.glanced) }
}

/** Reads Android's usage events for [findPickups]. The caller checks for usage access first. */
internal object PickupCounter {
  /** The pickups from [startMs] to [endMs] as JSON, or null if this phone can't tell. */
  fun query(context: Context, startMs: Long, endMs: Long, isSystemPackage: (String) -> Boolean): String? {
    // Android 9 is the first to report the screen and lock screen
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
    val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager ?: return null
    val raw = usm.queryEvents((startMs - LOOKBACK_MS).coerceAtLeast(0L), endMs) ?: return null

    val ownPkg = context.packageName
    val kinds = HashMap<String, PhoneAppKind>()
    val events = mutableListOf<PhoneEvent>()
    var sawLockScreen = false
    val ev = UsageEvents.Event()
    while (raw.hasNextEvent()) {
      raw.getNextEvent(ev)
      val type = when (ev.eventType) {
        UsageEvents.Event.SCREEN_INTERACTIVE -> PhoneEventType.SCREEN_ON
        UsageEvents.Event.SCREEN_NON_INTERACTIVE -> PhoneEventType.SCREEN_OFF
        UsageEvents.Event.KEYGUARD_SHOWN -> PhoneEventType.LOCKED
        UsageEvents.Event.DEVICE_SHUTDOWN -> PhoneEventType.LOCKED
        UsageEvents.Event.KEYGUARD_HIDDEN -> PhoneEventType.UNLOCKED
        // The same values as MOVE_TO_FOREGROUND and MOVE_TO_BACKGROUND before Android 10
        UsageEvents.Event.ACTIVITY_RESUMED -> PhoneEventType.APP_OPENED
        UsageEvents.Event.ACTIVITY_PAUSED, UsageEvents.Event.ACTIVITY_STOPPED -> PhoneEventType.APP_CLOSED
        else -> null
      } ?: continue
      if (
        ev.eventType == UsageEvents.Event.KEYGUARD_SHOWN ||
        ev.eventType == UsageEvents.Event.KEYGUARD_HIDDEN
      ) {
        sawLockScreen = true
      }

      if (type == PhoneEventType.APP_OPENED || type == PhoneEventType.APP_CLOSED) {
        val pkg = ev.packageName ?: continue
        val kind = kinds.getOrPut(pkg) {
          when {
            pkg == ownPkg -> PhoneAppKind.LOCUS
            isSystemPackage(pkg) -> PhoneAppKind.SYSTEM
            else -> PhoneAppKind.OTHER
          }
        }
        events.add(PhoneEvent(type, ev.timeStamp, kind, pkg, ev.className?.takeIf { it.isNotBlank() }))
      } else {
        events.add(PhoneEvent(type, ev.timeStamp))
      }
    }

    val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    val hasLockScreen = sawLockScreen ||
      keyguard?.isDeviceSecure == true ||
      keyguard?.isKeyguardLocked == true

    val out = JSONArray()
    for (p in findPickups(events, hasLockScreen, endMs)) {
      if (p.unlockedAtMs < startMs) continue
      out.put(
        JSONObject().apply {
          put("unlockedAtMs", p.unlockedAtMs)
          put("otherAppAtMs", p.otherAppAtMs ?: JSONObject.NULL)
          put("glanced", p.glanced)
        },
      )
    }
    return out.toString()
  }
}
