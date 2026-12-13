package app.locus.nativebridge

import android.Manifest
import android.app.AlarmManager
import android.app.AppOpsManager
import android.app.PendingIntent
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.os.Process
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Base64
import android.util.Log
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap

class LocusNativeModule : Module() {

  companion object {
    private const val TAG = "LocusNative"
    private const val PREFS_ALARMS = "locus_deadline_alarms"
    private const val KEY_ALARM_IDS = "scheduled_ids"
    private const val REQ_NOTIF_PERM = 4101

    @Volatile
    private var instanceRef: WeakReference<LocusNativeModule>? = null

    private val appLabelCache = ConcurrentHashMap<String, String>()

    fun dispatchAction(action: String, taskId: String?) {
      val mod = instanceRef?.get() ?: return
      val payload = mutableMapOf<String, Any>("action" to action)
      if (taskId != null) payload["taskId"] = taskId
      try {
        mod.sendEvent("onNotificationAction", payload)
      } catch (_: Exception) {
      }
    }
  }

  private val ctx: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context unavailable")

  override fun definition() = ModuleDefinition {
    Name("LocusNative")

    Events("onNotificationAction")

    OnCreate {
      instanceRef = WeakReference(this@LocusNativeModule)
      appContext.reactContext?.let { FocusTimerService.ensureChannels(it) }
    }

    OnDestroy {
      if (instanceRef?.get() === this@LocusNativeModule) {
        instanceRef = null
      }
    }

    AsyncFunction("getPermissions") {
      buildPermissionsMap(ctx)
    }

    AsyncFunction("requestNotificationPermission") {
      val context = ctx
      val activity = appContext.currentActivity
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && activity != null) {
        val granted = ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
          ActivityCompat.requestPermissions(
            activity,
            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
            REQ_NOTIF_PERM
          )
        }
      }
      buildPermissionsMap(context)
    }

    AsyncFunction("openUsageAccessSettings") {
      val context = ctx
      try {
        val specific = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
          data = Uri.fromParts("package", context.packageName, null)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(specific)
      } catch (_: Exception) {
        try {
          val generic = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          context.startActivity(generic)
        } catch (_: Exception) {
        }
      }
    }

    AsyncFunction("openExactAlarmSettings") {
      val context = ctx
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        try {
          val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
            data = Uri.fromParts("package", context.packageName, null)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          context.startActivity(intent)
        } catch (_: Exception) {
        }
      }
    }

    AsyncFunction("updateTimerNotification") { payloadJson: String ->
      val context = ctx
      FocusTimerService.ensureChannels(context)
      val payload = JSONObject(payloadJson)
      val active = payload.optBoolean("active", false)

      if (!active) {
        if (FocusTimerService.isRunning) {
          val stopIntent = Intent(context, FocusTimerService::class.java).apply {
            action = FocusTimerService.ACTION_STOP_SERVICE
          }
          try {
            context.startService(stopIntent)
          } catch (_: Exception) {
            context.stopService(Intent(context, FocusTimerService::class.java))
          }
        }
        return@AsyncFunction
      }

      val hasChrono = !payload.isNull("chronometerBaseMs")
      val chronoBase = if (hasChrono) payload.optLong("chronometerBaseMs", 0L) else 0L
      val intent = Intent(context, FocusTimerService::class.java).apply {
        action = FocusTimerService.ACTION_UPDATE
        putExtra(FocusTimerService.EXTRA_TITLE, payload.optString("title", "Locus"))
        putExtra(FocusTimerService.EXTRA_SUBTITLE, payload.optString("subtitle", ""))
        putExtra(FocusTimerService.EXTRA_HAS_CHRONO, hasChrono && chronoBase > 0L)
        putExtra(FocusTimerService.EXTRA_CHRONO_BASE, chronoBase)
        putExtra(FocusTimerService.EXTRA_COUNT_DOWN, payload.optBoolean("countDown", true))
        putExtra(FocusTimerService.EXTRA_SHOW_PAUSE, payload.optBoolean("showPause", false))
        putExtra(FocusTimerService.EXTRA_SHOW_RESUME, payload.optBoolean("showResume", false))
        putExtra(FocusTimerService.EXTRA_SHOW_START_BREAK, payload.optBoolean("showStartBreak", false))
        putExtra(FocusTimerService.EXTRA_SHOW_SKIP_BREAK, payload.optBoolean("showSkipBreak", false))
        putExtra(FocusTimerService.EXTRA_SHOW_STOP, payload.optBoolean("showStop", false))
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (e: Exception) {
        Log.w(TAG, "Failed updating timer notification: ${e.message}")
      }
    }

    AsyncFunction("notifyAlert") { payloadJson: String ->
      val context = ctx
      val payload = JSONObject(payloadJson)
      val id = payload.optInt("id", 5001)
      val title = payload.optString("title", "Locus")
      val body = payload.optString("body", "")
      val taskId = if (payload.isNull("taskId")) null else payload.optString("taskId", "")
      val vibrate = payload.optBoolean("vibrate", true)

      DeadlineAlarmReceiver.postAlertNotification(
        context = context,
        notifId = id,
        title = title,
        body = body,
        taskId = taskId?.ifBlank { null },
        dueAtMs = 0L,
        taskTitle = body,
      )
      if (vibrate) triggerGentleVibration(context)
    }

    // Reconstructs exact foreground app usage intervals from Android UsageStatsManager
    // for [startMs, endMs], including all app switches that happened while Locus was backgrounded.
    AsyncFunction("queryUsageIntervals") { startMs: Double, endMs: Double, cachedPackagesJson: String ->
      val context = ctx
      if (!hasUsageStatsPermission(context)) return@AsyncFunction "[]"
      val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
        ?: return@AsyncFunction "[]"

      val start = startMs.toLong()
      val end = endMs.toLong().coerceAtLeast(start)
      if (end <= start) return@AsyncFunction "[]"

      val cachedSet = mutableSetOf<String>()
      try {
        val arr = JSONArray(cachedPackagesJson)
        for (i in 0 until arr.length()) {
          cachedSet.add(arr.optString(i).lowercase())
        }
      } catch (_: Exception) {
      }

      // Query starting 5 minutes earlier so we catch an app that was already in foreground at startMs
      val queryStart = (start - 300_000L).coerceAtLeast(0L)
      val events = usm.queryEvents(queryStart, end)
      val ev = UsageEvents.Event()

      val intervals = mutableListOf<Triple<String, Long, Long>>() // pkg, segStartMs, segEndMs
      var activePkg: String? = null
      var activeStartMs = start

      val ownPkg = context.packageName.lowercase()

      fun flushActive(untilMs: Long) {
        val pkg = activePkg ?: return
        val clampedStart = activeStartMs.coerceAtLeast(start)
        val clampedEnd = untilMs.coerceAtMost(end)
        if (clampedEnd - clampedStart >= 1000L && pkg.lowercase() != ownPkg && !isIgnoredSystemPackage(pkg)) {
          intervals.add(Triple(pkg, clampedStart, clampedEnd))
        }
      }

      while (events.hasNextEvent()) {
        events.getNextEvent(ev)
        val ts = ev.timeStamp
        val pkg = ev.packageName
        val type = ev.eventType

        val isResumed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          type == UsageEvents.Event.ACTIVITY_RESUMED
        } else {
          @Suppress("DEPRECATION")
          type == UsageEvents.Event.MOVE_TO_FOREGROUND
        }
        val isPaused = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          type == UsageEvents.Event.ACTIVITY_PAUSED
        } else {
          @Suppress("DEPRECATION")
          type == UsageEvents.Event.MOVE_TO_BACKGROUND
        }
        val isScreenOff = type == UsageEvents.Event.SCREEN_NON_INTERACTIVE

        if (ts < start) {
          if (isResumed && !pkg.isNullOrBlank()) {
            activePkg = pkg
            activeStartMs = start
          } else if ((isPaused && pkg == activePkg) || isScreenOff) {
            activePkg = null
          }
        } else {
          if (isResumed && !pkg.isNullOrBlank()) {
            if (pkg != activePkg) {
              flushActive(ts)
              activePkg = pkg
              activeStartMs = ts
            }
          } else if (isPaused && pkg == activePkg) {
            flushActive(ts)
            activePkg = null
          } else if (isScreenOff) {
            flushActive(ts)
            activePkg = null
          }
        }
      }

      flushActive(end)

      val out = JSONArray()
      val iconsSent = mutableSetOf<String>()
      for ((pkg, segStart, segEnd) in intervals) {
        val durSec = ((segEnd - segStart) / 1000L).toInt()
        if (durSec <= 0) continue
        val lower = pkg.lowercase()
        val appName = resolveAppLabel(context, pkg)
        val iconB64 = if (!cachedSet.contains(lower) && iconsSent.add(lower)) {
          extractIconBase64(context, pkg)
        } else {
          null
        }
        val obj = JSONObject().apply {
          put("packageName", lower)
          put("appName", appName)
          put("startedAtUtc", segStart / 1000L)
          put("durationSec", durSec)
          if (iconB64 != null) put("iconBase64", iconB64)
        }
        out.put(obj)
      }

      out.toString()
    }

    AsyncFunction("syncDeadlineAlarms") { alarmsJson: String ->
      val context = ctx
      val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val prefs = context.getSharedPreferences(PREFS_ALARMS, Context.MODE_PRIVATE)

      // Cancel previously scheduled alarms
      val oldIds = prefs.getStringSet(KEY_ALARM_IDS, emptySet()) ?: emptySet()
      for (raw in oldIds) {
        val id = raw.toIntOrNull() ?: continue
        val cancelIntent = Intent(context, DeadlineAlarmReceiver::class.java).apply {
          action = DeadlineAlarmReceiver.ACTION_FIRE_DEADLINE
        }
        val pending = PendingIntent.getBroadcast(
          context,
          id,
          cancelIntent,
          PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )
        if (pending != null) {
          am.cancel(pending)
          pending.cancel()
        }
      }

      val arr = JSONArray(alarmsJson)
      val now = System.currentTimeMillis()
      val nextIds = mutableSetOf<String>()

      for (i in 0 until arr.length()) {
        val item = arr.optJSONObject(i) ?: continue
        val id = item.optInt("id", 0)
        val taskId = item.optString("taskId", "")
        if (id == 0 || taskId.isBlank()) continue
        val taskTitle = item.optString("taskTitle", "Task reminder")
        val fireAtMs = item.optLong("fireAtMs", 0L)
        val dueAtMs = item.optLong("dueAtMs", fireAtMs)
        val isAtDue = item.optBoolean("isAtDue", true)
        val remainingSec = item.optLong("remainingSec", 0L)

        if (fireAtMs <= now - 5_000L) continue
        val targetMs = fireAtMs.coerceAtLeast(now + 1_000L)

        val fireIntent = Intent(context, DeadlineAlarmReceiver::class.java).apply {
          action = DeadlineAlarmReceiver.ACTION_FIRE_DEADLINE
          putExtra(DeadlineAlarmReceiver.EXTRA_ALARM_ID, id)
          putExtra(DeadlineAlarmReceiver.EXTRA_TASK_ID, taskId)
          putExtra(DeadlineAlarmReceiver.EXTRA_TASK_TITLE, taskTitle)
          putExtra(DeadlineAlarmReceiver.EXTRA_DUE_AT_MS, dueAtMs)
          putExtra(DeadlineAlarmReceiver.EXTRA_IS_AT_DUE, isAtDue)
          putExtra(DeadlineAlarmReceiver.EXTRA_REMAINING_SEC, remainingSec)
        }
        val pending = PendingIntent.getBroadcast(
          context,
          id,
          fireIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, targetMs, pending)
          } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, targetMs, pending)
          } else {
            am.setExact(AlarmManager.RTC_WAKEUP, targetMs, pending)
          }
          nextIds.add(id.toString())
        } catch (e: SecurityException) {
          Log.w(TAG, "Exact alarm fallback: ${e.message}")
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, targetMs, pending)
          } else {
            am.set(AlarmManager.RTC_WAKEUP, targetMs, pending)
          }
          nextIds.add(id.toString())
        }
      }

      prefs.edit().putStringSet(KEY_ALARM_IDS, nextIds).apply()
      Log.d(TAG, "Synced ${nextIds.size} deadline alarms")
      nextIds.size
    }
  }

  private fun buildPermissionsMap(context: Context): Map<String, Boolean> {
    val notifGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
    } else {
      true
    }
    val exactGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      am.canScheduleExactAlarms()
    } else {
      true
    }
    return mapOf(
      "usageAccess" to hasUsageStatsPermission(context),
      "notifications" to notifGranted,
      "exactAlarms" to exactGranted,
    )
  }

  private fun hasUsageStatsPermission(context: Context): Boolean {
    val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
    val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      @Suppress("DEPRECATION")
      appOps.unsafeCheckOpNoThrow(
        AppOpsManager.OPSTR_GET_USAGE_STATS,
        Process.myUid(),
        context.packageName
      )
    } else {
      @Suppress("DEPRECATION")
      appOps.checkOpNoThrow(
        AppOpsManager.OPSTR_GET_USAGE_STATS,
        Process.myUid(),
        context.packageName
      )
    }
    return mode == AppOpsManager.MODE_ALLOWED
  }

  private fun isIgnoredSystemPackage(pkg: String): Boolean {
    val lower = pkg.lowercase()
    return lower == "android"
      || lower == "com.android.systemui"
      || lower.contains("launcher")
      || lower.contains("inputmethod")
      || lower == "com.android.permissioncontroller"
      || lower == "com.google.android.permissioncontroller"
  }

  private fun resolveAppLabel(context: Context, pkg: String): String {
    appLabelCache[pkg]?.let { return it }
    val label = try {
      val pm = context.packageManager
      val info = pm.getApplicationInfo(pkg, 0)
      pm.getApplicationLabel(info).toString().trim().ifEmpty { pkg }
    } catch (_: Exception) {
      pkg.substringAfterLast('.').replaceFirstChar { it.uppercase() }
    }
    appLabelCache[pkg] = label
    return label
  }

  private fun extractIconBase64(context: Context, pkg: String): String? {
    return try {
      val drawable = context.packageManager.getApplicationIcon(pkg)
      val bitmap = drawableToBitmap(drawable, 48)
      val stream = ByteArrayOutputStream()
      bitmap.compress(Bitmap.CompressFormat.PNG, 90, stream)
      Base64.encodeToString(stream.toByteArray(), Base64.NO_WRAP)
    } catch (_: Exception) {
      null
    }
  }

  private fun drawableToBitmap(drawable: Drawable, sizePx: Int): Bitmap {
    if (drawable is BitmapDrawable && drawable.bitmap != null) {
      return Bitmap.createScaledBitmap(drawable.bitmap, sizePx, sizePx, true)
    }
    val bmp = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bmp)
    drawable.setBounds(0, 0, canvas.width, canvas.height)
    drawable.draw(canvas)
    return bmp
  }

  private fun triggerGentleVibration(context: Context) {
    try {
      val pattern = longArrayOf(0L, 120L, 80L, 120L)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
        vm.defaultVibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
      } else {
        @Suppress("DEPRECATION")
        val v = context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          v.vibrate(VibrationEffect.createWaveform(pattern, -1))
        } else {
          @Suppress("DEPRECATION")
          v.vibrate(pattern, -1)
        }
      }
    } catch (_: Exception) {
    }
  }
}
