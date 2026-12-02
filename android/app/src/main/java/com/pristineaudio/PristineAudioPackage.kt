package com.pristineaudio

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class PristineAudioPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(
            // E4 (2026-12-01): NativeDSPModule PINDAH ke PristineAudioTurboPackage
            // (TurboModule) — jangan daftarkan lagi di sini (pendaftaran ganda).
            // E5 (2026-12-01): NativePlaybackModule PINDAH juga (TurboModule,
            // needsEagerInit=true) — jangan daftarkan lagi di sini.
            // E6 (2026-12-01): NativePlaybackService PINDAH juga (TurboModule,
            // needsEagerInit=false/lazy) — jangan daftarkan lagi di sini.
            // E7 (2026-12-01): NativeVisualizerBridge PINDAH juga (TurboModule,
            // needsEagerInit=false/lazy) — jangan daftarkan lagi di sini.
            // E8 (2026-12-02): NativeAnalyzerModule PINDAH juga (TurboModule,
            // needsEagerInit=false/lazy) — jangan daftarkan lagi di sini.
            // E9 (2026-12-02): MediaStoreModule PINDAH juga (TurboModule,
            // needsEagerInit=false/lazy) — jangan daftarkan lagi di sini.
            // E10 (2026-12-02): NativeDeviceModule PINDAH juga (TurboModule,
            // needsEagerInit=false/lazy) — jangan daftarkan lagi di sini.
            // MIGRASI SELESAI — 0 modul legacy tersisa; daftar kosong ini
            // dipertahankan supaya MainApplication tidak perlu diubah.
        )
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
        return emptyList()
    }
}