package jp.raspisystem.haizen.shell

import android.content.Context
import android.os.SystemClock
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URLEncoder
import java.util.concurrent.locks.ReentrantLock

class SetupPhotoSyncWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    private val directory = File(context.filesDir, SetupPhotoRules.DIRECTORY)
    private val manifest = File(directory, SetupPhotoRules.MANIFEST)

    private data class Snapshot(
        val version: String,
        val ids: Set<String>,
        val overlays: Set<SetupPhotoRules.Image>
    )

    override fun doWork(): Result {
        val key = LocalDataPrefetchWorker.clientKey(applicationContext)
        if (key.isNullOrBlank() || !photoLock.tryLock()) return Result.success()
        try {
            if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Cannot create setup-photos")
            val deadline = SystemClock.elapsedRealtime() + 8 * 60_000L
            val snapshot = syncManifest(key)
            val files = directory.list()?.toSet() ?: throw IOException("Cannot list setup-photos")
            val plan = SetupPhotoRules.plan(snapshot.ids, snapshot.overlays, files)
            for (name in plan.deleteFiles) File(directory, name).delete()
            var consecutiveFailures = 0
            var nextRequest = 0L
            for (image in plan.toFetch) {
                if (isStopped || SystemClock.elapsedRealtime() >= deadline ||
                    directory.usableSpace < SetupPhotoRules.MIN_FREE_BYTES) break
                // Stay under 240 requests/minute so the screen keeps most of the shared 600/minute terminal limit.
                val wait = nextRequest - SystemClock.elapsedRealtime()
                if (wait > 0) Thread.sleep(wait)
                nextRequest = SystemClock.elapsedRealtime() + 250
                LocalDataPrefetchWorker.request(image.path, key, API) { connection ->
                    when (connection.responseCode) {
                        404 -> Unit // The next manifest may drop this asset.
                        in 500..599 -> {
                            // A single broken thumbnail must not block all older rows on every run.
                            if (++consecutiveFailures >= 3) throw IOException("Setup photos unavailable")
                        }
                        200 -> {
                            if (connection.contentType?.substringBefore(';') != image.mimeType) throw IOException("Invalid image")
                            download(connection, File(directory, image.fileName)) { Unit }
                            consecutiveFailures = 0
                        }
                        else -> throw IOException("Setup photo request failed")
                    }
                }
            }
            return Result.success()
        } catch (_: Exception) {
            return Result.retry()
        } finally {
            photoLock.unlock()
        }
    }

    private fun syncManifest(key: String): Snapshot {
        val cached = try { readSnapshot(manifest) } catch (_: Exception) { null }
        val query = cached?.let { "?version=" + URLEncoder.encode(it.version, "UTF-8") } ?: ""
        return LocalDataPrefetchWorker.request("/setup-photos/manifest$query", key, API) { connection ->
            when (connection.responseCode) {
                304 -> cached ?: throw IOException("No cached manifest")
                200 -> download(connection, manifest, ::readSnapshot)
                else -> throw IOException("Manifest request failed")
            }
        }
    }

    private fun readSnapshot(file: File): Snapshot {
        val root = JSONObject(file.readText(Charsets.UTF_8))
        val version = root.getString("version")
        require(version.isNotBlank() && version.length <= 128)
        val rows = root.getJSONArray("rows")
        val ids = linkedSetOf<String>()
        val overlays = linkedSetOf<SetupPhotoRules.Image>()
        for (i in 0 until rows.length()) {
            val photos = rows.getJSONObject(i).getJSONArray("photos")
            for (j in 0 until photos.length()) {
                val photo = photos.getJSONObject(j)
                val id = photo.getString("assetId")
                ids.add(SetupPhotoRules.validId(id))
                val assets = photo.getJSONObject("overlayAssets")
                for (assetId in assets.keys()) {
                    val asset = assets.getJSONObject(assetId)
                    require(assetId == asset.getString("assetId"))
                    val type = asset.getString("mimeType").removePrefix("image/")
                    // An unsupported overlay type stays on the network path instead of blocking every photo.
                    try { overlays.add(SetupPhotoRules.Image(assetId, "overlay-$type")) } catch (_: IllegalArgumentException) { }
                }
            }
        }
        return Snapshot(version, ids, overlays)
    }

    private fun <T> download(connection: HttpURLConnection, target: File, validate: (File) -> T): T {
        // Only this worker owns the staging file. Reuse it after process death.
        val temporary = File(directory, "download.tmp")
        try {
            val length = connection.inputStream.use { input -> temporary.outputStream().use { input.copyTo(it) } }
            val expected = connection.contentLengthLong
            if (length == 0L || (expected >= 0 && expected != length) || isStopped) throw IOException("Incomplete download")
            val result = validate(temporary)
            LocalDataPrefetchWorker.publish(temporary, target)
            return result
        } finally { temporary.delete() }
    }

    companion object {
        private val photoLock = ReentrantLock()
        private const val API = "/api/work-instructions"
    }
}
