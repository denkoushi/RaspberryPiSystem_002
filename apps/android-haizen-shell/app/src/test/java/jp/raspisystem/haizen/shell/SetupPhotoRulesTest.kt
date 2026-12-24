package jp.raspisystem.haizen.shell

import jp.raspisystem.haizen.shell.SetupPhotoRules.Image
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SetupPhotoRulesTest {
    private val newest = "710cf844-352e-4e81-b9ea-98c9d2db62d0"
    private val older = "10498057-e0d4-4269-a33d-c5e0e6909902"
    private val overlay = Image(newest, "overlay-png")

    @Test fun onlyAcceptsGuidAndKnownSizes() {
        for (input in listOf("../x/320", "$newest/320/extra", "$newest/../320", "%2f/320",
            "$newest/640", "$newest/original.png", "$newest/overlay-svg", "$newest/320.jpg", "$newest./320")) {
            assertNull(input, SetupPhotoRules.parsePath(input))
        }
        for (variant in listOf("320", "1080", "original", "overlay-png", "overlay-webp", "overlay-jpeg", "overlay-tiff")) {
            val image = SetupPhotoRules.parsePath("$newest/$variant")!!
            assertEquals("$newest.$variant", image.fileName)
        }
    }

    @Test fun requestsOnlyThumbnailsAndSeparateEditAssets() {
        assertEquals("/assets/$newest/thumbnail?width=320", Image(newest, "320").path)
        assertEquals("/assets/$newest/thumbnail?width=1080", Image(newest, "1080").path)
        assertEquals("/edit-assets/$newest", overlay.path)
        assertEquals("image/png", overlay.mimeType)
        assertEquals("image/jpeg", Image(newest, "320").mimeType)
    }

    @Test fun keepsOnlyRequestedOriginalsStillInTheManifest() {
        val original = Image(newest, "original")
        assertEquals("/assets/$newest", original.path)
        val gone = Image(older, "original").fileName
        val saved = setOf(original.fileName, gone, SetupPhotoRules.FAILED)
        val plan = SetupPhotoRules.plan(listOf(newest), emptyList(), saved)
        assertEquals(setOf(gone), plan.deleteFiles)
        assertEquals(listOf(Image(newest, "320"), Image(newest, "1080")), plan.toFetch)
    }

    @Test fun defersFailuresUntilSixHoursThenRetriesAfterAllFreshImages() {
        val failed = Image(newest, "320")
        val last = 1234L
        val due = last + 6 * 60 * 60_000L
        fun plan(now: Long) = SetupPhotoRules.plan(listOf(newest, older), listOf(overlay), emptySet(),
            mapOf(failed.fileName to last), now)
        val fresh = listOf(Image(older, "320"), Image(newest, "1080"), Image(older, "1080"), overlay)
        assertEquals(fresh, plan(due - 1).toFetch)
        assertEquals(fresh + failed, plan(due).toFetch)
    }

    @Test fun forgetsFailuresForCompletedAndRemovedPhotos() {
        val saved = Image(newest, "320").fileName
        val failed = mapOf(saved to 123L, Image(older, "320").fileName to 456L)
        assertTrue(SetupPhotoRules.plan(listOf(newest), emptyList(), setOf(saved), failed).failed.isEmpty())
    }

    @Test fun smallBeforeLargeInManifestOrderWithoutDuplicates() {
        val plan = SetupPhotoRules.plan(listOf(newest, older, newest), listOf(overlay, overlay), emptySet())
        assertEquals(listOf(Image(newest, "320"), Image(older, "320"),
            Image(newest, "1080"), Image(older, "1080"), overlay), plan.toFetch)
        assertTrue(plan.deleteFiles.isEmpty())
    }

    @Test fun resumesAfterEveryCompletedFileEvenWithAnUnchangedManifest() {
        val ids = listOf(newest, older)
        val edits = listOf(overlay)
        val all = SetupPhotoRules.plan(ids, edits, emptySet()).toFetch
        val saved = mutableSetOf(SetupPhotoRules.MANIFEST)
        for ((index, image) in all.withIndex()) {
            val next = SetupPhotoRules.plan(ids, edits, saved + "download.tmp")
            assertEquals(all.drop(index), next.toFetch)
            assertEquals(setOf("download.tmp"), next.deleteFiles)
            saved.add(image.fileName)
        }
        assertTrue(SetupPhotoRules.plan(ids, edits, saved).toFetch.isEmpty())
        saved.remove(Image(older, "320").fileName)
        assertEquals(listOf(Image(older, "320")), SetupPhotoRules.plan(ids, edits, saved).toFetch)
    }

    @Test fun removesGonePhotosAtBothWidthsAndUnusedEdits() {
        val old = setOf(Image(older, "320").fileName, Image(older, "1080").fileName, overlay.fileName)
        val saved = old + Image(newest, "320").fileName + SetupPhotoRules.MANIFEST
        val next = SetupPhotoRules.plan(listOf(newest), emptyList(), saved)
        assertEquals(old, next.deleteFiles)
        assertEquals(listOf(Image(newest, "1080")), next.toFetch)
        assertEquals(saved - SetupPhotoRules.MANIFEST, SetupPhotoRules.plan(emptyList(), emptyList(), saved).deleteFiles)
    }
}
