package jp.raspisystem.haizen.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class GrindingAudioTest {
    @Test
    fun retriesOnceWithWavOnlyWhenWebmIsRejectedAs400Or415() {
        val wav = byteArrayOf(1)
        val webm = byteArrayOf(2)
        val sent = mutableListOf<String>()

        fun attempt(encoded: ByteArray?, status: Int?): Int? {
            sent.clear()
            return try {
                sendGrindingAudio(wav, encoded) { audio, format, stored ->
                    sent.add(if (stored) format else "$format-unstored")
                    assertSame(if (format == "webm") webm else wav, audio)
                    if (status != null) throw GrindingApi.Rejected(status)
                    GrindingTranscript("研削")
                }
                null
            } catch (e: GrindingApi.Rejected) {
                e.status
            }
        }

        assertEquals(null, attempt(webm, null))
        assertEquals(listOf("webm"), sent)
        assertEquals(400, attempt(null, 400))
        assertEquals(listOf("wav"), sent)
        assertEquals(403, attempt(webm, 403))
        assertEquals(listOf("webm"), sent)
        for (status in listOf(400, 415)) {
            assertEquals(status, attempt(webm, status))
            assertEquals(listOf("webm", "wav-unstored"), sent)
        }
    }
}
