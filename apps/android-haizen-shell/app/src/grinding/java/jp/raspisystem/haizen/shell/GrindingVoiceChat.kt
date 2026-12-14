package jp.raspisystem.haizen.shell

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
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
    private val assets = context.applicationContext.assets.also { assets ->
        worker.execute { runCatching { GrindingOnnxTurn.preload(assets) } } // missing VAD: volume fallback
    }
    private val messages get() = state.messages
    private var consultationId: String? = null
    private var consultationUsedAt = 0L
    private var recorder: GrindingRecorder? = null
    private var pending: GrindingApi? = null
    private var utterance: String? = null
    private var ready = false
    private var closed = false
    var foreground = false

    private val tts: TextToSpeech = TextToSpeech(context.applicationContext) { status ->
        main.post { if (!closed && status == TextToSpeech.SUCCESS) prepareSpeech() }
    }

    fun showStatus(status: String) = screen.showVoice(messages, status, state.phase == GrindingVoiceState.Phase.RECORDING)

    fun start(key: String) {
        stopRecorder()
        stopSpeech()
        state.start()
        showStatus("聞いています")
        beeper.play(GrindingSound.READ)
        lateinit var current: GrindingRecorder
        current = GrindingRecorder(
            shortSpeechSilenceMs = BuildConfig.GRINDING_QUESTION_START_SILENCE_MS,
            silenceMs = BuildConfig.GRINDING_QUESTION_END_SILENCE_MS,
            turn = GrindingOnnxTurn(assets),
            onResume = {
                main.post {
                    if (recorder === current) {
                        state.resume(::cancelRequest, ::stopSpeech)
                        showStatus("聞いています")
                    }
                }
            }
        ) { result ->
            main.post { if (recorder === current) recorded(key, result) }
        }
        recorder = current
        current.start()
    }

    val speaking get() = utterance != null

    private fun stopRecorder() {
        recorder?.cancel()
        recorder = null
    }

    private fun cancelRequest() {
        pending?.cancel(worker)
        pending = null
    }

    fun cancel() {
        stopRecorder()
        if (!state.busy) return
        state.invalidate()
        cancelRequest()
        if (foreground) beeper.play(GrindingSound.UNDO)
        end("取りやめました")
    }

    private fun recorded(key: String, result: Result<GrindingRecording?>) {
        if (result.isFailure) {
            state.recorded(false)
            beeper.play(GrindingSound.ERROR)
            end("マイクを使えませんでした")
            return
        }
        beeper.play(GrindingSound.VOICE_END)
        recorder?.beepStarted()
        val wav = result.getOrNull()?.wav
        state.recorded(wav != null)
        if (wav == null) {
            end("聞き取れませんでした")
            return
        }
        showStatus("文字にしています")
        val api = GrindingApi(key)
        pending = api
        val resumed = state.resumed
        request({ api.transcribe(wav, resumed) }) { transcript ->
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
        val resumed = state.resumed
        request({
            if (resumed) runCatching { api.cancelConsultation(id) }
            api.chat(id, question, voice = true, alternatives = alternatives)
        }) { reply ->
            consultationUsedAt = SystemClock.elapsedRealtime()
            messages.add(false to reply)
            val sentence = grindingFirstSentence(reply)
            if (foreground && ready && sentence.isNotBlank()) {
                val speechId = state.attempt.toString()
                utterance = speechId
                recorder?.speaking = true
                if (tts.speak(sentence, TextToSpeech.QUEUE_FLUSH, null, speechId) != TextToSpeech.SUCCESS) stopSpeech()
            }
            end("")
        }
    }

    private fun <T> request(call: () -> T, onSuccess: (T) -> Unit) {
        val id = state.attempt
        worker.execute {
            val result = runCatching(call)
            main.post {
                if (id == state.attempt) result.fold(onSuccess) { end("送れませんでした") }
            }
        }
    }

    private fun end(status: String) {
        pending = null
        if (!speaking) stopRecorder()
        state.finish(failed = status.isNotEmpty())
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
                    recorder?.speaking = false
                    finished()
                }
            }
        }
    }

    fun stopSpeech() {
        recorder?.speaking = false
        utterance = null
        if (ready) tts.stop()
        screen.highlightVoice("")
    }

    fun clear() {
        stopRecorder()
        state.invalidate()
        cancelRequest()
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
