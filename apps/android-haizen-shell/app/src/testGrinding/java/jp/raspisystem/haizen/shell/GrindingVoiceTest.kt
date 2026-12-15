package jp.raspisystem.haizen.shell

import jp.raspisystem.haizen.shell.GrindingSpeechDetector.End
import jp.raspisystem.haizen.shell.GrindingVoiceState.Gesture
import jp.raspisystem.haizen.shell.GrindingVoiceState.Phase
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GrindingVoiceTest {
    private val state = GrindingVoiceState()

    @Test fun immediateReplyHasNoPendingAnswer() {
        val fields = mapOf("message" to "完了です。")
        assertEquals(GrindingChatReply("完了です。", null), grindingChatReply(fields::get))
    }

    @Test fun acknowledgementKeepsThePendingAnswerId() {
        val fields = mapOf("message" to "調べます。", "pendingAnswerId" to "answer-1")
        assertEquals(GrindingChatReply("調べます。", "answer-1"), grindingChatReply(fields::get))
    }

    @Test fun clarificationStillWorksWithBlankMessageAndPendingId() {
        val fields = mapOf("message" to " ", "clarificationMessage" to "どの工程ですか？", "pendingAnswerId" to "")
        assertEquals(GrindingChatReply("どの工程ですか？", null), grindingChatReply(fields::get))
    }

    @Test fun readyAnswerKeepsTheFullMessageForDisplay() {
        val fields = mapOf("status" to "ready", "message" to "完了です。残りはありません。")
        assertEquals(GrindingVoiceAnswer.Answer("完了です。残りはありません。"),
            grindingVoiceAnswer(200, fields::get))
    }

    @Test fun failedAnswerIsAlsoFinal() {
        val fields = mapOf("status" to "failed", "message" to "答えを用意できませんでした。")
        assertEquals(GrindingVoiceAnswer.Answer("答えを用意できませんでした。"),
            grindingVoiceAnswer(200, fields::get))
    }

    @Test fun noContentKeepsWaitingWithoutReadingABody() {
        assertEquals(GrindingVoiceAnswer.Pending, grindingVoiceAnswer(204) { error("no body") })
    }

    @Test fun notFoundStopsWaitingWithoutReadingABody() {
        assertEquals(GrindingVoiceAnswer.Unavailable, grindingVoiceAnswer(404) { error("no body") })
    }

    @Test(expected = java.io.IOException::class)
    fun rateLimitIsNotAFinalAnswer() {
        grindingVoiceAnswer(429) { null }
    }

    @Test fun permanentClientErrorsStopWaitingWithoutReadingABody() {
        for (code in listOf(400, 401, 403, 408, 422, 499)) {
            assertEquals(GrindingVoiceAnswer.Unavailable, grindingVoiceAnswer(code) { error("no body") })
        }
    }

    @Test(expected = java.io.IOException::class)
    fun serverFailureIsRetryable() {
        grindingVoiceAnswer(503) { null }
    }

    @Test fun onlyTheAcknowledgementIsSpokenInFull() {
        val message = "調べます。『次の工程』ですね。"
        assertEquals(message, grindingReplySpeech(message, "answer-1"))
        assertEquals("調べます", grindingReplySpeech(message, null))
        assertEquals("完了です", grindingReplySpeech("完了です。残りはありません。", null))
    }

    @Test fun recordingDefersSpeechUntilSilenceOrCancellationButPauseDoesNotQueueSpeech() {
        state.start()
        assertTrue(grindingAnswerSpeechDeferred(state.phase, foreground = true))
        assertFalse(grindingAnswerSpeechDeferred(state.phase, foreground = false))
        state.recorded(false)
        assertFalse(grindingAnswerSpeechDeferred(state.phase, foreground = true))
        state.start()
        state.finish()
        assertFalse(grindingAnswerSpeechDeferred(state.phase, foreground = true))
    }

    @Test fun onlyTheActiveAnswerCanCompleteOrRetryAfterAnotherChat() {
        assertEquals(540_000L, grindingPollRemainingMs("first", "first", 0L, 60_000L))
        assertNull(grindingPollRemainingMs("first", null, 0L, 60_001L))
        assertNull(grindingPollRemainingMs("first", "next", 0L, 60_002L))
        assertNull(grindingPollRemainingMs("first", "next", 0L, 600_000L))
    }

    @Test fun chatRoundTripCountsTowardsTheTenMinuteLimit() {
        val sentAt = 123_456L
        assertEquals(600_000L, grindingAnswerRemainingMs(sentAt, sentAt))
        assertEquals(593_000L, grindingAnswerRemainingMs(sentAt, sentAt + 7_000))
        assertEquals(540_000L, grindingAnswerRemainingMs(sentAt, sentAt + 60_000))
    }

    @Test fun answerExpiresExactlyTenMinutesAfterChatSend() {
        val sentAt = 123_456L
        assertEquals(1L, grindingAnswerRemainingMs(sentAt, sentAt + 599_999))
        assertEquals(0L, grindingAnswerRemainingMs(sentAt, sentAt + 600_000))
        assertEquals(0L, grindingAnswerRemainingMs(sentAt, sentAt + 600_001))
    }

    @Test fun questionTimingUsesOneRecordingOriginAndKeepsMissingMarks() {
        val trace = GrindingVoiceTiming("question")
        trace.recording = GrindingRecording(5000, "2026-12-14T00:00:00Z", 300, 700, End.SILENCE, "silero_end_wait")
        trace.transcribeSendMs = trace.elapsed(5710)
        trace.transcribeDoneMs = trace.elapsed(6310)
        trace.chatSendMs = trace.elapsed(6600)
        assertEquals(mapOf("utteranceId" to "question", "speechEndToSendMs" to 1300L, "transcribeMs" to 600L),
            trace.chatTiming())
        trace.recording = trace.recording?.copy(lastVoiceMs = null)
        assertEquals(900L, trace.chatTiming()["speechEndToSendMs"])
        val cancelled = trace.marks("cancelled", null)
        assertTrue(cancelled.containsKey("ttsStartMs"))
        assertNull(cancelled["ttsStartMs"])
        assertEquals("SILENCE", cancelled["endReason"])
        trace.answerReceivedMs = trace.elapsed(7000)
        val spoken = trace.marks("spoken", trace.elapsed(7120))
        assertEquals(2120L, spoken["ttsStartMs"])
        assertEquals(2000L, spoken["answerReceivedMs"])
        assertNull(cancelled["answerReceivedMs"])
        assertTrue(spoken.containsKey("lateAnswerReceivedMs"))
        assertNull(spoken["lateTtsStartMs"])
        trace.lateAnswerReceivedMs = trace.elapsed(15000)
        val late = trace.marks("spoken", trace.elapsed(7120), trace.elapsed(15200))
        assertEquals(10000L, late["lateAnswerReceivedMs"])
        assertEquals(10200L, late["lateTtsStartMs"])
        assertEquals(2120L, late["ttsStartMs"])
    }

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

    private val pcm = ShortArray(320)
    private var probability = 0f

    private fun questionDetector(): GrindingSpeechDetector {
        val window = GrindingVadWindow()
        return GrindingSpeechDetector(shortSpeechSilenceMs = 2_000, turn = GrindingTurn {
            window.append(it)?.let { probability }
        })
    }

    @Test fun loudMachineryDoesNotExtendSileroRecording() {
        val detector = questionDetector()
        repeat(20) { assertNull(detector.frame(-55f, pcm)) }
        probability = 0.5f
        repeat(80) { assertNull(detector.frame(-20f, pcm)) }
        probability = 0.49f
        repeat(19) { assertNull(detector.frame(-20f, pcm)) }
        assertEquals(End.SILENCE, detector.frame(-20f, pcm))
        assertTrue(detector.usingSilero)
    }

    @Test fun shortQuestionKeepsListeningThroughOneSecondPause() {
        val detector = questionDetector()
        probability = 1f
        repeat(74) { assertNull(detector.frame(-40f, pcm)) } // 46 windows, 1472 ms
        probability = 0f
        repeat(50) { assertNull(detector.frame(-60f, pcm)) }
        assertTrue(detector.hasSpeech)
        repeat(49) { assertNull(detector.frame(-60f, pcm)) }
        assertEquals(End.SILENCE, detector.frame(-60f, pcm))
    }

    @Test fun firstWindowPastOneAndAHalfSecondsUses400ms() {
        val detector = questionDetector()
        probability = 1f
        repeat(76) { assertNull(detector.frame(-40f, pcm)) } // 47 windows, 1504 ms
        probability = 0f
        repeat(19) { assertNull(detector.frame(-60f, pcm)) }
        assertEquals(End.SILENCE, detector.frame(-60f, pcm))
        assertEquals("silero_end_wait", detector.endRule)
    }

    @Test fun missingModelUsesOriginalVolumeTiming() {
        val detector = GrindingSpeechDetector(2_000, turn = GrindingTurn { throw UnsatisfiedLinkError() })
        repeat(16) { assertNull(detector.frame(-55f, pcm)) }
        assertFalse(detector.usingSilero)
        repeat(75) { assertNull(detector.frame(-35f, pcm)) }
        repeat(49) { assertNull(detector.frame(-55f, pcm)) }
        assertEquals(End.SILENCE, detector.frame(-55f, pcm))
    }

    @Test fun inferenceFailureKeepsSpeechAlreadyDetectedBySilero() {
        var failed = false
        val detector = GrindingSpeechDetector(2_000, turn = GrindingTurn {
            if (failed) error("inference failed")
            0.9f
        })
        repeat(20) { assertNull(detector.frame(-40f, pcm)) }
        failed = true
        repeat(99) { assertNull(detector.frame(-40f, pcm)) }
        assertFalse(detector.usingSilero)
        assertTrue(detector.hasSpeech)
        assertEquals(End.SILENCE, detector.frame(-40f, pcm))
    }

    @Test fun inferenceFailureMergesEarlyVolumeNoiseAndRecentSileroSpeech() {
        val window = GrindingVadWindow()
        var failed = false
        val detector = GrindingSpeechDetector(2_000, turn = GrindingTurn {
            if (failed) error("inference failed")
            window.append(it)?.let { probability }
        })
        repeat(16) { assertNull(detector.frame(-55f, pcm)) }
        repeat(3) { assertNull(detector.frame(-20f, pcm)) }
        repeat(65) { assertNull(detector.frame(-55f, pcm)) }
        probability = 1f
        repeat(40) { assertNull(detector.frame(-55f, pcm)) }
        failed = true
        repeat(49) { assertNull(detector.frame(-55f, pcm)) }
        assertEquals("inference_failed", detector.fallbackReason)
        assertEquals(End.SILENCE, detector.frame(-55f, pcm)) // Earlier start makes this a long turn.
    }

    @Test fun volumeOnlySpeechContinuesPastSixSecondsAndIsSent() {
        val detector = questionDetector()
        repeat(280) { assertNull(detector.frame(-55f, pcm)) }
        repeat(25) { assertNull(detector.frame(-30f, pcm)) }
        assertFalse(detector.usingSilero)
        assertEquals("volume_only_speech", detector.fallbackReason)
        repeat(99) { assertNull(detector.frame(-55f, pcm)) }
        assertEquals(End.SILENCE, detector.frame(-55f, pcm))
        assertTrue(detector.hasSpeech)
    }

    @Test fun shortSpeechExcludesThePauseBetweenTwoBursts() {
        val detector = questionDetector()
        probability = 1f
        repeat(25) { assertNull(detector.frame(-40f, pcm)) }
        probability = 0f
        repeat(50) { assertNull(detector.frame(-60f, pcm)) }
        probability = 1f
        repeat(10) { assertNull(detector.frame(-40f, pcm)) }
        probability = 0f
        repeat(99) { assertNull(detector.frame(-60f, pcm)) }
        assertEquals(End.SILENCE, detector.frame(-60f, pcm))
        assertEquals("silero_short_wait", detector.endRule)
    }

    @Test fun twentyMsReadsPreserveContextAndPartialWindows() {
        val window = GrindingVadWindow()
        var offset = 0
        for (read in 1..8) {
            val actual = window.append(ShortArray(320) { ((read - 1) * 320 + it + 1).toShort() })
            if (read in listOf(1, 3, 6)) {
                assertNull(actual)
            } else {
                val expected = FloatArray(576) { maxOf(0, offset - 64 + it + 1) / 32768f }
                assertArrayEquals(expected, requireNotNull(actual), 0f)
                offset += 512
            }
        }
    }

    @Test fun sileroRetainsBothRecordingLimits() {
        val quiet = questionDetector()
        repeat(299) { assertNull(quiet.frame(-20f, pcm)) }
        assertEquals(End.NO_SPEECH, quiet.frame(-20f, pcm))
        val speaking = questionDetector()
        probability = 1f
        repeat(749) { assertNull(speaking.frame(-20f, pcm)) }
        assertEquals(End.LIMIT, speaking.frame(-20f, pcm))
    }
}
