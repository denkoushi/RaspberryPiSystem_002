package jp.raspisystem.haizen.shell

internal class GrindingVoiceState {
    enum class Gesture { WAKE, START, CANCEL, CANCEL_AUTO, IGNORE }
    enum class Phase { READY, RECORDING, TRANSCRIBING, WAITING }

    var phase = Phase.READY
        private set
    val busy get() = phase != Phase.READY
    private var wasNear = false
    private var wokeAt: Long? = null

    fun woke(now: Long) { wokeAt = now }

    fun proximity(
        near: Boolean, now: Long, asleep: Boolean, blocked: Boolean,
        autoCancellable: Boolean = false, autoChecking: Boolean = false
    ): Gesture {
        val covered = near && !wasNear
        wasNear = near
        return when {
            !covered -> Gesture.IGNORE
            asleep -> Gesture.WAKE
            autoCancellable -> Gesture.CANCEL_AUTO // A cancel must never be swallowed by the wake guard.
            blocked || wokeAt?.let { now - it < 1_000 } == true -> Gesture.IGNORE
            autoChecking -> Gesture.IGNORE
            busy -> Gesture.CANCEL
            else -> Gesture.START
        }
    }

    fun start() { phase = Phase.RECORDING }
    fun recorded(hasSpeech: Boolean) {
        phase = if (hasSpeech) Phase.TRANSCRIBING else Phase.READY
    }
    fun transcribed(hasText: Boolean) {
        phase = if (hasText) Phase.WAITING else Phase.READY
    }
    fun finish() { phase = Phase.READY }
}

private const val KANJI_DIGITS = "〇一二三四五六七八九"

// "五百八十一" -> "581"; a run without 十百千 is read digit by digit ("三〇五" -> "305").
private fun kanjiNumber(run: String): String {
    if (run.none { it in "十百千" }) return run.map { if (it == '零') '0' else '0' + KANJI_DIGITS.indexOf(it) }.joinToString("")
    var total = 0
    var digit = -1
    for (ch in run) {
        val unit = when (ch) { '十' -> 10; '百' -> 100; '千' -> 1000; else -> 0 }
        if (unit == 0) digit = if (ch == '零') 0 else KANJI_DIGITS.indexOf(ch)
        else { total += (if (digit < 0) 1 else digit) * unit; digit = -1 }
    }
    return (total + maxOf(digit, 0)).toString()
}

/** Returns the one candidate whose resource code is spoken in [text]; null when none or several match. */
internal fun grindingPickByVoice(text: String, candidates: List<GrindingCandidate>): GrindingCandidate? {
    val ascii = Regex("[〇零一二三四五六七八九十百千]+").replace(text) { kanjiNumber(it.value) }
        .map { if (it in '０'..'９') '0' + (it - '０') else it }.joinToString("")
    val spoken = Regex("[0-9]+").findAll(ascii).map { it.value }.toList()
    // Digits read one by one ("5 8 1") are also tried as one number.
    val joined = Regex("[0-9]+(?:[\\s　、・,]+[0-9]+)+").findAll(ascii).map { it.value.filter(Char::isDigit) }.toList()
    val runs = spoken + joined
    val matches = candidates.filter { candidate ->
        val code = candidate.resourceCd.trimStart('0')
        candidate.resourceCd.isNotEmpty() && runs.any { it == candidate.resourceCd || it.trimStart('0') == code }
    }
    return matches.singleOrNull()
}

internal fun grindingFirstSentence(reply: String): String {
    val marker = Regex("^\\s*(#+|-|\\d+\\.)\\s+")
    val text = reply.lines().joinToString("\n") { it.replace(marker, "") }
        .replace("*", "").replace("`", "").trimStart()
    val end = text.indexOfFirst { it in "。！？!?\r\n" }
    return (if (end >= 0) text.substring(0, end) else text).trim()
}

internal fun interface GrindingTurn {
    // A 20 ms read may not complete another 32 ms Silero window.
    fun probability(samples: ShortArray): Float?
}

