package jp.raspisystem.haizen.shell

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.res.AssetManager
import edu.emory.mathcs.jtransforms.fft.FloatFFT_1D
import java.nio.FloatBuffer
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import kotlin.math.*

internal class GrindingOnnxTurn(private val assets: AssetManager, private val worker: ExecutorService) : GrindingTurn {
    // Only immutable model sessions are shared across recordings. Load off the UI thread.
    companion object {
        private val env by lazy { OrtEnvironment.getEnvironment() }
        private val sessions = mutableMapOf<String, OrtSession>()

        @Synchronized private fun session(assets: AssetManager, name: String) = sessions.getOrPut(name) {
            val bytes = assets.open(name).use { it.readBytes() }
            OrtSession.SessionOptions().use {
                it.setIntraOpNumThreads(1)
                env.createSession(bytes, it)
            }
        }

        // Called once from a worker so the first question does not stall the microphone thread.
        fun preload(assets: AssetManager) {
            session(assets, "silero_vad.onnx")
            session(assets, "smart-turn-v3.2-cpu.onnx")
        }

        private fun tensor(data: FloatArray, vararg shape: Long) = OnnxTensor.createTensor(env, FloatBuffer.wrap(data), shape)
        private fun probability(result: OrtSession.Result) =
            (result[0] as OnnxTensor).floatBuffer.get().also { check(it in 0f..1f) }
    }

    private val vad by lazy {
        val model = session(assets, "silero_vad.onnx")
        session(assets, "smart-turn-v3.2-cpu.onnx") // fall back immediately if either asset is missing
        model
    }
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

    override fun complete(): Future<Boolean> {
        val clip = FloatArray(8 * 16_000)
        val length = min(end - 64, clip.size)
        audio.copyInto(clip, clip.size - length, end - length, end)
        return worker.submit<Boolean> {
            val model = session(assets, "smart-turn-v3.2-cpu.onnx")
            tensor(grindingWhisperFeatures(clip), 1, 80, 800).use { input ->
                model.run(mapOf("input_features" to input)).use { probability(it) > 0.5f }
            }
        }
    }
}

// Smart Turn uses Whisper's normalized, centered 400-point STFT and 80 Slaney mel bands.
internal fun grindingWhisperFeatures(clip: FloatArray): FloatArray {
    val mean = clip.average()
    val scale = sqrt(clip.sumOf { (it - mean) * (it - mean) } / clip.size + 1e-7)
    for (i in clip.indices) clip[i] = ((clip[i] - mean) / scale).toFloat()
    val edges = DoubleArray(82) {
        val mel = it * (15 + 27 * ln(8.0) / ln(6.4)) / 81
        if (mel < 15) mel * 1000 / 15 else 1000 * 6.4.pow((mel - 15) / 27)
    }
    val weights = Array(80) { band ->
        val left = edges[band]
        val center = edges[band + 1]
        val right = edges[band + 2]
        FloatArray(201) {
            val hz = it * 40
            val slope = min((hz - left) / (center - left), (right - hz) / (right - center))
            (max(0.0, slope) * 2 / (right - left)).toFloat()
        }
    }
    val hann = FloatArray(400) { (0.5 - 0.5 * cos(2 * PI * it / 400)).toFloat() }
    val fft = FloatFFT_1D(400)
    val frame = FloatArray(800)
    val features = FloatArray(80 * 800)
    for (t in 0 until 800) {
        for (i in hann.indices) {
            val index = abs(t * 160 + i - 200)
            frame[i] = hann[i] * clip[if (index < clip.size) index else 2 * clip.size - 2 - index]
        }
        fft.realForwardFull(frame)
        for (k in 0..200) frame[k] = frame[2 * k] * frame[2 * k] + frame[2 * k + 1] * frame[2 * k + 1]
        for (b in weights.indices) {
            var power = 0f
            for (k in (edges[b] / 40).toInt()..(edges[b + 2] / 40).toInt()) power += weights[b][k] * frame[k]
            features[b * 800 + t] = log10(max(1e-10f, power))
        }
    }
    val floor = features.max() - 8f
    for (i in features.indices) features[i] = (max(floor, features[i]) + 4f) / 4f
    return features
}
