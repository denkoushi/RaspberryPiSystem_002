plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
android {
    namespace = "jp.raspisystem.haizen.shell"
    compileSdk = 34
    buildFeatures { buildConfig = true }
    defaultConfig {
        minSdk = 26
        targetSdk = 34
        buildConfigField("String", "HAIZEN_ORIGIN", "\"https://raspberrypi.tail7312a3.ts.net:8443\"")
        versionCode = 11
        versionName = "0.11"
    }
    flavorDimensions += "app"
    productFlavors {
        create("phone") {
            dimension = "app"
                resValue("string", "app_name", "配膳")
            buildConfigField("String", "HAIZEN_START_PATH", "\"/kiosk/mobile-placement\"")
            buildConfigField("boolean", "HAIZEN_VIEWER", "false")
        }
        create("viewer") {
            dimension = "app"
            applicationId = "jp.raspisystem.haizen.viewer"
            versionCode = 12
            versionName = "0.12"
            resValue("string", "app_name", "閲覧")
            buildConfigField("String", "HAIZEN_START_PATH", "\"/kiosk/viewer\"")
            buildConfigField("boolean", "HAIZEN_VIEWER", "true")
        }
        create("grinding") {
            dimension = "app"
            applicationId = "jp.raspisystem.haizen.grinding"
            versionCode = 20
            versionName = "0.20"
            resValue("string", "app_name", "研削")
            // Silero silence that ends a voice question: before 1.5 s of speech, and after it.
            // Override at build time, e.g. -PgrindingQuestionEndSilenceMs=800.
            buildConfigField("int", "GRINDING_QUESTION_START_SILENCE_MS",
                (project.findProperty("grindingQuestionStartSilenceMs") ?: "2000").toString())
            buildConfigField("int", "GRINDING_QUESTION_END_SILENCE_MS",
                (project.findProperty("grindingQuestionEndSilenceMs") ?: "400").toString())
            val threshold = (project.findProperty("grindingQuestionVoiceThreshold") ?: "0.5").toString().toFloat()
            require(threshold in 0f..1f)
            buildConfigField("float", "GRINDING_QUESTION_VOICE_THRESHOLD", "${threshold}f")
            buildConfigField("String", "HAIZEN_START_PATH", "\"/kiosk/mobile-placement\"")
            buildConfigField("boolean", "HAIZEN_VIEWER", "false")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
androidComponents {
    onVariants(selector().withFlavor("app" to "grinding")) { variant ->
        // Ship ONNX Runtime only for the arm64 Xperia. Keep the existing camera ABIs.
        for (abi in listOf("armeabi-v7a", "x86", "x86_64")) {
            variant.packaging.jniLibs.excludes.add("**/$abi/libonnxruntime*.so")
        }
    }
}
dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("androidx.activity:activity-ktx:1.9.0")
    "phoneImplementation"("androidx.camera:camera-core:1.3.4")
    "phoneImplementation"("androidx.camera:camera-camera2:1.3.4")
    "phoneImplementation"("androidx.camera:camera-lifecycle:1.3.4")
    "phoneImplementation"("androidx.camera:camera-view:1.3.4")
    "phoneImplementation"("com.google.mlkit:text-recognition:16.0.1")
    "grindingImplementation"("androidx.camera:camera-core:1.3.4")
    "grindingImplementation"("androidx.camera:camera-camera2:1.3.4")
    "grindingImplementation"("androidx.camera:camera-lifecycle:1.3.4")
    "grindingImplementation"("androidx.camera:camera-view:1.3.4")
    "grindingImplementation"("com.google.mlkit:barcode-scanning:17.2.0")
    "grindingImplementation"("com.microsoft.onnxruntime:onnxruntime-android:1.22.0")
    testImplementation("junit:junit:4.13.2")
}
