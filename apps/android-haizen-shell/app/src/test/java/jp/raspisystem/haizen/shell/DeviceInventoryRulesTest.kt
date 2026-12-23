package jp.raspisystem.haizen.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeviceInventoryRulesTest {
    @Test fun formatsCpu() {
        assertEquals("Acme X1 4コア 2GHz", DeviceInventoryRules.cpu("Acme", "X1", 4, 2_001_000))
        assertEquals("8コア 1.8GHz", DeviceInventoryRules.cpu("unknown", "", 8, 1_804_800))
        assertEquals("4コア", DeviceInventoryRules.cpu(null, null, 4, null))
        assertNull(DeviceInventoryRules.cpu(null, null, null, null))
    }

    @Test fun formatsMemoryAndCapacity() {
        assertEquals("4GB", DeviceInventoryRules.memory(3_926_868L * 1024))
        assertEquals("32GB", DeviceInventoryRules.capacity(31_999_000_000))
        assertEquals("1TB", DeviceInventoryRules.capacity(1_000_204_886_016))
        assertNull(DeviceInventoryRules.memory(null))
        assertNull(DeviceInventoryRules.capacity(0))
    }
}
