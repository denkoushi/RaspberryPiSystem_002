package jp.raspisystem.haizen.shell

/** Shelf photo decisions; no Android or JSON dependency. */
object ShelfPhotoRules {
    data class Plan(val toFetch: List<String>, val toDelete: Set<String>)

    private val codePattern = Regex("^[A-Za-z0-9_-]{1,64}$")
    fun isValidShelfCode(code: String) = codePattern.matches(code)

    /**
     * remote: shelfCode -> photoUpdatedAt (null when the shelf has no photo).
     * versions: saved photo versions. files: shelf codes that have a photo file on disk.
     */
    fun plan(remote: Map<String, String?>, versions: Map<String, String>, files: Set<String>): Plan {
        val wanted = remote.filter { (code, version) -> version != null && isValidShelfCode(code) }
        val toFetch = wanted.filter { (code, version) -> versions[code] != version || code !in files }.keys.toList()
        val toDelete = (files + versions.keys).filter { it !in wanted }.toSet()
        return Plan(toFetch, toDelete)
    }
}
