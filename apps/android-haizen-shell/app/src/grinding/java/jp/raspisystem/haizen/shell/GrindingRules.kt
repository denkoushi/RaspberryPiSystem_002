package jp.raspisystem.haizen.shell

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.time.OffsetDateTime
import java.util.Base64

private val orderNumberPattern = Regex("[0-9]{10}")

internal fun grindingOrderNumber(raw: String?): String? =
    raw?.trim()?.takeIf(orderNumberPattern::matches)

internal class GrindingScanCooldown {
    private val seen = mutableMapOf<String, Long>()

    fun accept(value: String, nowMs: Long): Boolean {
        seen.entries.removeAll { nowMs - it.value >= 5_000 }
        return seen.put(value, nowMs) == null
    }
}

internal data class GrindingCandidate(val rowId: String, val resourceCd: String, val processOrder: String)

internal fun grindingButtonLabels(candidates: List<GrindingCandidate>): List<String> {
    val counts = candidates.groupingBy { it.resourceCd }.eachCount()
    return candidates.map { candidate ->
        if (counts.getValue(candidate.resourceCd) == 1) candidate.resourceCd
        else "${candidate.resourceCd}\n${candidate.processOrder}"
    }
}

internal const val RECENT_ARRIVAL_MS = 5 * 60_000L

/** Orders this app just submitted as ARRIVAL, so a slip still in front of the camera is not treated as new. */
internal class GrindingRecentArrivals(private val windowMs: Long = RECENT_ARRIVAL_MS) {
    private val times = mutableMapOf<String, Long>()

    fun record(order: String, nowMs: Long) {
        times.entries.removeAll { nowMs - it.value >= windowMs }
        times[order] = nowMs
    }

    fun forget(order: String) {
        times.remove(order)
    }

    fun isRecent(order: String, nowMs: Long): Boolean {
        times.entries.removeAll { nowMs - it.value >= windowMs }
        return order in times
    }
}

/** After a completion or a cancelled countdown, the same slip is left alone this long. */
internal const val RECENT_DONE_MS = 60_000L

internal enum class GrindingNext { ARRIVAL, COMPLETE, NONE }

internal data class GrindingScanNext(val next: GrindingNext, val candidates: List<GrindingCandidate>)

internal enum class GrindingAction { ARRIVAL, COMPLETE, UNDO, UNDO_ARRIVAL }

internal data class GrindingOperation(
    val id: String,
    val action: GrindingAction,
    val orderNumber: String,
    val scannedAt: String,
    val rowId: String = "",
    val resourceCd: String = "",
    val historyId: String = id
)

internal class GrindingOutbox(
    saved: String?,
    private val persist: (String) -> Boolean
) {
    private var entries = saved?.let(::decode) ?: emptyList()
    val size get() = entries.size
    fun first(): GrindingOperation? = entries.firstOrNull()

    fun hasPending(order: String, vararg actions: GrindingAction): Boolean =
        entries.any { it.action in actions && it.orderNumber == order }

    fun append(entry: GrindingOperation): Boolean = save(entries + entry)

    fun removeFirst(id: String): Boolean {
        check(first()?.id == id)
        return save(entries.drop(1))
    }

    private fun save(next: List<GrindingOperation>): Boolean {
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).use { out ->
            next.forEach {
                out.writeUTF(it.id)
                out.writeUTF(it.action.name)
                out.writeUTF(it.orderNumber)
                out.writeUTF(it.scannedAt)
                out.writeUTF(it.rowId)
                out.writeUTF(it.resourceCd)
                out.writeUTF(it.historyId)
            }
        }
        if (!persist(Base64.getEncoder().encodeToString(bytes.toByteArray()))) return false
        entries = next
        return true
    }

    private fun decode(saved: String): List<GrindingOperation> = runCatching {
        DataInputStream(ByteArrayInputStream(Base64.getDecoder().decode(saved))).use { input ->
            buildList {
                while (input.available() > 0) {
                    val entry = GrindingOperation(
                        input.readUTF(), GrindingAction.valueOf(input.readUTF()), input.readUTF(),
                        input.readUTF(), input.readUTF(), input.readUTF(), input.readUTF()
                    )
                    OffsetDateTime.parse(entry.scannedAt)
                    add(entry)
                }
            }
        }
    }.getOrElse { emptyList() }
}

internal class GrindingIdle(private val timeoutMs: Long) {
    private var lastActive = 0L
    var asleep = false
        private set

    fun active(now: Long) {
        if (!asleep) lastActive = now
    }

    fun remaining(now: Long): Long = (lastActive + timeoutMs - now).coerceAtLeast(0)

    fun sleepIfIdle(now: Long): Boolean {
        if (asleep || remaining(now) > 0) return false
        asleep = true
        return true
    }

    fun wake(now: Long): Boolean {
        if (!asleep) return false
        asleep = false
        lastActive = now
        return true
    }
}

internal object GrindingLowBattery {
    const val THRESHOLD_PERCENT = 10

    /** Two short flashes, then a pause. */
    val PATTERN = listOf(true to 300L, false to 300L, true to 300L, false to 4_100L)

    fun shouldBlink(level: Int, scale: Int, plugged: Boolean): Boolean =
        !plugged && level >= 0 && scale > 0 && level * 100 <= THRESHOLD_PERCENT * scale
}
