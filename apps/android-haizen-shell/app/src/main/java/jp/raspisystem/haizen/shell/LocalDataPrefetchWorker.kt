package jp.raspisystem.haizen.shell

import android.content.Context
import android.util.JsonReader
import android.util.JsonToken
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.TimeUnit

class LocalDataPrefetchWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    override fun doWork(): Result = synchronized(downloadLock) {
        val key = preferences(applicationContext).getString("client-key", null)
        if (key.isNullOrBlank()) return@synchronized Result.success()
        val directory = File(applicationContext.filesDir, "local-data")
        val cached = mutableMapOf<String, LocalDataVersions.Version>()
        val downloaded = mutableMapOf<String, LocalDataVersions.Version>()
        try {
            if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Cannot create local-data")
            // Recover the actual file versions even if the previous process died before publishing versions.json.
            for (file in datasetFiles(directory)) {
                try { cached[file.nameWithoutExtension] = readVersion(file, file.nameWithoutExtension == "purchase") } catch (_: Exception) { /* Fetch again. */ }
            }
            try {
                val latest = request("/versions?format=2", key) { connection ->
                    if (connection.responseCode != 200) throw IOException("Versions request failed")
                    val json = connection.inputStream.bufferedReader(Charsets.UTF_8).use { JSONObject(it.readText()) }
                    buildMap {
                        for (name in json.keys()) {
                            if (!LocalDataVersions.isValidKey(name) || !LocalDataVersions.isFetchedBy(name, BuildConfig.HAIZEN_VIEWER)) continue
                            val value = json.optJSONObject(name) ?: continue
                            put(name, LocalDataVersions.Version(value.getString("version"),
                                if (value.isNull("dataUpdatedAt")) null else value.getString("dataUpdatedAt")))
                        }
                    }
                }
                for (name in LocalDataVersions.keysToFetch(cached, latest)) {
                    if (isStopped) throw IOException("Prefetch stopped")
                    val version = URLEncoder.encode(cached[name]?.version ?: "", "UTF-8")
                    request("/${URLEncoder.encode(name, "UTF-8")}?version=$version&format=2", key) { connection ->
                        when (connection.responseCode) {
                            304 -> Unit
                            200 -> {
                                val temporary = File.createTempFile("$name-", ".tmp", directory)
                                try {
                                    connection.inputStream.use { input -> temporary.outputStream().use { input.copyTo(it) } }
                                    if (readVersion(temporary, name == "purchase").version == latest.getValue(name).version && !isStopped) {
                                        publish(temporary, File(directory, "$name.json"))
                                        downloaded[name] = latest.getValue(name)
                                    }
                                } finally { temporary.delete() }
                            }
                            else -> throw IOException("Dataset request failed")
                        }
                    }
                }
                if (BuildConfig.HAIZEN_VIEWER) syncShelfPhotos(directory, key)
            } finally {
                val versions = LocalDataVersions.merge(cached, downloaded,
                    datasetFiles(directory).map { it.nameWithoutExtension }.toSet())
                val json = JSONObject()
                versions.forEach { (name, value) ->
                    json.put(name, JSONObject().put("version", value.version)
                        .put("dataUpdatedAt", value.dataUpdatedAt ?: JSONObject.NULL))
                }
                val temporary = File.createTempFile("versions-", ".tmp", directory)
                try {
                    temporary.writeText(json.toString(), Charsets.UTF_8)
                    publish(temporary, File(directory, "versions.json"))
                } finally { temporary.delete() }
            }
            Result.success()
        } catch (_: Exception) {
            Result.retry()
        }
    }

    private fun syncShelfPhotos(directory: File, key: String) {
        val viewerFile = File(directory, "viewer.json")
        if (!viewerFile.isFile) return
        val root = JSONObject(viewerFile.readText(Charsets.UTF_8))
        val shelves = root.optJSONObject("shelves")?.optJSONArray("shelves") ?: return
        val remote = LinkedHashMap<String, String?>()
        for (i in 0 until shelves.length()) {
            val shelf = shelves.optJSONObject(i) ?: continue
            val code = shelf.optString("shelfCodeRaw", "")
            if (code.isEmpty()) continue
            remote[code] = if (shelf.isNull("photoUpdatedAt")) null else shelf.optString("photoUpdatedAt").ifEmpty { null }
        }
        val photos = File(directory, "shelf-photos")
        if (!photos.isDirectory && !photos.mkdirs()) throw IOException("Cannot create shelf-photos")
        val versionsFile = File(photos, "photos.json")
        val versions = mutableMapOf<String, String>()
        try {
            val saved = JSONObject(versionsFile.readText(Charsets.UTF_8))
            for (code in saved.keys()) versions[code] = saved.getString(code)
        } catch (_: Exception) { /* Start over with the files on disk. */ }
        val files = photos.listFiles()?.filter { it.isFile && it.extension == "jpg" }?.map { it.name }?.toSet() ?: emptySet()
        val plan = ShelfPhotoRules.plan(remote, versions, files)
        fun saveVersions() {
            val temporary = File.createTempFile("photos-", ".tmp", photos)
            try {
                temporary.writeText(JSONObject(versions as Map<*, *>).toString(), Charsets.UTF_8)
                publish(temporary, versionsFile)
            } finally { temporary.delete() }
        }
        for (name in plan.deleteFiles) File(photos, name).delete()
        for (code in plan.toDelete) versions.remove(code)
        if (plan.toDelete.isNotEmpty()) saveVersions()
        for (code in plan.toFetch) {
            if (isStopped) throw IOException("Prefetch stopped")
            request(ShelfPhotoRules.photoPath(code), key, "/api") { connection ->
                when (connection.responseCode) {
                    200 -> {
                        val temporary = File.createTempFile("photo-", ".tmp", photos)
                        try {
                            connection.inputStream.use { input -> temporary.outputStream().use { input.copyTo(it) } }
                            publish(temporary, File(photos, ShelfPhotoRules.fileName(code)))
                            versions[code] = remote.getValue(code)!!
                            saveVersions()
                        } finally { temporary.delete() }
                    }
                    404 -> Unit
                    else -> throw IOException("Photo request failed")
                }
            }
        }
    }

    private fun datasetFiles(directory: File) = directory.listFiles()?.filter {
        it.isFile && it.extension == "json" && it.name != "versions.json" && LocalDataVersions.isValidKey(it.nameWithoutExtension)
    } ?: emptyList()

    // Stream over rows instead of materializing potentially large snapshots just to check their version.
    private fun readVersion(file: File, requireFormat2: Boolean): LocalDataVersions.Version = JsonReader(file.reader(Charsets.UTF_8).buffered()).use { reader ->
        var version: String? = null
        var updatedAt: String? = null
        var format2 = false
        reader.beginObject()
        while (reader.hasNext()) {
            when (reader.nextName()) {
                "version" -> version = reader.nextString()
                "format" -> if (reader.peek() == JsonToken.NUMBER) format2 = reader.nextString() == "2" else reader.skipValue()
                "dataUpdatedAt" -> if (reader.peek() == JsonToken.NULL) reader.nextNull() else updatedAt = reader.nextString()
                else -> reader.skipValue()
            }
        }
        reader.endObject()
        if (reader.peek() != JsonToken.END_DOCUMENT) throw IOException("Invalid snapshot")
        if (requireFormat2 && !format2) throw IOException("Legacy purchase snapshot")
        LocalDataVersions.Version(version ?: throw IOException("Missing snapshot version"), updatedAt)
    }

    companion object {
        internal fun publish(temporary: File, target: File) {
            Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        }

        internal fun <T> request(path: String, key: String, base: String = "/api/kiosk/mobile-local-data", read: (HttpURLConnection) -> T): T {
            val connection = openConnection(path, key, base)
            try {
                return read(connection)
            } finally { connection.disconnect() }
        }

        internal fun openConnection(path: String, key: String, base: String): HttpURLConnection {
            val connection = URL("${BuildConfig.HAIZEN_ORIGIN}$base$path").openConnection() as HttpURLConnection
            connection.connectTimeout = 10_000
            connection.readTimeout = 180_000
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("x-client-key", key)
            return connection
        }

        // Periodic and immediate work have different unique names but share the same files.
        private val downloadLock = Any()
        private fun preferences(context: Context) = context.getSharedPreferences("local-data", Context.MODE_PRIVATE)

        fun clientKey(context: Context): String? = preferences(context).getString("client-key", null)

        fun setClientKey(context: Context, key: String) {
            preferences(context).edit().putString("client-key", key).apply()
            schedule(context)
        }

        fun fetchOnce(context: Context) {
            if (preferences(context).getString("client-key", null).isNullOrBlank()) return
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build()
            WorkManager.getInstance(context).enqueueUniqueWork("local-data-immediate", ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<LocalDataPrefetchWorker>().setConstraints(constraints).build())
        }

        fun fetchSetupPhotos(context: Context, policy: ExistingWorkPolicy = ExistingWorkPolicy.KEEP) {
            if (clientKey(context).isNullOrBlank()) return
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build()
            WorkManager.getInstance(context).enqueueUniqueWork("setup-photos-immediate", policy,
                OneTimeWorkRequestBuilder<SetupPhotoSyncWorker>().setConstraints(constraints).build())
        }

        fun schedule(context: Context) {
            if (preferences(context).getString("client-key", null).isNullOrBlank()) return
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build()
            val manager = WorkManager.getInstance(context)
            if (BuildConfig.HAIZEN_VIEWER) {
                manager.enqueueUniqueWork("device-inventory", ExistingWorkPolicy.KEEP,
                    OneTimeWorkRequestBuilder<DeviceInventoryWorker>().setConstraints(constraints).build())
            }
            manager.enqueueUniquePeriodicWork("setup-photos-periodic", ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<SetupPhotoSyncWorker>(15L, TimeUnit.MINUTES).setConstraints(constraints).build())
            fetchSetupPhotos(context)
            // The grinding app reads no placement datasets; it only keeps 段取写真.
            if (BuildConfig.FLAVOR == "grinding") return
            manager.enqueueUniquePeriodicWork("local-data-periodic", ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<LocalDataPrefetchWorker>(if (BuildConfig.HAIZEN_VIEWER) 15L else 30L, TimeUnit.MINUTES).setConstraints(constraints).build())
            manager.enqueueUniqueWork("local-data-immediate", ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<LocalDataPrefetchWorker>().setConstraints(constraints).build())
        }
    }
}
