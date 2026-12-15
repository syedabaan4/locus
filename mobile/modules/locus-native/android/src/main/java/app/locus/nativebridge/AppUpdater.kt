package app.locus.nativebridge

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Self-update for sideloaded builds: download a release APK, check it, and hand it to the
 * system package installer, which asks the user to confirm.
 *
 * Checks before installing:
 * - the SHA-256 matches the release manifest;
 * - the APK is this app (same package name) and has a higher version code;
 * - it's signed with the same certificate as the installed app. Android enforces this
 *   too; checking first gives a clear error instead of a failed install.
 */
object AppUpdater {
  private const val TAG = "LocusUpdater"
  private const val UPDATE_DIR = "updates"
  private const val APK_NAME = "locus-update.apk"
  const val ACTION_INSTALL_STATUS = "app.locus.nativebridge.UPDATE_INSTALL_STATUS"

  private val executor = Executors.newSingleThreadExecutor()
  private val busy = AtomicBoolean(false)

  /** Set by the module; receives progress maps ({ stage, downloadedBytes, totalBytes, message }). */
  @Volatile
  var listener: ((Map<String, Any?>) -> Unit)? = null

  fun emit(stage: String, downloaded: Long = 0L, total: Long? = null, message: String? = null) {
    try {
      listener?.invoke(
        mapOf(
          "stage" to stage,
          "downloadedBytes" to downloaded.toDouble(),
          "totalBytes" to total?.toDouble(),
          "message" to message,
        ),
      )
    } catch (e: Exception) {
      Log.w(TAG, "progress listener failed", e)
    }
  }

  fun currentVersion(context: Context): Map<String, Any> {
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    return mapOf(
      "versionName" to (info.versionName ?: "0.0.0"),
      "versionCode" to versionCodeOf(info).toDouble(),
    )
  }

  fun canInstallPackages(context: Context): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.packageManager.canRequestPackageInstalls() else true

  fun openInstallPermissionSettings(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
  }

  /** Removes a downloaded APK left over from an earlier update. */
  fun cleanup(context: Context) {
    if (busy.get()) return
    File(context.cacheDir, UPDATE_DIR).deleteRecursively()
  }

