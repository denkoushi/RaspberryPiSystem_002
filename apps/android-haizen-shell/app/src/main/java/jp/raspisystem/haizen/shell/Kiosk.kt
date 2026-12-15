package jp.raspisystem.haizen.shell

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.AlertDialog
import android.app.PendingIntent
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.app.admin.SystemUpdatePolicy
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.UserManager
import android.provider.Settings
import android.text.InputType
import android.view.MotionEvent
import android.widget.EditText
import android.widget.LinearLayout

class KioskAdminReceiver : DeviceAdminReceiver()

internal class Kiosk(private val activity: Activity, private val editKey: (() -> Unit)? = null) {
    private val policy = activity.getSystemService(DevicePolicyManager::class.java)
    private val pkg = activity.packageName
    private val admin = ComponentName(activity, KioskAdminReceiver::class.java)
    private val alias = ComponentName(pkg, "jp.raspisystem.haizen.shell.KioskHome")
    private val pm = activity.packageManager
    private val prefs by lazy { pinPrefs(activity) }
    private val taps = CornerTaps()
    private var dialog: AlertDialog? = null
    val owner get() = isOwner(activity)

    companion object {
        private var unlockedAt: Long? = null
        private const val TIMEOUT = 600_000L

        fun isOwner(context: Context) =
            context.getSystemService(DevicePolicyManager::class.java).isDeviceOwnerApp(context.packageName)

        private fun pinPrefs(context: Context) = context.getSharedPreferences("kiosk_pin", Context.MODE_PRIVATE)

        /** The HOME alias is enabled only once the device is owned and the PIN is set. */
        fun locksHome(context: Context) = isOwner(context) && pinPrefs(context).contains("hash")

        fun homeIntent(pkg: String) = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            .setPackage(pkg).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    private val alarms = activity.getSystemService(AlarmManager::class.java)
    private fun relock() = PendingIntent.getActivity(activity, 0, homeIntent(pkg), PendingIntent.FLAG_IMMUTABLE)

    private fun endBreak() {
        unlockedAt = null
        alarms.cancel(relock())
    }

    fun configure() {
        if (!owner) return
        for (permission in listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)) {
            if (policy.getPermissionGrantState(admin, pkg, permission) != DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
                policy.setPermissionGrantState(admin, pkg, permission, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
        }
        if (!prefs.contains("hash")) return
        allowChooser()
        if (Build.VERSION.SDK_INT >= 28) {
            var flags = DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO or
                DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS
            if (Build.VERSION.SDK_INT >= 30)
                flags = flags or DevicePolicyManager.LOCK_TASK_FEATURE_BLOCK_ACTIVITY_START_IN_TASK
            if (policy.getLockTaskFeatures(admin) != flags) policy.setLockTaskFeatures(admin, flags)
        }
        if (pm.getComponentEnabledSetting(alias) != PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
            setHomeEnabled(true)
            policy.clearPackagePersistentPreferredActivities(admin, pkg)
            policy.addPersistentPreferredActivity(admin, IntentFilter(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_HOME)
                addCategory(Intent.CATEGORY_DEFAULT)
            }, alias)
        }
        policy.addUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT)
        val update = policy.systemUpdatePolicy
        if (update?.installWindowStart != 60 || update.installWindowEnd != 240)
            policy.setSystemUpdatePolicy(admin, SystemUpdatePolicy.createWindowedInstallPolicy(60, 240))
    }

    private fun setHomeEnabled(enabled: Boolean) {
        val state = if (enabled) PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        pm.setComponentEnabledSetting(alias, state, PackageManager.DONT_KILL_APP)
    }

    private fun allowChooser() {
        val packages = mutableSetOf(pkg)
        if (BuildConfig.FLAVOR == "phone") {
            val chooser = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            for (result in pm.queryIntentActivities(chooser, 0)) {
                val info = result.activityInfo
                if (info.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM != 0) packages.add(info.packageName)
            }
        }
        if (policy.getLockTaskPackages(admin).toSet() != packages)
            policy.setLockTaskPackages(admin, packages.toTypedArray())
    }

    private fun locked() = activity.getSystemService(ActivityManager::class.java).lockTaskModeState ==
        ActivityManager.LOCK_TASK_MODE_LOCKED

    fun resume() {
        if (!owner) return
        if (!prefs.contains("hash")) {
            if (dialog == null) pinDialog(setup = true)
            return
        }
        val since = unlockedAt
        if (since != null && dialog?.isShowing == true && SystemClock.elapsedRealtime() - since < TIMEOUT) return
        endBreak()
        configure()
        if (!locked() && policy.isLockTaskPermitted(pkg)) activity.startLockTask()
    }

    fun touch(event: MotionEvent) {
        if (event.actionMasked != MotionEvent.ACTION_DOWN || dialog != null) return
        val density = activity.resources.displayMetrics.density
        if (taps.down(event.x / density, event.y / density, event.eventTime) && owner && prefs.contains("hash"))
            pinDialog(setup = false)
    }

