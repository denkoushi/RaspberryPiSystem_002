package jp.raspisystem.haizen.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GrindingIdleTest {
    @Test
    fun sleepsOnlyAfterTheTimeoutSinceTheLastActivity() {
        val idle = GrindingIdle(60_000)
        idle.active(1_000)
        assertFalse(idle.sleepIfIdle(60_999))
        assertEquals(1, idle.remaining(60_999))
        idle.active(30_000)
        assertFalse(idle.sleepIfIdle(61_000))
        assertTrue(idle.sleepIfIdle(90_000))
        assertTrue(idle.asleep)
        assertFalse(idle.sleepIfIdle(200_000))
    }

    @Test
    fun activityWhileAsleepDoesNotWakeAndWakeRestartsTheTimeout() {
        val idle = GrindingIdle(60_000)
        idle.active(0)
        assertTrue(idle.sleepIfIdle(60_000))
        idle.active(70_000)
        assertTrue(idle.asleep)
        assertTrue(idle.wake(80_000))
        assertFalse(idle.wake(80_001))
        assertFalse(idle.sleepIfIdle(139_999))
        assertTrue(idle.sleepIfIdle(140_000))
    }
}
