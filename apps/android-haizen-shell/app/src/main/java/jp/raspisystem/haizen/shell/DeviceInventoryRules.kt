package jp.raspisystem.haizen.shell

/** 端末から読んだ生の値を、機器台帳の表記に整える。読めない項目は null。 */
object DeviceInventoryRules {
    fun cpu(socManufacturer: String?, socModel: String?, cores: Int?, maxKHz: Long?): String? {
        val parts = listOfNotNull(
            socManufacturer?.takeUnless { it.isBlank() || it == "unknown" },
            socModel?.takeUnless { it.isBlank() || it == "unknown" },
            cores?.takeIf { it > 0 }?.let { "${it}コア" },
            maxKHz?.takeIf { it > 0 }?.let {
                val tenths = (it + 50_000) / 100_000
                if (tenths % 10 == 0L) "${tenths / 10}GHz" else "${tenths / 10}.${tenths % 10}GHz"
            },
        )
        return parts.joinToString(" ").ifEmpty { null }
    }

    fun memory(totalBytes: Long?): String? =
        totalBytes?.takeIf { it > 0 }?.let { "${(it + (1L shl 30) - 1) / (1L shl 30)}GB" }

    fun capacity(totalBytes: Long?): String? {
        val gb = totalBytes?.let { (it + 500_000_000) / 1_000_000_000 }?.takeIf { it > 0 } ?: return null
        return if (gb >= 1000) "${(gb + 500) / 1000}TB" else "${gb}GB"
    }
}