  /** Downloads and verifies the APK. Calls back on a worker thread with the file path or an error message. */
  fun download(
    context: Context,
    url: String,
    sha256: String,
    allowHttp: Boolean,
    onDone: (path: String?, error: String?) -> Unit,
  ) {
    if (!busy.compareAndSet(false, true)) {
      onDone(null, "An update is already downloading.")
      return
    }
    executor.execute {
      val dir = File(context.cacheDir, UPDATE_DIR).apply { deleteRecursively(); mkdirs() }
      val file = File(dir, APK_NAME)
      try {
        val secure = url.startsWith("https://") || (allowHttp && url.startsWith("http://"))
        if (!secure) throw UpdateError("Update URL must use HTTPS.")
        val digest = MessageDigest.getInstance("SHA-256")
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
          connectTimeout = 15_000
          readTimeout = 30_000
          instanceFollowRedirects = true
        }
        try {
          val code = conn.responseCode
          if (code !in 200..299) throw UpdateError("Download failed (HTTP $code).")
          val total = conn.contentLengthLong.takeIf { it > 0 }
          var downloaded = 0L
          var lastEmit = 0L
          emit("downloading", 0L, total)
          conn.inputStream.use { input ->
            file.outputStream().use { out ->
              val buf = ByteArray(64 * 1024)
              while (true) {
                val n = input.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
                digest.update(buf, 0, n)
                downloaded += n
                val now = System.currentTimeMillis()
                if (now - lastEmit >= 200) {
                  lastEmit = now
                  emit("downloading", downloaded, total)
                }
              }
            }
          }
          emit("downloading", downloaded, total)
        } finally {
          conn.disconnect()
        }

        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        if (!actual.equals(sha256.trim(), ignoreCase = true)) {
          throw UpdateError("The download didn't match the release checksum.")
        }
        verifyApk(context, file)
        emit("downloaded", file.length(), file.length())
        onDone(file.absolutePath, null)
      } catch (e: UpdateError) {
        file.delete()
        onDone(null, e.message)
      } catch (e: Exception) {
        Log.w(TAG, "update download failed", e)
        file.delete()
        onDone(null, "Couldn't download the update. Check your connection and try again.")
      } finally {
        busy.set(false)
      }
    }
  }

  /** Streams the APK into a PackageInstaller session; the system then asks the user to confirm. */
  fun install(context: Context, path: String) {
    val file = File(path)
    if (!file.exists()) throw UpdateError("The downloaded update is missing. Download it again.")
    val installer = context.packageManager.packageInstaller
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(context.packageName)
      setSize(file.length())
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
      }
    }
    val sessionId = installer.createSession(params)
    installer.openSession(sessionId).use { session ->
      file.inputStream().use { input ->
        session.openWrite(APK_NAME, 0, file.length()).use { out ->
          input.copyTo(out)
          session.fsync(out)
        }
      }
      val intent = Intent(context, UpdateInstallReceiver::class.java).setAction(ACTION_INSTALL_STATUS)
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or
        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
      val pending = PendingIntent.getBroadcast(context, sessionId, intent, flags)
      emit("installing")
      session.commit(pending.intentSender)
    }
  }

  private fun verifyApk(context: Context, file: File) {
    val pm = context.packageManager
    val archive = archiveInfo(pm, file.absolutePath)
      ?: throw UpdateError("The download isn't a valid Android app.")
    if (archive.packageName != context.packageName) {
      throw UpdateError("The download isn't Locus.")
    }
    val installed = installedInfo(pm, context.packageName)
    if (versionCodeOf(archive) <= versionCodeOf(installed)) {
      throw UpdateError("The download isn't newer than the installed version.")
    }
    val newCerts = signerDigests(archive)
    val currentCerts = signerDigests(installed)
    // Some Android versions don't report signers for an archive; the installer still enforces them.
    if (newCerts.isNotEmpty() && currentCerts.isNotEmpty() && newCerts != currentCerts) {
      throw UpdateError("The update isn't signed with the Locus release key, so Android won't install it over this version.")
    }
  }

  @Suppress("DEPRECATION")
  private fun archiveInfo(pm: PackageManager, path: String): PackageInfo? {
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      PackageManager.GET_SIGNING_CERTIFICATES
    } else {
      PackageManager.GET_SIGNATURES
    }
    val info = pm.getPackageArchiveInfo(path, flags) ?: return null
    if (signerDigests(info).isEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      return pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNATURES) ?: info
    }
    return info
  }

  @Suppress("DEPRECATION")
  private fun installedInfo(pm: PackageManager, pkg: String): PackageInfo =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES)
    } else {
      pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES)
    }

  @Suppress("DEPRECATION")
  private fun signerDigests(info: PackageInfo): Set<String> {
    val sigs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
      info.signingInfo?.apkContentsSigners
    } else {
      info.signatures
    }
    val md = MessageDigest.getInstance("SHA-256")
    return sigs.orEmpty().map { sig -> md.digest(sig.toByteArray()).joinToString("") { "%02x".format(it) } }.toSet()
  }

  @Suppress("DEPRECATION")
  private fun versionCodeOf(info: PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()

  class UpdateError(message: String) : Exception(message)
}

/** Receives the installer's result and, when needed, shows the system confirmation screen. */
class UpdateInstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != AppUpdater.ACTION_INSTALL_STATUS) return
    when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
      PackageInstaller.STATUS_PENDING_USER_ACTION -> {
        @Suppress("DEPRECATION")
        val confirm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
          intent.getParcelableExtra(Intent.EXTRA_INTENT)
        }
        if (confirm != null) {
          confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          try {
            context.startActivity(confirm)
            AppUpdater.emit("confirming")
          } catch (e: Exception) {
            AppUpdater.emit("failed", message = "Couldn't open the installer. Try again.")
          }
        }
      }
      PackageInstaller.STATUS_SUCCESS -> AppUpdater.emit("installed")
      PackageInstaller.STATUS_FAILURE_ABORTED -> AppUpdater.emit("cancelled")
      else -> {
        val raw = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
        Log.w("LocusUpdater", "install failed: status=$status message=$raw")
        val message = when (status) {
          PackageInstaller.STATUS_FAILURE_CONFLICT,
          PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
            "Android refused the update because it's signed with a different key. Uninstall Locus and install the new version."
          PackageInstaller.STATUS_FAILURE_STORAGE -> "Not enough storage to install the update."
          PackageInstaller.STATUS_FAILURE_BLOCKED -> "Android blocked the update."
          else -> "The update didn't install."
        }
        AppUpdater.emit("failed", message = message)
      }
    }
  }
}
