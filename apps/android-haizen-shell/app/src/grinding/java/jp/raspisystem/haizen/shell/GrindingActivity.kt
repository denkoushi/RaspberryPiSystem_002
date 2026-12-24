package jp.raspisystem.haizen.shell

import android.Manifest
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.InputType
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.Executors

// The shared WebView sources still compile in this flavor, but have no launcher.
object ScanIntent {
    @Suppress("UNUSED_PARAMETER")
    fun create(context: Context): Intent? = null
}

class GrindingActivity : ComponentActivity() {
    private lateinit var screen: GrindingScreen
    private lateinit var voice: GrindingVoiceChat
    private lateinit var camera: GrindingCamera
    private lateinit var connectivity: ConnectivityManager
    private lateinit var outbox: GrindingOutbox
    private val prefs by lazy { getSharedPreferences("grinding", MODE_PRIVATE) }
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val cooldown = GrindingScanCooldown()
    private val beeper = GrindingBeeper()
    private val retry = Runnable { flush() }
    private val expireChoice = Runnable { endAuto() }
    private val speech = Executors.newSingleThreadExecutor() // Must not block the outbox sender on `worker`.
    private val recentArrivals = GrindingRecentArrivals()
    private val recentDone = GrindingRecentArrivals(RECENT_DONE_MS)
    private val tick = Runnable { countdownStep() }
    private enum class Auto { IDLE, CHECKING, COUNTDOWN, PICK }
    private var auto = Auto.IDLE
    private var autoGeneration = 0
    private var autoOrder = ""
    private var autoCandidates = emptyList<GrindingCandidate>()
    private var countdownLeft = 0
    private var listens = 0
    private var pickRecorder: GrindingRecorder? = null
    private val history = mutableListOf<GrindingResult>()
    private val pendingUndos = mutableSetOf<String>()
    private var last: GrindingResult? = null
    private var clientKey = ""
    private var keyGeneration = 0
    private var editingKey = false
    private var cameraStarted = false
    private var online = false
    private var sending = false
    private var sendBlocked = false
    private var consecutiveConflicts = 0
    private var reportedWaiting = false
    private var closed = false
    private val idle = GrindingIdle(30_000)
    private val idleCheck = Runnable { checkIdle() }
    private lateinit var dark: View
    private lateinit var updater: AppUpdater
    private lateinit var batteryAlert: GrindingBatteryAlert
    private lateinit var sensors: SensorManager
    private val proximity: Sensor? by lazy { sensors.getDefaultSensor(Sensor.TYPE_PROXIMITY) }
    private var askedForMicrophone = false
    private val microphonePermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) screen.hideVoice() else askedForMicrophone = false
    }
    private val proximityEvents = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            val near = event.values[0] < event.sensor.maximumRange
            val now = SystemClock.elapsedRealtime()
            val gesture = voice.state.proximity(
                near, now, idle.asleep, editingKey || clientKey.isEmpty(),
                autoCancellable = auto == Auto.COUNTDOWN || auto == Auto.PICK,
                autoChecking = auto == Auto.CHECKING
            )
            when (gesture) {
                GrindingVoiceState.Gesture.WAKE -> wake(now)
                GrindingVoiceState.Gesture.START -> startVoice()
                GrindingVoiceState.Gesture.CANCEL -> voice.cancel()
                GrindingVoiceState.Gesture.CANCEL_AUTO -> cancelAuto()
                GrindingVoiceState.Gesture.IGNORE -> Unit
            }
            if (near) idle.active(now)
        }

        override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit
    }

    private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startCamera() else showError(GrindingFeedback.INVALID)
    }
    private val networkEvents = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            main.post {
                if (closed) return@post
                online = true
                renderConnection()
                flush()
            }
        }

        override fun onLost(network: Network) {
            main.post {
                if (closed) return@post
                if (connectivity.activeNetwork == null) online = false
                renderConnection()
            }
        }
    }

    private val kiosk by lazy { Kiosk(this) { editKey() } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        kiosk.configure()
        window.statusBarColor = android.graphics.Color.parseColor("#0f1115")
        window.navigationBarColor = window.statusBarColor
        volumeControlStream = AudioManager.STREAM_MUSIC
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        screen = GrindingScreen(this, canOpenPhotos = { auto == Auto.IDLE }) {
            startActivity(Intent(this, MainActivity::class.java))
        }
        voice = GrindingVoiceChat(this, main, screen, beeper) {
            idle.active(SystemClock.elapsedRealtime())
            if (voice.foreground) checkIdle()
        }
        dark = View(this).apply {
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
        }
        setContentView(FrameLayout(this).apply {
            addView(screen)
            addView(dark)
        })
        sensors = getSystemService(SensorManager::class.java)
        updater = AppUpdater(this, screen.update) { clientKey }
        batteryAlert = GrindingBatteryAlert(this, main).also { it.start() }
        // On a device-owner terminal the key is changed only from the admin menu.
        screen.title.setOnLongClickListener { if (!kiosk.owner) editKey(); !kiosk.owner }
        outbox = GrindingOutbox(prefs.getString("pending", null)) { saved ->
            prefs.edit().putString("pending", saved).commit()
        }
        clientKey = prefs.getString("clientKey", "").orEmpty()
        LocalDataPrefetchWorker.setClientKey(this, clientKey)
        sendBlocked = prefs.getBoolean("sendBlocked", false)
        connectivity = getSystemService(ConnectivityManager::class.java)
        online = connectivity.activeNetwork != null
        renderConnection()
        connectivity.registerDefaultNetworkCallback(networkEvents)
        if (clientKey.isEmpty()) editKey() else prepareCamera()
        if (sendBlocked) outbox.first()?.let { showError(GrindingFeedback.ERROR, it) }
        flush()
    }

    private fun editKey() {
        if (editingKey || voice.state.busy) return
        voice.clear()
        editingKey = true
        endAuto()
        val field = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSingleLine = true
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("クライアントキー")
            .setView(field)
            .setPositiveButton("保存", null)
            .setNegativeButton("やめる", null)
            .create()
        dialog.setOnDismissListener {
            editingKey = false
            renderConnection()
            flush()
        }
        dialog.show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val entered = field.text.toString().trim()
            if (entered.isEmpty()) {
                field.error = "クライアントキーを入力してください"
            } else if (prefs.edit().putString("clientKey", entered).remove("sendBlocked").commit()) {
                clientKey = entered
                LocalDataPrefetchWorker.setClientKey(this, clientKey)
                keyGeneration++
                sendBlocked = false
                dialog.dismiss()
                updater.check()
                prepareCamera()
            } else {
                field.error = "保存できません"
            }
        }
    }

    private fun startVoice() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            voice.start(clientKey)
        } else {
            voice.showStatus("マイクの許可がありません")
            if (!askedForMicrophone) {
                askedForMicrophone = true
                microphonePermission.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    private fun prepareCamera() {
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) startCamera()
        else cameraPermission.launch(Manifest.permission.CAMERA)
    }

    private fun startCamera() {
        if (cameraStarted) return
        cameraStarted = true
        camera = GrindingCamera(this, ::onBarcode) { showError(GrindingFeedback.INVALID) }
        camera.start(this, screen.preview)
    }

    override fun onResume() {
        super.onResume()
        kiosk.resume()
        voice.foreground = true
        voice.state.woke(SystemClock.elapsedRealtime())
        proximity?.let { sensors.registerListener(proximityEvents, it, SensorManager.SENSOR_DELAY_NORMAL) }
        wake()
        idle.active(SystemClock.elapsedRealtime())
        checkIdle()
        updater.onResume()
    }

    override fun onPause() {
        sensors.unregisterListener(proximityEvents)
        voice.foreground = false
        voice.cancel()
        voice.stopSpeech()
        endAuto()
        main.removeCallbacks(idleCheck)
        super.onPause()
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        kiosk.touch(event)
        if (!idle.asleep) return super.dispatchTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_DOWN) wake()
        return true
    }

    private fun checkIdle() {
        main.removeCallbacks(idleCheck)
        val now = SystemClock.elapsedRealtime()
        if (editingKey || voice.state.busy || voice.speaking || voice.waitingForAnswer || auto != Auto.IDLE) idle.active(now)
        if (idle.sleepIfIdle(now)) {
            voice.clear()
            if (cameraStarted) camera.stop()
            dark.visibility = View.VISIBLE
            setBrightness(0.01f)
        } else if (!idle.asleep) {
            main.postDelayed(idleCheck, idle.remaining(now))
        }
    }

    private fun wake(now: Long = SystemClock.elapsedRealtime()) {
        if (!idle.wake(now)) return
        voice.state.woke(now)
        dark.visibility = View.GONE
        setBrightness(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE)
        if (cameraStarted) camera.start(this, screen.preview)
        checkIdle()
        updater.check()
    }

    private fun setBrightness(value: Float) {
        window.attributes = window.attributes.apply { screenBrightness = value }
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        idle.active(SystemClock.elapsedRealtime())
        if (auto == Auto.PICK) resetChoiceTimeout()
    }

    private fun resetChoiceTimeout() {
        main.removeCallbacks(expireChoice)
        main.postDelayed(expireChoice, 30_000)
    }

    private fun onBarcode(orders: List<String>) {
        if (!voice.foreground || idle.asleep) return
        val now = SystemClock.elapsedRealtime()
        val order = orders.filter { cooldown.accept(it, now) }.firstOrNull() ?: return
        idle.active(now)
        if (editingKey || clientKey.isEmpty() || auto != Auto.IDLE) return
        voice.clear(forScan = true)
        if (recentDone.isRecent(order, now) || outbox.hasPending(order, GrindingAction.COMPLETE, GrindingAction.UNDO, GrindingAction.UNDO_ARRIVAL)) return
        if (recentArrivals.isRecent(order, now) || outbox.hasPending(order, GrindingAction.ARRIVAL)) {
            screen.showNotice("さっき着を付けました", order, "#3a4252")
        } else if (!online) {
            arrive(order)
        } else {
            checkNext(order)
        }
    }

    private fun arrive(order: String) {
        recentArrivals.record(order, SystemClock.elapsedRealtime())
        submit(operation(GrindingAction.ARRIVAL, order))
    }

    private fun checkNext(order: String) {
        val generation = ++autoGeneration
        auto = Auto.CHECKING
        autoOrder = order
        request({ scanNext(order) }) { result ->
            if (generation != autoGeneration || auto != Auto.CHECKING) return@request
            updateConnectivity(result)
            auto = Auto.IDLE
            idle.active(SystemClock.elapsedRealtime())
            val failure = result.exceptionOrNull()
            if (failure is GrindingApi.Rejected) {
                showError(GrindingFeedback.ERROR, operation(GrindingAction.ARRIVAL, order))
                return@request
            }
            if (failure != null) {
                // Without the answer this may be a completion: never turn it into an arrival.
                showError(GrindingFeedback.ERROR, operation(GrindingAction.ARRIVAL, order))
                return@request
            }
            val next = result.getOrThrow()
            when {
                next.next == GrindingNext.ARRIVAL -> arrive(order)
                next.next == GrindingNext.COMPLETE && next.candidates.isNotEmpty() -> startCountdown(order, next.candidates)
                else -> showResult(operation(GrindingAction.COMPLETE, order), GrindingFeedback.NONE)
            }
        }
    }

    private fun startCountdown(order: String, candidates: List<GrindingCandidate>) {
        autoGeneration++
        auto = Auto.COUNTDOWN
        autoOrder = order
        autoCandidates = candidates
        countdownLeft = 3
        countdownStep()
    }

    private fun countdownStep() {
        if (auto != Auto.COUNTDOWN) return
        idle.active(SystemClock.elapsedRealtime())
        if (countdownLeft == 0) {
            val candidates = autoCandidates
            if (candidates.size == 1) completePick(candidates.first()) else startPick()
            return
        }
        screen.showNotice("完 $countdownLeft", autoOrder, "#1d4fd1", fill = true, size = 96)
        beeper.play(GrindingSound.TICK)
        countdownLeft--
        main.postDelayed(tick, 1_000)
    }

    private fun startPick() {
        auto = Auto.PICK
        listens = 0
        val generation = ++autoGeneration
        renderResults()
        resetChoiceTimeout()
        screen.showCandidates(autoOrder, autoCandidates, { pick ->
            if (generation == autoGeneration) completePick(pick)
        }, { endAuto() })
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) listen(generation)
    }

    private fun listen(generation: Int) {
        if (generation != autoGeneration || auto != Auto.PICK) return
        listens++
        screen.showMicrophone(true)
        beeper.play(GrindingSound.READ)
        pickRecorder = GrindingRecorder { result ->
            main.post { if (!closed && generation == autoGeneration && auto == Auto.PICK) heard(generation, result.map { it?.wav }) }
        }.also { it.start() }
    }

    private fun heard(generation: Int, result: Result<ByteArray?>) {
        pickRecorder = null
        screen.showMicrophone(false)
        val wav = result.getOrNull()
        if (wav == null) {
            listenFailed(generation)
            return
        }
        val key = clientKey
        val candidates = autoCandidates
        speech.execute {
            val text = runCatching { GrindingApi(key).transcribe(wav).text }.getOrNull()
            main.post {
                if (closed || generation != autoGeneration || auto != Auto.PICK) return@post
                val match = text?.let { grindingPickByVoice(it, candidates) }
                if (match == null) {
                    listenFailed(generation)
                } else {
                    beeper.play(GrindingSound.VOICE_END)
                    completePick(match)
                }
            }
        }
    }

    private fun listenFailed(generation: Int) {
        beeper.play(GrindingSound.ERROR)
        if (listens < 3) main.postDelayed({ listen(generation) }, 600)
    }

    private fun completePick(pick: GrindingCandidate) {
        val order = autoOrder
        endAuto()
        recentDone.record(order, SystemClock.elapsedRealtime())
        submit(operation(GrindingAction.COMPLETE, order).copy(rowId = pick.rowId, resourceCd = pick.resourceCd))
    }

    private fun cancelAuto() {
        val order = autoOrder
        endAuto()
        recentDone.record(order, SystemClock.elapsedRealtime())
        beeper.play(GrindingSound.UNDO)
        screen.showNotice("取りやめました", order, "#3a4252")
    }

    private fun endAuto() {
        auto = Auto.IDLE
        autoGeneration++
        pickRecorder?.cancel()
        pickRecorder = null
        main.removeCallbacks(tick)
        main.removeCallbacks(expireChoice)
        screen.showMicrophone(false)
        screen.hideCandidates()
        idle.active(SystemClock.elapsedRealtime())
        renderResults()
    }

    private fun operation(action: GrindingAction, order: String) =
        GrindingOperation(UUID.randomUUID().toString(), action, order,
            OffsetDateTime.now().format(DateTimeFormatter.ISO_OFFSET_DATE_TIME))

    private fun undo(entry: GrindingOperation) {
        // While a scan of a slip is being decided, an undo could race the decision into a completion.
        if (editingKey || clientKey.isEmpty() || entry.historyId in pendingUndos || auto != Auto.IDLE) return
        val arrival = entry.action == GrindingAction.ARRIVAL
        val undo = operation(if (arrival) GrindingAction.UNDO_ARRIVAL else GrindingAction.UNDO, entry.orderNumber).copy(
            rowId = entry.rowId, resourceCd = entry.resourceCd, historyId = entry.historyId
        )
        if (arrival) {
            recentArrivals.forget(entry.orderNumber)
            recentDone.record(entry.orderNumber, SystemClock.elapsedRealtime())
        }
        submit(undo)
    }

    private fun submit(entry: GrindingOperation) {
        val waiting = outbox.size > 0 || !online
        if (!outbox.append(entry)) {
            showError(GrindingFeedback.ERROR, entry)
            return
        }
        if (entry.action == GrindingAction.UNDO || entry.action == GrindingAction.UNDO_ARRIVAL) pendingUndos.add(entry.historyId)
        if (waiting) showResult(entry, GrindingFeedback.QUEUED) else renderResults()
        renderConnection()
        flush()
    }

    private fun flush() {
        main.removeCallbacks(retry)
        if (sending || closed || editingKey || sendBlocked || clientKey.isEmpty()) return
        val entry = outbox.first() ?: return
        val sentWithKeyGeneration = keyGeneration
        sending = true
        request({ send(entry) }) { result ->
            sending = false
            updateConnectivity(result)
            val rejection = result.exceptionOrNull() as? GrindingApi.Rejected
            val status = rejection?.status
            consecutiveConflicts = if (status == 409) consecutiveConflicts + 1 else 0
            if (status == 401 || status == 403) {
                if (sentWithKeyGeneration == keyGeneration) {
                    sendBlocked = true
                    prefs.edit().putBoolean("sendBlocked", true).apply()
                    showError(GrindingFeedback.ERROR, entry)
                } else {
                    flush()
                }
                return@request
            }
            if (result.isSuccess || (rejection != null && (status != 409 || consecutiveConflicts >= 5))) {
                if (outbox.removeFirst(entry.id)) {
                    consecutiveConflicts = 0
                    reportedWaiting = false
                    pendingUndos.remove(entry.historyId)
                    if (entry.action == GrindingAction.ARRIVAL && (result.isFailure || result.getOrNull() == null)) {
                        recentArrivals.forget(entry.orderNumber)
                    }
                    if (result.isFailure) {
                        val isUndo = entry.action == GrindingAction.UNDO || entry.action == GrindingAction.UNDO_ARRIVAL
                        if (entry.action == GrindingAction.UNDO) {
                            showResult(entry.copy(action = GrindingAction.COMPLETE), GrindingFeedback.COMPLETED, silent = true)
                        } else if (entry.action == GrindingAction.UNDO_ARRIVAL) {
                            // The arrival stays, so the slip still in front of the camera must not count as new.
                            recentArrivals.record(entry.orderNumber, SystemClock.elapsedRealtime())
                            showResult(entry.copy(action = GrindingAction.ARRIVAL), GrindingFeedback.ARRIVED, silent = true)
                        }
                        showError(GrindingFeedback.ERROR, entry, keepHistory = !isUndo)
                    } else {
                        val resource = result.getOrNull()
                        val feedback = when (entry.action) {
                            GrindingAction.ARRIVAL -> if (resource == null) GrindingFeedback.NONE else GrindingFeedback.ARRIVED
                            GrindingAction.COMPLETE -> GrindingFeedback.COMPLETED
                            GrindingAction.UNDO, GrindingAction.UNDO_ARRIVAL -> GrindingFeedback.UNDONE
                        }
                        showResult(entry.copy(resourceCd = resource.orEmpty()), feedback)
                    }
                    renderConnection()
                    flush()
                } else {
                    showError(GrindingFeedback.ERROR, entry)
                    main.postDelayed(retry, 5_000)
                }
            } else {
                if (!reportedWaiting && history.none { it.entry.id == entry.id && it.feedback == GrindingFeedback.QUEUED }) {
                    showResult(entry, GrindingFeedback.QUEUED)
                }
                reportedWaiting = true
                main.postDelayed(retry, 5_000)
            }
        }
    }

    private fun <T> request(call: GrindingApi.() -> T, done: (Result<T>) -> Unit) {
        val key = clientKey
        worker.execute {
            val result = runCatching { GrindingApi(key).call() }
            main.post { if (!closed) done(result) }
        }
    }

    private fun updateConnectivity(result: Result<*>) {
        online = result.isSuccess || result.exceptionOrNull() is GrindingApi.Rejected
        renderConnection()
    }

    private fun showError(
        feedback: GrindingFeedback,
        entry: GrindingOperation = operation(GrindingAction.ARRIVAL, ""),
        keepHistory: Boolean = false
    ) {
        showResult(entry, feedback, keepHistory = keepHistory)
    }

    private fun showResult(
        entry: GrindingOperation,
        feedback: GrindingFeedback,
        keepHistory: Boolean = true,
        silent: Boolean = false
    ) {
        idle.active(SystemClock.elapsedRealtime())
        val result = GrindingResult(entry, feedback)
        last = result
        if (keepHistory) {
            val index = history.indexOfFirst { it.entry.historyId == entry.historyId }
            if (index >= 0) history[index] = result else history.add(0, result)
            if (history.size > 5) history.removeAt(5)
        }
        if (!silent && voice.state.phase != GrindingVoiceState.Phase.RECORDING) beeper.play(feedback.sound)
        renderResults()
    }

    private fun renderConnection() = screen.showConnection(online && clientKey.isNotEmpty(), outbox.size)
    private fun renderResults() {
        if (auto == Auto.COUNTDOWN) return // The next tick redraws the countdown; results show once it ends.
        screen.showResults(last, history, pendingUndos, ::undo)
    }

    override fun onStop() {
        kiosk.dismiss()
        super.onStop()
    }

    override fun onDestroy() {
        closed = true
        connectivity.unregisterNetworkCallback(networkEvents)
        main.removeCallbacksAndMessages(null)
        if (cameraStarted) camera.close()
        worker.shutdownNow()
        speech.shutdownNow()
        pickRecorder?.cancel()
        voice.close()
        beeper.close()
        updater.close()
        batteryAlert.stop()
        super.onDestroy()
    }
}
