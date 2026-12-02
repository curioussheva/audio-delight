package com.pristineaudio.audio

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import android.os.Process
import android.util.Log
import com.pristineaudio.NativeLibrary
import com.pristineaudio.app.NativeAnalyzerModuleSpec
import java.util.concurrent.Executors

// ============================================================
// MIGRASI TURBOMODULE (E8, 2026-12-02) — modul KELIMA yang bermigrasi
// (sesudah NativeDSPModule E4, NativePlaybackModule E5,
// NativePlaybackService E6, NativeVisualizerBridge E7).
// ============================================================
//
// Dulu: ReactContextBaseJavaModule + @ReactMethod (jalur interop legacy).
// Kini: mengimplementasikan generated spec codegen
// (com.pristineaudio.app.NativeAnalyzerModuleSpec, dari
// src/specs/NativeAnalyzerModule.ts) dan didaftarkan lewat
// PristineAudioTurboPackage (BaseReactPackage) — BUKAN lagi lewat
// PristineAudioPackage legacy. Tidak ada perubahan perilaku: bodi method
// disalin persis; signature cocok persis dengan spec codegen (String +
// Promise — TIDAK ada param `number` TS, jadi TIDAK ada konversi
// double→Int di perbatasan).
//
// @ReactMethod TIDAK ditulis di override: JavaModuleWrapper.findMethods()
// membaca anotasi dari kelas spec abstrak (superclass), bukan dari
// subclass — begitu pola codegen RN 0.83 bekerja. getName() juga sudah
// diimplementasikan spec (NAME = "NativeAnalyzerModule").
//
// needsEagerInit = false (LAZY, seperti E4 DSP, E6 Service, E7
// Visualizer): tidak ada pihak Kotlin/Java yang bergantung pada
// instance modul ini — companion hanya NAME + TAG (tanpa `instance`),
// 0 referensi `NativeAnalyzerModule.` sebagai kelas di tree Kotlin,
// tidak ada event native→JS (spec hanya analyzeFile; tidak ada
// addListener/removeListeners). JS (spectralAnalysis.ts, satu pemanggil)
// satu-satunya pemanggil — lazy aman, paritas lifecycle dengan legacy
// terjaga (modul dibuat saat JS pertama memanggil).

/**
 * Jembatan analisis spektral offline: file audio -> JSON hasil FFT.
 *
 * Dibuat 2026-11-11 (deteksi file hi-res/lossless palsu — tab Analyzer).
 * Rantai lengkap:
 * ```
 * TS spectralAnalysis.ts
 *   -> spec NativeAnalyzerModule.analyzeFile(uri)   [KELAS INI, override spec]
 *   -> JNI nativeAnalyzeFile                        [jni/NativeAnalyzerModule.cpp]
 *   -> pristine::analyzer::analyzeFile(path)        [decoder/AudioFileAnalyzer]
 *        -> FFmpegDecoder (decode, laju asli) + FFTPlan (FFT 8192)
 *   <- JSON string: { ok, measuredCutoffHz, lsbZeroRatio16, ... }
 * ```
 *
 * Pekerjaan berat (decode + FFT) jalan sinkron di background thread
 * berprioritas rendah (THREAD_PRIORITY_BACKGROUND) — bukan audio
 * thread, bukan main thread, bukan thread modul React. Decode 5
 * jendela kecil biasanya < 1 detik untuk file lokal.
 *
 * Kontrak Promise ke TS tetap sama: resolve JSON atau reject dengan
 * kode yang sama. Satu pemanggilan = satu tugas di executor, dan
 * tugas itu menyelesaikan promise tepat sekali (resolve ATAU reject).
 *
 * Kontrak kegagalan (pelajaran dari visualizer): tidak ada string kosong
 * diam-diam — null / exception di-reject dengan kode yang jelas supaya
 * TS bisa menampilkan "tidak dapat diverifikasi", bukan verdict palsu.
 */
class NativeAnalyzerModule(reactContext: ReactApplicationContext) :
    NativeAnalyzerModuleSpec(reactContext) {

    // Lazy load (pola yang sama dengan NativeVisualizerBridge): jangan
    // muat .so di init — muat saat pertama kali dibutuhkan.
    private val nativeAvailable: Boolean
        get() = NativeLibrary.ensureLoaded()

    companion object {
        private const val TAG = "NativeAnalyzerModule"
    }

    // Executor satu thread untuk analisis: panggilan berurutan tidak
    // saling berebut decode/FFT, dan prioritas rendah supaya analisis
    // offline tidak mengganggu playback / UI. Prioritas di-set di
    // dalam thread-nya sendiri (setThreadPriority hanya berlaku
    // untuk thread yang memanggilnya).
    private val analyzerExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
            runnable.run()
        }, "AnalyzerWorker")
    }

    private external fun nativeAnalyzeFile(uri: String): String?

    override fun analyzeFile(uri: String, promise: Promise) {
        if (!nativeAvailable) {
            promise.reject(
                "ANALYZER_UNAVAILABLE",
                "Engine native tidak dimuat - analisis spektral tidak bisa aktif",
            )
            return
        }

        if (uri.isBlank()) {
            promise.reject("ANALYZER_BAD_URI", "URI file kosong")
            return
        }

        // Validasi cepat di atas tetap di thread modul; hanya pemanggilan
        // JNI yang berat yang pindah ke background thread. Promise
        // React Native aman diselesaikan dari thread mana pun.
        analyzerExecutor.execute {
            try {
                val json = nativeAnalyzeFile(uri)
                if (json == null) {
                    promise.reject(
                        "ANALYZER_ERROR",
                        "Analisis spektral gagal (native mengembalikan null)",
                    )
                } else {
                    Log.d(TAG, "analyzeFile selesai (${json.length} karakter)")
                    promise.resolve(json)
                }
            } catch (e: Throwable) {
                // Throwable, bukan Exception: UnsatisfiedLinkError adalah Error.
                Log.e(TAG, "analyzeFile gagal: ${e.message}", e)
                promise.reject("ANALYZER_ERROR", "Analisis spektral gagal: ${e.message}")
            }
        }
    }

    override fun onCatalystInstanceDestroy() {
        // F12: executor "AnalyzerWorker" non-daemon — tanpa shutdown, tiap
        // reload/re-create modul meninggalkan satu thread hidup. Pola yang
        // sama dengan MediaSessionManager.release() (shutdownNow executor
        // artwork) dan PlaybackService.onDestroy() (quitSafely thread).
        // shutdownNow: tugas yang masih antre dibuang; analisis yang sedang
        // jalan di-interrupt — promise-nya tetap resolve/reject ke bridge
        // yang mati (perilaku RN terhadap itu di luar lingkup fix ini).
        analyzerExecutor.shutdownNow()
        Log.d(TAG, "Bridge dihancurkan")
    }
}
