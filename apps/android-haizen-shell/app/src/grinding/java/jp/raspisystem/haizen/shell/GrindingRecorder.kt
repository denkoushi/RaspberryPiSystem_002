package jp.raspisystem.haizen.shell

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.log10
import kotlin.math.sqrt

internal class GrindingRecorder(
    private val turn: GrindingTurn? = null,
    private val done: (Result<ByteArray?>) -> Unit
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
    private fun record(): ByteArray? {
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val capacity = AudioRecord.getMinBufferSize(RATE, channel, format)
        val samples = ShortArray(RATE / 50)
        val audio = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, channel, format,
            maxOf(capacity, samples.size * 2 * 8))
        try {
            if (cancelled) return null
            audio.startRecording()
            val pcm = ByteArrayOutputStream()
            val bytes = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
            val detector = if (turn == null) GrindingSpeechDetector() else GrindingSpeechDetector(
                BuildConfig.GRINDING_QUESTION_START_SILENCE_MS,
                BuildConfig.GRINDING_QUESTION_END_SILENCE_MS,
                turn
            )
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
                val end = detector.frame(db.toFloat(), samples)
                if (end != null) {
                    if (turn != null) {
                        val method = if (detector.usingSilero) "silero" else "volume"
                        Log.i("GrindingRecorder", "question detector=$method end=$end")
                    }
                    return if (detector.hasSpeech) wav(pcm.toByteArray()) else null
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
