package jp.raspisystem.haizen.shell

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import java.util.Locale
import java.util.concurrent.Executors

internal class GrindingVoiceChat(
    context: Context,
    private val main: Handler,
    private val screen: GrindingScreen,
    private val beeper: GrindingBeeper,
    private val finished: () -> Unit
) {
    val state = GrindingVoiceState()
    private val worker = Executors.newCachedThreadPool() // A cancelled request must not delay the next question.
    private val assets = context.applicationContext.assets
    @Volatile private var loadFailed = false
    private var retried = false

    init { preload() }

    private fun preload() {
        worker.execute {
            runCatching { GrindingOnnxTurn.preload(assets) }.onFailure {
                loadFailed = true
                Log.w("GrindingVoiceChat", "Silero preload failed: $it", it)
            }
        }
    }

    private val messages = mutableListOf<Pair<Boolean, String>>() // true for the worker's question
    private var consultationId: String? = null
    private var consultationUsedAt = 0L
    private var recorder: GrindingRecorder? = null
    private var attempt = 0
    private var utterance: String? = null
    private var ready = false
    private var closed = false
    var foreground = false

    private val tts: TextToSpeech = TextToSpeech(context.applicationContext) { status ->
        main.post { if (!closed && status == TextToSpeech.SUCCESS) prepareSpeech() }
    }

    fun showStatus(status: String) = screen.showVoice(messages, status, state.phase == GrindingVoiceState.Phase.RECORDING)

    fun start(key: String) {
        stopSpeech()
        val id = ++attempt
        state.start()
        showStatus("聞いています")
        beeper.play(GrindingSound.READ)
        // Fix the detector for this question without waiting for the model.
        val turn = GrindingOnnxTurn.readyTurn()
        val reason = when {
            turn != null -> null
            loadFailed -> "preload_failed"
            else -> "preload_pending"
        }
        if (reason != null) {
            Log.i("GrindingVoiceChat", "question detector=volume fallback=$reason")
            if (loadFailed && !retried) {
                retried = true
                loadFailed = false
                preload()
            }
        }
        val detector = GrindingSpeechDetector(
            BuildConfig.GRINDING_QUESTION_START_SILENCE_MS,
            BuildConfig.GRINDING_QUESTION_END_SILENCE_MS,
            turn, BuildConfig.GRINDING_QUESTION_VOICE_THRESHOLD, reason
        ) { Log.w("GrindingVoiceChat", "Silero inference failed: $it", it) }
        recorder = GrindingRecorder(detector) { result ->
            main.post { if (id == attempt) recorded(key, result, detector.endRule) }
        }.also { it.start() }
    }

    val speaking get() = utterance != null

    fun cancel() {
        if (!state.busy) return
        ++attempt
        recorder?.cancel()
        recorder = null
        if (foreground) beeper.play(GrindingSound.UNDO)
        end("取りやめました")
    }

    private fun recorded(key: String, result: Result<ByteArray?>, endRule: String?) {
        recorder = null
        if (result.isFailure) {
            state.recorded(false)
            beeper.play(GrindingSound.ERROR)
            end("マイクを使えませんでした")
            return
        }
        beeper.play(GrindingSound.VOICE_END)
        val wav = result.getOrNull()
        state.recorded(wav != null)
        if (wav == null) {
            end("聞き取れませんでした")
            return
        }
        showStatus("文字にしています")
        val api = GrindingApi(key)
        request({ api.transcribe(wav, endRule) }) { transcript ->
            state.transcribed(transcript.text.isNotBlank())
            if (transcript.text.isBlank()) end("聞き取れませんでした") else ask(api, transcript.text, transcript.alternatives)
        }
    }

    private fun ask(api: GrindingApi, question: String, alternatives: List<GrindingSpeechAlternative>) {
        messages.add(true to question)
        showStatus("調べています")
        val id = consultationId?.takeIf { SystemClock.elapsedRealtime() - consultationUsedAt < CONSULTATION_REUSE_MS }
        if (id != null) ask(api, id, question, alternatives)
        else request(api::createConsultation) { created ->
            consultationId = created
            consultationUsedAt = SystemClock.elapsedRealtime()
            ask(api, created, question, alternatives)
        }
    }

    private fun ask(api: GrindingApi, id: String, question: String, alternatives: List<GrindingSpeechAlternative>) {
        request({ api.chat(id, question, voice = true, alternatives = alternatives) }) { reply ->
            consultationUsedAt = SystemClock.elapsedRealtime()
            messages.add(false to reply)
            end("")
            val sentence = grindingFirstSentence(reply)
            if (foreground && ready && sentence.isNotBlank()) {
                val speechId = attempt.toString()
                utterance = speechId
                if (tts.speak(sentence, TextToSpeech.QUEUE_FLUSH, null, speechId) != TextToSpeech.SUCCESS) stopSpeech()
            }
        }
    }

    private fun <T> request(call: () -> T, onSuccess: (T) -> Unit) {
        val id = attempt
        worker.execute {
            val result = runCatching(call)
            main.post {
                if (id == attempt) result.fold(onSuccess) { end("送れませんでした") }
            }
        }
    }

    private fun end(status: String) {
        state.finish()
        showStatus(status)
        finished()
    }

    private fun prepareSpeech() {
        if (tts.setLanguage(Locale.JAPANESE) < 0) return
        val voice = tts.voice?.takeIf { !it.isNetworkConnectionRequired && it.locale.language == "ja" }
            ?: tts.voices?.firstOrNull { !it.isNetworkConnectionRequired && it.locale.language == "ja" }
            ?: return
        if (tts.setVoice(voice) != TextToSpeech.SUCCESS) return
        tts.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        ready = tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String) = highlight(id, true)
            override fun onDone(id: String) = highlight(id, false)
            override fun onError(id: String) = highlight(id, false)
        }) == TextToSpeech.SUCCESS
    }

    private fun highlight(id: String, enabled: Boolean) {
        main.post {
            if (id == utterance) {
                screen.highlightVoice(if (enabled) grindingFirstSentence(messages.last().second) else "")
                if (!enabled) {
                    utterance = null
                    finished()
                }
            }
        }
    }

    fun stopSpeech() {
        utterance = null
        if (ready) tts.stop()
        screen.highlightVoice("")
    }

    fun clear() {
        ++attempt
        recorder?.cancel()
        recorder = null
        state.finish()
        stopSpeech()
        messages.clear()
        screen.hideVoice()
    }

    fun close() {
        closed = true
        clear()
        tts.shutdown()
        worker.shutdownNow()
    }

    private companion object { const val CONSULTATION_REUSE_MS = 10 * 60 * 1000L }
}
