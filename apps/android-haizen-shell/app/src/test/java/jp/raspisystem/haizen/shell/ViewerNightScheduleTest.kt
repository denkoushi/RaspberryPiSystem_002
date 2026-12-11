package jp.raspisystem.haizen.shell

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

class ViewerNightScheduleTest {
    private fun jst(day: Int, h: Int, m: Int) =
        // 2026-12-07 is a Monday.
        ZonedDateTime.of(2026, 12, 7 + day, h, m, 0, 0, ZoneId.of("Asia/Tokyo"))

    @Test
    fun boundaries() {
        assertFalse(ViewerNightSchedule.isDark(jst(4, 19, 59))) // Fri
        assertTrue(ViewerNightSchedule.isDark(jst(4, 20, 0)))
        assertTrue(ViewerNightSchedule.isDark(jst(5, 12, 0))) // Sat
        assertTrue(ViewerNightSchedule.isDark(jst(6, 23, 59))) // Sun
        assertTrue(ViewerNightSchedule.isDark(jst(7, 7, 29))) // Mon
        assertFalse(ViewerNightSchedule.isDark(jst(7, 7, 30)))
        assertTrue(ViewerNightSchedule.isDark(jst(2, 7, 29))) // Wed
        assertFalse(ViewerNightSchedule.isDark(jst(2, 7, 30)))
        assertFalse(ViewerNightSchedule.isDark(jst(2, 12, 0)))
    }

    @Test
    fun convertsOtherZonesToJst() {
        // UTC Wed 23:00 = JST Thu 08:00
        assertFalse(ViewerNightSchedule.isDark(ZonedDateTime.of(2026, 12, 9, 23, 0, 0, 0, ZoneId.of("UTC"))))
        // UTC Wed 11:00 = JST Wed 20:00
        assertTrue(ViewerNightSchedule.isDark(ZonedDateTime.of(2026, 12, 9, 11, 0, 0, 0, ZoneId.of("UTC"))))
    }

    @Test
    fun touchLightsForFiveMinutesAndKeepsLitWhileTouched() {
        val idle = ViewerNightIdle()
        assertTrue(idle.shouldBeDark(true, 0))
        idle.wake(1_000)
        assertFalse(idle.shouldBeDark(true, 2_000))
        idle.active(200_000)
        assertFalse(idle.shouldBeDark(true, 400_000))
        assertTrue(idle.shouldBeDark(true, 500_000))
        assertTrue(idle.shouldBeDark(true, 500_001))
    }

    @Test
    fun endOfNightResetsWake() {
        val idle = ViewerNightIdle()
        idle.wake(0)
        assertFalse(idle.shouldBeDark(false, 10))
        assertTrue(idle.shouldBeDark(true, 20))
    }
}
