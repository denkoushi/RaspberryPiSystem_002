package jp.raspisystem.haizen.shell

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import java.util.ArrayDeque
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Future

internal fun grindingAnswerRemainingMs(sentAt: Long, now: Long): Long =
    (10 * 60_000L - (now - sentAt)).coerceAtLeast(0L)

internal fun grindingPollRemainingMs(pendingId: String, activeId: String?, sentAt: Long, now: Long): Long? =
    if (pendingId == activeId) grindingAnswerRemainingMs(sentAt, now) else null

internal fun grindingReplySpeech(message: String, pendingAnswerId: String?): String =
    if (pendingAnswerId != null) message else grindingFirstSentence(message)

internal fun grindingAnswerSpeechDeferred(phase: GrindingVoiceState.Phase, foreground: Boolean): Boolean =
    foreground && phase == GrindingVoiceState.Phase.RECORDING

internal class GrindingVoiceChat(
    context: Context,
    private val main: Handler,
    private val screen: GrindingScreen,
    private val beeper: GrindingBeeper,
    private val finished: () -> Unit
) {
    val state = GrindingVoiceState()
    private val worker = Executors.newCachedThreadPool() // A cancelled request must not delay the next question.
    private val cacheDir = context.applicationContext.cacheDir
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
    @Volatile private var attempt = 0
    private val answerRequests = ArrayDeque<Long>()
    private var poll: Future<*>? = null
    private val timeout = Runnable { finishAnswer("答えを受け取れませんでした", received = false) }
    @Volatile private var pendingAnswerId: String? = null
    val waitingForAnswer get() = pendingAnswerId != null
    private var deferredSpeech: String? = null
    private var deferredSpeechId: String? = null
    // The question whose real answer arrives after "調べます"; its marks are sent again with the late times.
    @Volatile private var late: GrindingLateMarks? = null
    private var voiceStatus = ""
    @Volatile private var timing: GrindingVoiceTiming? = null
    private lateinit var api: GrindingApi
    private var utterance: String? = null
    private var ready = false
    private var closed = false
    var foreground = false

    private val tts: TextToSpeech = TextToSpeech(context.applicationContext) { status ->
        main.post { if (!closed && status == TextToSpeech.SUCCESS) prepareSpeech() }
    }

    fun showStatus(status: String) {
        voiceStatus = status
        screen.showVoice(messages, status, state.phase == GrindingVoiceState.Phase.RECORDING)
    }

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
        val client = GrindingApi(key)
        api = client
        timing = GrindingVoiceTiming(UUID.randomUUID().toString())
        recorder = GrindingRecorder(detector) { result ->
            main.post { if (id == attempt) recorded(result) }
        }.also { it.start() }
        worker.execute { runCatching { client.warmUpSpeech() } }
    }

    val speaking get() = utterance != null

    fun cancel() {
        if (!state.busy) return
        stopSpeech()
        report("cancelled")
        ++attempt
        recorder?.cancel()
        recorder = null
        if (foreground) beeper.play(GrindingSound.UNDO)
        end("取りやめました")
    }

    private fun recorded(result: Result<GrindingCapture?>) {
        recorder = null
        if (result.isFailure) {
            report("error")
            state.recorded(false)
            beeper.play(GrindingSound.ERROR)
            end("マイクを使えませんでした")
            return
        }
        beeper.play(GrindingSound.VOICE_END)
        val trace = requireNotNull(timing)
        val capture = result.getOrNull()
        trace.recording = capture?.recording
        trace.consultationId = consultationId?.takeIf { SystemClock.elapsedRealtime() - consultationUsedAt < CONSULTATION_REUSE_MS }
        val pcm = capture?.pcm
        state.recorded(pcm != null)
        if (pcm == null) {
            report("not_spoken")
            end("聞き取れませんでした")
            return
        }
        showStatus("文字にしています")
        speakDeferredAnswer()
        val client = api
        request({
            val wav = checkNotNull(capture.wav)
            val webm = GrindingOpusEncoder.encode(pcm, cacheDir)
            trace.transcribeSendMs = trace.elapsed(SystemClock.elapsedRealtime())
            client.transcribe(wav, capture.recording.endRule, trace.utteranceId, webm).also {
                trace.transcribeDoneMs = trace.elapsed(SystemClock.elapsedRealtime())
            }
        }) { transcript ->
            state.transcribed(transcript.text.isNotBlank())
            if (transcript.text.isBlank()) {
                report("not_spoken")
                end("聞き取れませんでした")
            } else ask(client, transcript.text, transcript.alternatives)
        }
    }

    private fun ask(api: GrindingApi, question: String, alternatives: List<GrindingSpeechAlternative>) {
        messages.add(true to question)
        showStatus("調べています")
        val id = consultationId?.takeIf { SystemClock.elapsedRealtime() - consultationUsedAt < CONSULTATION_REUSE_MS }
        timing?.consultationId = id
        if (id != null) ask(api, id, question, alternatives)
        else request(api::createConsultation) { created ->
            consultationId = created
            consultationUsedAt = SystemClock.elapsedRealtime()
            ask(api, created, question, alternatives)
        }
    }

    private fun ask(api: GrindingApi, id: String, question: String, alternatives: List<GrindingSpeechAlternative>) {
        val trace = requireNotNull(timing)
        trace.consultationId = id
        // Only dispatching another chat supersedes the previous answer.
        stopWaiting()
        late = null
        request({
            val sentAt = SystemClock.elapsedRealtime()
            trace.chatSendMs = trace.elapsed(sentAt)
            val reply = api.chatReply(id, question, voice = true, alternatives = alternatives, timing = trace)
            trace.answerReceivedMs = trace.elapsed(SystemClock.elapsedRealtime())
            sentAt to reply
        }) { (sentAt, reply) ->
            consultationUsedAt = SystemClock.elapsedRealtime()
            if (reply.message.isBlank()) {
                report("not_spoken")
                end("送れませんでした")
                return@request
            }
            pendingAnswerId = reply.pendingAnswerId
            if (reply.pendingAnswerId != null) late = GrindingLateMarks(trace)
            messages.add(false to reply.message)
            end("")
            speak(grindingReplySpeech(reply.message, reply.pendingAnswerId), trace.utteranceId)
            reply.pendingAnswerId?.let {
                main.postDelayed(timeout, grindingAnswerRemainingMs(sentAt, SystemClock.elapsedRealtime()))
                pollAnswer(api, id, it, sentAt)
            }
        }
    }

    private fun pollAnswer(client: GrindingApi, id: String, pendingId: String, sentAt: Long) {
        val now = SystemClock.elapsedRealtime()
        val remaining = grindingPollRemainingMs(pendingId, pendingAnswerId, sentAt, now) ?: return
        if (remaining == 0L) {
            timeout.run()
            return
        }
        // Fast failures and new questions share the same twelve GETs per rolling minute.
        while (answerRequests.isNotEmpty() && now - answerRequests.first >= 60_000L) answerRequests.removeFirst()
        if (answerRequests.size >= 12) {
            main.postDelayed({ pollAnswer(client, id, pendingId, sentAt) },
                answerRequests.first + 60_000L - now)
            return
        }
        answerRequests.addLast(now)
        poll = worker.submit {
            if (pendingId != pendingAnswerId) return@submit
            val answer = runCatching { client.voiceAnswer(id, pendingId, remaining) }.getOrNull()
            main.post {
                val left = grindingPollRemainingMs(pendingId, pendingAnswerId, sentAt, SystemClock.elapsedRealtime()) ?: return@post
                if (left == 0L) {
                    timeout.run()
                    return@post
                }
                when (answer) {
                    is GrindingVoiceAnswer.Answer -> finishAnswer(answer.message)
                    GrindingVoiceAnswer.Unavailable -> finishAnswer("答えを受け取れませんでした")
                    GrindingVoiceAnswer.Pending -> pollAnswer(client, id, pendingId, sentAt)
                    null -> main.postDelayed({ pollAnswer(client, id, pendingId, sentAt) }, 1_000L)
                }
            }
        }
    }

    private fun stopWaiting() {
        main.removeCallbacks(timeout)
        pendingAnswerId = null
        poll?.cancel(true)
        poll = null
    }

    private fun finishAnswer(message: String, received: Boolean = true) {
        stopWaiting()
        messages.add(false to message)
        // A newer recording or transcription owns the current phase and status.
        showStatus(if (state.busy) voiceStatus else "")
        val sentence = grindingReplySpeech(message, null)
        val speechId = UUID.randomUUID().toString()
        late?.let {
            if (received) {
                it.trace.lateAnswerReceivedMs = it.trace.elapsed(SystemClock.elapsedRealtime())
                it.speechId = speechId
            } else late = null
        }
        if (grindingAnswerSpeechDeferred(state.phase, foreground)) {
            deferredSpeech = sentence
            deferredSpeechId = speechId
        } else speak(sentence, speechId)
        finished()
    }

    private fun speakDeferredAnswer() {
        val sentence = deferredSpeech ?: return
        deferredSpeech = null
        speak(sentence, deferredSpeechId ?: UUID.randomUUID().toString())
        deferredSpeechId = null
    }

    private fun speak(sentence: String, speechId: String) {
        if (foreground && ready && sentence.isNotBlank()) {
            val previous = utterance
            utterance = speechId
            if (tts.speak(sentence, TextToSpeech.QUEUE_ADD, null, speechId) != TextToSpeech.SUCCESS) {
                report("error", speechId)
                utterance = previous
            }
        } else report("not_spoken", speechId)
    }

    private fun <T> request(call: () -> T, onSuccess: (T) -> Unit) {
        val id = attempt
        worker.execute {
            val result = runCatching(call)
            main.post {
                if (id == attempt) result.fold(onSuccess) {
                    report("error")
                    end("送れませんでした")
                }
            }
        }
    }

    // The TTS callback can race with cancellation on the main thread.
    @Synchronized
    private fun report(outcome: String, speechId: String? = null, started: Long? = null) {
        late?.let { if (speechId != null && it.speechId == speechId) return reportLate(it, outcome, started) }
        val trace = timing ?: return
        if (speechId != null && speechId != trace.utteranceId) return
        timing = null
        val id = trace.consultationId
        val start = started?.let(trace::elapsed)
        late?.takeIf { it.trace === trace }?.let {
            it.outcome = outcome
            it.ttsStartMs = start
        }
        val marks = trace.recording?.let { trace.marks(outcome, start) }
        if (marks == null) {
            Log.i("GrindingVoiceChat", "utteranceId=${trace.utteranceId} outcome=$outcome marks=$marks")
            return
        }
        val client = api
        val delay = start?.let { it - requireNotNull(trace.answerReceivedMs) }
        worker.execute {
            runCatching { client.voiceTiming(id, trace.utteranceId, marks, delay) }.onFailure {
                Log.w("GrindingVoiceChat", "voice timing failed utteranceId=${trace.utteranceId} marks=$marks")
            }
        }
    }

    // Sends the question's marks again under the same utteranceId; the API keeps the latest copy.
    private fun reportLate(pending: GrindingLateMarks, outcome: String, started: Long?) {
        late = null
        val trace = pending.trace
        val first = pending.outcome ?: return
        if (trace.recording == null) return
        val marks = trace.marks(first, pending.ttsStartMs, started?.takeIf { outcome == "spoken" }?.let(trace::elapsed))
        val client = api
        worker.execute {
            runCatching { client.voiceTiming(trace.consultationId, trace.utteranceId, marks, null) }.onFailure {
                Log.w("GrindingVoiceChat", "late voice timing failed utteranceId=${trace.utteranceId} marks=$marks")
            }
        }
    }

    private fun end(status: String) {
        state.finish()
        showStatus(status)
        speakDeferredAnswer()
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
            override fun onStart(id: String) {
                report("spoken", id, SystemClock.elapsedRealtime())
                highlight(id, true)
            }
            override fun onDone(id: String) = finishSpeech(id, "not_spoken")
            override fun onError(id: String) = finishSpeech(id, "error")
            override fun onStop(id: String, interrupted: Boolean) = finishSpeech(id, "cancelled")

            private fun finishSpeech(id: String, outcome: String) {
                report(outcome, id)
                highlight(id, false)
            }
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
        if (utterance != null) report("cancelled")
        utterance = null
        if (ready) tts.stop()
        screen.highlightVoice("")
    }

    fun clear(forScan: Boolean = false) {
        if (!forScan) {
            stopWaiting()
            late = null
        }
        report("cancelled")
        ++attempt
        recorder?.cancel()
        recorder = null
        state.finish()
        stopSpeech()
        if (forScan && (waitingForAnswer || deferredSpeech != null)) {
            speakDeferredAnswer()
        } else {
            deferredSpeech = null
            deferredSpeechId = null
            messages.clear()
        }
        screen.hideVoice()
    }

    fun close() {
        closed = true
        clear()
        tts.shutdown()
        worker.shutdown()
    }

    private companion object { const val CONSULTATION_REUSE_MS = 10 * 60 * 1000L }
}

private class GrindingLateMarks(val trace: GrindingVoiceTiming) {
    @Volatile var outcome: String? = null
    @Volatile var ttsStartMs: Long? = null
    @Volatile var speechId: String? = null
}
