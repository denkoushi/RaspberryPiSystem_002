package jp.raspisystem.haizen.shell

import java.time.DayOfWeek
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/** Weekends all day, and weekdays 20:00 to 07:30 (Japan time), are dark. Holidays are not considered. */
internal object ViewerNightSchedule {
    val ZONE: ZoneId = ZoneId.of("Asia/Tokyo")
    private val EVENING = LocalTime.of(20, 0)
    private val MORNING = LocalTime.of(7, 30)

    fun isDark(time: ZonedDateTime): Boolean {
        val jst = time.withZoneSameInstant(ZONE)
        if (jst.dayOfWeek == DayOfWeek.SATURDAY || jst.dayOfWeek == DayOfWeek.SUNDAY) return true
        val t = jst.toLocalTime()
        return t >= EVENING || t < MORNING
    }

    fun isDarkNow(): Boolean = isDark(ZonedDateTime.now(ZONE))
}

/** Tracks a temporary wake-up by touch during the dark period. */
internal class ViewerNightIdle(private val timeoutMs: Long = 5 * 60_000L) {
    private var lastActive = 0L
    private var awake = false

    /** Returns whether the screen should be dark now. Leaving the dark period clears the wake-up. */
    fun shouldBeDark(night: Boolean, now: Long): Boolean {
        if (!night) {
            awake = false
            return false
        }
        if (awake && now - lastActive >= timeoutMs) awake = false
        return !awake
    }

    fun wake(now: Long) {
        awake = true
        lastActive = now
    }

    fun active(now: Long) {
        if (awake) lastActive = now
    }
}
