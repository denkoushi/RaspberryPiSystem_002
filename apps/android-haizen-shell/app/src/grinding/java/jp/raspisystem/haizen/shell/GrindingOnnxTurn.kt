package jp.raspisystem.haizen.shell

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.res.AssetManager
import java.nio.FloatBuffer

internal class GrindingVadWindow {
    // One Silero window plus at most one 20 ms microphone read.
    private val audio = FloatArray(576 + 320)
    private val window = FloatArray(576)
    private var end = 64

    fun append(samples: ShortArray): FloatArray? {
        for (sample in samples) audio[end++] = sample / 32768f
        if (end < 576) return null
        audio.copyInto(window, endIndex = 576)
        audio.copyInto(audio, 0, 512, end) // Keep 64 context samples and the unfinished window.
        end -= 512
        return window
    }
}

internal class GrindingOnnxTurn private constructor(private val model: OrtSession) : GrindingTurn {
    // Only immutable model sessions are shared across recordings. Load off the UI thread.
    companion object {
        private val env by lazy { OrtEnvironment.getEnvironment() }
        @Volatile private var session: OrtSession? = null

        fun readyTurn(): GrindingOnnxTurn? = session?.let { GrindingOnnxTurn(it) }

        @Synchronized fun preload(assets: AssetManager): OrtSession = session ?: OrtSession.SessionOptions().use {
            it.setIntraOpNumThreads(1)
            env.createSession(assets.open("silero_vad.onnx").use { stream -> stream.readBytes() }, it)
        }.also { session = it }

        private fun tensor(data: FloatArray, vararg shape: Long) = OnnxTensor.createTensor(env, FloatBuffer.wrap(data), shape)
        private fun probability(result: OrtSession.Result) =
            (result[0] as OnnxTensor).floatBuffer.get().also { check(it in 0f..1f) }
    }

    private val audio = GrindingVadWindow()
    private val state = FloatArray(256)

    override fun probability(samples: ShortArray): Float? {
        val window = audio.append(samples) ?: return null
        tensor(window, 1, 576).use { input ->
            tensor(state, 2, 1, 128).use { memory ->
                OnnxTensor.createTensor(env, 16_000L).use { rate ->
                    model.run(mapOf("input" to input, "state" to memory, "sr" to rate)).use {
                        (it[1] as OnnxTensor).floatBuffer.get(state)
                        return probability(it)
                    }
                }
            }
        }
    }
}
