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
    (60_000L - (now - sentAt)).coerceAtLeast(0L)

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
    private val timeout = Runnable { finishAnswer("時間がかかっています。画面で確かめてください", readAll = true) }
    var waitingForAnswer = false
        private set
    @Volatile private var timing: GrindingVoiceTiming? = null
    private lateinit var api: GrindingApi
    private var utterance: String? = null
    private var ready = false
    private var closed = false
    var foreground = false

    private val tts: TextToSpeech = TextToSpeech(context.applicationContext) { status ->
        main.post { if (!closed && status == TextToSpeech.SUCCESS) prepareSpeech() }
    }

    fun showStatus(status: String) = screen.showVoice(messages, status, state.phase == GrindingVoiceState.Phase.RECORDING)

    fun start(key: String) {
        stopWaiting()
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
        if (!state.busy && !waitingForAnswer) return
        stopWaiting()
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
        val current = attempt
        request({
            val sentAt = SystemClock.elapsedRealtime()
            trace.chatSendMs = trace.elapsed(sentAt)
            main.post {
                if (current == attempt) main.postDelayed(timeout, grindingAnswerRemainingMs(sentAt, SystemClock.elapsedRealtime()))
            }
            val reply = api.chatReply(id, question, voice = true, alternatives = alternatives, timing = trace)
            trace.answerReceivedMs = trace.elapsed(SystemClock.elapsedRealtime())
            sentAt to reply
        }) { (sentAt, reply) ->
            consultationUsedAt = SystemClock.elapsedRealtime()
            if (grindingAnswerRemainingMs(sentAt, consultationUsedAt) == 0L) {
                timeout.run()
                return@request
            }
            if (reply.message.isBlank()) {
                report("not_spoken")
                end("送れませんでした")
                return@request
            }
            waitingForAnswer = reply.pendingAnswerId != null
            say(reply.message, trace.utteranceId)
            reply.pendingAnswerId?.let { pollAnswer(current, api, id, it, sentAt) }
        }
    }

    private fun pollAnswer(current: Int, client: GrindingApi, id: String, pendingId: String, sentAt: Long) {
        if (current != attempt || !waitingForAnswer) return
        val now = SystemClock.elapsedRealtime()
        val remaining = grindingAnswerRemainingMs(sentAt, now)
        if (remaining == 0L) {
            timeout.run()
            return
        }
        // Fast failures and new questions share the same twelve GETs per rolling minute.
        while (answerRequests.isNotEmpty() && now - answerRequests.first >= 60_000L) answerRequests.removeFirst()
        if (answerRequests.size >= 12) {
            main.postDelayed({ pollAnswer(current, client, id, pendingId, sentAt) },
                answerRequests.first + 60_000L - now)
            return
        }
        answerRequests.addLast(now)
        poll = worker.submit {
            if (current != attempt) return@submit
            val answer = runCatching { client.voiceAnswer(id, pendingId, remaining) }.getOrNull()
            main.post {
                if (current != attempt || !waitingForAnswer) return@post
                if (grindingAnswerRemainingMs(sentAt, SystemClock.elapsedRealtime()) == 0L) {
                    timeout.run()
                    return@post
                }
                when (answer) {
                    is GrindingVoiceAnswer.Answer -> finishAnswer(answer.message)
                    GrindingVoiceAnswer.Unavailable -> finishAnswer("答えを受け取れませんでした")
                    GrindingVoiceAnswer.Pending -> pollAnswer(current, client, id, pendingId, sentAt)
                    null -> main.postDelayed({ pollAnswer(current, client, id, pendingId, sentAt) }, 1_000L)
                }
            }
        }
    }

    private fun stopWaiting() {
        main.removeCallbacks(timeout)
        waitingForAnswer = false
        poll?.cancel(true)
        poll = null
    }

    private fun finishAnswer(message: String, readAll: Boolean = false) {
        ++attempt
        stopWaiting()
        // A timeout can also precede the initial chat response.
        if (state.busy) report("error")
        say(message, UUID.randomUUID().toString(), readAll)
    }

    private fun say(message: String, speechId: String, readAll: Boolean = false) {
        messages.add(false to message)
        end("")
        val sentence = if (readAll) message else grindingFirstSentence(message)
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
        val trace = timing ?: return
        if (speechId != null && speechId != trace.utteranceId) return
        timing = null
        val id = trace.consultationId
        val start = started?.let(trace::elapsed)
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

    private fun end(status: String) {
        if (!waitingForAnswer) main.removeCallbacks(timeout)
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

    fun clear() {
        stopWaiting()
        report("cancelled")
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
        worker.shutdown()
    }

    private companion object { const val CONSULTATION_REUSE_MS = 10 * 60 * 1000L }
}
