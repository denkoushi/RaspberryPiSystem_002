package jp.raspisystem.haizen.shell

import android.content.Context
import android.os.SystemClock
import android.util.Log
import androidx.work.ExistingWorkPolicy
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
    private val failureFile = File(directory, SetupPhotoRules.FAILED)

    private data class Snapshot(
        val version: String,
        val ids: Set<String>,
        val overlays: Set<SetupPhotoRules.Image>
    )

    override fun doWork(): Result {
        val key = LocalDataPrefetchWorker.clientKey(applicationContext)
        val timedOut: Boolean
        if (key.isNullOrBlank() || !photoLock.tryLock()) return Result.success()
        try {
            if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Cannot create setup-photos")
            val deadline = SystemClock.elapsedRealtime() + 8 * 60_000L
            val snapshot = syncManifest(key)
            val files = directory.list()?.toSet() ?: throw IOException("Cannot list setup-photos")
            val previous = readFailures()
            val plan = SetupPhotoRules.plan(snapshot.ids, snapshot.overlays, files, previous)
            for (name in plan.deleteFiles) File(directory, name).delete()
            val failed = plan.failed.toMutableMap()
            try {
                timedOut = fetchImages(plan.toFetch, key, deadline, failed)
            } finally {
                if (failed != previous) saveFailures(failed)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Setup photo sync interrupted", e)
            return Result.retry()
        } finally {
            photoLock.unlock()
        }
        // A periodic worker can start its one-time successor immediately. Release the lock first.
        if (timedOut) LocalDataPrefetchWorker.fetchSetupPhotos(applicationContext, ExistingWorkPolicy.APPEND_OR_REPLACE)
        return Result.success()
    }

    private fun fetchImages(
        images: List<SetupPhotoRules.Image>, key: String, deadline: Long, failed: MutableMap<String, Long>
    ): Boolean {
        var consecutive5xx = 0
        for (image in images) {
            val wait = nextRequest - SystemClock.elapsedRealtime()
            if (wait > 0) Thread.sleep(wait)
            if (isStopped || directory.usableSpace < SetupPhotoRules.MIN_FREE_BYTES) return false
            if (SystemClock.elapsedRealtime() >= deadline) return true
            // Thumbnails share 600/min with the screen. Edit assets have their own 120/min limit.
            nextRequest = SystemClock.elapsedRealtime() + if (image.isOverlay) 600L else 250L
            val code = LocalDataPrefetchWorker.request(image.path, key, SetupPhotoRules.API) { connection ->
                connection.readTimeout = 15_000
                connection.connect() // Connection failures affect the whole run.
                var status = 0
                try {
                    status = connection.responseCode
                    if (status == 200) {
                        if (connection.contentType?.substringBefore(';') != image.mimeType) {
                            throw IOException("Unexpected type: ${connection.contentType}")
                        }
                        download(connection, File(directory, image.fileName)) { Unit }
                        failed.remove(image.fileName)
                    } else if (status != 429) {
                        throw IOException("HTTP $status")
                    }
                } catch (e: Exception) {
                    if (isStopped) throw e
                    Log.w(TAG, "Skipping ${image.fileName}", e)
                    failed[image.fileName] = System.currentTimeMillis()
                }
                status
            }
            consecutive5xx = if (code in 500..599) consecutive5xx + 1 else 0
            if (code == 429 || consecutive5xx >= 10) {
                throw IOException("Deferring sync to WorkManager backoff: HTTP $code")
            }
        }
        return false
    }

    private fun readFailures(): Map<String, Long> {
        if (!failureFile.isFile) return emptyMap()
        return try {
            val json = JSONObject(failureFile.readText())
            json.keys().asSequence().associateWith { json.getLong(it) }
        } catch (e: Exception) {
            Log.w(TAG, "Cannot read failed photos", e)
            emptyMap()
        }
    }

    private fun saveFailures(failed: Map<String, Long>) {
        val temporary = File(directory, "failed.tmp")
        try {
            temporary.writeText(JSONObject(failed).toString())
            LocalDataPrefetchWorker.publish(temporary, failureFile)
        } catch (e: Exception) {
            Log.w(TAG, "Cannot save failed photos", e)
        } finally { temporary.delete() }
    }

    private fun syncManifest(key: String): Snapshot {
        val cached = try {
            if (manifest.isFile) readSnapshot(manifest) else null
        } catch (e: Exception) {
            Log.w(TAG, "Refreshing unreadable manifest", e)
            null
        }
        val query = cached?.let { "?version=" + URLEncoder.encode(it.version, "UTF-8") } ?: ""
        return LocalDataPrefetchWorker.request("/setup-photos/manifest$query", key, SetupPhotoRules.API) { connection ->
            when (connection.responseCode) {
                304 -> cached ?: throw IOException("No cached manifest")
                200 -> download(connection, manifest, ::readSnapshot)
                else -> throw IOException("Manifest request failed: HTTP ${connection.responseCode}")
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
                    try {
                        overlays.add(SetupPhotoRules.Image(assetId, "overlay-$type"))
                    } catch (e: IllegalArgumentException) {
                        Log.w(TAG, "Skipping unsupported overlay $assetId ($type)", e)
                    }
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
        private var nextRequest = 0L // Guarded by photoLock across periodic and immediate runs.
        private const val TAG = "SetupPhotoSync"
    }
}
