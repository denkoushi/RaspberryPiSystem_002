package jp.raspisystem.haizen.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShelfPhotoRulesTest {
    @Test fun acceptsRealShelfCodes() {
        assertTrue(ShelfPhotoRules.isValidShelfCode("A-01_b"))
        assertTrue(ShelfPhotoRules.isValidShelfCode("西-北-02"))
        assertTrue(ShelfPhotoRules.isValidShelfCode("DAD-3220 北"))
        assertFalse(ShelfPhotoRules.isValidShelfCode(""))
        assertFalse(ShelfPhotoRules.isValidShelfCode("a".repeat(201)))
    }

    @Test fun fileNameIsHashAndSafe() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.jpg", ShelfPhotoRules.fileName("abc"))
        assertTrue(Regex("^[0-9a-f]{64}\\.jpg$").matches(ShelfPhotoRules.fileName("DAD-3220 北")))
        assertTrue(ShelfPhotoRules.fileName("../x") != ShelfPhotoRules.fileName("x"))
    }

    @Test fun photoPathKeepsSpacesAsSpaces() {
        assertEquals("/mobile-placement/shelves/584%E3%80%80PSG63%20%E6%9D%B1/photo", ShelfPhotoRules.photoPath("584\u3000PSG63 東"))
        assertEquals("/mobile-placement/shelves/a%2Bb/photo", ShelfPhotoRules.photoPath("a+b"))
    }

    @Test fun fetchesChangedOrMissingAndDeletesGone() {
        val f = ShelfPhotoRules::fileName
        val plan = ShelfPhotoRules.plan(
            remote = mapOf("A" to "v1", "B" to "v2", "C" to null, "D" to "v1", "西-北-02" to "v1"),
            versions = mapOf("A" to "v1", "B" to "v1", "C" to "v1", "D" to "v1", "Z" to "v1"),
            files = setOf(f("A"), f("B"), f("C"), f("Z"), "stray.jpg"))
        assertEquals(listOf("B", "D", "西-北-02"), plan.toFetch)
        assertEquals(setOf("C", "Z"), plan.toDelete)
        assertEquals(setOf(f("C"), f("Z"), "stray.jpg"), plan.deleteFiles)
    }
}
