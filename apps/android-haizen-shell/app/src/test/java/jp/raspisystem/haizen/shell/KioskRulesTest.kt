package jp.raspisystem.haizen.shell

import org.junit.Assert.*
import org.junit.Test

class KioskRulesTest {
    @Test fun onlyCornerCountsAndTriggerResets() {
        val taps = CornerTaps()
        repeat(4) { assertFalse(taps.down(95.9f, 0f, 0)) }
        assertFalse(taps.down(96f, 1f, 100))
        assertFalse(taps.down(1f, 96f, 200))
        assertTrue(taps.down(0f, 0f, 3000))
        assertFalse(taps.down(1f, 1f, 3000))
    }

    @Test fun windowSlides() {
        val taps = CornerTaps()
        repeat(4) { assertFalse(taps.down(1f, 1f, it * 100L)) }
        assertFalse(taps.down(1f, 1f, 3001))
        assertTrue(taps.down(1f, 1f, 3100))
    }

    @Test fun requiresMatchingFourToEightDigits() {
        val rule = KioskPin()
        for (bad in listOf("123", "123456789", "abcd")) assertNull(rule.create(bad, bad))
        assertNull(rule.create("1234", "1235"))
        assertNotNull(rule.create("01234567", "01234567"))
    }

    @Test fun clockRollbackExpiresExcessiveWait() {
        val rule = KioskPin(blockedUntil = 40_000)
        val saved = rule.create("0123", "0123")!!
        assertFalse(rule.verify("0123", saved, 10_000))
        assertTrue(rule.verify("0123", saved, 9_999))
        assertEquals(0L, rule.blockedUntil)
    }

    @Test fun freshSaltAndConsecutiveFailures() {
        val rule = KioskPin()
        val saved = rule.create("0123", "0123")!!
        assertNotEquals(saved, rule.create("0123", "0123"))
        repeat(4) { assertFalse(rule.verify("0124", saved, 0)) }
        assertTrue(rule.verify("0123", saved, 1))
        repeat(5) { assertFalse(rule.verify("0124", saved, 10)) }
        val restored = KioskPin(rule.failures, rule.blockedUntil)
        assertFalse(restored.verify("0123", saved, 30009))
        assertTrue(restored.verify("0123", saved, 30010))
    }
}
