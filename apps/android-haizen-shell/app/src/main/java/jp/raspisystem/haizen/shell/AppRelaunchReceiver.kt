package jp.raspisystem.haizen.shell

import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Reopens the app after an in-app update replaces it, so the device does not stay on the home screen. */
class AppRelaunchReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val launch = if (context.getSystemService(DevicePolicyManager::class.java).isDeviceOwnerApp(context.packageName))
            Kiosk.homeIntent(context.packageName)
        else context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
        try {
            context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) { /* Background start refused; someone opens the app by hand. */ }
    }
}
