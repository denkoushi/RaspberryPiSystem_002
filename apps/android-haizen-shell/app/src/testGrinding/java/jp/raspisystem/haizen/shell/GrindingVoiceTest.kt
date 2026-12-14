package jp.raspisystem.haizen.shell

import jp.raspisystem.haizen.shell.GrindingSpeechDetector.End
import jp.raspisystem.haizen.shell.GrindingVoiceState.Gesture
import jp.raspisystem.haizen.shell.GrindingVoiceState.Phase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.Assert.assertArrayEquals

class GrindingVoiceTest {
    private val state = GrindingVoiceState()

    private fun cover(now: Long, asleep: Boolean = false, blocked: Boolean = false): Gesture {
        state.proximity(false, now, asleep, blocked)
        return state.proximity(true, now, asleep, blocked)
    }

    @Test fun wakeIgnoresHeldHandAndNewGesturesForOneSecond() {
        val idle = GrindingIdle(30_000)
        assertTrue(idle.sleepIfIdle(30_000))
        assertEquals(Gesture.WAKE, cover(30_001, asleep = idle.asleep, blocked = true))
        assertTrue(idle.wake(30_001))
        state.woke(30_001)
        assertEquals(Gesture.IGNORE, state.proximity(true, 30_500, idle.asleep, false))
        assertEquals(Gesture.IGNORE, cover(31_000))
        assertEquals(Gesture.IGNORE, state.proximity(true, 31_001, idle.asleep, false))
        assertEquals(Gesture.START, cover(31_001))
    }

    @Test fun brightGestureStartsOrCancelsRecordingUnlessASelectionIsUnderway() {
        assertEquals(Gesture.IGNORE, cover(100, blocked = true))
        assertEquals(Gesture.START, cover(200))
        state.start()
        assertTrue(state.busy)
        assertEquals(Gesture.IGNORE, state.proximity(true, 300, false, false))
        assertEquals(Gesture.CANCEL, cover(400))
        state.finish()
        assertFalse(state.busy)
        assertEquals(Gesture.START, cover(500))
    }

    @Test fun sendingCancelsOnGestureAndEmptyAudioOrTextReleasesTheScanner() {
        state.start()
        state.recorded(false)
        assertEquals(Phase.READY, state.phase)
        state.start()
        state.recorded(true)
        assertEquals(Phase.TRANSCRIBING, state.phase)
        assertEquals(Gesture.CANCEL, cover(100))
        state.transcribed(false)
        assertFalse(state.busy)
        state.start()
        state.recorded(true)
        state.transcribed(true)
        assertEquals(Phase.WAITING, state.phase)
        assertEquals(Gesture.CANCEL, cover(200))
        state.finish()
        assertFalse(state.busy)
    }

    @Test fun firstSentenceStopsAtEachDelimiterAndDropsMarkdown() {
        for (delimiter in "。！？!?\r\n") {
            assertEquals("今日は3件です", grindingFirstSentence(" 今日は3件です${delimiter}次の話です"))
        }
        assertEquals("研".repeat(80), grindingFirstSentence("研".repeat(80)))
        assertEquals("今日の件数", grindingFirstSentence("## 今日の件数。以上"))
        assertEquals("要点は3件です", grindingFirstSentence("**要点**は`3件`です。"))
        assertEquals("一番目", grindingFirstSentence("- 一番目\n- 二番目"))
        assertEquals("一番目", grindingFirstSentence("1. 一番目\n2. 二番目"))
        assertEquals("", grindingFirstSentence(" "))
    }

    @Test fun detectorRequiresThreeVoiceFramesAndOneContinuousSecondOfSilence() {
        val detector = GrindingSpeechDetector()
        repeat(16) { assertNull(detector.frame(-55f)) }
        repeat(10) { assertNull(detector.frame(-45f)) }
        assertFalse(detector.hasSpeech)
        repeat(2) { assertNull(detector.frame(-44f)) }
        assertFalse(detector.hasSpeech)
        assertNull(detector.frame(-44f))
        assertTrue(detector.hasSpeech)
        repeat(49) { assertNull(detector.frame(-55f)) }
        assertNull(detector.frame(-44f))
        repeat(49) { assertNull(detector.frame(-55f)) }
        assertEquals(End.SILENCE, detector.frame(-55f))
    }

    @Test fun detectorKeepsTheFloorFixedWhileSpeechContinues() {
        val detector = GrindingSpeechDetector()
        repeat(16) { assertNull(detector.frame(-55f)) }
        repeat(500) { assertNull(detector.frame(-38f)) }
        assertTrue(detector.hasSpeech)
    }

    @Test fun detectorHandlesSpeechFromTheStartOfRecording() {
        val detector = GrindingSpeechDetector()
        repeat(500) { i -> assertNull(detector.frame(if (i % 5 == 0) -55f else -38f)) }
        assertTrue(detector.hasSpeech)
    }

