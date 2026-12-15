package jp.raspisystem.haizen.shell

import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.Build
import android.os.SystemClock
import android.util.Log
import java.io.File

internal object GrindingOpusEncoder {
    // The recorder supplies 20 ms frames of mono PCM16.
    private const val FRAME_BYTES = GRINDING_SAMPLE_RATE / 50 * 2

    fun encode(pcm: ByteArray, cacheDir: File): ByteArray? {
        val start = SystemClock.elapsedRealtime()
        try {
            // MediaMuxer supports Opus in WebM from API 29.
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || pcm.isEmpty()) return null
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, GRINDING_SAMPLE_RATE, 1)
                .apply { setInteger(MediaFormat.KEY_BIT_RATE, 48_000) }
            val name = MediaCodecList(MediaCodecList.REGULAR_CODECS).findEncoderForFormat(format) ?: return null
            val file = File.createTempFile("grinding-", ".webm", cacheDir)
            try {
                writeWebm(file, name, format, pcm)
                return file.readBytes().takeIf { it.isNotEmpty() }
            } finally {
                file.delete()
            }
        } catch (_: Exception) {
            return null
        } finally {
            Log.i("GrindingOpusEncoder", "encodeMs=${SystemClock.elapsedRealtime() - start}")
        }
    }

    private fun writeWebm(file: File, name: String, format: MediaFormat, pcm: ByteArray) {
        val codec = MediaCodec.createByCodecName(name)
        try {
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            val muxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM)
            try {
                encodeFrames(codec, muxer, pcm)
                muxer.stop()
            } finally {
                muxer.release()
            }
        } finally {
            codec.release()
        }
    }

    private fun encodeFrames(codec: MediaCodec, muxer: MediaMuxer, pcm: ByteArray) {
        val info = MediaCodec.BufferInfo()
        var offset = 0
        var inputDone = false
        var track = -1
        var wroteAudio = false
        val deadline = SystemClock.elapsedRealtime() + 1_000
        while (SystemClock.elapsedRealtime() < deadline) {
            val input = if (inputDone) -1 else codec.dequeueInputBuffer(0)
            if (input >= 0) {
                val size = minOf(FRAME_BYTES, pcm.size - offset)
                val timeUs = offset / 2 * 1_000_000L / GRINDING_SAMPLE_RATE
                checkNotNull(codec.getInputBuffer(input)).put(pcm, offset, size)
                offset += size
                inputDone = offset == pcm.size
                val flags = if (inputDone) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0
                codec.queueInputBuffer(input, 0, size, timeUs, flags)
            }

            // Wait for output only when we cannot feed another frame immediately.
            val output = codec.dequeueOutputBuffer(info, if (input >= 0) 0L else 10_000L)
            if (output == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                val encoded = codec.outputFormat
                check(encoded.containsKey("csd-0"))
                track = muxer.addTrack(encoded)
                muxer.start()
            } else if (output >= 0) {
                try {
                    if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                        check(track >= 0)
                        muxer.writeSampleData(track, checkNotNull(codec.getOutputBuffer(output)), info)
                        wroteAudio = true
                    }
                } finally {
                    codec.releaseOutputBuffer(output, false)
                }
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                    check(wroteAudio)
                    return
                }
            }
        }
        error("Opus encoding timed out")
    }
}
