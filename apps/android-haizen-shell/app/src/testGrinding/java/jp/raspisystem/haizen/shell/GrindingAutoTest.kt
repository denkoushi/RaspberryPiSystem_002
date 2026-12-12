package jp.raspisystem.haizen.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GrindingAutoTest {
    private val a = GrindingCandidate("r1", "3051", "10")
    private val b = GrindingCandidate("r2", "0207", "20")

    @Test
    fun pickByVoiceMatchesResourceCode() {
        val list = listOf(a, b)
        assertEquals(a, grindingPickByVoice("3051", list))
        assertEquals(a, grindingPickByVoice("3051番です", list))
        assertEquals(a, grindingPickByVoice("３０５１", list))
        assertEquals(a, grindingPickByVoice("三〇五一", list))
        assertEquals(b, grindingPickByVoice("207", list))
        assertEquals(b, grindingPickByVoice("零二零七", list))
        val c = GrindingCandidate("r4", "581", "10")
        val d = GrindingCandidate("r5", "305", "10")
        assertEquals(c, grindingPickByVoice("五百八十一", listOf(c, d)))
        assertEquals(c, grindingPickByVoice("5 8 1", listOf(c, d)))
        assertEquals(d, grindingPickByVoice("三百五番", listOf(c, d)))
    }

    @Test
    fun pickByVoiceNeverGuesses() {
        val list = listOf(a, b)
        assertNull(grindingPickByVoice("九九九", list))
        assertNull(grindingPickByVoice("", list))
        assertNull(grindingPickByVoice("3051 と 207", list))
        assertNull(grindingPickByVoice("3051", listOf(a, a.copy(rowId = "r3", processOrder = "30"))))
    }

    @Test
    fun recentArrivalsExpireAfterFiveMinutes() {
        val recent = GrindingRecentArrivals()
        recent.record("1234567890", 1_000)
        assertTrue(recent.isRecent("1234567890", 1_000 + RECENT_ARRIVAL_MS - 1))
        assertFalse(recent.isRecent("1234567890", 1_000 + RECENT_ARRIVAL_MS))
        assertFalse(recent.isRecent("1234567891", 2_000))
        recent.forget("1234567890")
        assertFalse(recent.isRecent("1234567890", 2_000))
        val done = GrindingRecentArrivals(RECENT_DONE_MS)
        done.record("1234567890", 0)
        assertTrue(done.isRecent("1234567890", RECENT_DONE_MS - 1))
        assertFalse(done.isRecent("1234567890", RECENT_DONE_MS))
    }

    @Test
    fun proximityRoutesToAutoCancel() {
        val state = GrindingVoiceState()
        state.woke(0)
        state.proximity(false, 5_000, false, false)
        assertEquals(GrindingVoiceState.Gesture.CANCEL_AUTO,
            state.proximity(true, 5_100, false, false, autoCancellable = true))
        state.proximity(false, 6_000, false, false)
        assertEquals(GrindingVoiceState.Gesture.IGNORE,
            state.proximity(true, 6_100, false, false, autoChecking = true))
        state.woke(6_500)
        state.proximity(false, 6_600, false, false)
        assertEquals(GrindingVoiceState.Gesture.CANCEL_AUTO,
            state.proximity(true, 6_700, false, false, autoCancellable = true))
        state.proximity(false, 7_000, true, false)
        assertEquals(GrindingVoiceState.Gesture.WAKE,
            state.proximity(true, 7_100, true, false, autoCancellable = true))
    }
}
