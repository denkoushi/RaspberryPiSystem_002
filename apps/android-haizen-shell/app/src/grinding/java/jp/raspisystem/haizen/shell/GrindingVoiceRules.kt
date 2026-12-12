package jp.raspisystem.haizen.shell

internal class GrindingVoiceState {
    enum class Gesture { WAKE, START, CANCEL, IGNORE }
    enum class Phase { READY, RECORDING, TRANSCRIBING, WAITING }

    var phase = Phase.READY
        private set
    val busy get() = phase != Phase.READY
    private var wasNear = false
    private var wokeAt: Long? = null

    fun woke(now: Long) { wokeAt = now }

    fun proximity(near: Boolean, now: Long, asleep: Boolean, blocked: Boolean): Gesture {
        val covered = near && !wasNear
        wasNear = near
        return when {
            !covered -> Gesture.IGNORE
            asleep -> Gesture.WAKE
            blocked || wokeAt?.let { now - it < 1_000 } == true -> Gesture.IGNORE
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
