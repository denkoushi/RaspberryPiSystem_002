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
            blocked || wokeAt?.let { now - it < 1_000 } == true -> Gesture.IGNORE
            autoCancellable -> Gesture.CANCEL_AUTO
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

/** Returns the one candidate whose resource code is spoken in [text]; null when none or several match. */
internal fun grindingPickByVoice(text: String, candidates: List<GrindingCandidate>): GrindingCandidate? {
    val ascii = text.map { ch ->
        when (ch) {
            in '０'..'９' -> '0' + (ch - '０')
            '零' -> '0'
            else -> KANJI_DIGITS.indexOf(ch).let { if (it >= 0) '0' + it else ch }
        }
    }.joinToString("")
    val runs = Regex("[0-9]+").findAll(ascii).map { it.value }.toList()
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

internal class GrindingSpeechDetector {
    enum class End { SILENCE, LIMIT, NO_SPEECH }

    private val levels = ArrayList<Float>()
    private var above = 0
    private var quiet = 0
    private var floor = 0f
    var hasSpeech = false
        private set

    fun frame(db: Float): End? {
        levels.add(db)
        if (levels.size >= 16) {
            // Skip the first 100 ms and estimate the floor from the 15th percentile.
            // The floor is fixed once speech is detected, so long speech cannot raise it.
            if (!hasSpeech) {
                val sorted = levels.subList(5, levels.size).sorted()
                floor = sorted[sorted.size * 15 / 100]
            }
            val voice = db > floor + 10
            above = if (voice) above + 1 else 0
            quiet = if (voice) 0 else quiet + 1
            if (above >= 3) hasSpeech = true
            if (hasSpeech && quiet * 20 >= 1_000) return End.SILENCE
        }
        return when {
            levels.size * 20 >= 15_000 -> End.LIMIT
            !hasSpeech && levels.size * 20 >= 6_000 -> End.NO_SPEECH
            else -> null
        }
    }
}
