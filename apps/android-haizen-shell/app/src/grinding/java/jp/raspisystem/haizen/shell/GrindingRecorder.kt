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
    private val data = ByteBuffer.allocate(15_000 * 32).order(ByteOrder.LITTLE_ENDIAN)
    private var cut = 0

    fun append(sample: Short) { data.putShort(sample) }

    fun snapshot(): ByteArray {
        cut = data.position()
        return data.array().copyOf(cut)
    }

    fun resume(keepMs: Int) {
        val bytes = keepMs * 32 // 16 kHz mono, two bytes per sample
        data.array().copyInto(data.array(), cut, data.position() - bytes, data.position())
        data.position(cut + bytes)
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
                when (event) {
                    null -> continue
                    GrindingSpeechDetector.End.RESUMED -> {
                        pcm.resume(detector.keepMs)
                        sent = false
                        onResume()
                    }
                    else -> {
                        if (sent || !detector.hasSpeech) return null
                        val recording = GrindingRecording(wav(pcm.snapshot()), started + detector.lastVoiceMs)
                        if (!detector.listening) return recording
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
