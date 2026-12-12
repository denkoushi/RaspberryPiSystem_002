package jp.raspisystem.haizen.shell

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

internal class GrindingApi(private val key: String) {
    class Rejected(val status: Int? = null) : IOException()

    fun candidates(order: String): List<GrindingCandidate> {
        val rows = request("mobile-placement/grinding-completion-candidates?orderNumber=$order").getJSONArray("candidates")
        return List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            GrindingCandidate(row.getString("rowId"), row.getString("resourceCd"), row.getString("processOrder"))
        }
    }

    fun scanNext(order: String): GrindingScanNext {
        val response = request("mobile-placement/grinding-scan-next?orderNumber=$order")
        val next = when (response.optString("next")) {
            "arrival" -> GrindingNext.ARRIVAL
            "complete" -> GrindingNext.COMPLETE
            "none" -> GrindingNext.NONE
            else -> throw Rejected()
        }
        val rows = response.optJSONArray("candidates")
        val candidates = List(rows?.length() ?: 0) { index ->
            val row = rows!!.getJSONObject(index)
            GrindingCandidate(row.getString("rowId"), row.getString("resourceCd"), row.getString("processOrder"))
        }
        return GrindingScanNext(next, candidates)
    }

    fun send(entry: GrindingOperation): String? {
        val body = JSONObject().put("orderNumber", entry.orderNumber)
        if (entry.action == GrindingAction.ARRIVAL) {
            body.put("clientRecordId", entry.id).put("scannedAt", entry.scannedAt).put("branchNo", 0)
            val response = postJson("mobile-placement/edge-scans", body)
            return when (response.optString("resolutionStatus")) {
                "RESOLVED" -> response.getJSONObject("arrival").optString("resourceCd")
                "UNRESOLVED" -> null
                else -> throw Rejected()
            }
        }
        body.put("rowId", entry.rowId)
            .put("intent", if (entry.action == GrindingAction.COMPLETE) "complete" else "incomplete")
        postJson("mobile-placement/grinding-completions", body)
        return entry.resourceCd
    }

    /** [alternatives] are same-reading domain readings of [text]; the chat picks one by context. */
    class Transcript(val text: String, val alternatives: JSONArray?)

    fun transcribe(wav: ByteArray): Transcript {
        val boundary = UUID.randomUUID().toString()
        val header = "--$boundary\r\nContent-Disposition: form-data; name=\"context\"\r\n\r\ngrinding-chat\r\n" +
            "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.wav\"\r\n" +
            "Content-Type: audio/wav\r\n\r\n"
        val response = request("assembly/procedure-documents/dictation/transcribe",
            header.toByteArray() + wav + "\r\n--$boundary--\r\n".toByteArray(),
            "multipart/form-data; boundary=$boundary", 30_000)
        return Transcript(response.getString("text").trim(), response.optJSONArray("alternatives"))
    }

    fun createConsultation(): String =
        postJson("assembly/business-hermes/consultations", JSONObject().put("title", "研削の声"), 30_000)
            .getJSONObject("consultation").getString("id")

    fun chat(id: String, text: String, alternatives: JSONArray?): String {
        val body = JSONObject().put("consultationId", id).put("message", text).put("inputMode", "voice")
        if (alternatives != null && alternatives.length() > 0) {
            body.put("speechAlternatives", JSONArray(List(minOf(alternatives.length(), 3)) { alternatives.get(it) }))
        }
        val response = postJson("assembly/business-hermes/chat", body, 190_000)
        return sequenceOf("message", "clarificationMessage")
            .mapNotNull { response.opt(it) as? String }.firstOrNull { it.isNotBlank() } ?: throw Rejected()
    }

    private fun postJson(path: String, body: JSONObject, timeout: Int = 10_000) =
        request(path, body.toString().toByteArray(Charsets.UTF_8), timeout = timeout)

    private fun request(path: String, body: ByteArray? = null, contentType: String = "application/json",
        timeout: Int = 10_000): JSONObject {
        val connection = URL("${BuildConfig.HAIZEN_ORIGIN}/api/$path").openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 5_000
            connection.readTimeout = timeout
            connection.setRequestProperty("x-client-key", key)
            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", contentType)
                connection.outputStream.use { it.write(body) }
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
