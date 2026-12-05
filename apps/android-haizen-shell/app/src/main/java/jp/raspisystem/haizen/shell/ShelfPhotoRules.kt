package jp.raspisystem.haizen.shell

import java.net.URLEncoder
import java.security.MessageDigest

/** Shelf photo decisions; no Android or JSON dependency. */
object ShelfPhotoRules {
    /** toDelete: shelf codes to forget; deleteFiles: file names to remove from disk. */
    data class Plan(val toFetch: List<String>, val toDelete: Set<String>, val deleteFiles: Set<String>)

    fun isValidShelfCode(code: String) = code.isNotEmpty() && code.length <= 200

    /** Shelf codes may hold Japanese text and spaces, so files are named by a hash of the code. */
    fun fileName(code: String): String =
        MessageDigest.getInstance("SHA-256").digest(code.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) } + ".jpg"

    /** URLEncoder writes a space as "+", which a URL path keeps as a plus sign. */
    fun photoPath(code: String): String =
        "/mobile-placement/shelves/${URLEncoder.encode(code, "UTF-8").replace("+", "%20")}/photo"

    /**
     * remote: shelfCode -> photoUpdatedAt (null when the shelf has no photo).
     * versions: saved photo versions by shelf code. files: photo file names on disk.
     */
    fun plan(remote: Map<String, String?>, versions: Map<String, String>, files: Set<String>): Plan {
        val wanted = remote.filter { (code, version) -> version != null && isValidShelfCode(code) }
        val toFetch = wanted.filter { (code, version) -> versions[code] != version || fileName(code) !in files }.keys.toList()
        val toDelete = versions.keys.filter { it !in wanted }.toSet()
        val keepFiles = wanted.keys.map { fileName(it) }.toSet()
        return Plan(toFetch, toDelete, files.filter { it !in keepFiles }.toSet())
    }
}
