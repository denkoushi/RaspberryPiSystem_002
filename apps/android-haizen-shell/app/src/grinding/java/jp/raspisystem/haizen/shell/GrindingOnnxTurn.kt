package jp.raspisystem.haizen.shell

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.res.AssetManager
import java.nio.FloatBuffer

internal class GrindingOnnxTurn(private val assets: AssetManager) : GrindingTurn {
    // Only immutable model sessions are shared across recordings. Load off the UI thread.
    companion object {
        private val env by lazy { OrtEnvironment.getEnvironment() }
        private var session: OrtSession? = null

        @Synchronized fun preload(assets: AssetManager): OrtSession = session ?: OrtSession.SessionOptions().use {
            it.setIntraOpNumThreads(1)
            env.createSession(assets.open("silero_vad.onnx").use { stream -> stream.readBytes() }, it)
        }.also { session = it }

        private fun tensor(data: FloatArray, vararg shape: Long) = OnnxTensor.createTensor(env, FloatBuffer.wrap(data), shape)
        private fun probability(result: OrtSession.Result) =
            (result[0] as OnnxTensor).floatBuffer.get().also { check(it in 0f..1f) }
    }

    private val vad by lazy { preload(assets) }
    private val audio = FloatArray(15 * 16_000 + 64) // leading zero context for the first Silero window
    private val state = FloatArray(256)
    private var end = 64
    private var next = 0

    override fun voice(samples: ShortArray): Boolean? {
        for (sample in samples) audio[end++] = sample / 32768f
        if (end < next + 576) return null
        val model = vad
        val window = audio.copyOfRange(next, next + 576)
        next += 512 // 64 samples of context, 512 new
        tensor(window, 1, 576).use { input ->
            tensor(state, 2, 1, 128).use { memory ->
                OnnxTensor.createTensor(env, 16_000L).use { rate ->
                    model.run(mapOf("input" to input, "state" to memory, "sr" to rate)).use {
                        (it[1] as OnnxTensor).floatBuffer.get(state)
                        return probability(it) >= 0.5f
                    }
                }
            }
        }
    }
}
