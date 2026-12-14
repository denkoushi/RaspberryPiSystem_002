package jp.raspisystem.haizen.shell

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.SystemClock
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.log10
import kotlin.math.sqrt

internal class GrindingRecording(val wav: ByteArray, val speechEndElapsedMs: Long)

internal class GrindingPcm {
    private companion object {
        const val BYTES_PER_MS = 32
        // The API accepts 2 MB including the WAV header. Reserve room for the next 20 ms read.
        const val FRAME_BYTES = 20 * BYTES_PER_MS
        const val MAX_BYTES = 2_000_000 - 44
    }

    // The wait can include playback that will be discarded before the next send.
    private val data = ByteBuffer.allocate(MAX_BYTES + GrindingSpeechDetector.LISTEN_LIMIT_MS * BYTES_PER_MS)
        .order(ByteOrder.LITTLE_ENDIAN)
    private var cut = 0
    val full get() = data.position() + FRAME_BYTES > MAX_BYTES

    fun append(sample: Short) { data.putShort(sample) }

    fun snapshot(): ByteArray {
        cut = data.position()
        return data.array().copyOf(cut)
    }

    fun resume(keepMs: Int): Boolean {
        val bytes = keepMs * BYTES_PER_MS
        if (cut + bytes + FRAME_BYTES > MAX_BYTES) return false // Keep the last request if the full question cannot fit.
        data.array().copyInto(data.array(), cut, data.position() - bytes, data.position())
        data.position(cut + bytes)
        return true
    }
}

internal class GrindingRecorder(
    private val shortSpeechSilenceMs: Int = 1_000,
    private val silenceMs: Int = 1_000,
    private val turn: GrindingTurn? = null,
    private val onResume: () -> Unit = {},
    private val done: (Result<GrindingRecording?>) -> Unit
) : Thread() {
    @Volatile private var cancelled = false

    @Volatile private var beepUntil = Long.MAX_VALUE
    @Volatile var speaking = false
    private var sent = false

    fun beepStarted() {
        beepUntil = SystemClock.elapsedRealtime() + GrindingSound.VOICE_END.durationMs + 70
    }

    fun cancel() {
        cancelled = true
        interrupt()
    }

    override fun run() {
        val result = runCatching {
            sleep(120) // Let the opening beep finish before sampling the microphone.
            // Let the previous recorder release its session before opening another, off the UI thread.
            synchronized(microphone) { if (cancelled) null else record() }
        }
        if (!cancelled && !sent) done(result)
    }

    @SuppressLint("MissingPermission") // The activity checks permission before starting this worker.
    private fun record(): GrindingRecording? {
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val capacity = AudioRecord.getMinBufferSize(RATE, channel, format)
        val samples = ShortArray(RATE / 50)
        val audio = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, channel, format,
            maxOf(capacity, if (turn == null) samples.size * 2 * 8 else RATE * 2))
        var echo: AcousticEchoCanceler? = null
        try {
            if (cancelled) return null
            if (turn != null) {
                echo = runCatching {
                    if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(audio.audioSessionId) else null
                }.getOrNull()
                runCatching { echo?.enabled = true }
            }
            audio.startRecording()
            val started = SystemClock.elapsedRealtime()
            val pcm = GrindingPcm()
            val detector = GrindingSpeechDetector(shortSpeechSilenceMs, silenceMs, turn)
            while (!cancelled) {
                var read = 0
                while (!cancelled && read < samples.size) {
                    val count = audio.read(samples, read, samples.size - read)
                    check(count > 0)
                    read += count
                }
                if (cancelled) return null
                var sum = 0.0
                for (sample in samples) {
                    sum += sample.toDouble() * sample
                    pcm.append(sample)
                }
                val db = 20 * log10(maxOf(sqrt(sum / samples.size) / 32768.0, 1e-6))
                val event = detector.frame(db.toFloat(), samples, started + detector.elapsedMs < beepUntil, speaking)
                when {
                    event == GrindingSpeechDetector.End.RESUMED -> {
                        if (!pcm.resume(detector.keepMs)) return null
                        sent = false
                        onResume()
                    }
                    event != null || (!sent && pcm.full) -> {
                        if (sent || !detector.hasSpeech) return null
                        val recording = GrindingRecording(wav(pcm.snapshot()), started + detector.lastVoiceMs)
                        if (!detector.listening || pcm.full) return recording
                        sent = true
                        beepUntil = Long.MAX_VALUE
                        done(Result.success(recording))
                    }
                }
            }
            return null
        } finally {
            try {
                if (audio.recordingState == AudioRecord.RECORDSTATE_RECORDING) audio.stop()
            } finally {
                runCatching { echo?.release() }
                audio.release()
            }
        }
    }

    private fun wav(pcm: ByteArray): ByteArray = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
        .put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVEfmt ".toByteArray())
        .putInt(16).putShort(1).putShort(1).putInt(RATE).putInt(RATE * 2).putShort(2).putShort(16)
        .put("data".toByteArray()).putInt(pcm.size).put(pcm).array()

    private companion object {
        const val RATE = 16_000
        val microphone = Any()
    }
}
