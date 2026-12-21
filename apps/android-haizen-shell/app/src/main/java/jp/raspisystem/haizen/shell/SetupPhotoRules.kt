package jp.raspisystem.haizen.shell

object SetupPhotoRules {
    const val DIRECTORY = "local-data/setup-photos"
    const val MANIFEST = "manifest.json"
    const val MIN_FREE_BYTES = 1024L * 1024 * 1024
    private val guid = Regex("[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}")
    private val widths = listOf("320", "1080")
    private val overlayTypes = setOf("jpeg", "png", "webp", "tiff")

    fun validId(id: String): String = id.also { require(guid.matches(it)) }

    data class Image(val id: String, val variant: String) {
        init {
            validId(id)
            require(variant in widths || (variant.startsWith("overlay-") && variant.removePrefix("overlay-") in overlayTypes))
        }

        val fileName = "$id.$variant"
        val mimeType = if (variant in widths) "image/jpeg" else "image/${variant.removePrefix("overlay-")}"
        val path = if (variant in widths) "/assets/$id/thumbnail?width=$variant" else "/edit-assets/$id"
    }

    fun parsePath(path: String): Image? {
        val parts = path.split('/')
        if (parts.size != 2) return null
        return try { Image(parts[0], parts[1]) } catch (_: IllegalArgumentException) { null }
    }

    data class Plan(val toFetch: List<Image>, val deleteFiles: Set<String>)

    // Both source and edit assets have immutable IDs. A completed file is the
    // per-image checkpoint, so a restart never has to replay a separate journal.
    fun plan(ids: Collection<String>, overlays: Collection<Image>, files: Set<String>): Plan {
        val ordered = ids.distinct()
        val wanted = widths.flatMap { width -> ordered.map { Image(it, width) } } + overlays.distinct()
        val names = wanted.mapTo(hashSetOf()) { it.fileName }
        return Plan(wanted.filterNot { it.fileName in files }, files - names - MANIFEST)
    }
}
