package jp.raspisystem.haizen.shell

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.os.BatteryManager
import android.os.Handler

/** Blinks the rear flash while the battery is low and unplugged, so someone puts the device on charge. */
internal class GrindingBatteryAlert(private val context: Context, private val main: Handler) {
    private val cameras = context.getSystemService(CameraManager::class.java)
    private val torchId: String? = runCatching {
        cameras.cameraIdList.firstOrNull { id ->
            val c = cameras.getCameraCharacteristics(id)
            c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true &&
                c.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
        }
    }.getOrNull()
    private var blinking = false
    private var step = 0
    private val tick = object : Runnable {
        override fun run() {
            if (!blinking) return
            val (on, delayMs) = GrindingLowBattery.PATTERN[step % GrindingLowBattery.PATTERN.size]
            setTorch(on)
            step++
            main.postDelayed(this, delayMs)
        }
    }
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = update(intent)
    }

    fun start() {
        if (torchId == null) return
        context.registerReceiver(receiver, IntentFilter(Intent.ACTION_BATTERY_CHANGED))?.let(::update)
    }

    fun stop() {
        if (torchId == null) return
        runCatching { context.unregisterReceiver(receiver) }
        setBlinking(false)
    }

    private fun update(intent: Intent) {
        setBlinking(GrindingLowBattery.shouldBlink(
            intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1),
            intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1),
            intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
        ))
    }

    private fun setBlinking(enabled: Boolean) {
        if (blinking == enabled) return
        blinking = enabled
        main.removeCallbacks(tick)
        if (enabled) {
            step = 0
            main.post(tick)
        } else {
            setTorch(false)
        }
    }

    private fun setTorch(on: Boolean) {
        val id = torchId ?: return
        try { cameras.setTorchMode(id, on) } catch (_: Exception) { /* Flash busy; try again on the next blink. */ }
    }
}
