package com.pristineaudio

import com.pristineaudio.app.NativeAnalyzerModuleSpec
import com.pristineaudio.app.NativeDSPModuleSpec
import com.pristineaudio.app.NativeDeviceModuleSpec
import com.pristineaudio.app.NativeMediaStoreModuleSpec
import com.pristineaudio.app.NativePlaybackModuleSpec
import com.pristineaudio.app.NativePlaybackServiceSpec
import com.pristineaudio.app.NativeVisualizerBridgeSpec
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.pristineaudio.MediaStoreModule
import com.pristineaudio.audio.NativeAnalyzerModule
import com.pristineaudio.audio.NativeDeviceModule
import com.pristineaudio.audio.NativePlaybackModule
import com.pristineaudio.dsp.NativeDSPModule
import com.pristineaudio.playback.NativePlaybackService
import com.pristineaudio.visualizer.NativeVisualizerBridge

// =====================================================
// PAKET TURBOMODULE (E4, 2026-12-01; E5, 2026-12-01; E6, 2026-12-01;
// E7, 2026-12-01; E8, 2026-12-02; E9, 2026-12-02; E10, 2026-12-02) —
// modul yang sudah bermigrasi: NativeDSPModule (E4),
// NativePlaybackModule (E5), NativePlaybackService (E6),
// NativeVisualizerBridge (E7), NativeAnalyzerModule (E8),
// MediaStoreModule (E9), NativeDeviceModule (E10).
// MIGRASI SELESAI — 0 modul legacy tersisa.
// =====================================================
//
// Codegen (`type: "modules"`) TIDAK menghasilkan file *Package —
// pendaftarannya ditulis tangan di sini, mengikuti pola resmi RN 0.83:
// BaseReactPackage (pengganti TurboReactPackage yang deprecated) +
// getModule + getReactModuleInfoProvider dengan isTurboModule = true.
//
// ReactPackageTurboModuleManagerDelegate hanya melayani modul dengan
// isTurboModule == true lewat jalur TurboModule (JSI, tanpa antrean
// bridge legacy); modul yang sama TIDAK BOLEH juga terdaftar di
// PristineAudioPackage legacy (pendaftaran ganda). Modul lain (2 sisa)
// tetap di PristineAudioPackage sampai giliran migrasinya masing-masing.
//
// Bila modul TurboModule berikutnya bermigrasi, tambahkan satu cabang
// `when` di getModule + satu entri di map provider di bawah.
//
// PERHATIAN needsEagerInit: DSP lazy (false) karena JS memanggilnya
// langsung dan tidak ada yang bergantung pada keberadaan instansinya.
// Playback EAGER (true) — PlaybackNativeBridge bergantung pada companion
// `NativePlaybackModule.instance` untuk SEMUA perintah transport dari
// service / notifikasi / headset, dan JS tidak pernah memanggil modul
// ini langsung (0 importer spec). Dengan lazy, instance tetap null
// sampai JS pertama memanggil modul ini — yang tidak pernah terjadi.
// Service LAZY (false, E6) — tidak ada pihak Kotlin/Java yang bergantung
// pada instance modul ini (companion tanpa `instance`, tanpa
// `getNativeModule(...)` di tree; event di-emit PlaybackNativeBridge
// lewat RCTDeviceEventEmitter global; foreground service dimulai via
// Intent dari startService() yang hanya dipanggil JS). JS satu-satunya
// pemanggil, seperti DSP — lazy aman, paritas lifecycle dengan legacy.
// Visualizer LAZY (false, E7) — sama: companion tanpa `instance`, tanpa
// `getNativeModule(...)` di tree, tanpa event native→JS (polling-only
// via getFFTData); JS (VisualizerService, satu setInterval, await)
// satu-satunya pemanggil.
// Analyzer LAZY (false, E8) — sama: companion hanya NAME + TAG (tanpa
// `instance`), 0 referensi `NativeAnalyzerModule.` sebagai kelas di tree
// Kotlin, tanpa event native→JS (spec hanya analyzeFile); JS
// (spectralAnalysis.ts, satu pemanggil) satu-satunya pemanggil — analisis
// offline, modul dibuat saat JS pertama memanggil.
// MediaStore LAZY (false, E9) — sama: companion hanya NAME (tanpa
// `instance`), 0 referensi `MediaStoreModule.` sebagai kelas di tree
// Kotlin, tanpa event native→JS (spec hanya queryAudioFiles +
// getAlbumArtUri); JS (wrapper native/MediaStoreModule.ts, dipakai
// scanner/enricher/dll.) satu-satunya pemanggil. onCatalystInstanceDestroy
// (shutdown scanExecutor, F12) dipertahankan di kelasnya.
// Device LAZY (false, E10) — companion hanya NAME (tanpa `instance`),
// 0 referensi `NativeDeviceModule.` sebagai kelas di tree Kotlin, tidak
// ada `getNativeModule(...)` di tree; event "PristineDeviceChange" tetap
// mengalir lewat RCTDeviceEventEmitter (spec mendeklarasikan
// addListener/removeListeners, pola E6). JS memanaskan modul ini di boot
// (_layout: listDevices() warm-up, F2) — modul dibuat saat warm-up,
// initialize() jalan di sana, listDevices me-resync daftar device.
class PristineAudioTurboPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
        return when (name) {
            NativeAnalyzerModuleSpec.NAME -> NativeAnalyzerModule(reactContext)
            NativeDSPModuleSpec.NAME -> NativeDSPModule(reactContext)
            NativeDeviceModuleSpec.NAME -> NativeDeviceModule(reactContext)
            NativeMediaStoreModuleSpec.NAME -> MediaStoreModule(reactContext)
            NativePlaybackModuleSpec.NAME -> NativePlaybackModule(reactContext)
            NativePlaybackServiceSpec.NAME -> NativePlaybackService(reactContext)
            NativeVisualizerBridgeSpec.NAME -> NativeVisualizerBridge(reactContext)
            else -> null
        }
    }

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
        return ReactModuleInfoProvider {
            mapOf(
                NativeAnalyzerModuleSpec.NAME to ReactModuleInfo(
                    NativeAnalyzerModuleSpec.NAME,
                    NativeAnalyzerModule::class.java.name,
                    false, // canOverrideExistingModule
                    false, // needsEagerInit — LAZY (E8): JS satu-satunya
                    // pemanggil (spectralAnalysis.ts, analisis offline);
                    // tidak ada dependensi instance dari Kotlin/Java,
                    // tanpa event native→JS (lihat catatan di atas)
                    false, // isCxxModule
                    ReactModuleInfo.classIsTurboModule(NativeAnalyzerModule::class.java),
                ),
                NativeDSPModuleSpec.NAME to ReactModuleInfo(
                    NativeDSPModuleSpec.NAME,
                    NativeDSPModule::class.java.name,
                    false, // canOverrideExistingModule
                    false, // needsEagerInit — lazy, dibuat saat JS pertama memanggil
                    false, // isCxxModule
                    ReactModuleInfo.classIsTurboModule(NativeDSPModule::class.java),
                ),
                NativeDeviceModuleSpec.NAME to ReactModuleInfo(
                    NativeDeviceModuleSpec.NAME,
                    NativeDeviceModule::class.java.name,
                    false, // canOverrideExistingModule
                    false, // needsEagerInit — LAZY (E10): JS memanaskan di
                    // boot (_layout listDevices warm-up); tidak ada
                    // dependensi instance dari Kotlin/Java; event lewat
                    // RCTDeviceEventEmitter (lihat catatan di atas)
                    false, // isCxxModule
                    ReactModuleInfo.classIsTurboModule(NativeDeviceModule::class.java),
                ),
                NativeMediaStoreModuleSpec.NAME to ReactModuleInfo(
                    NativeMediaStoreModuleSpec.NAME,
                    MediaStoreModule::class.java.name,
                    false, // canOverrideExistingModule
                    false, // needsEagerInit — LAZY (E9): JS satu-satunya
                    // pemanggil (wrapper native/MediaStoreModule.ts);
                    // tidak ada dependensi instance dari Kotlin/Java,
                    // tanpa event native→JS (lihat catatan di atas)
                    false, // isCxxModule
                    ReactModuleInfo.classIsTurboModule(MediaStoreModule::class.java),
                ),
                NativePlaybackModuleSpec.NAME to ReactModuleInfo(
                    NativePlaybackModuleSpec.NAME,
                    NativePlaybackModule::class.java.name,
                    false, // canOverrideExistingModule
                    true, // needsEagerInit — EAGER (E5): instance load-bearing
                    // untuk PlaybackNativeBridge (service/notifikasi/headset);
                    // dibuat saat ReactContext dibuat, seperti legacy dulu
                    false, // isCxxModule
                    ReactModuleInfo.classIsTurboModule(NativePlaybackModule::class.java),
                ),
                NativePlaybackServiceSpec.NAME to ReactModuleInfo(
                    NativePlaybackServiceSpec.NAME,
                    NativePlaybackService::class.java.name,
                    false, // canOverrideExistingModule
                    false, // needsEagerInit — LAZY (E6): JS satu-satunya
                    // pemanggil; tidak ada dependensi instance dari
                    // Kotlin/Java (lihat catatan di atas)
                    false, // isCxxModule
                    ReactModuleInfo.classIsTurboModule(NativePlaybackService::class.java),
                ),
                NativeVisualizerBridgeSpec.NAME to ReactModuleInfo(
                    NativeVisualizerBridgeSpec.NAME,
                    NativeVisualizerBridge::class.java.name,
                    false, // canOverrideExistingModule
                    false, // needsEagerInit — LAZY (E7): JS satu-satunya
                    // pemanggil (VisualizerService poller); tidak ada
                    // dependensi instance dari Kotlin/Java, tanpa event
                    // native→JS (polling-only via getFFTData)
                    false, // isCxxModule
                    ReactModuleInfo.classIsTurboModule(NativeVisualizerBridge::class.java),
                )
            )
        }
    }
}
