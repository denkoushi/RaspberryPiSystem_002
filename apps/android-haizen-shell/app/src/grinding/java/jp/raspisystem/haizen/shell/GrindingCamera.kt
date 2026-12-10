package jp.raspisystem.haizen.shell

import android.annotation.SuppressLint
import android.content.Context
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executors

internal class GrindingCamera(
    context: Context,
    private val onBarcode: (List<String>) -> Unit,
    private val onCameraError: () -> Unit
) {
    private val main = ContextCompat.getMainExecutor(context)
    private val analyzer = Executors.newSingleThreadExecutor()
    private val scanner = BarcodeScanning.getClient(
        BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_CODE_128).build()
    )
    private val provider = ProcessCameraProvider.getInstance(context)
    private var analysis: ImageAnalysis? = null
    private var closed = false
    private var running = false

    @SuppressLint("UnsafeOptInUsageError")
    fun start(owner: LifecycleOwner, view: PreviewView) {
        running = true
        provider.addListener({
            if (closed || !running) return@addListener
            try {
                val preview = Preview.Builder().build().apply { setSurfaceProvider(view.surfaceProvider) }
                val analysisUseCase = ImageAnalysis.Builder()
                    .setResolutionSelector(
                        ResolutionSelector.Builder()
                            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
                            .setResolutionStrategy(ResolutionStrategy.HIGHEST_AVAILABLE_STRATEGY)
                            .setAllowedResolutionMode(ResolutionSelector.PREFER_HIGHER_RESOLUTION_OVER_CAPTURE_RATE)
                            .build()
                    )
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                analysis = analysisUseCase
                analysisUseCase.setAnalyzer(analyzer) { frame ->
                    val image = frame.image
                    if (image == null) {
                        frame.close()
                        return@setAnalyzer
                    }
                    try {
                        scanner.process(InputImage.fromMediaImage(image, frame.imageInfo.rotationDegrees))
                            .addOnCompleteListener(main) { result ->
                                frame.close()
                                if (!closed && result.isSuccessful) {
                                    val orders = result.result.mapNotNull { barcode ->
                                        if (barcode.format == Barcode.FORMAT_CODE_128) grindingOrderNumber(barcode.rawValue) else null
                                    }
                                    if (orders.isNotEmpty()) onBarcode(orders)
                                }
                            }
                    } catch (_: IllegalStateException) {
                        frame.close()
                    }
                }
                provider.get().unbindAll()
                provider.get().bindToLifecycle(owner, CameraSelector.DEFAULT_FRONT_CAMERA, preview, analysisUseCase)
            } catch (_: Exception) {
                onCameraError()
            }
        }, main)
    }

    fun stop() {
        running = false
        if (provider.isDone) provider.get().unbindAll()
    }

    fun close() {
        closed = true
        analysis?.clearAnalyzer()
        scanner.close()
        analyzer.shutdown()
    }
}
