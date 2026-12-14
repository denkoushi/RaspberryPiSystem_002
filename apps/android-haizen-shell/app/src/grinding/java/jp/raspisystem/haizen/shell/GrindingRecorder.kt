package jp.raspisystem.haizen.shell

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.log10
import kotlin.math.sqrt

internal class GrindingRecording(val wav: ByteArray, val speechEndElapsedMs: Long)

internal class GrindingRecorder(
    private val shortSpeechSilenceMs: Int = 1_000,
    private val silenceMs: Int = 1_000,
    private val turn: GrindingTurn? = null,
    private val done: (Result<GrindingRecording?>) -> Unit
) : Thread() {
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
        if (!cancelled) done(result)
    }

    @SuppressLint("MissingPermission") // The activity checks permission before starting this worker.
    private fun record(): GrindingRecording? {
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val capacity = AudioRecord.getMinBufferSize(RATE, channel, format)
        val samples = ShortArray(RATE / 50)
        val audio = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, channel, format,
            maxOf(capacity, if (turn == null) samples.size * 2 * 8 else RATE * 2))
        try {
            if (cancelled) return null
            audio.startRecording()
            val started = SystemClock.elapsedRealtime()
            val pcm = ByteArrayOutputStream()
            val bytes = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
            val detector = GrindingSpeechDetector(shortSpeechSilenceMs, silenceMs, turn)
            while (!cancelled) {
                var read = 0
                while (!cancelled && read < samples.size) {
                    val count = audio.read(samples, read, samples.size - read)
                    check(count > 0)
                    read += count
                }
                if (cancelled) return null
                bytes.clear()
                var sum = 0.0
                for (sample in samples) {
                    sum += sample.toDouble() * sample
                    bytes.putShort(sample)
                }
                pcm.write(bytes.array())
                val db = 20 * log10(maxOf(sqrt(sum / samples.size) / 32768.0, 1e-6))
                if (detector.frame(db.toFloat(), samples) != null) {
                    if (!detector.hasSpeech) return null
                    return GrindingRecording(wav(pcm.toByteArray()), started + detector.lastVoiceMs)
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

    private fun wav(pcm: ByteArray): ByteArray = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
        .put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVEfmt ".toByteArray())
        .putInt(16).putShort(1).putShort(1).putInt(RATE).putInt(RATE * 2).putShort(2).putShort(16)
        .put("data".toByteArray()).putInt(pcm.size).put(pcm).array()

    private companion object { const val RATE = 16_000 }
}