    private fun show(builder: AlertDialog.Builder): AlertDialog {
        val current = builder.create()
        current.setOnDismissListener { if (dialog === current) dialog = null }
        dialog = current
        current.show()
        return current
    }

    private fun pinDialog(setup: Boolean) {
        val changing = setup && prefs.contains("hash")
        fun field(hint: String) = EditText(activity).apply {
            this.hint = hint
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            isSaveEnabled = false
        }
        val first = field("暗証番号")
        val second = if (setup) field("もう一度") else null
        val fields = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            addView(first)
            if (second != null) addView(second)
        }
        val title = when {
            changing -> "暗証番号を変える"
            setup -> "暗証番号を決める"
            else -> "暗証番号"
        }
        val builder = AlertDialog.Builder(activity).setTitle(title).setView(fields)
            .setCancelable(!setup || changing).setPositiveButton("決定", null)
        if (changing) builder.setOnCancelListener { returnToLock() }
        val prompt = show(builder)
        prompt.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val rule = KioskPin(prefs.getInt("failures", 0), prefs.getLong("until", 0))
            val pin = first.text.toString()
            if (second != null) {
                val hash = rule.create(pin, second.text.toString())
                if (hash == null) {
                    first.error = if (pin != second.text.toString()) "一致しません" else "4〜8桁"
                    return@setOnClickListener
                }
                prefs.edit().clear().putString("hash", hash).apply()
                returnToLock()
            } else {
                val now = System.currentTimeMillis()
                val ok = rule.verify(pin, prefs.getString("hash", null) ?: return@setOnClickListener, now)
                prefs.edit().putInt("failures", rule.failures).putLong("until", rule.blockedUntil).apply()
                first.text.clear()
                if (!ok) {
                    first.error = if (now < rule.blockedUntil) "しばらく待ってください" else "違います"
                    return@setOnClickListener
                }
                prompt.dismiss()
                menu()
            }
        }
    }

    private fun returnToLock() {
        dismiss()
        resume()
    }

    private fun unlock() {
        if (locked()) activity.stopLockTask()
        val now = SystemClock.elapsedRealtime()
        unlockedAt = now
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, now + TIMEOUT, relock())
    }

    private fun menu() {
        val items = arrayOf("設定を開く", "ホーム画面を開く", "アプリを閉じる", "固定に戻す", "暗証番号を変える", "管理者を外す") +
            (if (editKey != null) arrayOf("クライアントキーを入れ直す") else emptyArray())
        val menu = show(AlertDialog.Builder(activity).setItems(items) { _, index ->
            if (index == 6) {
                returnToLock()
                editKey?.invoke()
            } else if (index == 3) returnToLock() else {
                if (index in 0..2) unlock()
                when (index) {
                    // A task of its own, so Home brings this app back instead of the settings.
                    0 -> activity.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    1 -> openHome()
                    2 -> {
                        openHome()
                        activity.finishAndRemoveTask()
                    }
                    4 -> pinDialog(setup = true)
                    5 -> confirmRemoval()
                }
            }
        })
        // A main-thread handler, not the list view: the view's queue did not run on the Xperia.
        val handler = Handler(Looper.getMainLooper())
        val close = Runnable { if (menu.isShowing) menu.dismiss() }
        fun resetTimeout() {
            handler.removeCallbacks(close)
            handler.postDelayed(close, 60_000L)
        }
        menu.listView.setOnTouchListener { _, _ -> resetTimeout(); false }
        menu.setOnKeyListener { _, _, _ -> resetTimeout(); false }
        menu.setOnDismissListener {
            handler.removeCallbacks(close)
            if (dialog === menu) dialog = null
        }
        resetTimeout()
    }

    private fun openHome() {
        val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val launcher = pm.queryIntentActivities(home, PackageManager.MATCH_DEFAULT_ONLY)
            .map { it.activityInfo }.filter { it.packageName != pkg }
            .maxByOrNull { it.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM }
        if (launcher == null) returnToLock()
        else activity.startActivity(home.setClassName(launcher.packageName, launcher.name))
    }

    private fun confirmRemoval() {
        show(AlertDialog.Builder(activity).setTitle("管理者を外しますか？")
            .setOnCancelListener { returnToLock() }
            .setNegativeButton("戻る") { _, _ -> returnToLock() }
            .setPositiveButton("外す") { _, _ ->
                if (locked()) activity.stopLockTask()
                endBreak()
                policy.clearPackagePersistentPreferredActivities(admin, pkg)
                setHomeEnabled(false)
                policy.clearUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT)
                policy.clearDeviceOwnerApp(pkg)
            })
    }

    fun dismiss() {
        dialog?.dismiss()
        dialog = null
    }
}
