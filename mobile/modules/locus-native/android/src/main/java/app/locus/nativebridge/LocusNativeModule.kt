package app.locus.nativebridge

import android.Manifest
import android.app.AlarmManager
import android.app.AppOpsManager
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Base64
import android.util.Log
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.lang.ref.WeakReference
import java.security.MessageDigest
import java.security.SecureRandom
import java.net.Inet4Address
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

private data class UsageInterval(
  val pkg: String,
  val startMs: Long,
  var endMs: Long,
  var durMs: Long,
)

private data class ForegroundApp(
  val pkg: String,
  val appName: String,
  val isGame: Boolean,
  val fromStatsFallback: Boolean,
)

class LocusNativeModule : Module() {

  companion object {
    private const val TAG = "LocusNative"
    private const val PREFS_ALARMS = "locus_deadline_alarms"
    private const val KEY_ALARM_IDS = "scheduled_ids"
    private const val REQ_NOTIF_PERM = 4101
    private const val MONITOR_POLL_MS = 2_000L
    private const val MONITOR_IDLE_HEARTBEAT_MS = 10_000L
    private const val HOME_CACHE_TTL_MS = 300_000L

    private val KNOWN_HOME_PACKAGES = setOf(
      "com.google.android.apps.nexuslauncher",
      "com.sec.android.app.launcher",
      "com.miui.home",
      "com.oneplus.launcher",
      "com.oppo.launcher",
      "com.huawei.android.launcher",
      "com.android.launcher",
      "com.android.launcher2",
      "com.android.launcher3",
      "com.teslacoilsw.launcher",
      "com.microsoft.launcher",
      "bitpit.launcher",
      "ch.deletescape.lawnchair.plah",
    )

    @Volatile
    private var instanceRef: WeakReference<LocusNativeModule>? = null

    private val appLabelCache = ConcurrentHashMap<String, String>()
    private val appIsGameCache = ConcurrentHashMap<String, Boolean>()

    @Volatile
    private var homePackagesCache: Set<String>? = null
    @Volatile
    private var homePackagesCachedAtMs: Long = 0L

    private val mainHandler = Handler(Looper.getMainLooper())
    private val monitorExecutor = Executors.newSingleThreadExecutor()
    private val monitorPollInFlight = AtomicBoolean(false)
    private val serviceUpdateSeq = AtomicLong(0L)

    @Volatile
    private var usageMonitorEnabled = false
    @Volatile
    private var monitorContext: Context? = null
    @Volatile
    private var lastEmittedPkg: String? = null
    @Volatile
    private var lastIdleEmitMs: Long = 0L

    private val fallbackLock = Any()
    private var fallbackActive: UsageInterval? = null
    private val fallbackCompleted = ArrayDeque<UsageInterval>()

    private val monitorRunnable: Runnable = object : Runnable {
      override fun run() {
        if (!usageMonitorEnabled) return
        mainHandler.postDelayed(this, MONITOR_POLL_MS)

        val context = monitorContext ?: return
        if (!monitorPollInFlight.compareAndSet(false, true)) return

        monitorExecutor.execute {
          try {
            if (!usageMonitorEnabled) return@execute
            val nowMs = System.currentTimeMillis()
            val fg = detectCurrentForegroundApp(context, nowMs)
            val prevPkg = lastEmittedPkg
            val shouldEmit =
              fg != null ||
                prevPkg != null ||
                (nowMs - lastIdleEmitMs >= MONITOR_IDLE_HEARTBEAT_MS)

            if (shouldEmit) {
              lastEmittedPkg = fg?.pkg
              if (fg == null) {
                lastIdleEmitMs = nowMs
              }
              val mod = instanceRef?.get()
              if (mod != null) {
                try {
                  mod.sendEvent(
                    "onBackgroundUsageTick",
                    mapOf(
                      "packageName" to (fg?.pkg ?: ""),
                      "appName" to (fg?.appName ?: ""),
                      "isGame" to (fg?.isGame ?: false),
                      "nowMs" to nowMs.toDouble(),
                    ),
                  )
                } catch (_: Exception) {
                }
              }
            }
          } catch (e: Exception) {
            Log.w(TAG, "Background usage poll failed: ${e.message}")
          } finally {
            monitorPollInFlight.set(false)
          }
        }
      }
    }

    fun setUsageMonitoring(context: Context, enabled: Boolean) {
      monitorContext = context.applicationContext
      if (enabled) {
        if (!usageMonitorEnabled) {
          usageMonitorEnabled = true
          lastEmittedPkg = null
          lastIdleEmitMs = 0L
          mainHandler.removeCallbacks(monitorRunnable)
          mainHandler.post(monitorRunnable)
        }
      } else {
        stopUsageMonitoring()
      }
    }

    fun stopUsageMonitoring() {
      usageMonitorEnabled = false
      mainHandler.removeCallbacks(monitorRunnable)
      lastEmittedPkg = null
      lastIdleEmitMs = 0L
      recordFallbackObservation(null, System.currentTimeMillis())
    }

    fun dispatchAction(action: String, taskId: String?) {
      val mod = instanceRef?.get() ?: return
      val payload = mutableMapOf<String, Any>("action" to action)
      if (taskId != null) payload["taskId"] = taskId
      try {
        mod.sendEvent("onNotificationAction", payload)
      } catch (_: Exception) {
      }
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
      if (mode == AppOpsManager.MODE_DEFAULT) {
        return context.checkCallingOrSelfPermission(Manifest.permission.PACKAGE_USAGE_STATS) == PackageManager.PERMISSION_GRANTED
      }
      return mode == AppOpsManager.MODE_ALLOWED
    }

    private fun queryHomePackages(context: Context): Set<String> {
      val now = System.currentTimeMillis()
      val cached = homePackagesCache
      if (cached != null && now - homePackagesCachedAtMs < HOME_CACHE_TTL_MS) {
        return cached
      }
      val resolved = mutableSetOf<String>().apply { addAll(KNOWN_HOME_PACKAGES) }
      try {
        val pm = context.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        val activities = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0L))
        } else {
          @Suppress("DEPRECATION")
          pm.queryIntentActivities(intent, 0)
        }
        for (ri in activities) {
          val pkg = ri.activityInfo?.packageName?.lowercase()?.trim()
          if (!pkg.isNullOrEmpty()) {
            resolved.add(pkg)
          }
        }
      } catch (_: Exception) {
      }
      homePackagesCache = resolved
      homePackagesCachedAtMs = now
      return resolved
    }

    private fun isIgnoredSystemPackage(context: Context, pkg: String): Boolean {
      val lower = pkg.lowercase()
      if (
        lower == "android" ||
        lower == "com.android.systemui" ||
        lower.contains("inputmethod") ||
        lower == "com.samsung.android.honeyboard" ||
        lower == "com.google.android.inputmethod.latin" ||
        lower == "com.android.permissioncontroller" ||
        lower == "com.google.android.permissioncontroller"
      ) {
        return true
      }
      return queryHomePackages(context).contains(lower)
    }

    private fun resolveAppLabel(context: Context, pkg: String): String {
      val lower = pkg.lowercase()
      appLabelCache[lower]?.let { return it }
      val label = try {
        val pm = context.packageManager
        val info = pm.getApplicationInfo(pkg, 0)
        pm.getApplicationLabel(info).toString().trim().ifEmpty { pkg }
      } catch (_: Exception) {
        pkg.substringAfterLast('.').replaceFirstChar { it.uppercase() }
      }
      appLabelCache[lower] = label
      return label
    }

    private fun isGamePackage(context: Context, pkg: String): Boolean {
      val lower = pkg.lowercase()
      appIsGameCache[lower]?.let { return it }
      val isGame = try {
        val info = context.packageManager.getApplicationInfo(pkg, 0)
        val categoryGame = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
          info.category == ApplicationInfo.CATEGORY_GAME
        @Suppress("DEPRECATION")
        val flagGame = (info.flags and ApplicationInfo.FLAG_IS_GAME) != 0
        categoryGame || flagGame
      } catch (_: Exception) {
        false
      }
      appIsGameCache[lower] = isGame
      return isGame
    }

    private fun isLaunchablePackage(pm: PackageManager, pkg: String): Boolean {
      return try {
        pm.getLaunchIntentForPackage(pkg) != null ||
          (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP &&
            pm.getLeanbackLaunchIntentForPackage(pkg) != null)
      } catch (_: Exception) {
        false
      }
    }

    private fun recordFallbackObservation(fg: ForegroundApp?, nowMs: Long) {
      synchronized(fallbackLock) {
        if (fg != null && fg.fromStatsFallback) {
          val cur = fallbackActive
          if (cur != null && cur.pkg.equals(fg.pkg, ignoreCase = true)) {
            cur.endMs = maxOf(cur.endMs, nowMs)
            cur.durMs = (cur.endMs - cur.startMs).coerceAtLeast(0L)
          } else {
            flushFallbackLocked(cur)
            fallbackActive = UsageInterval(fg.pkg, nowMs, nowMs, 0L)
          }
        } else {
          flushFallbackLocked(fallbackActive)
          fallbackActive = null
        }

        val cutoff = nowMs - 43_200_000L
        while (fallbackCompleted.isNotEmpty() &&
          (fallbackCompleted.size > 200 || fallbackCompleted.first().endMs < cutoff)
        ) {
          fallbackCompleted.removeFirst()
        }
      }
    }

    private fun flushFallbackLocked(iv: UsageInterval?) {
      if (iv == null || iv.durMs < 1_000L) return
      val last = fallbackCompleted.lastOrNull()
      if (last != null && last.pkg.equals(iv.pkg, ignoreCase = true) && iv.startMs - last.endMs <= 4_000L) {
        last.endMs = maxOf(last.endMs, iv.endMs)
        last.durMs = (last.endMs - last.startMs).coerceAtLeast(last.durMs)
      } else {
        fallbackCompleted.addLast(iv)
      }
    }

    private fun snapshotFallbackIntervals(startMs: Long, endMs: Long): List<UsageInterval> {
      val out = mutableListOf<UsageInterval>()
      synchronized(fallbackLock) {
        for (iv in fallbackCompleted) {
          val s = iv.startMs.coerceAtLeast(startMs)
          val e = iv.endMs.coerceAtMost(endMs)
          val d = e - s
          if (d >= 1_000L) {
            out.add(UsageInterval(iv.pkg, s, e, d))
          }
        }
        fallbackActive?.let { iv ->
          val s = iv.startMs.coerceAtLeast(startMs)
          val e = iv.endMs.coerceAtMost(endMs)
          val d = e - s
          if (d >= 1_000L) {
            out.add(UsageInterval(iv.pkg, s, e, d))
          }
        }
      }
      return out
    }

    private fun detectCurrentForegroundApp(context: Context, nowMs: Long): ForegroundApp? {
      if (!hasUsageStatsPermission(context)) {
        recordFallbackObservation(null, nowMs)
        return null
      }
      val pmPower = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
      if (pmPower != null && !pmPower.isInteractive) {
        recordFallbackObservation(null, nowMs)
        return null
      }
      val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      if (km != null && km.isKeyguardLocked) {
        recordFallbackObservation(null, nowMs)
        return null
      }
      val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager ?: run {
        recordFallbackObservation(null, nowMs)
        return null
      }

      val queryStart = (nowMs - 7_200_000L).coerceAtLeast(0L)
      val events = usm.queryEvents(queryStart, nowMs)
      val ev = UsageEvents.Event()
      var activePkg: String? = null
      var activeClass: String? = null
      var lastClearedTs = 0L
      var lastClearedPkg: String? = null
      val ownPkg = context.packageName.lowercase()

      fun matchesActiveActivity(pkg: String?, cls: String?): Boolean {
        return pkg != null && pkg == activePkg && (activeClass == null || cls == null || cls == activeClass)
      }

      while (events.hasNextEvent()) {
        events.getNextEvent(ev)
        val ts = ev.timeStamp
        val pkg = ev.packageName
        val cls = ev.className?.takeIf { it.isNotBlank() }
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
        val isStopped = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
          type == UsageEvents.Event.ACTIVITY_STOPPED
        val isScreenOff = type == UsageEvents.Event.SCREEN_NON_INTERACTIVE ||
          (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && type == UsageEvents.Event.KEYGUARD_SHOWN) ||
          (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && type == UsageEvents.Event.DEVICE_SHUTDOWN)

        if (isResumed && !pkg.isNullOrBlank()) {
          if (pkg != activePkg) {
            activePkg = pkg
            activeClass = cls
          } else {
            activeClass = cls
          }
          val lower = pkg.lowercase()
          if (lower == ownPkg || isIgnoredSystemPackage(context, pkg)) {
            if (ts >= lastClearedTs) {
              lastClearedTs = ts
              lastClearedPkg = lower
            }
          }
        } else if ((isPaused || isStopped) && matchesActiveActivity(pkg, cls)) {
          val lower = (pkg ?: activePkg)?.lowercase()
          activePkg = null
          activeClass = null
          if (ts >= lastClearedTs) {
            lastClearedTs = ts
            lastClearedPkg = lower
          }
        } else if (isScreenOff) {
          activePkg = null
          activeClass = null
          if (ts >= lastClearedTs) {
            lastClearedTs = ts
            lastClearedPkg = null
          }
        }
      }

      val resolvedActive = activePkg
      if (!resolvedActive.isNullOrBlank()) {
        recordFallbackObservation(null, nowMs)
        val lower = resolvedActive.lowercase()
        if (lower == ownPkg || isIgnoredSystemPackage(context, resolvedActive)) {
          return null
        }
        return ForegroundApp(
          pkg = lower,
          appName = resolveAppLabel(context, resolvedActive),
          isGame = isGamePackage(context, resolvedActive),
          fromStatsFallback = false,
        )
      }

      // OEM fallback (e.g. fullscreen games where ACTIVITY_RESUMED wasn't emitted)
      val pm = context.packageManager
      val stats = try {
        usm.queryUsageStats(UsageStatsManager.INTERVAL_BEST, nowMs - 60_000L, nowMs)
      } catch (_: Exception) {
        null
      }
      var bestPkg: String? = null
      var bestLastUsed = 0L
      if (stats != null) {
        for (st in stats) {
          val pkg = st.packageName ?: continue
          val lower = pkg.lowercase()
          val lastUsed = st.lastTimeUsed
          val afterClear = if (lower == lastClearedPkg || lastClearedPkg == null) {
            lastUsed > lastClearedTs
          } else {
            lastUsed >= (lastClearedTs - 500L).coerceAtLeast(0L)
          }
          if (
            lastUsed >= nowMs - 12_000L &&
            afterClear &&
            lastUsed > bestLastUsed &&
            lower != ownPkg &&
            !isIgnoredSystemPackage(context, pkg) &&
            isLaunchablePackage(pm, pkg)
          ) {
            bestLastUsed = lastUsed
            bestPkg = pkg
          }
        }
      }

      if (bestPkg != null) {
        val fg = ForegroundApp(
          pkg = bestPkg.lowercase(),
          appName = resolveAppLabel(context, bestPkg),
          isGame = isGamePackage(context, bestPkg),
          fromStatsFallback = true,
        )
        recordFallbackObservation(fg, nowMs)
        return fg
      }

      recordFallbackObservation(null, nowMs)
      return null
    }
  }

  private val ctx: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context unavailable")

  private enum class NsdState {
    STOPPED,
    STARTING,
    DISCOVERING,
    STOPPING,
  }

  private val secureRandom = SecureRandom()
  private val nsdLock = Any()
  private var nsdState = NsdState.STOPPED
  private var pendingRestart = false
  private var pendingStartContext: Context? = null
  private var nsdEpoch = 0L
  private var nsdManager: NsdManager? = null
  private var discoveryListener: NsdManager.DiscoveryListener? = null
  private val resolveQueue = ArrayDeque<NsdServiceInfo>()
  private val queuedServiceNames = HashSet<String>()
  private var resolving = false

  override fun definition() = ModuleDefinition {
    Name("LocusNative")

    Events("onNotificationAction", "onDesktopDiscovered", "onBackgroundUsageTick", "onUpdateProgress")

    OnCreate {
      instanceRef = WeakReference(this@LocusNativeModule)
      appContext.reactContext?.let { FocusTimerService.ensureChannels(it) }
      AppUpdater.listener = { ev ->
        try {
          instanceRef?.get()?.sendEvent("onUpdateProgress", ev)
        } catch (_: Exception) {
        }
      }
      appContext.reactContext?.let { AppUpdater.cleanup(it) }
    }

    OnDestroy {
      stopUsageMonitoring()
      stopNsdDiscoveryInternal()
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

    AsyncFunction("getAppVersion") {
      AppUpdater.currentVersion(ctx)
    }

    AsyncFunction("canInstallPackages") {
      AppUpdater.canInstallPackages(ctx)
    }

    AsyncFunction("openInstallPermissionSettings") {
      try {
        AppUpdater.openInstallPermissionSettings(ctx)
      } catch (_: Exception) {
      }
    }

    AsyncFunction("downloadUpdate") { url: String, sha256: String, allowHttp: Boolean, promise: Promise ->
      AppUpdater.download(ctx, url, sha256, allowHttp) { path, error ->
        if (path != null) promise.resolve(path) else promise.reject("ERR_UPDATE_DOWNLOAD", error ?: "Download failed.", null)
      }
    }

    AsyncFunction("installUpdate") { path: String ->
      try {
        AppUpdater.install(ctx, path)
      } catch (e: AppUpdater.UpdateError) {
        throw CodedException("ERR_UPDATE_INSTALL", e.message ?: "The update didn't install.", null)
      } catch (e: Exception) {
        throw CodedException("ERR_UPDATE_INSTALL", "Couldn't start the installer. Try again.", e)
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
      val monitorUsage = payload.optBoolean("monitorUsage", false)
      val seq = serviceUpdateSeq.incrementAndGet()

      if (!active) {
        setUsageMonitoring(context.applicationContext, false)
        try {
          val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
          nm.cancel(FocusTimerService.DISTRACTION_NOTIF_ID)
        } catch (_: Exception) {
        }
        if (FocusTimerService.isRunning) {
          val stopIntent = Intent(context, FocusTimerService::class.java).apply {
            action = FocusTimerService.ACTION_STOP_SERVICE
            putExtra(FocusTimerService.EXTRA_SEQ, seq)
          }
          FocusTimerService.deliver(context, stopIntent)
        }
        return@AsyncFunction
      }

      setUsageMonitoring(context.applicationContext, monitorUsage)
      if (!monitorUsage) {
        try {
          val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
          nm.cancel(FocusTimerService.DISTRACTION_NOTIF_ID)
        } catch (_: Exception) {
        }
      }

      val hasChrono = !payload.isNull("chronometerBaseMs")
      val chronoBase = if (hasChrono) payload.optLong("chronometerBaseMs", 0L) else 0L
      val intent = Intent(context, FocusTimerService::class.java).apply {
        action = FocusTimerService.ACTION_UPDATE
        putExtra(FocusTimerService.EXTRA_SEQ, seq)
        putExtra(FocusTimerService.EXTRA_TITLE, payload.optString("title", "Locus"))
        putExtra(FocusTimerService.EXTRA_SUBTITLE, payload.optString("subtitle", ""))
        putExtra(FocusTimerService.EXTRA_HAS_CHRONO, hasChrono && chronoBase > 0L)
        putExtra(FocusTimerService.EXTRA_CHRONO_BASE, chronoBase)
        putExtra(FocusTimerService.EXTRA_COUNT_DOWN, payload.optBoolean("countDown", true))
        putExtra(FocusTimerService.EXTRA_MONITOR_USAGE, monitorUsage)
        putExtra(FocusTimerService.EXTRA_MOOD, payload.optString("mood"))
        payload.optJSONObject("cycle")?.let { putExtra(FocusTimerService.EXTRA_CYCLE, it.toString()) }
        payload.optJSONObject("lock")?.let { putExtra(FocusTimerService.EXTRA_LOCK, it.toString()) }
        if (!payload.isNull("chipText")) putExtra(FocusTimerService.EXTRA_CHIP_TEXT, payload.optString("chipText"))
      }
      FocusTimerService.deliver(context, intent)
    }

    // Not async: the session has to be right before anything is drawn
    Function("closedAtMs") { sinceMs: Double ->
      AppExit.firstSince(ctx, sinceMs.toLong())?.toDouble()
    }

    AsyncFunction("setLockScreenView") { enabled: Boolean ->
      LockScreenView.setEnabled(ctx, enabled)
    }

    AsyncFunction("getLockScreenView") {
      mapOf("enabled" to LockScreenView.isEnabled(ctx), "allowed" to LockScreenView.canOpen(ctx))
    }

    AsyncFunction("openLockScreenViewSettings") {
      LockScreenView.openPermissionSettings(ctx)
    }

    AsyncFunction("setBackgroundConnection") { enabled: Boolean, connected: Boolean, title: String ->
      BackgroundConnection.connected = connected
      BackgroundConnection.save(ctx, enabled, title)
      FocusTimerService.keepAlive(ctx)
    }

    AsyncFunction("requestBatteryExemption") {
      val context = ctx
      val request = Intent(
        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
        Uri.fromParts("package", context.packageName, null)
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        context.startActivity(request)
      } catch (_: Exception) {
        context.startActivity(
          Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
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
        mood = BotMood.of(payload.optString("mood")),
        // The timer on the lock screen says the same right below it, so this one doesn't stay
        timeoutMs = if (payload.optBoolean("timerSays") && FocusTimerService.isOnLockScreen) 10_000L else null,
      )
      if (vibrate) triggerGentleVibration(context)
    }

    AsyncFunction("cancelNotification") { notifId: Int ->
      val context = ctx
      try {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(notifId)
      } catch (_: Exception) {
      }
    }

    AsyncFunction("listInstalledApps") {
      val context = ctx
      val pm = context.packageManager
      val ownPkg = context.packageName.lowercase()
      val seen = LinkedHashMap<String, Triple<String, String, Boolean>>()

      val intents = listOf(
        Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER),
        Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER),
      )

      for (intent in intents) {
        val activities = try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0L))
          } else {
            @Suppress("DEPRECATION")
            pm.queryIntentActivities(intent, 0)
          }
        } catch (_: Exception) {
          emptyList()
        }

        for (ri in activities) {
          val rawPkg = ri.activityInfo?.packageName ?: continue
          val lower = rawPkg.lowercase()
          if (lower == ownPkg || isIgnoredSystemPackage(context, rawPkg) || seen.containsKey(lower)) {
            continue
          }
          val appName = resolveAppLabel(context, rawPkg)
          val isGame = isGamePackage(context, rawPkg)
          seen[lower] = Triple(lower, appName, isGame)
        }
      }

      val sorted = seen.values.sortedWith(
        compareBy<Triple<String, String, Boolean>> { it.second.lowercase() }.thenBy { it.first }
      )
      val out = JSONArray()
      for ((pkg, appName, isGame) in sorted) {
        out.put(
          JSONObject().apply {
            put("packageName", pkg)
            put("appName", appName)
            put("isGame", isGame)
          },
        )
      }
      out.toString()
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

      // Query starting 2 hours earlier so we catch an app that was already in foreground at startMs
      val queryStart = (start - 7_200_000L).coerceAtLeast(0L)
      val events = usm.queryEvents(queryStart, end)
      val ev = UsageEvents.Event()

      val intervals = mutableListOf<UsageInterval>()
      var activePkg: String? = null
      var activeClass: String? = null
      var activeStartMs = start

      val ownPkg = context.packageName.lowercase()

      fun flushActive(untilMs: Long) {
        val pkg = activePkg ?: return
        val clampedStart = activeStartMs.coerceAtLeast(start)
        val clampedEnd = untilMs.coerceAtMost(end)
        val durMs = clampedEnd - clampedStart
        if (durMs >= 1000L && pkg.lowercase() != ownPkg && !isIgnoredSystemPackage(context, pkg)) {
          val last = intervals.lastOrNull()
          if (last != null && last.pkg.equals(pkg, ignoreCase = true) && clampedStart - last.endMs <= 3_000L) {
            last.endMs = maxOf(last.endMs, clampedEnd)
            last.durMs += durMs
          } else {
            intervals.add(UsageInterval(pkg, clampedStart, clampedEnd, durMs))
          }
        }
      }

      fun matchesActiveActivity(pkg: String?, cls: String?): Boolean {
        return pkg != null && pkg == activePkg && (activeClass == null || cls == null || cls == activeClass)
      }

      while (events.hasNextEvent()) {
        events.getNextEvent(ev)
        val ts = ev.timeStamp
        val pkg = ev.packageName
        val cls = ev.className?.takeIf { it.isNotBlank() }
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
        val isStopped = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
          && type == UsageEvents.Event.ACTIVITY_STOPPED
        val isScreenOff = type == UsageEvents.Event.SCREEN_NON_INTERACTIVE
          || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && type == UsageEvents.Event.KEYGUARD_SHOWN)
          || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && type == UsageEvents.Event.DEVICE_SHUTDOWN)

        if (ts < start) {
          if (isResumed && !pkg.isNullOrBlank()) {
            activePkg = pkg
            activeClass = cls
            activeStartMs = start
          } else if (((isPaused || isStopped) && matchesActiveActivity(pkg, cls)) || isScreenOff) {
            activePkg = null
            activeClass = null
          }
        } else {
          if (isResumed && !pkg.isNullOrBlank()) {
            if (pkg != activePkg) {
              flushActive(ts)
              activePkg = pkg
              activeClass = cls
              activeStartMs = ts
            } else {
              activeClass = cls
            }
          } else if ((isPaused || isStopped) && matchesActiveActivity(pkg, cls)) {
            flushActive(ts)
            activePkg = null
            activeClass = null
          } else if (isScreenOff) {
            flushActive(ts)
            activePkg = null
            activeClass = null
          }
        }
      }

      flushActive(end)

      val fallbackIntervals = snapshotFallbackIntervals(start, end)
      for (fb in fallbackIntervals) {
        val overlaps = intervals.any {
          it.pkg.equals(fb.pkg, ignoreCase = true) &&
            it.startMs <= fb.endMs + 5_000L &&
            it.endMs >= fb.startMs - 5_000L
        }
        if (!overlaps) {
          intervals.add(fb)
        }
      }
      intervals.sortBy { it.startMs }

      val out = JSONArray()
      val iconsSent = mutableSetOf<String>()
      for (item in intervals) {
        val durSec = (item.durMs / 1000L).toInt()
        if (durSec <= 0) continue
        val pkg = item.pkg
        val lower = pkg.lowercase()
        val appName = resolveAppLabel(context, pkg)
        val isGame = isGamePackage(context, pkg)
        val iconB64 = if (!cachedSet.contains(lower) && iconsSent.add(lower)) {
          extractIconBase64(context, pkg)
        } else {
          null
        }
        val obj = JSONObject().apply {
          put("packageName", lower)
          put("appName", appName)
          put("startedAtUtc", item.startMs / 1000L)
          put("durationSec", durSec)
          put("isGame", isGame)
          if (iconB64 != null) put("iconBase64", iconB64)
        }
        out.put(obj)
      }

      out.toString()
    }

    // Times the phone was picked up in [startMs, endMs], or null when that can't be known. See findPickups.
    AsyncFunction("queryPickups") { startMs: Double, endMs: Double ->
      val context = ctx
      if (!hasUsageStatsPermission(context)) {
        null
      } else {
        PickupCounter.query(context, startMs.toLong(), endMs.toLong()) { isIgnoredSystemPackage(context, it) }
      }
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

    AsyncFunction("getDeviceName") {
      Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android"
    }

    AsyncFunction("isOnWifi") {
      try {
        val context = ctx
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
          ?: return@AsyncFunction false
        val network = cm.activeNetwork ?: return@AsyncFunction false
        val caps = cm.getNetworkCapabilities(network) ?: return@AsyncFunction false
        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
      } catch (_: Exception) {
        false
      }
    }

    AsyncFunction("startNsdDiscovery") {
      startNsdDiscoveryInternal(ctx)
    }

    AsyncFunction("stopNsdDiscovery") {
      stopNsdDiscoveryInternal()
    }

    AsyncFunction("randomHex") { byteLen: Int ->
      val clamped = byteLen.coerceIn(1, 64)
      val bytes = ByteArray(clamped)
      secureRandom.nextBytes(bytes)
      bytesToHex(bytes)
    }

    AsyncFunction("computeHmacSha256") { keyB64: String, message: String ->
      val keyBytes = Base64.decode(keyB64, Base64.NO_WRAP)
      val mac = Mac.getInstance("HmacSHA256")
      mac.init(SecretKeySpec(keyBytes, "HmacSHA256"))
      val digest = mac.doFinal(message.toByteArray(Charsets.UTF_8))
      bytesToHex(digest)
    }

    AsyncFunction("encryptSyncFrame") { keyB64: String, plaintextUtf8: String ->
      val keyBytes = Base64.decode(keyB64, Base64.NO_WRAP)
      val iv = ByteArray(12)
      secureRandom.nextBytes(iv)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, iv))
      val ct = cipher.doFinal(plaintextUtf8.toByteArray(Charsets.UTF_8))
      JSONObject().apply {
        put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
        put("ct", Base64.encodeToString(ct, Base64.NO_WRAP))
      }.toString()
    }

    AsyncFunction("decryptSyncFrame") { keyB64: String, ivB64: String, ctB64: String ->
      val keyBytes = Base64.decode(keyB64, Base64.NO_WRAP)
      val iv = Base64.decode(ivB64, Base64.NO_WRAP)
      val ct = Base64.decode(ctB64, Base64.NO_WRAP)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, iv))
      val plaintext = cipher.doFinal(ct)
      String(plaintext, Charsets.UTF_8)
    }

    AsyncFunction("unwrapPairingKey") { code: String, clientNonce: String, ivB64: String, wrappedKeyB64: String ->
      val wrapKey = MessageDigest.getInstance("SHA-256")
        .digest("locus-pair:$code:$clientNonce".toByteArray(Charsets.UTF_8))
      val iv = Base64.decode(ivB64, Base64.NO_WRAP)
      val wrapped = Base64.decode(wrappedKeyB64, Base64.NO_WRAP)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(wrapKey, "AES"), GCMParameterSpec(128, iv))
      val rawKey = cipher.doFinal(wrapped)
      Base64.encodeToString(rawKey, Base64.NO_WRAP)
    }
  }

  private fun startNsdDiscoveryInternal(context: Context) {
    val appCtx = context.applicationContext
    val stopTarget: Pair<NsdManager?, NsdManager.DiscoveryListener?>?
    var manager: NsdManager? = null
    var listener: NsdManager.DiscoveryListener? = null
    var startEpoch = 0L

    synchronized(nsdLock) {
      when (nsdState) {
        NsdState.STOPPING -> {
          pendingRestart = true
          pendingStartContext = appCtx
          return
        }
        NsdState.STARTING, NsdState.DISCOVERING -> {
          nsdEpoch += 1
          pendingRestart = true
          pendingStartContext = appCtx
          resolveQueue.clear()
          queuedServiceNames.clear()
          resolving = false
          nsdState = NsdState.STOPPING
          stopTarget = Pair(nsdManager, discoveryListener)
        }
        NsdState.STOPPED -> {
          stopTarget = null
          val mgr = appCtx.getSystemService(Context.NSD_SERVICE) as? NsdManager
            ?: throw IllegalStateException("NsdManager unavailable")
          nsdEpoch += 1
          startEpoch = nsdEpoch
          nsdState = NsdState.STARTING
          pendingRestart = false
          pendingStartContext = null
          resolveQueue.clear()
          queuedServiceNames.clear()
          resolving = false
          manager = mgr
          nsdManager = mgr
        }
      }
    }

    if (stopTarget != null) {
      val (prevManager, prevListener) = stopTarget
      if (prevManager != null && prevListener != null) {
        try {
          prevManager.stopServiceDiscovery(prevListener)
        } catch (_: Exception) {
          var restartCtx: Context? = null
          synchronized(nsdLock) {
            if (discoveryListener === prevListener) {
              discoveryListener = null
              nsdState = NsdState.STOPPED
              if (pendingRestart) {
                pendingRestart = false
                restartCtx = pendingStartContext
                pendingStartContext = null
              }
            }
          }
          if (restartCtx != null) {
            startNsdDiscoveryInternal(restartCtx!!)
          }
        }
      } else {
        var restartCtx: Context? = null
        synchronized(nsdLock) {
          discoveryListener = null
          nsdState = NsdState.STOPPED
          if (pendingRestart) {
            pendingRestart = false
            restartCtx = pendingStartContext
            pendingStartContext = null
          }
        }
        if (restartCtx != null) {
          startNsdDiscoveryInternal(restartCtx!!)
        }
      }
      return
    }

    val activeManager = manager ?: return
    val epoch = startEpoch
    val newListener = object : NsdManager.DiscoveryListener {
      override fun onDiscoveryStarted(serviceType: String) {
        Log.d(TAG, "NSD discovery started: $serviceType")
        synchronized(nsdLock) {
          if (discoveryListener === this && nsdEpoch == epoch && nsdState == NsdState.STARTING) {
            nsdState = NsdState.DISCOVERING
          }
        }
      }

      override fun onServiceFound(serviceInfo: NsdServiceInfo) {
        var shouldDrain = false
        synchronized(nsdLock) {
          if (
            nsdEpoch == epoch &&
            (nsdState == NsdState.STARTING || nsdState == NsdState.DISCOVERING)
          ) {
            val key = serviceInfo.serviceName ?: ""
            if (key.isEmpty() || queuedServiceNames.add(key)) {
              resolveQueue.addLast(serviceInfo)
              if (!resolving) {
                resolving = true
                shouldDrain = true
              }
            }
          }
        }
        if (shouldDrain) {
          drainResolveQueue(activeManager, epoch)
        }
      }

      override fun onServiceLost(serviceInfo: NsdServiceInfo) {
        Log.d(TAG, "NSD service lost: ${serviceInfo.serviceName}")
        synchronized(nsdLock) {
          if (nsdEpoch == epoch) {
            val key = serviceInfo.serviceName
            if (!key.isNullOrEmpty()) {
              queuedServiceNames.remove(key)
            }
          }
        }
      }

      override fun onDiscoveryStopped(serviceType: String) {
        Log.d(TAG, "NSD discovery stopped: $serviceType")
        handleNsdStoppedCallback(this)
      }

      override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
        Log.w(TAG, "NSD start discovery failed ($errorCode)")
        handleNsdStoppedCallback(this)
      }

      override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
        Log.w(TAG, "NSD stop discovery failed ($errorCode)")
        handleNsdStoppedCallback(this)
      }
    }
    listener = newListener

    synchronized(nsdLock) {
      if (nsdEpoch != epoch || nsdState != NsdState.STARTING) {
        return
      }
      discoveryListener = newListener
    }

    try {
      activeManager.discoverServices("_locus-sync._tcp.", NsdManager.PROTOCOL_DNS_SD, newListener)
    } catch (e: Exception) {
      synchronized(nsdLock) {
        if (discoveryListener === listener) {
          discoveryListener = null
          nsdState = NsdState.STOPPED
          pendingRestart = false
          pendingStartContext = null
        }
      }
      throw e
    }
  }

  private fun handleNsdStoppedCallback(callbackListener: NsdManager.DiscoveryListener) {
    var restartCtx: Context? = null
    synchronized(nsdLock) {
      if (discoveryListener === callbackListener) {
        discoveryListener = null
        nsdState = NsdState.STOPPED
        resolveQueue.clear()
        queuedServiceNames.clear()
        resolving = false
        if (pendingRestart) {
          pendingRestart = false
          restartCtx = pendingStartContext
          pendingStartContext = null
        }
      }
    }
    if (restartCtx != null) {
      try {
        startNsdDiscoveryInternal(restartCtx!!)
      } catch (e: Exception) {
        Log.w(TAG, "NSD restart failed: ${e.message}")
      }
    }
  }

  private fun drainResolveQueue(manager: NsdManager, epoch: Long) {
    while (true) {
      val nextInfo: NsdServiceInfo?
      synchronized(nsdLock) {
        if (nsdEpoch != epoch || (nsdState != NsdState.STARTING && nsdState != NsdState.DISCOVERING)) {
          resolving = false
          resolveQueue.clear()
          queuedServiceNames.clear()
          return
        }
        nextInfo = resolveQueue.removeFirstOrNull()
        if (nextInfo == null) {
          resolving = false
          return
        }
      }

      val started = try {
        @Suppress("DEPRECATION")
        manager.resolveService(
          nextInfo,
          object : NsdManager.ResolveListener {
            override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
              Log.w(TAG, "NSD resolve failed ($errorCode) for ${info.serviceName}")
              drainResolveQueue(manager, epoch)
            }

            override fun onServiceResolved(resolved: NsdServiceInfo) {
              val stillCurrent = synchronized(nsdLock) {
                nsdEpoch == epoch && (nsdState == NsdState.STARTING || nsdState == NsdState.DISCOVERING)
              }
              if (stillCurrent) {
                // The computer only listens on IPv4, but older versions advertise IPv6 as well.
                @Suppress("DEPRECATION")
                val addresses =
                  if (Build.VERSION.SDK_INT >= 34) resolved.hostAddresses else listOfNotNull(resolved.host)
                val hosts = addresses.filterIsInstance<Inet4Address>().mapNotNull { it.hostAddress }
                val port = resolved.port
                if (hosts.isNotEmpty() && port > 0) {
                  val attrs = try {
                    resolved.attributes ?: emptyMap()
                  } catch (_: Exception) {
                    emptyMap()
                  }
                  val deviceId = attrs["id"]
                    ?.let { String(it, Charsets.UTF_8) }
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?: ""
                  val name = attrs["name"]
                    ?.let { String(it, Charsets.UTF_8) }
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?: resolved.serviceName?.takeIf { it.isNotBlank() }
                    ?: "Desktop"

                  try {
                    sendEvent(
                      "onDesktopDiscovered",
                      mapOf(
                        "hosts" to hosts,
                        "port" to port,
                        "deviceId" to deviceId,
                        "name" to name,
                      ),
                    )
                  } catch (_: Exception) {
                  }
                }
              }
              drainResolveQueue(manager, epoch)
            }
          },
        )
        true
      } catch (e: Exception) {
        Log.w(TAG, "NSD resolve error: ${e.message}")
        false
      }
      if (started) return
    }
  }

  private fun stopNsdDiscoveryInternal() {
    val manager: NsdManager?
    val listener: NsdManager.DiscoveryListener?
    synchronized(nsdLock) {
      nsdEpoch += 1
      pendingRestart = false
      pendingStartContext = null
      resolveQueue.clear()
      queuedServiceNames.clear()
      resolving = false
      when (nsdState) {
        NsdState.STOPPED, NsdState.STOPPING -> return
        NsdState.STARTING, NsdState.DISCOVERING -> {
          nsdState = NsdState.STOPPING
          manager = nsdManager
          listener = discoveryListener
        }
      }
    }
    if (manager != null && listener != null) {
      try {
        manager.stopServiceDiscovery(listener)
      } catch (_: Exception) {
        synchronized(nsdLock) {
          if (discoveryListener === listener) {
            discoveryListener = null
            nsdState = NsdState.STOPPED
          }
        }
      }
    }
  }

  private fun bytesToHex(bytes: ByteArray): String {
    val hexChars = "0123456789abcdef"
    val out = CharArray(bytes.size * 2)
    for (i in bytes.indices) {
      val v = bytes[i].toInt() and 0xFF
      out[i * 2] = hexChars[v ushr 4]
      out[i * 2 + 1] = hexChars[v and 0x0F]
    }
    return String(out)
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
      "batteryExempt" to (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
        .isIgnoringBatteryOptimizations(context.packageName),
    )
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
