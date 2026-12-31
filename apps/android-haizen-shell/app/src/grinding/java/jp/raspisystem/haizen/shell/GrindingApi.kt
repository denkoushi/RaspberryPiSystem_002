package jp.raspisystem.haizen.shell

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.time.OffsetDateTime
import java.util.UUID

internal fun GrindingOperation.completionHeaders() = mapOf(
    "x-planning-board-operation-id" to id,
    "x-planning-board-operated-at" to OffsetDateTime.parse(scannedAt).toInstant().toEpochMilli().toString()
)

internal data class GrindingSpeechAlternative(val text: String, val replacements: List<Pair<String, String>>)
internal data class GrindingTranscript(val text: String, val alternatives: List<GrindingSpeechAlternative> = emptyList())

internal data class GrindingChatReply(val message: String, val pendingAnswerId: String?)

internal fun grindingChatReply(field: (String) -> Any?): GrindingChatReply {
    val message = sequenceOf("message", "clarificationMessage")
        .mapNotNull { field(it) as? String }.firstOrNull { it.isNotBlank() }.orEmpty()
    return GrindingChatReply(message, (field("pendingAnswerId") as? String)?.takeIf { it.isNotBlank() })
}

internal sealed class GrindingVoiceAnswer {
    data class Answer(val message: String) : GrindingVoiceAnswer()
    object Pending : GrindingVoiceAnswer()
    object Unavailable : GrindingVoiceAnswer()
}

internal fun grindingVoiceAnswer(code: Int, field: (String) -> Any?): GrindingVoiceAnswer = when (code) {
    200 -> {
        val message = field("message") as? String
        val status = field("status")
        if ((status != "ready" && status != "failed") || message.isNullOrBlank()) throw IOException()
        GrindingVoiceAnswer.Answer(message)
    }
    204 -> GrindingVoiceAnswer.Pending
    429 -> throw IOException("HTTP $code")
    in 400..499 -> GrindingVoiceAnswer.Unavailable
    else -> throw IOException("HTTP $code")
}

