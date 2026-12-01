package com.pristineaudio

import com.pristineaudio.app.NativeDSPModuleSpec
import com.pristineaudio.app.NativePlaybackModuleSpec
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.pristineaudio.audio.NativePlaybackModule
import com.pristineaudio.dsp.NativeDSPModule

// =====================================================
// PAKET TURBOMODULE (E4, 2026-12-01; E5, 2026-12-01) — modul yang
// sudah bermigrasi: NativeDSPModule (E4), NativePlaybackModule (E5).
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
// PristineAudioPackage legacy (pendaftaran ganda). Modul lain (5 sisa)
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
class PristineAudioTurboPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
        return when (name) {
            NativeDSPModuleSpec.NAME -> NativeDSPModule(reactContext)
            NativePlaybackModuleSpec.NAME -> NativePlaybackModule(reactContext)
            else -> null
        }
    }

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
        return ReactModuleInfoProvider {
            mapOf(
                NativeDSPModuleSpec.NAME to ReactModuleInfo(
                    NativeDSPModuleSpec.NAME,
                    NativeDSPModule::class.java.name,
                    false, // canOverrideExistingModule
                    false, // needsEagerInit — lazy, dibuat saat JS pertama memanggil
                    false, // isCxxModule
                    ReactModuleInfo.classIsTurboModule(NativeDSPModule::class.java),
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
                )
            )
        }
    }
}
