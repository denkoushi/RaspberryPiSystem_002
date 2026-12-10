package jp.raspisystem.haizen.shell

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.sin

internal enum class GrindingSound(private val gain: Double, private val square: Boolean, private vararg val tones: Tone) {
    ARRIVAL(0.15, false, Tone(1760, 0, 100)),
    COMPLETE(0.15, false, Tone(1320, 0, 90), Tone(1760, 120, 140)),
    UNDO(0.15, false, Tone(1760, 0, 90), Tone(1175, 120, 140)),
    READ(0.08, false, Tone(1568, 0, 50)),
    QUEUED(0.08, false, Tone(880, 0, 70)),
    ERROR(0.15, true, Tone(262, 0, 450));

    data class Tone(val hz: Int, val startMs: Int, val durationMs: Int)
    val durationMs = tones.maxOf { it.startMs + it.durationMs }

    val samples by lazy {
        ShortArray(durationMs * 48).also { pcm ->
            for (tone in tones) {
                for (sample in 0 until tone.durationMs * 48) {
                    val sine = sin(2 * PI * tone.hz * sample / 48_000)
                    val signal = if (square) (if (sine >= 0) 1.0 else -1.0) else sine
                    pcm[tone.startMs * 48 + sample] = (signal * gain * Short.MAX_VALUE).toInt().toShort()
                }
            }
        }
    }
}

internal class GrindingBeeper {
    private val audio = Executors.newSingleThreadExecutor()

    fun play(sound: GrindingSound) {
        audio.execute {
            try {
                val track = AudioTrack.Builder()
                    .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(48_000).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setBufferSizeInBytes(sound.samples.size * 2)
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .build()
                try {
                    track.write(sound.samples, 0, sound.samples.size)
                    track.play()
                    Thread.sleep(sound.durationMs + 30L)
                } finally {
                    track.release()
                }
            } catch (_: IllegalArgumentException) {
                // Sound output is unavailable on this device.
            } catch (_: IllegalStateException) {
                // A disconnected audio output can invalidate the track.
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
    }

    fun close() {
        audio.shutdownNow()
    }
}