    // 12/12 14:15 and 14:17 JST: speech for the first second, then a pause; the recording ended at 1.98 s
    // with only the start of the question ("今日の研削" length) and never reached the business chat.
    @Test fun questionDetectorWaitsTwoSecondsAfterAShortStartBeforeEnding() {
        val question = GrindingSpeechDetector(shortSpeechSilenceMs = 2_000)
        val pick = GrindingSpeechDetector()
        repeat(16) { assertNull(question.frame(-55f)); assertNull(pick.frame(-55f)) }
        repeat(33) { assertNull(question.frame(-38f)); assertNull(pick.frame(-38f)) }
        repeat(49) { assertNull(question.frame(-55f)); assertNull(pick.frame(-55f)) }
        assertEquals(End.SILENCE, pick.frame(-55f)) // 99 frames = 1.98 s, as on the device.
        repeat(50) { assertNull(question.frame(-55f)) } // Still listening 1.5 s into the pause.
        repeat(60) { assertNull(question.frame(-38f)) } // The rest of the question.
        repeat(49) { assertNull(question.frame(-55f)) }
        assertEquals(End.SILENCE, question.frame(-55f)) // After a long enough question, 1 s ends it.
    }

    @Test fun questionDetectorEndsALongQuestionAfterItsEndSilenceWhilePicksKeepOneSecond() {
        val question = GrindingSpeechDetector(shortSpeechSilenceMs = 2_000, silenceMs = 700)
        val pick = GrindingSpeechDetector()
        repeat(16) { assertNull(question.frame(-55f)); assertNull(pick.frame(-55f)) }
        repeat(100) { assertNull(question.frame(-38f)); assertNull(pick.frame(-38f)) } // 2 s of speech.
        repeat(34) { assertNull(question.frame(-55f)); assertNull(pick.frame(-55f)) }
        assertEquals(End.SILENCE, question.frame(-55f)) // 0.7 s after the last word.
        repeat(15) { assertNull(pick.frame(-55f)) }
        assertEquals(End.SILENCE, pick.frame(-55f)) // A picked number still waits 1 s.
    }

    @Test fun grindingBuildUsesTheConfiguredQuestionSilences() {
        assertEquals(2_000, BuildConfig.GRINDING_QUESTION_START_SILENCE_MS)
        assertEquals(700, BuildConfig.GRINDING_QUESTION_END_SILENCE_MS)
    }

    @Test fun questionDetectorEndsAShortQuestionAfterTwoSecondsOfSilence() {
        val detector = GrindingSpeechDetector(shortSpeechSilenceMs = 2_000)
        repeat(16) { assertNull(detector.frame(-55f)) }
        repeat(40) { assertNull(detector.frame(-38f)) }
        repeat(99) { assertNull(detector.frame(-55f)) }
        assertEquals(End.SILENCE, detector.frame(-55f))
    }

    @Test fun detectorEndsAtSixSecondsWithoutSpeechAndFifteenWithSpeech() {
        val quiet = GrindingSpeechDetector()
        val speaking = GrindingSpeechDetector()
        repeat(299) { assertNull(quiet.frame(-55f)) }
        assertEquals(End.NO_SPEECH, quiet.frame(-55f))
        repeat(749) { i -> assertNull(speaking.frame(if (i % 20 < 5) -55f else -38f)) }
        assertTrue(speaking.hasSpeech)
        assertEquals(End.LIMIT, speaking.frame(-38f))
    }

    private fun question(): GrindingSpeechDetector {
        val window = GrindingVadWindow()
        return GrindingSpeechDetector(2_000, 700, GrindingTurn { samples ->
            window.append(samples)?.let { it.last() != 0f }
        })
    }

    private fun GrindingSpeechDetector.feed(
        ms: Int, voice: Boolean = false, beep: Boolean = false, speaking: Boolean = false, end: End? = null
    ) {
        val samples = ShortArray(320) { if (voice) 400 else 0 }
        repeat(ms / 20) { i ->
            assertEquals(if (i == ms / 20 - 1) end else null, frame(if (voice) -38f else -55f, samples, beep, speaking))
        }
    }

    private fun sentQuestion() = question().apply {
        state.start()
        feed(320, voice = true)
        feed(700, end = End.SILENCE)
        assertTrue(listening)
        state.recorded(true)
        state.transcribed(true)
        state.messages.add(true to "今日の研削")
        feed(220, voice = true, beep = true)
        feed(580) // VAD clock at 1600 ms, aligned with the next 32 ms window.
    }

    @Test fun twoVoiceWindowsWhileWaitingCancelTheOldAttemptAndResendTheQuestion() {
        val detector = sentQuestion()
        assertEquals(Phase.WAITING, state.phase)
        val old = state.attempt
        detector.feed(80, voice = true, end = End.RESUMED) // Two 32 ms windows on the 20 ms clock.
        var cancelled = false
        state.resume({ cancelled = true }, {})
        assertTrue(cancelled)
        assertEquals(Phase.RECORDING, state.phase)
        assertEquals(listOf(true to "今日の研削"), state.messages)
        detector.feed(700, end = End.SILENCE)
        state.recorded(true)
        assertTrue(state.resumed)
        assertEquals(Phase.TRANSCRIBING, state.phase)
        assertTrue(old != state.attempt)
    }

