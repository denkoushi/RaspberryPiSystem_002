package jp.raspisystem.haizen.shell

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

// The window starts under the status bar, so the corner reaches below it to the app's title.
private const val CORNER_DP = 96f

internal class CornerTaps {
    private val times = ArrayDeque<Long>()

    fun down(xDp: Float, yDp: Float, time: Long): Boolean {
        if (xDp < 0 || yDp < 0 || xDp >= CORNER_DP || yDp >= CORNER_DP) return false
        while (times.isNotEmpty() && time - times.first() > 3000) times.removeFirst()
        times.addLast(time)
        if (times.size < 5) return false
        times.clear()
        return true
    }
}

internal class KioskPin(var failures: Int = 0, var blockedUntil: Long = 0) {
    fun create(pin: String, repeat: String): String? {
        if (pin != repeat || !pin.matches(Regex("[0-9]{4,8}"))) return null
        val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
        return Base64.getEncoder().encodeToString(salt + derive(pin, salt))
    }

    fun verify(pin: String, saved: String, now: Long): Boolean {
        if (blockedUntil - now > 30_000) blockedUntil = 0
        if (now < blockedUntil) return false
        val bytes = Base64.getDecoder().decode(saved)
        val valid = MessageDigest.isEqual(bytes.copyOfRange(16, bytes.size),
            derive(pin, bytes.copyOfRange(0, 16)))
        failures = if (valid) 0 else failures + 1
        if (failures == 5) {
            blockedUntil = now + 30_000
            failures = 0
        }
        return valid
    }

    private fun derive(pin: String, salt: ByteArray): ByteArray {
        val spec = PBEKeySpec(pin.toCharArray(), salt, 100_000, 256)
        return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
    }
}