// The Boolean says whether this upload is the one stored for the utterance.
internal fun sendGrindingAudio(wav: ByteArray, webm: ByteArray?,
    send: (ByteArray, String, Boolean) -> GrindingTranscript): GrindingTranscript {
    if (webm != null) {
        try {
            return send(webm, "webm", true)
        } catch (e: GrindingApi.Rejected) {
            if (e.status != 400 && e.status != 415) throw e
        }
        // The rejected WebM is already stored under this utterance; do not store a second copy.
        return send(wav, "wav", false)
    }
    return send(wav, "wav", true)
}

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
        if (entry.action == GrindingAction.UNDO_ARRIVAL) {
            body.put("arrivalRecordId", entry.historyId)
            request("mobile-placement/grinding-arrival-undos", body.toString().toByteArray(Charsets.UTF_8),
                headers = entry.completionHeaders())
            return ""
        }
        body.put("rowId", entry.rowId)
            .put("intent", if (entry.action == GrindingAction.COMPLETE) "complete" else "incomplete")
        request("mobile-placement/grinding-completions", body.toString().toByteArray(Charsets.UTF_8),
            headers = entry.completionHeaders())
        return entry.resourceCd
    }

    fun warmUpSpeech() {
        request("assembly/procedure-documents/dictation/speech-to-text", keepAlive = true)
    }

    fun transcribe(wav: ByteArray, endRule: String? = null, utteranceId: String? = null,
        webm: ByteArray? = null): GrindingTranscript =
        sendGrindingAudio(wav, webm) { audio, format, stored ->
            uploadAudio(audio, format, endRule, utteranceId?.takeIf { stored })
        }

    private fun uploadAudio(audio: ByteArray, format: String, endRule: String?, utteranceId: String?): GrindingTranscript {
        val boundary = UUID.randomUUID().toString()
        val header = "--$boundary\r\nContent-Disposition: form-data; name=\"context\"\r\n\r\ngrinding-chat\r\n" +
            "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.$format\"\r\n" +
            "Content-Type: audio/$format\r\n\r\n"
        val response = request("assembly/procedure-documents/dictation/transcribe",
            header.toByteArray() + audio + "\r\n--$boundary--\r\n".toByteArray(),
            "multipart/form-data; boundary=$boundary", 30_000,
            // Older APIs ignore the header, so the APK and the API can be deployed in either order.
            buildMap {
                endRule?.let { put("x-grinding-speech-end", it) }
                utteranceId?.let { put("x-grinding-utterance-id", it) }
            }, keepAlive = true)
        val rows = response.optJSONArray("alternatives")
        val alternatives = List(rows?.length() ?: 0) { index ->
            val row = rows!!.getJSONObject(index)
            val pairs = row.optJSONArray("replacements")
            GrindingSpeechAlternative(row.optString("text").trim(), List(pairs?.length() ?: 0) { i ->
                val pair = pairs!!.getJSONObject(i)
                pair.optString("from") to pair.optString("to")
            })
        }.filter { it.text.isNotEmpty() }
        return GrindingTranscript(response.getString("text").trim(), alternatives)
    }

    fun createConsultation(): String =
        postJson("assembly/business-hermes/consultations", JSONObject().put("title", "研削の声"), 30_000)
            .getJSONObject("consultation").getString("id")

    fun chat(id: String, text: String, voice: Boolean = false,
        alternatives: List<GrindingSpeechAlternative> = emptyList(), timing: GrindingVoiceTiming? = null): String =
        chatReply(id, text, voice, alternatives, timing).message

    fun chatReply(id: String, text: String, voice: Boolean,
        alternatives: List<GrindingSpeechAlternative>, timing: GrindingVoiceTiming?): GrindingChatReply {
        val body = JSONObject().put("consultationId", id).put("message", text)
        if (voice) body.put("inputMode", "voice").put("voiceLateAnswer", true)
        if (voice && alternatives.isNotEmpty()) {
            body.put("speechAlternatives", JSONArray(alternatives.take(3).map { alt ->
                JSONObject().put("text", alt.text).put("replacements", JSONArray(alt.replacements.map {
                    JSONObject().put("from", it.first).put("to", it.second)
                }))
            }))
        }
        if (voice && timing != null) body.put("voiceTiming", JSONObject(timing.chatTiming()))
        val response = postJson("assembly/business-hermes/chat", body, if (voice) 60_000 else 190_000)
        val reply = grindingChatReply(response::opt)
        if (timing == null && reply.message.isBlank()) throw Rejected()
        return reply
    }

    fun voiceAnswer(id: String, pendingAnswerId: String, remainingMs: Long): GrindingVoiceAnswer {
        val waitMs = minOf(20_000L, remainingMs)
        val path = "assembly/business-hermes/consultations/$id/voice-answers/$pendingAnswerId?waitMs=$waitMs"
        val (code, body) = try {
            exchange(path, timeout = minOf(remainingMs, 25_000L).toInt())
        } catch (e: Rejected) {
            return grindingVoiceAnswer(e.status ?: throw e) { null }
        }
        val fields = if (code == 200) JSONObject(body) else null
        return grindingVoiceAnswer(code) { fields?.opt(it) }
    }

    fun voiceTiming(id: String?, utteranceId: String, marks: Map<String, Any?>, delay: Long?) {
        val body = JSONObject().put("marks", JSONObject(marks))
        if (id == null) {
            postJson("assembly/procedure-documents/dictation/utterances/$utteranceId/marks", body, allowEmpty = true)
            return
        }
        body.put("utteranceId", utteranceId)
        if (delay != null) body.put("ttsStartAfterResponseMs", delay)
        postJson("assembly/business-hermes/consultations/$id/voice-timing", body, allowEmpty = true)
    }

    private fun postJson(path: String, body: JSONObject, timeout: Int = 10_000, allowEmpty: Boolean = false) =
        request(path, body.toString().toByteArray(Charsets.UTF_8), timeout = timeout, allowEmpty = allowEmpty)

    private fun request(path: String, body: ByteArray? = null, contentType: String = "application/json",
        timeout: Int = 10_000, headers: Map<String, String> = emptyMap(), allowEmpty: Boolean = false,
        // Only the voice upload and its warm-up reuse the socket; other requests close it as before.
        keepAlive: Boolean = false): JSONObject {
        val (status, response) = exchange(path, body, contentType, timeout, headers, keepAlive)
        return if (allowEmpty && status == 204) JSONObject() else JSONObject(response)
    }

    private fun exchange(path: String, body: ByteArray? = null, contentType: String = "application/json",
        timeout: Int, headers: Map<String, String> = emptyMap(), keepAlive: Boolean = false): Pair<Int, String> {
        val connection = URL("${BuildConfig.HAIZEN_ORIGIN}/api/$path").openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 5_000
            connection.readTimeout = timeout
            connection.setRequestProperty("x-client-key", key)
            headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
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
            val response = connection.inputStream.bufferedReader().use { it.readText() }
            return status to response
        } catch (e: Exception) {
            connection.disconnect()
            throw e
        } finally {
            if (!keepAlive) connection.disconnect()
        }
    }
}
