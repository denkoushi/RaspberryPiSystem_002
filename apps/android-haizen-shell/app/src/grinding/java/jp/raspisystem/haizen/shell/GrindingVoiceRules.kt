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

    val messages = mutableListOf<Pair<Boolean, String>>() // true for the worker's question
    private var questionStart = 0
    private var previous: List<Pair<Boolean, String>>? = null
    var attempt = 0
        private set
    var resumed = false
        private set

    fun invalidate() { attempt++ }

    fun start() {
        invalidate()
        questionStart = messages.size
        resumed = false
        phase = Phase.RECORDING
    }

    fun resume(cancelRequest: () -> Unit, stopSpeech: () -> Unit) {
        invalidate()
        cancelRequest()
        stopSpeech()
        resumed = true
        phase = Phase.RECORDING
    }

    fun recorded(hasSpeech: Boolean) {
        phase = if (hasSpeech) Phase.TRANSCRIBING else Phase.READY
    }
    fun transcribed(hasText: Boolean) {
        if (resumed && hasText) {
            val current = messages.subList(questionStart, messages.size)
            if (previous == null && current.isNotEmpty()) previous = current.toList()
            current.clear()
        }
        phase = if (hasText) Phase.WAITING else Phase.READY
    }
    fun finish(failed: Boolean = false) {
        if (failed) previous?.let {
            messages.subList(questionStart, messages.size).clear()
            messages.addAll(it)
        }
        previous = null
        phase = Phase.READY
    }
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
    fun voice(samples: ShortArray): Boolean? // null until another 32 ms window is available
}

internal class GrindingSpeechDetector(
    private val shortSpeechSilenceMs: Int = 1_000,
    private val silenceMs: Int = 1_000,
    private var turn: GrindingTurn? = null
) {
    enum class End { SILENCE, LIMIT, NO_SPEECH, RESUMED }

    companion object {
        const val SPEECH_LIMIT_MS = 15_000
        const val LISTEN_LIMIT_MS = 15_000
        private const val AFTER_PLAYBACK_MS = 1_000
        // Match speech onset to catch short continuations before playback.
        private const val WAITING_RESUME_WINDOWS = 2
        // Reject our own speech leaking into the microphone during playback and for one second after.
        private const val PLAYBACK_RESUME_WINDOWS = 10
    }

    private val levels = ArrayList<Float>()
    private var above = 0
    private var quiet = 0
    private var floor = 0f
    private var speechStart = -1
    private var lastVoice = -1
    private var volumeSpeech = false
    private var voicedWindows = 0
    private var turnVoiceMs = 0
    var listening = false
        private set
    private var vadMs = 0
    private var segmentStartMs = 0
    private var sentAtMs = 0
    private var lastPlaybackMs: Int? = null
    private var cleanFromMs = 0
    private var resumeStartMs = 0
    var keepMs = 0
        private set
    var elapsedMs = 0
        private set
    val hasSpeech get() = if (turn == null) volumeSpeech else turnVoiceMs > 0
    val lastVoiceMs get() = if (turn == null) (lastVoice + 1) * 20 else turnVoiceMs

    fun frame(db: Float, samples: ShortArray? = null, beep: Boolean = false, speaking: Boolean = false): End? {
        elapsedMs += 20
        val now = elapsedMs
        var waitEnd: End? = null
        if (listening) {
            if (speaking) {
                lastPlaybackMs = now
                cleanFromMs = now
            }
            if (now - sentAtMs >= LISTEN_LIMIT_MS || lastPlaybackMs?.let { now - it >= AFTER_PLAYBACK_MS } == true) {
                waitEnd = End.LIMIT
            }
            if (beep) return waitEnd // Skip inference only. PCM starts at the cut, including the beep.
        }
        val fallback = if (listening) null else volumeFrame(db)
        val model = turn ?: return fallback
        vadMs += 20
        val voice = runCatching { model.voice(requireNotNull(samples)) }.getOrElse {
            turn = null
            return if (listening) End.LIMIT else fallback
        }
        if (voice != null) voicedWindows = if (voice) voicedWindows + 1 else 0
        if (listening) {
            // During playback keep only the voiced run, including one that straddles the end of TTS.
            if (voice == true && voicedWindows == 1) {
                val windowStart = now - vadMs % 32 - 32 // 20 ms reads can run ahead of the last complete window.
                segmentStartMs = maxOf(sentAtMs, windowStart)
                resumeStartMs = if (speaking) segmentStartMs else cleanFromMs
            }
            val requiredWindows = if (lastPlaybackMs == null) WAITING_RESUME_WINDOWS else PLAYBACK_RESUME_WINDOWS
            if (voicedWindows < requiredWindows) return waitEnd
            keepMs = now - resumeStartMs
            listening = false
            turnVoiceMs = now
            return End.RESUMED
        }
        if (voice == true && (hasSpeech || voicedWindows >= 2)) turnVoiceMs = now
        val limit = limit()
        if (!hasSpeech) return limit
        if (limit != null || now - turnVoiceMs >= silenceMs) {
            listening = true
            voicedWindows = 0
            sentAtMs = now
            lastPlaybackMs = null
            cleanFromMs = now
            return limit ?: End.SILENCE
        }
        return null
    }

    private fun volumeFrame(db: Float): End? {
        if (!volumeSpeech && elapsedMs <= 6_000) levels.add(db)
        if (elapsedMs >= 320) {
            // Skip the first 100 ms and estimate the floor from the 15th percentile.
            // The floor is fixed once speech is detected, so long speech cannot raise it.
            if (!volumeSpeech && elapsedMs <= 6_000) {
                val sorted = levels.subList(5, levels.size).sorted()
                floor = sorted[sorted.size * 15 / 100]
            }
            val voice = db > floor + 10
            above = if (voice) above + 1 else 0
            quiet = if (voice) 0 else quiet + 1
            if (above >= 3 && !volumeSpeech) {
                volumeSpeech = true
                speechStart = elapsedMs / 20 - 3
            }
            if (voice) lastVoice = elapsedMs / 20 - 1
            val spokenMs = (lastVoice - speechStart + 1) * 20
            val silenceMs = if (spokenMs < 1_500) shortSpeechSilenceMs else silenceMs
            if (volumeSpeech && quiet * 20 >= silenceMs) return End.SILENCE
        }
        return limit(volumeSpeech)
    }

    private fun limit(detected: Boolean = hasSpeech) = when {
        elapsedMs - segmentStartMs >= SPEECH_LIMIT_MS -> End.LIMIT
        !detected && elapsedMs - segmentStartMs >= 6_000 -> End.NO_SPEECH
        else -> null
    }
}
