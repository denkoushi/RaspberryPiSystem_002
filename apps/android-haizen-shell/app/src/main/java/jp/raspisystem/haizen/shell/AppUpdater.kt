package jp.raspisystem.haizen.shell

import android.app.Activity
import android.app.PendingIntent
import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.TextView
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class AppUpdater(
    private val activity: Activity,
    private val banner: TextView,
    private val clientKey: () -> String?
) {
    private val executor = Executors.newSingleThreadExecutor()
    private var lastCheck: Long? = null
    private var checking = false
    private var downloading = false
    private var available: AppUpdate.Version? = null
    private var pendingInstall: File? = null
    private var managedInstall: File? = null
    private var closed = false

    init {
        banner.text = "新しい版があります"
        banner.setSingleLine(true)
        banner.gravity = Gravity.CENTER
        banner.setTextColor(0xff111827.toInt())
        banner.setBackgroundColor(0xfffef3c7.toInt())
        banner.visibility = View.GONE
        banner.setOnClickListener { download() }
    }

    private fun onUi(action: () -> Unit) {
        activity.runOnUiThread { if (!closed && !activity.isDestroyed) action() }
    }

    fun check() {
        if (closed || downloading || checking) return
        val key = clientKey()?.takeIf { it.isNotBlank() } ?: return
        val now = SystemClock.elapsedRealtime()
        if (lastCheck?.let { now - it < 10 * 60 * 1000 } == true) return
        checking = true
        executor.execute {
            val version = try {
                request("version", key) { connection ->
                    val json = connection.inputStream.bufferedReader(Charsets.UTF_8).use { JSONObject(it.readText()) }
                    AppUpdate.parse(listOf("versionCode", "versionName", "sha256", "size").associateWith { json.opt(it) })
                }
            } catch (_: Exception) { null }
            onUi {
                checking = false
                if (version != null) lastCheck = now
                available = version?.takeIf { AppUpdate.isNewer(it.versionCode, BuildConfig.VERSION_CODE) }
                banner.visibility = if (available != null) View.VISIBLE else View.GONE
            }
        }
    }

    private fun download() {
        if (closed || downloading) return
        val version = available ?: return
        pendingInstall?.takeIf { it.name == "haizen-${version.versionCode}.apk" }?.let { install(it); return }
        val key = clientKey()?.takeIf { it.isNotBlank() } ?: return
        downloading = true
        banner.isEnabled = false
        banner.alpha = 0.5f
        executor.execute {
            val directory = File(activity.filesDir, "updates")
            val partial = File(directory, "haizen-${version.versionCode}.apk.part")
            val target = File(directory, "haizen-${version.versionCode}.apk")
            val downloaded = try {
                if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Cannot create updates")
                directory.listFiles()?.forEach { if (!it.delete()) throw IOException("Cannot clear updates") }
                request("apk", key) { connection ->
                    connection.inputStream.use { input ->
                        partial.outputStream().use { output ->
                            val buffer = ByteArray(8192)
                            var total = 0L
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                total += count
                                if (total > version.size) throw IOException("APK size mismatch")
                                output.write(buffer, 0, count)
                            }
                        }
                    }
                }
                if (!AppUpdate.matches(partial, version) || !partial.renameTo(target)) throw IOException("Invalid APK")
                target
            } catch (_: Exception) {
                partial.delete()
                null
            }
            onUi {
                downloading = false
                banner.isEnabled = true
                banner.alpha = 1f
                if (downloaded != null) {
                    pendingInstall = downloaded
                    install(downloaded)
                }
            }
        }
    }

    fun onResume() {
        val file = pendingInstall
        if (file != null && (Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls())) {
            install(file)
        }
        check()
    }

    private fun install(file: File) {
        if (activity.getSystemService(DevicePolicyManager::class.java).isDeviceOwnerApp(activity.packageName)) {
            managedInstall = file
            pendingInstall = null
            downloading = true
            banner.isEnabled = false
            executor.execute {
                try {
                    installManaged(file)
                } catch (_: Exception) {
                    // Leave the update available for the next tap.
                    onUi { installFailed() }
                }
            }
            return
        }
        try {
            if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
                activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${activity.packageName}")))
                return
            }
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", file)
            activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
            pendingInstall = null
        } catch (_: Exception) { /* Retry on the next tap. */ }
    }

    internal fun installFailed() {
        pendingInstall = managedInstall
        managedInstall = null
        downloading = false
        banner.isEnabled = true
    }

    private fun installManaged(file: File) {
        val installer = activity.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(activity.packageName)
        if (Build.VERSION.SDK_INT >= 31)
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, file.length()).use { output ->
                    file.inputStream().use { it.copyTo(output) }
                    session.fsync(output)
                }
                val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                val result = PendingIntent.getBroadcast(activity, id,
                    Intent(activity, InstallResultReceiver::class.java), flags or PendingIntent.FLAG_ONE_SHOT)
                InstallResultReceiver.pending = id to WeakReference(this)
                session.commit(result.intentSender)
            }
        } catch (e: Exception) {
            installer.abandonSession(id)
            throw e
        }
    }

    private fun <T> request(route: String, key: String, read: (HttpURLConnection) -> T): T {
        val flavor = BuildConfig.FLAVOR
        val query = if (flavor == "phone") "" else "?flavor=$flavor"
        val connection = URL("${BuildConfig.HAIZEN_ORIGIN}/api/kiosk/mobile-app/$route$query").openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 10_000
            connection.readTimeout = 180_000
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("x-client-key", key)
            if (connection.responseCode != 200) throw IOException("Update unavailable")
            if (flavor != "phone" && connection.getHeaderField("X-Haizen-App-Flavor") != flavor) {
                throw IOException("Flavor update unavailable")
            }
            return read(connection)
        } finally { connection.disconnect() }
    }

    fun close() {
        closed = true
        executor.shutdownNow()
    }
}

class InstallResultReceiver : BroadcastReceiver() {
    companion object {
        @Volatile internal var pending: Pair<Int, WeakReference<AppUpdater>>? = null
    }

    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            runCatching { context.packageManager.packageInstaller.abandonSession(id) }
        }
        val update = pending?.takeIf { it.first == id } ?: return
        pending = null
        if (status != PackageInstaller.STATUS_SUCCESS) update.second.get()?.installFailed()
    }
}
