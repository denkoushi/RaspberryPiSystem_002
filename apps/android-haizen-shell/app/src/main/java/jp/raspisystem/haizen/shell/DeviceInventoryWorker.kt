package jp.raspisystem.haizen.shell

import android.app.ActivityManager
import android.app.usage.StorageStatsManager
import android.content.Context
import android.os.Build
import android.os.storage.StorageManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.io.File

/** 閲覧タブレットの機器情報を心拍に添えて送る。 */
class DeviceInventoryWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    override fun doWork(): Result {
        val key = LocalDataPrefetchWorker.clientKey(applicationContext)
        if (key.isNullOrBlank()) return Result.success()
        return try {
            val body = JSONObject().put("inventory", inventory()).toString().toByteArray(Charsets.UTF_8)
            val connection = LocalDataPrefetchWorker.openConnection("/clients/heartbeat", key, "/api")
            try {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body) }
                when (connection.responseCode) {
                    in 200..299 -> Result.success()
                    in 400..499 -> Result.failure()
                    else -> Result.retry()
                }
            } finally { connection.disconnect() }
        } catch (_: Exception) {
            Result.retry()
        }
    }

    // put は null の項目を入れない。wifi は送らない(null を送ると未接続の扱いになる)。
    private fun inventory(): JSONObject {
        val hasSoc = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
        return JSONObject()
            .put("body", "${Build.BRAND} ${Build.MODEL}")
            .put("cpu", read {
                DeviceInventoryRules.cpu(
                    if (hasSoc) Build.SOC_MANUFACTURER else null,
                    if (hasSoc) Build.SOC_MODEL else null,
                    read { Runtime.getRuntime().availableProcessors() },
                    read { maxCpuKHz() },
                )
            })
            .put("memory", read {
                val info = ActivityManager.MemoryInfo()
                applicationContext.getSystemService(ActivityManager::class.java).getMemoryInfo(info)
                DeviceInventoryRules.memory(info.totalMem)
            })
            .put("capacity", read {
                DeviceInventoryRules.capacity(applicationContext.getSystemService(StorageStatsManager::class.java)
                    .getTotalBytes(StorageManager.UUID_DEFAULT))
            })
            .put("storageType", read { if (File("/sys/block/mmcblk0boot0").exists()) "eMMC" else null })
    }

    private fun maxCpuKHz(): Long? = File("/sys/devices/system/cpu").listFiles()
        ?.filter { it.name.matches(Regex("cpu\\d+")) }
        ?.mapNotNull { read { File(it, "cpufreq/cpuinfo_max_freq").readText().trim().toLong() } }
        ?.maxOrNull()

    private fun <T> read(value: () -> T): T? = runCatching(value).getOrNull()
}
