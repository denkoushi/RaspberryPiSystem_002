package jp.raspisystem.haizen.shell

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GrindingLowBatteryTest {
    @Test
    fun blinksAtOrBelowTenPercentWhileUnplugged() {
        assertTrue(GrindingLowBattery.shouldBlink(10, 100, plugged = false))
        assertTrue(GrindingLowBattery.shouldBlink(3, 100, plugged = false))
        assertFalse(GrindingLowBattery.shouldBlink(11, 100, plugged = false))
    }

    @Test
    fun stopsWhenPluggedOrUnknown() {
        assertFalse(GrindingLowBattery.shouldBlink(5, 100, plugged = true))
        assertFalse(GrindingLowBattery.shouldBlink(-1, 100, plugged = false))
        assertFalse(GrindingLowBattery.shouldBlink(5, 0, plugged = false))
    }
}
