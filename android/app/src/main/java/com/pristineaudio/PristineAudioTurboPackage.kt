package com.pristineaudio

import com.facebook.fbreact.specs.NativeDSPModuleSpec
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.pristineaudio.dsp.NativeDSPModule

// =====================================================
// PAKET TURBOMODULE (E4, 2026-12-01) — modul pertama: NativeDSPModule.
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
// PristineAudioPackage legacy (pendaftaran ganda). Modul lain (6 sisa)
// tetap di PristineAudioPackage sampai giliran migrasinya masing-masing.
//
// Bila modul TurboModule berikutnya bermigrasi, tambahkan satu cabang
// `when` di getModule + satu entri di map provider di bawah.
class PristineAudioTurboPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
        return when (name) {
            NativeDSPModuleSpec.NAME -> NativeDSPModule(reactContext)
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
                )
            )
        }
    }
}
