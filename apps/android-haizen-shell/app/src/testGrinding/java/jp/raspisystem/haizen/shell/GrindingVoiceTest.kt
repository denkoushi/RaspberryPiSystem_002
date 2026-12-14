package jp.raspisystem.haizen.shell

import jp.raspisystem.haizen.shell.GrindingSpeechDetector.End
import jp.raspisystem.haizen.shell.GrindingVoiceState.Gesture
import jp.raspisystem.haizen.shell.GrindingVoiceState.Phase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CompletableFuture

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

    private fun question(decide: () -> CompletableFuture<Boolean>) =
        GrindingSpeechDetector(2_000, 700, object : GrindingTurn {
            override fun voice(samples: ShortArray) = samples[0] != 0.toShort()
            override fun complete() = decide()
        })

    private fun GrindingSpeechDetector.feed(ms: Int, voice: Boolean = false) {
        val samples = ShortArray(320) { if (voice) 400 else 0 }
        repeat(ms / 20) { assertNull(frame(if (voice) -38f else -55f, samples)) }
    }

    @Test fun unfinishedOpeningSurvivesDecember12PauseThenStopsAfterTheQuestion() {
        for ((opening, pause) in listOf(300 to 1200, 500 to 1500)) {
            var checks = 0
            val detector = question { CompletableFuture.completedFuture(++checks == 2) }
            detector.feed(320)
            detector.feed(opening, true)
            detector.feed(pause)
            detector.feed(1400, true)
            detector.feed(220)
            assertEquals(End.SILENCE, detector.frame(-55f, ShortArray(320)))
            assertEquals(320 + opening + pause + 1400, detector.lastVoiceMs)
            assertEquals(2, checks)
        }
    }

    @Test fun completeShortQuestionStopsAt240msButAnUnfinishedOneKeepsListening() {
        for (complete in listOf(true, false)) {
            val detector = question { CompletableFuture.completedFuture(complete) }
            detector.feed(320)
            detector.feed(1400, true)
            detector.feed(if (complete) 220 else 1980)
            assertEquals(End.SILENCE, detector.frame(-55f, ShortArray(320)))
            assertEquals(1720, detector.lastVoiceMs)
        }
    }

    @Test fun resumedVoiceInvalidatesPendingCompletion() {
        val pending = CompletableFuture<Boolean>()
        var first = true
        val detector = question { if (first) pending else CompletableFuture.completedFuture(false) }
        detector.feed(400, true)
        detector.feed(300)
        detector.feed(100, true)
        first = false
        pending.complete(true)
        detector.feed(1500)
    }

    @Test fun failedInferenceUsesVolumeHistoryAndConfiguredWait() {
        val detector = question { CompletableFuture<Boolean>().apply { completeExceptionally(Exception()) } }
        detector.feed(320)
        detector.feed(1600, true)
        detector.feed(680)
        assertEquals(End.SILENCE, detector.frame(-55f, ShortArray(320)))
        assertEquals(1920, detector.lastVoiceMs)
    }

    @Test fun smartTurnInputMatchesWhisperFeatureExtractorWithNormalization() {
        val clip = FloatArray(128000)
        repeat(21000) { clip[98000 + it] = (it * 73 % 511 - 255) / 512f }
        val mel = grindingWhisperFeatures(clip)
        assertEquals(1.09323f, mel[0], 0.001f)
        assertEquals(1.39574f, mel[47 * 800 + 612], 0.001f)
        assertEquals(1.47526f, mel[76 * 800 + 700], 0.001f)
        assertEquals(-0.27504f, mel.last(), 0.001f)
    }
}
