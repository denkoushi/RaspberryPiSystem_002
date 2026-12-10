package jp.raspisystem.haizen.shell

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

internal class GrindingApi(private val key: String) {
    class Rejected(val status: Int? = null) : IOException()

    fun candidates(order: String): List<GrindingCandidate> {
        val rows = request("grinding-completion-candidates?orderNumber=$order").getJSONArray("candidates")
        return List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            GrindingCandidate(row.getString("rowId"), row.getString("resourceCd"), row.getString("processOrder"))
        }
    }

    fun send(entry: GrindingOperation): String? {
        val body = JSONObject().put("orderNumber", entry.orderNumber)
        if (entry.action == GrindingAction.ARRIVAL) {
            body.put("clientRecordId", entry.id).put("scannedAt", entry.scannedAt).put("branchNo", 0)
            val response = request("edge-scans", body)
            return when (response.optString("resolutionStatus")) {
                "RESOLVED" -> response.getJSONObject("arrival").optString("resourceCd")
                "UNRESOLVED" -> null
                else -> throw Rejected()
            }
        }
        body.put("rowId", entry.rowId)
            .put("intent", if (entry.action == GrindingAction.COMPLETE) "complete" else "incomplete")
        request("grinding-completions", body)
        return entry.resourceCd
    }

    private fun request(path: String, body: JSONObject? = null): JSONObject {
        val connection = URL("${BuildConfig.HAIZEN_ORIGIN}/api/mobile-placement/$path").openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 5_000
            connection.readTimeout = 10_000
            connection.setRequestProperty("x-client-key", key)
            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            // 429 is a temporary refusal: keep the entry queued and send it again later.
            if (status != 429 && status in 300..499) throw Rejected(status)
            if (status !in 200..299) throw IOException("HTTP $status")
            return JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } finally {
            connection.disconnect()
        }
    }
}