    @Test fun interruptionStopsPlaybackAndReplacesOnlyTheCurrentPair() {
        val previous = listOf(true to "前の質問", false to "前の回答")
        state.messages.addAll(previous)
        val detector = sentQuestion()
        state.messages.add(false to "最初の回答")
        state.finish()
        detector.feed(320, voice = true, speaking = true, end = End.RESUMED)
        assertEquals(320, detector.keepMs) // No pre-roll from playback.
        var stopped = false
        state.resume({}, { stopped = true })
        assertTrue(stopped)
        assertEquals(previous + listOf(true to "今日の研削", false to "最初の回答"), state.messages)
        detector.feed(700, end = End.SILENCE)
        state.recorded(true)
        state.transcribed(true)
        state.messages.add(true to "今日の研削の件数は")
        state.messages.add(false to "3件です")
        assertEquals(previous + listOf(true to "今日の研削の件数は", false to "3件です"), state.messages)
    }

    @Test fun failedReAskKeepsThePreviousQuestionAndAnswer() {
        sentQuestion()
        state.messages.add(false to "最初の回答")
        state.finish()
        val previous = state.messages.toList()
        state.resume({}, {})
        state.recorded(true)
        state.transcribed(false)
        state.finish(failed = true)
        assertEquals(previous, state.messages)
        state.resume({}, {})
        state.recorded(true)
        state.transcribed(true)
        state.messages.add(true to "新しい質問")
        assertEquals(listOf(true to "新しい質問"), state.messages)
        state.finish(failed = true)
        assertEquals(previous, state.messages)
    }

    @Test fun twoVoiceWindowsDuringPlaybackDoNotResume() {
        val detector = sentQuestion()
        detector.feed(80, voice = true, speaking = true)
        detector.feed(100, speaking = true)
        assertTrue(detector.listening)
    }

    @Test fun beepAndSeparateSingleWindowsDoNotResumeBeforeTheListeningLimit() {
        val detector = sentQuestion()
        detector.feed(400, voice = true, beep = true)
        detector.feed(40, voice = true)
        detector.feed(100)
        detector.feed(40, voice = true)
        detector.feed(1020 + 15_000 - detector.elapsedMs, end = End.LIMIT)
    }

    @Test fun resumedAudioIncludesTheVoiceThatStartedDuringTheBeep() {
        val detector = question()
        detector.feed(320, voice = true)
        detector.feed(700, end = End.SILENCE)
        val pcm = GrindingPcm()
        fun add(ms: Int, sample: Short) = repeat(ms * 16) { pcm.append(sample) }
        add(1020, 1)
        val first = pcm.snapshot()
        add(220, 2)
        detector.feed(220, voice = true, beep = true)
        add(40, 5)
        // 28 ms of the first 32 ms window were already buffered at the cut.
        detector.feed(40, voice = true, end = End.RESUMED)
        assertTrue(pcm.resume(detector.keepMs))
        val tail = GrindingPcm()
        repeat(220 * 16) { tail.append(2) }
        repeat(40 * 16) { tail.append(5) }
        assertArrayEquals(first + tail.snapshot(), pcm.snapshot())
    }

    @Test fun continuationWithinOneSecondOfPlaybackEndResumesWithoutReplayingTts() {
        val detector = sentQuestion()
        detector.feed(320, speaking = true)
        detector.feed(640)
        detector.feed(320, voice = true, end = End.RESUMED)
        assertEquals(960, detector.keepMs)
        val quiet = sentQuestion()
        quiet.feed(320, speaking = true)
        quiet.feed(1000, end = End.LIMIT)
    }

    @Test fun listeningAndResumedSpeechEachHaveTheirOwnFifteenSeconds() {
        val detector = sentQuestion()
        detector.feed(13_760)
        assertTrue(detector.elapsedMs > 15_000)
        detector.feed(80, voice = true, end = End.RESUMED)
        detector.feed(14_920, voice = true, end = End.LIMIT)
        assertTrue(detector.listening)
    }

    @Test fun repeatedInterruptionsCompactPlaybackAndKeepBothAudioBuffersBounded() {
        val detector = question()
        val pcm = GrindingPcm()
        fun add(ms: Int) = repeat(ms * 16) { pcm.append(1) }
        detector.feed(320, voice = true)
        add(320)
        repeat(61) { i ->
            detector.feed(700, end = End.SILENCE)
            add(700)
            assertEquals((i + 1) * 1020 * 32, pcm.snapshot().size)
            detector.feed(220, beep = true)
            detector.feed(13_060, speaking = true)
            detector.feed(320, voice = true, speaking = true, end = End.RESUMED)
            add(220 + 13_060 + 320)
            assertEquals(320, detector.keepMs)
            assertEquals(i < 60, pcm.resume(detector.keepMs))
        }
    }

    @Test fun failedInferenceUsesVolumeHistoryAndConfiguredWait() {
        var fail = false
        val detector = GrindingSpeechDetector(2_000, 700, GrindingTurn { if (fail) error("VAD") else false })
        detector.feed(320)
        detector.feed(1600, true)
        fail = true
        detector.feed(700, end = End.SILENCE)
        assertFalse(detector.listening)
        assertEquals(1920, detector.lastVoiceMs)
    }
}
