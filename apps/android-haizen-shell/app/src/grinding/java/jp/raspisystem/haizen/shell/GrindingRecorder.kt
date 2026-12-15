package jp.raspisystem.haizen.shell

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock
import android.util.Log
import java.time.Instant
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.log10
import kotlin.math.sqrt

internal const val GRINDING_SAMPLE_RATE = 16_000

internal data class GrindingCapture(val pcm: ByteArray?, val recording: GrindingRecording) {
    val wav: ByteArray? get() = pcm?.let { wav(it) }

    private fun wav(pcm: ByteArray): ByteArray = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
        .put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVEfmt ".toByteArray())
        .putInt(16).putShort(1).putShort(1).putInt(GRINDING_SAMPLE_RATE).putInt(GRINDING_SAMPLE_RATE * 2).putShort(2).putShort(16)
        .put("data".toByteArray()).putInt(pcm.size).put(pcm).array()
}

internal class GrindingRecorder(
    private val question: GrindingSpeechDetector? = null,
    private val done: (Result<GrindingCapture?>) -> Unit
) : Thread() {
    private var end: GrindingSpeechDetector.End? = null
    @Volatile private var cancelled = false

    fun cancel() {
        cancelled = true
        interrupt()
    }

    override fun run() {
        val result = runCatching {
            sleep(120) // Let the opening beep finish before sampling the microphone.
            if (cancelled) null else record()
        }
        if (question != null) {
            val method = if (question.usingSilero) "silero" else "volume"
            val outcome = if (cancelled) "CANCELLED" else end?.name ?: "ERROR"
            Log.i("GrindingRecorder", "question detector=$method end=$outcome rule=${question.endRule ?: "none"} fallback=${question.fallbackReason ?: "none"}")
        }
        if (!cancelled) done(result)
    }

    @SuppressLint("MissingPermission") // The activity checks permission before starting this worker.
    private fun record(): GrindingCapture? {
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val capacity = AudioRecord.getMinBufferSize(GRINDING_SAMPLE_RATE, channel, format)
        val samples = ShortArray(GRINDING_SAMPLE_RATE / 50)
        val audio = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, GRINDING_SAMPLE_RATE, channel, format,
            maxOf(capacity, samples.size * 2 * 8))
        try {
            if (cancelled) return null
            val frameEnds = ArrayList<Long>()
            audio.startRecording()
            val start = SystemClock.elapsedRealtime()
            val startAt = Instant.now().toString()
            val pcm = ByteArrayOutputStream()
            val bytes = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
            val detector = question ?: GrindingSpeechDetector()
            while (!cancelled) {
                var read = 0
                while (!cancelled && read < samples.size) {
                    val count = audio.read(samples, read, samples.size - read)
                    check(count > 0)
                    read += count
                }
                if (cancelled) return null
                frameEnds.add(SystemClock.elapsedRealtime() - start)
                bytes.clear()
                var sum = 0.0
                for (sample in samples) {
                    sum += sample.toDouble() * sample
                    bytes.putShort(sample)
                }
                pcm.write(bytes.array())
                val db = 20 * log10(maxOf(sqrt(sum / samples.size) / 32768.0, 1e-6))
                end = detector.frame(db.toFloat(), samples)
                val reason = end
                if (reason != null) {
                    audio.stop()
                    val stop = SystemClock.elapsedRealtime() - start
                    val recording = GrindingRecording(start, startAt, detector.lastVoiceFrame?.let { frameEnds[it] },
                        stop, reason, detector.endRule)
                    return GrindingCapture(if (detector.hasSpeech) pcm.toByteArray() else null, recording)
                }
            }
            return null
        } finally {
            try {
                if (audio.recordingState == AudioRecord.RECORDSTATE_RECORDING) audio.stop()
            } finally {
                audio.release()
            }
        }
    }
}
