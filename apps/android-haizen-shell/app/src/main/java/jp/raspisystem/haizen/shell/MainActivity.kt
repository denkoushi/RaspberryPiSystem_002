package jp.raspisystem.haizen.shell

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.FilterInputStream
import java.io.IOException
import java.util.concurrent.FutureTask

class MainActivity : ComponentActivity() {
    private val photosOnly = BuildConfig.FLAVOR == "grinding"
    private val startPath = if (photosOnly) HaizenOrigin.SETUP_PHOTOS else BuildConfig.HAIZEN_START_PATH
    private val closePhotos = Runnable { finish() }
    private val nightIdle = ViewerNightIdle()
    private val nightHandler = Handler(Looper.getMainLooper())
    private val nightCheck = Runnable { checkNight() }
    private var nightDark: View? = null
    private var nightShown = false
    private lateinit var appUpdater: AppUpdater
    private lateinit var webView: WebView
    private var scanning = false
    private var pageGeneration = 0
    private var scanGeneration = 0
    private var speechRequest: Any? = null
    private var speechPermissionRequest: Any? = null
    private var speechGeneration = 0
    private var speechRecognizer: SpeechRecognizer? = null
    private var cameraRequest: PermissionRequest? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val scanLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        scanning = false
        if (scanGeneration != pageGeneration || !trustedPage()) return@registerForActivityResult
        val data = result.data
        val fseiban = data?.getStringExtra("fseiban")
        val payload = if (result.resultCode == RESULT_OK && data != null && fseiban != null) {
            JSONObject().put("status", "ok").put("fseiban", fseiban)
                .put("tokens", JSONArray(data.getStringArrayListExtra("tokens") ?: emptyList<String>()))
                .put("text", data.getStringExtra("text") ?: "")
        } else JSONObject().put("status", "cancelled")
        deliverResult("__haizenNativeScanResult", payload)
    }
    private val fileLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        fileCallback = null
    }
    private val cameraLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val request = cameraRequest
        cameraRequest = null
        if (request != null) {
            if (granted && trustedPage() && trusted(request.origin.toString())) {
                request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
            } else request.deny()
        }
    }
    private val speechPermissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val request = speechPermissionRequest
        speechPermissionRequest = null
        if (request != null && speechRequest === request) {
            if (granted && speechGeneration == pageGeneration && trustedPage()) beginSpeech(request)
            else finishSpeech(request)
        }
    }

    private val kiosk by lazy { Kiosk(this) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        kiosk.configure()
        window.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webView = WebView(this)
        // Match the viewer page background while the page loads.
        if (BuildConfig.HAIZEN_VIEWER) webView.setBackgroundColor(Color.rgb(9, 13, 20))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = !photosOnly // File chooser uploads.
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = localDataResponse(request)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (photosOnly) return !HaizenOrigin.isSetupPhotos(request.url.toString(), BuildConfig.HAIZEN_ORIGIN)
                if (trusted(request.url.toString())) return false
                if (request.isForMainFrame) openExternal(request.url)
                return true
            }

            // React Router can change the top-level path without loading another document.
            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                if (photosOnly && !HaizenOrigin.isSetupPhotos(url, BuildConfig.HAIZEN_ORIGIN)) finish()
            }

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                pageGeneration++
                // Only the page that asked may rotate; every new page starts portrait again.
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                cancelSpeech()
                // The launcher result for a dialog left open across navigation is ignored.
                speechPermissionRequest = null
                cameraRequest?.deny()
                cameraRequest = null
                // Also guard navigations that do not invoke shouldOverrideUrlLoading (e.g. POST).
                if (photosOnly && !HaizenOrigin.isSetupPhotos(url, BuildConfig.HAIZEN_ORIGIN)) {
                    view.stopLoading()
                    finish()
                    return
                }
                if (!trusted(url)) {
                    view.stopLoading()
                    openExternal(Uri.parse(url))
                    view.loadUrl(BuildConfig.HAIZEN_ORIGIN + startPath)
                }
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                if (!trustedPage() || !trusted(request.origin.toString()) ||
                    !request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
                    request.deny()
                    return
                }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                } else if (cameraRequest == null) {
                    cameraRequest = request
                    cameraLauncher.launch(Manifest.permission.CAMERA)
                } else request.deny()
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (cameraRequest === request) cameraRequest = null
            }

            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
            ): Boolean {
                if (photosOnly || !trustedPage()) return false
                // Keep one outstanding activity result associated with one callback.
                if (fileCallback != null) {
                    callback.onReceiveValue(null)
                    return true
                }
                fileCallback = callback
                try {
                    fileLauncher.launch(params.createIntent())
                } catch (_: ActivityNotFoundException) {
                    fileCallback = null
                    callback.onReceiveValue(null)
                }
                return true
            }
        }
        // The page's service worker can forward fetches outside WebViewClient; serve local data on both paths.
        ServiceWorkerController.getInstance().setServiceWorkerClient(object : ServiceWorkerClient() {
            override fun shouldInterceptRequest(request: WebResourceRequest) = localDataResponse(request)
        })
        if (!photosOnly) webView.addJavascriptInterface(NativeBridge(), "HaizenNative")
        else webView.addJavascriptInterface(object {
            // Reply only to the trusted top frame. JS interfaces can also be called by iframes.
            @JavascriptInterface fun requestClientKey() {
                runOnUiThread {
                    val key = LocalDataPrefetchWorker.clientKey(this@MainActivity).orEmpty()
                    deliverResult("__grindingClientKey", JSONObject().put("key", key))
                }
            }

            @JavascriptInterface fun close() {
                runOnUiThread { if (trustedPage()) finish() }
            }
        }, "GrindingPhotos")
        val layout = FrameLayout(this)
        layout.addView(webView, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        val updateBanner = TextView(this)
        layout.addView(updateBanner, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,
            (40 * resources.displayMetrics.density).toInt(), Gravity.TOP))
        if (BuildConfig.HAIZEN_VIEWER) {
            nightDark = View(this).apply {
                setBackgroundColor(Color.BLACK)
                visibility = View.GONE
            }
            layout.addView(nightDark, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }
        if (!photosOnly) appUpdater = AppUpdater(this, updateBanner) { LocalDataPrefetchWorker.clientKey(this) }
        setContentView(layout)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (photosOnly) finish()
                else if (webView.canGoBack()) webView.goBack()
            }
        })
        webView.loadUrl(BuildConfig.HAIZEN_ORIGIN + startPath)
        LocalDataPrefetchWorker.schedule(this)
        if (!photosOnly) appUpdater.check()
    }

    override fun onResume() {
        super.onResume()
        resetPhotoTimeout()
        kiosk.resume()
        LocalDataPrefetchWorker.fetchSetupPhotos(this)
        if (::appUpdater.isInitialized) appUpdater.onResume()
        if (BuildConfig.HAIZEN_VIEWER) {
            LocalDataPrefetchWorker.fetchOnce(this)
            checkNight()
        }
    }

    private fun checkNight() {
        nightHandler.removeCallbacks(nightCheck)
        val dark = nightIdle.shouldBeDark(ViewerNightSchedule.isDarkNow(), SystemClock.elapsedRealtime())
        if (dark != nightShown) {
            nightShown = dark
            nightDark?.visibility = if (dark) View.VISIBLE else View.GONE
            window.attributes = window.attributes.apply {
                screenBrightness = if (dark) 0.01f else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            }
        }
        nightHandler.postDelayed(nightCheck, 60_000L)
    }

    private fun resetPhotoTimeout() {
        if (!photosOnly) return
        nightHandler.removeCallbacks(closePhotos)
        nightHandler.postDelayed(closePhotos, 180_000L)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        resetPhotoTimeout()
        kiosk.touch(event)
        if (!BuildConfig.HAIZEN_VIEWER || !nightShown) return super.dispatchTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            nightIdle.wake(SystemClock.elapsedRealtime())
            checkNight()
        }
        return true
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        if (BuildConfig.HAIZEN_VIEWER) nightIdle.active(SystemClock.elapsedRealtime())
    }

    private fun localDataResponse(request: WebResourceRequest): WebResourceResponse? {
        if (request.method != "GET" || !trusted(request.url.toString())) return null
        val path = request.url.encodedPath ?: return null
        val setupPrefix = "/__haizen-native/setup-photo/"
        if (path == "/__haizen-native/setup-photos/manifest") {
            return setupPhotoResponse(SetupPhotoRules.MANIFEST, "application/json")
        }
        if (path.startsWith(setupPrefix)) {
            val image = SetupPhotoRules.parsePath(path.removePrefix(setupPrefix))
            if (image?.variant == "original") return originalPhotoResponse(image)
            return setupPhotoResponse(image?.fileName, image?.mimeType ?: "image/jpeg")
        }
        if (photosOnly) return null
        val photoPrefix = "/__haizen-native/shelf-photo/"
        if (path.startsWith(photoPrefix)) return shelfPhotoResponse(Uri.decode(path.removePrefix(photoPrefix)))
        val prefix = "/__haizen-native/local-data/"
        if (!path.startsWith(prefix)) return null
        val key = path.removePrefix(prefix)
        if (!LocalDataVersions.isValidKey(key)) return null
        val headers = mapOf("Cache-Control" to "no-store")
        return try {
            WebResourceResponse("application/json", "utf-8", 200, "OK", headers,
                FileInputStream(File(filesDir, "local-data/$key.json")))
        } catch (_: FileNotFoundException) {
            WebResourceResponse("application/json", "utf-8", 404, "Not Found", headers,
                ByteArrayInputStream(byteArrayOf()))
        }
    }

    private fun originalPhotoResponse(image: SetupPhotoRules.Image): WebResourceResponse {
        val directory = File(filesDir, SetupPhotoRules.DIRECTORY)
        val target = File(directory, image.fileName)
        val headers = mapOf("Cache-Control" to "no-store")
        try {
            if (!target.isFile) {
                val key = LocalDataPrefetchWorker.clientKey(this)
                if (key.isNullOrBlank()) return setupPhotoResponse(null, "image/jpeg")
                val connection = LocalDataPrefetchWorker.openConnection(image.path, key, SetupPhotoRules.API)
                var streaming = false
                try {
                    connection.connectTimeout = 5_000
                    connection.readTimeout = 15_000
                    if (connection.responseCode != 200) throw IOException("HTTP ${connection.responseCode}")
                    val type = connection.contentType?.substringBefore(';') ?: throw IOException("Missing image type")
                    if (!type.startsWith("image/")) throw IOException("Unexpected type: $type")
                    val length = connection.contentLengthLong
                    // The assets endpoint supplies Content-Length. Pass through if space cannot be guaranteed.
                    if (length < 0 || length > filesDir.usableSpace - SetupPhotoRules.MIN_FREE_BYTES - type.length - 2) {
                        val stream = object : FilterInputStream(connection.inputStream) {
                            override fun close() {
                                try { super.close() } finally { connection.disconnect() }
                            }
                        }
                        streaming = true
                        return WebResourceResponse(type, null, 200, "OK", headers, stream)
                    }
                    if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Cannot create setup-photos")
                    // Stage outside the directory swept by sync, on the same filesystem.
                    val temporary = File.createTempFile("original-", ".tmp", filesDir)
                    try {
                        val copied = connection.inputStream.use { input ->
                            DataOutputStream(temporary.outputStream()).use { output ->
                                output.writeUTF(type) // Publish the original MIME type and bytes together.
                                input.copyTo(output)
                            }
                        }
                        if (copied == 0L || copied != length) throw IOException("Incomplete original")
                        LocalDataPrefetchWorker.publish(temporary, target)
                    } finally { temporary.delete() }
                } finally {
                    if (!streaming) connection.disconnect()
                }
            }
            val stream = DataInputStream(target.inputStream())
            try {
                return WebResourceResponse(stream.readUTF(), null, 200, "OK", headers, stream)
            } catch (e: Exception) {
                stream.close()
                throw e
            }
        } catch (e: Exception) {
            Log.w("SetupPhoto", "Cannot open ${image.fileName}", e)
            return setupPhotoResponse(null, "image/jpeg")
        }
    }

    private fun setupPhotoResponse(name: String?, mimeType: String): WebResourceResponse {
        val headers = mapOf("Cache-Control" to "no-store")
        val encoding = if (mimeType == "application/json") "utf-8" else null
        val stream = try {
            name?.let { FileInputStream(File(filesDir, "${SetupPhotoRules.DIRECTORY}/$it")) }
        } catch (_: FileNotFoundException) { null }
        return if (stream != null) WebResourceResponse(mimeType, encoding, 200, "OK", headers, stream)
            else WebResourceResponse(mimeType, encoding, 404, "Not Found", headers, ByteArrayInputStream(byteArrayOf()))
    }

    private fun shelfPhotoResponse(code: String): WebResourceResponse {
        val headers = mapOf("Cache-Control" to "no-store")
        if (!ShelfPhotoRules.isValidShelfCode(code)) {
            return WebResourceResponse("image/jpeg", null, 404, "Not Found", headers, ByteArrayInputStream(byteArrayOf()))
        }
        return try {
            WebResourceResponse("image/jpeg", null, 200, "OK", headers,
                FileInputStream(File(filesDir, "local-data/shelf-photos/${ShelfPhotoRules.fileName(code)}")))
        } catch (_: FileNotFoundException) {
            WebResourceResponse("image/jpeg", null, 404, "Not Found", headers, ByteArrayInputStream(byteArrayOf()))
        }
    }

    private fun trusted(url: String?) = HaizenOrigin.matches(url, BuildConfig.HAIZEN_ORIGIN)
    private fun trustedPage() = !isDestroyed && if (photosOnly) {
        HaizenOrigin.isSetupPhotos(webView.url, BuildConfig.HAIZEN_ORIGIN)
    } else trusted(webView.url)

    private fun openExternal(uri: Uri) {
        if (kiosk.owner) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            // No installed handler; keep the shell open.
        }
    }

    private fun deliverResult(callback: String, payload: JSONObject) {
        // Activity results and bridge dispatch run on the UI thread. JSON is a quoted
        // string parsed by JS, so OCR quotes/newlines can never become executable code.
        if (trustedPage()) webView.evaluateJavascript(
            "window.$callback && window.$callback(JSON.parse(${JSONObject.quote(payload.toString())}));",
            null
        )
    }

    private fun beginSpeech(request: Any) {
        try {
            val recognizer = SpeechRecognizer.createSpeechRecognizer(this)
            speechRecognizer = recognizer
            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onResults(results: Bundle?) {
                    val texts = SpeechResultRule.clean(results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION))
                    val payload = if (texts.isEmpty()) JSONObject().put("status", "cancelled")
                        else JSONObject().put("status", "ok").put("texts", JSONArray(texts))
                    finishSpeech(request, payload)
                }
                override fun onError(error: Int) { finishSpeech(request) }
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            })
        } catch (_: RuntimeException) {
            finishSpeech(request)
        }
    }

    private fun finishSpeech(
        request: Any, payload: JSONObject = JSONObject().put("status", "cancelled"), cancel: Boolean = false
    ) {
        // Clear the request first: late callbacks from a destroyed recognizer cannot
        // finish a newer request, including after a permission dialog/navigation.
        if (speechRequest !== request) return
        speechRequest = null
        val recognizer = speechRecognizer
        speechRecognizer = null
        try {
            if (cancel) recognizer?.cancel()
        } finally {
            recognizer?.destroy()
        }
        if (speechGeneration == pageGeneration) deliverResult("__haizenNativeSpeechResult", payload)
    }

    private fun cancelSpeech() {
        speechRequest?.let { finishSpeech(it, cancel = true) }
    }

    private inner class NativeBridge {
        @JavascriptInterface
        fun setClientKey(key: String) {
            if (key.isBlank() || key.length > 512) return
            val task = FutureTask {
                if (trustedPage()) LocalDataPrefetchWorker.setClientKey(this@MainActivity, key)
            }
            if (Looper.myLooper() == Looper.getMainLooper()) task.run() else runOnUiThread(task)
            task.get()
        }

        @JavascriptInterface
        fun isAvailable(): Boolean {
            // JS interfaces run on WebView's bridge thread; WebView.url is UI-thread-only.
            if (Looper.myLooper() == Looper.getMainLooper()) return trustedPage()
            val task = FutureTask { trustedPage() }
            runOnUiThread(task)
            return task.get()
        }

        @JavascriptInterface
        fun scanFseiban() {
            runOnUiThread {
                if (!trustedPage()) return@runOnUiThread
                // JS has already registered its callback; answer a busy shell so it never waits forever.
                if (scanning || speechRequest != null || speechPermissionRequest != null) {
                    deliverResult("__haizenNativeScanResult", JSONObject().put("status", "cancelled"))
                    return@runOnUiThread
                }
                scanning = true
                scanGeneration = pageGeneration
                try {
                    val intent = ScanIntent.create(this@MainActivity)
                        ?: throw ActivityNotFoundException("Scanning is not available in this app")
                    scanLauncher.launch(intent)
                } catch (_: ActivityNotFoundException) {
                    scanning = false
                    deliverResult("__haizenNativeScanResult", JSONObject().put("status", "cancelled"))
                }
            }
        }

        @JavascriptInterface
        fun isSpeechAvailable(): Boolean {
            if (Looper.myLooper() == Looper.getMainLooper()) {
                return trustedPage() && SpeechRecognizer.isRecognitionAvailable(this@MainActivity)
            }
            val task = FutureTask { trustedPage() && SpeechRecognizer.isRecognitionAvailable(this@MainActivity) }
            runOnUiThread(task)
            return task.get()
        }

        @JavascriptInterface
        fun startSpeech() {
            runOnUiThread {
                if (!trustedPage()) return@runOnUiThread
                if (scanning || speechRequest != null || speechPermissionRequest != null) {
                    deliverResult("__haizenNativeSpeechResult", JSONObject().put("status", "cancelled"))
                    return@runOnUiThread
                }
                val request = Any()
                speechRequest = request
                speechGeneration = pageGeneration
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    beginSpeech(request)
                } else {
                    speechPermissionRequest = request
                    try {
                        speechPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                    } catch (_: RuntimeException) {
                        speechPermissionRequest = null
                        finishSpeech(request)
                    }
                }
            }
        }

        @JavascriptInterface
        fun setRotationAllowed(allowed: Boolean) {
            runOnUiThread {
                if (!trustedPage()) return@runOnUiThread
                requestedOrientation = if (allowed) {
                    ActivityInfo.SCREEN_ORIENTATION_FULL_USER
                } else {
                    ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                }
            }
        }

        @JavascriptInterface
        fun stopSpeech() {
            runOnUiThread {
                if (!trustedPage()) return@runOnUiThread
                try {
                    speechRecognizer?.stopListening()
                } catch (_: RuntimeException) {
                    cancelSpeech()
                }
            }
        }
    }

    override fun onPause() {
        nightHandler.removeCallbacks(closePhotos)
        nightHandler.removeCallbacks(nightCheck)
        // A permission dialog may pause us before a recognizer exists. Its launcher
        // owns that request; cancel only a running recognizer here.
        if (speechRecognizer != null) cancelSpeech()
        super.onPause()
    }

    override fun onStop() {
        kiosk.dismiss()
        super.onStop()
    }

    override fun onDestroy() {
        if (::appUpdater.isInitialized) appUpdater.close()
        cancelSpeech()
        cameraRequest?.deny()
        cameraRequest = null
        fileCallback?.onReceiveValue(null)
        fileCallback = null
        if (photosOnly) {
            ServiceWorkerController.getInstance().setServiceWorkerClient(null)
            webView.removeJavascriptInterface("GrindingPhotos")
        }
        webView.removeJavascriptInterface("HaizenNative")
        webView.destroy()
        super.onDestroy()
    }
}
