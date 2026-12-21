package jp.raspisystem.haizen.shell

object SetupPhotoRules {
    const val DIRECTORY = "local-data/setup-photos"
    const val MANIFEST = "manifest.json"
    const val FAILED = "failed.json"
    const val API = "/api/work-instructions"
    private const val RETRY_AFTER = 6 * 60 * 60_000L
    const val MIN_FREE_BYTES = 1024L * 1024 * 1024
    private val guid = Regex("[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}")
    private val widths = listOf("320", "1080")
    private val overlayTypes = setOf("jpeg", "png", "webp", "tiff")

    fun validId(id: String): String = id.also { require(guid.matches(it)) }

    data class Image(val id: String, val variant: String) {
        val isOverlay = variant.startsWith("overlay-")

        init {
            validId(id)
            require(variant == "original" || variant in widths ||
                (isOverlay && variant.removePrefix("overlay-") in overlayTypes))
        }

        val fileName = "$id.$variant"
        val mimeType = when {
            isOverlay -> "image/${variant.removePrefix("overlay-")}"
            variant == "original" -> null // The original keeps the API's image type.
            else -> "image/jpeg"
        }
        val path = when {
            isOverlay -> "/edit-assets/$id"
            variant == "original" -> "/assets/$id"
            else -> "/assets/$id/thumbnail?width=$variant"
        }
    }

    fun parsePath(path: String): Image? {
        val parts = path.split('/')
        if (parts.size != 2) return null
        return try { Image(parts[0], parts[1]) } catch (_: IllegalArgumentException) { null }
    }

    data class Plan(val toFetch: List<Image>, val deleteFiles: Set<String>, val failed: Map<String, Long>)

    // Both source and edit assets have immutable IDs. A completed file is the
    // per-image checkpoint, so a restart never has to replay a separate journal.
    fun plan(
        ids: Collection<String>, overlays: Collection<Image>, files: Set<String>,
        failed: Map<String, Long> = emptyMap(), now: Long = System.currentTimeMillis()
    ): Plan {
        val ordered = ids.distinct()
        val wanted = widths.flatMap { width -> ordered.map { Image(it, width) } } + overlays.distinct()
        val names = wanted.mapTo(hashSetOf()) { it.fileName }
        val pending = failed.filterKeys { it in names && it !in files }
        val (fresh, retries) = wanted.filterNot { it.fileName in files }.partition { it.fileName !in pending }
        val due = retries.filter { now - pending.getValue(it.fileName) >= RETRY_AFTER }
        ordered.mapTo(names) { Image(it, "original").fileName }
        return Plan(fresh + due, files - names - MANIFEST - FAILED, pending)
    }
}
