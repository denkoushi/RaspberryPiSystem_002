package jp.raspisystem.haizen.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShelfPhotoRulesTest {
    @Test fun acceptsOnlyAllowedShelfCodes() {
        assertTrue(ShelfPhotoRules.isValidShelfCode("A-01_b"))
        assertFalse(ShelfPhotoRules.isValidShelfCode(""))
        assertFalse(ShelfPhotoRules.isValidShelfCode("../x"))
        assertFalse(ShelfPhotoRules.isValidShelfCode("a/b"))
        assertFalse(ShelfPhotoRules.isValidShelfCode("a.jpg"))
        assertFalse(ShelfPhotoRules.isValidShelfCode("a".repeat(65)))
    }

    @Test fun fetchesChangedOrMissingAndDeletesGone() {
        val plan = ShelfPhotoRules.plan(
            remote = mapOf("A" to "v1", "B" to "v2", "C" to null, "D" to "v1", "../e" to "v1"),
            versions = mapOf("A" to "v1", "B" to "v1", "C" to "v1", "D" to "v1", "Z" to "v1"),
            files = setOf("A", "B", "C", "Z"))
        assertEquals(listOf("B", "D"), plan.toFetch)
        assertEquals(setOf("C", "Z"), plan.toDelete)
    }
}
