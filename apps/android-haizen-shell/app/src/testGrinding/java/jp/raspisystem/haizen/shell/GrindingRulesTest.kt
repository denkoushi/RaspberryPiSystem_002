package jp.raspisystem.haizen.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GrindingRulesTest {
    @Test
    fun completionAndUndoUseTheQueuedIdAndScanTimeOnRetry() {
        for (action in listOf(GrindingAction.COMPLETE, GrindingAction.UNDO)) {
            val entry = GrindingOperation("queued", action, "0012345678", "2026-01-01T09:00:00.123+09:00", historyId = "original")
            assertEquals(mapOf("x-planning-board-operation-id" to "queued",
                "x-planning-board-operated-at" to "1767225600123"), entry.completionHeaders())
        }
    }

    @Test
    fun extractsExactlyTenAsciiDigitsAndPreservesLeadingZeroes() {
        assertEquals("0012345678", grindingOrderNumber(" 0012345678 "))
        for (invalid in listOf(null, "123456789", "00123456789", "AB0012345678", "００１２３４５６７８")) {
            assertNull(grindingOrderNumber(invalid))
        }
    }

    @Test
    fun waitsFiveSecondsSinceEachOrderWasLastSeenEvenWhenOrdersAlternate() {
        val cooldown = GrindingScanCooldown()
        assertTrue(cooldown.accept("0012345678", 100))
        assertTrue(cooldown.accept("0012345679", 200))
        assertFalse(cooldown.accept("0012345678", 5099))
        assertTrue(cooldown.accept("0012345679", 5200))
        assertFalse(cooldown.accept("0012345678", 10098))
        assertTrue(cooldown.accept("0012345678", 15098))
    }

    @Test
    fun suppressesAnOrderThatStaysInViewBeyondFiveSeconds() {
        val cooldown = GrindingScanCooldown()
        assertTrue(cooldown.accept("0012345678", 0))
        for (now in 100L..30_000L step 100) {
            assertFalse(cooldown.accept("0012345678", now))
        }
        assertTrue(cooldown.accept("0012345678", 35_000))
    }

    @Test
    fun qualifiesRepeatedResourcesWithTheirProcessOrders() {
        val items = listOf(
            GrindingCandidate("first", "3051", "010"),
            GrindingCandidate("second", "3052", "020"),
            GrindingCandidate("third", "3051", "030")
        )
        assertEquals(listOf("3051\n010", "3052", "3051\n030"), grindingButtonLabels(items))
    }

    @Test
    fun restoresAndAcknowledgesOperationsInOriginalOrder() {
        var stored: String? = null
        val persist: (String) -> Boolean = { stored = it; true }
        val outbox = GrindingOutbox(stored, persist)
        val arrival = GrindingOperation("arrival", GrindingAction.ARRIVAL, "0012345678", "2026-12-10T09:00:00+09:00")
        val complete = arrival.copy(id = "complete", action = GrindingAction.COMPLETE, rowId = "piece:first", resourceCd = "3051", historyId = "complete")
        val undo = complete.copy(id = "undo", action = GrindingAction.UNDO)
        listOf(arrival, complete, undo).forEach { assertTrue(outbox.append(it)) }

        val restored = GrindingOutbox(stored, persist)
        assertEquals(3, restored.size)
        for (expected in listOf(arrival, complete, undo)) {
            assertEquals(expected, restored.first())
            assertTrue(restored.removeFirst(expected.id))
        }
        assertEquals(0, GrindingOutbox(stored, persist).size)
    }

    @Test
    fun restoresAnArrivalUndoOperation() {
        var stored: String? = null
        val outbox = GrindingOutbox(null) { stored = it; true }
        val undo = GrindingOperation("undo", GrindingAction.UNDO_ARRIVAL, "0012345678", "2026-12-10T09:00:00+09:00", historyId = "arrival")
        assertTrue(outbox.append(undo))
        assertEquals(undo, GrindingOutbox(stored) { true }.first())
    }

    @Test
    fun keepsThePreviousQueueWhenPersistenceFails() {
        var writeAllowed = true
        val outbox = GrindingOutbox(null) { writeAllowed }
        val entry = GrindingOperation("arrival", GrindingAction.ARRIVAL, "0012345678", "2026-12-10T09:00:00+09:00")
        assertTrue(outbox.append(entry))
        writeAllowed = false
        assertFalse(outbox.removeFirst(entry.id))
        assertFalse(outbox.append(entry.copy(id = "other")))
        assertEquals(entry, outbox.first())
        assertEquals(1, outbox.size)
    }
}