internal class GrindingSpeechDetector(
    private val shortSpeechSilenceMs: Int = 1_000,
    private val endSilenceMs: Int = 400,
    private var turn: GrindingTurn? = null,
    private val voiceThreshold: Float = 0.5f,
    initialFallback: String? = null,
    private val inferenceFailed: (Throwable) -> Unit = {}
) {
    enum class End { SILENCE, LIMIT, NO_SPEECH }

    private val levels = ArrayList<Float>()
    private var above = 0
    private var floor = 0f
    private var volumeStart = -1
    private var volumeLast = 0
    private var voicedWindows = 0
    private var windowEnd = 0
    private var speechStart = 0
    private var spokenMs = 0
    private var lastVoice = 0
    var fallbackReason = initialFallback
        private set
    /** Which rule ended the recording, e.g. silero_short_wait when speech under 1.5 s waited the long silence. */
    var endRule: String? = null
        private set
    val lastVoiceFrame get() = if (!hasSpeech) null else (if (usingSilero) lastVoice else volumeLast) / 20 - 1
    val usingSilero get() = turn != null
    val hasSpeech get() = if (usingSilero) lastVoice > 0 else volumeStart >= 0

    fun frame(db: Float, samples: ShortArray? = null): End? {
        // Keep the original detector warm in case inference fails mid-question.
        levels.add(db)
        val now = levels.size * 20
        updateVolume(db, now)
        val model = turn
        if (model != null) {
            val score = runCatching { model.probability(requireNotNull(samples)) }.getOrElse {
                turn = null
                fallbackReason = "inference_failed"
                inferenceFailed(it)
                if (lastVoice > 0) {
                    volumeStart = if (volumeStart < 0) speechStart else minOf(volumeStart, speechStart)
                    volumeLast = maxOf(volumeLast, lastVoice)
                }
                null
            }
            if (score != null) {
                windowEnd += 32
                voicedWindows = if (score >= voiceThreshold) voicedWindows + 1 else 0
                if (voicedWindows > 0 && (hasSpeech || voicedWindows >= 2)) {
                    if (!hasSpeech) speechStart = windowEnd - 64
                    spokenMs += if (hasSpeech) 32 else 64 // Include both onset windows once.
                    lastVoice = now
                }
            }
        }
        if (usingSilero && !hasSpeech && now >= 6_000 && volumeStart >= 0) {
            turn = null
            fallbackReason = "volume_only_speech"
        }
        if (!usingSilero && hasSpeech) {
            val short = volumeLast - volumeStart < 1_500
            if (now - volumeLast >= if (short) shortSpeechSilenceMs else 1_000) {
                endRule = if (short) "volume_short_wait" else "volume_end_wait"
                return End.SILENCE
            }
        }
        val short = spokenMs < 1_500
        return when {
            now >= 15_000 -> End.LIMIT.also { endRule = "limit" }
            !hasSpeech && now >= 6_000 -> End.NO_SPEECH.also { endRule = "no_speech" }
            usingSilero && hasSpeech && now - lastVoice >= (if (short) shortSpeechSilenceMs else endSilenceMs) ->
                End.SILENCE.also { endRule = if (short) "silero_short_wait" else "silero_end_wait" }
            else -> null
        }
    }

    private fun updateVolume(db: Float, now: Int) {
        if (levels.size < 16) return
        // Skip the first 100 ms and freeze the 15th percentile at speech onset.
        if (volumeStart < 0) {
            val sorted = levels.subList(5, levels.size).sorted()
            floor = sorted[sorted.size * 15 / 100]
        }
        val voice = db > floor + 10
        above = if (voice) above + 1 else 0
        if (above >= 3 && volumeStart < 0) volumeStart = now - 60
        if (voice) volumeLast = now
    }
}

internal data class GrindingRecording(
    val start: Long,
    val recordStartAt: String,
    val lastVoiceMs: Long?,
    val recordStopMs: Long,
    val end: GrindingSpeechDetector.End,
    val endRule: String?
)

internal class GrindingVoiceTiming(val utteranceId: String) {
    var recording: GrindingRecording? = null
    var consultationId: String? = null
    @Volatile var transcribeSendMs: Long? = null
    @Volatile var transcribeDoneMs: Long? = null
    @Volatile var chatSendMs: Long? = null
    @Volatile var answerReceivedMs: Long? = null
    @Volatile var lateAnswerReceivedMs: Long? = null

    fun elapsed(now: Long) = now - requireNotNull(recording).start

    fun chatTiming() = with(requireNotNull(recording)) {
        mapOf(
            "utteranceId" to utteranceId,
            "speechEndToSendMs" to (requireNotNull(chatSendMs) - (lastVoiceMs ?: recordStopMs)),
            "transcribeMs" to (requireNotNull(transcribeDoneMs) - requireNotNull(transcribeSendMs))
        )
    }

    fun marks(outcome: String, ttsStartMs: Long?, lateTtsStartMs: Long? = null) = with(requireNotNull(recording)) {
        mapOf(
            "recordStartAt" to recordStartAt, "lastVoiceMs" to lastVoiceMs,
            "recordStopMs" to recordStopMs, "transcribeSendMs" to transcribeSendMs,
            "transcribeDoneMs" to transcribeDoneMs, "chatSendMs" to chatSendMs,
            "answerReceivedMs" to answerReceivedMs, "ttsStartMs" to ttsStartMs,
            "lateAnswerReceivedMs" to lateAnswerReceivedMs, "lateTtsStartMs" to lateTtsStartMs,
            "endReason" to end.name, "endRule" to endRule, "outcome" to outcome
        )
    }
}
