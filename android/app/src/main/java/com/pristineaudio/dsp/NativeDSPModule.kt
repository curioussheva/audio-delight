package com.pristineaudio.dsp

import android.content.Context
import android.hardware.usb.UsbDevice
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.pristineaudio.app.NativeDSPModuleSpec
import com.facebook.react.bridge.*
import com.pristineaudio.NativeLibrary
import com.pristineaudio.usb.UsbDirectManager

// =====================================================
// MIGRASI TURBOMODULE (E4, 2026-12-01) — modul PERTAMA yang bermigrasi.
// =====================================================
//
// Dulu: ReactContextBaseJavaModule + @ReactMethod (jalur interop legacy —
// panggilan JS→native dan resolve Promise pulang lewat antrean bridge
// serial, yang dicurigai sebagai penyebab delay jalan-pulang 2–24 dtk
// saat drag di Dev, log #25).
//
// Kini: mengimplementasikan generated spec codegen
// (com.pristineaudio.app.NativeDSPModuleSpec, dari
// src/specs/NativeDSPModule.ts) dan didaftarkan lewat
// PristineAudioTurboPackage (BaseReactPackage) — BUKAN lagi lewat
// PristineAudioPackage legacy. Tidak ada perubahan perilaku: semua bodi
// method disalin persis; yang berubah hanya signature (codegen meng-emit
// `double` untuk semua `number` TS) dan konversi di perbatasan:
//
//   - Int lama (band, preset, reverb, mode)     -> param Double + .toInt()
//   - Float lama (level, strength, gain, freq)  -> param Double + .toFloat()
//   - getActualSampleRate/getHardwareSampleRate -> return Double (.toDouble())
//   - sessionId (Double) tetap DIABAIKAN (F7: satu stream global)
//
// @ReactMethod TIDAK ditulis di override: JavaModuleWrapper.findMethods()
// membaca anotasi dari kelas spec abstrak (superclass), bukan dari
// subclass — begitu pola codegen RN 0.83 bekerja. getName() juga sudah
// diimplementasikan spec (NAME = "NativeDSPModule").
//
// Bila Preview nanti menunjukkan keanehan pengelompokan album, itu SEL-2
// (perubahan native pertama sejak SEL-2, tes device B7 belum jalan),
// BUKAN migrasi ini.
class NativeDSPModule(reactContext: ReactApplicationContext) : NativeDSPModuleSpec(reactContext) {

    // 🔥 LAZY LOAD (2026-11-10): dulu `engineAvailable` di-set di init via
    // System.loadLibrary — memuat ~40MB .so di main thread saat cold start.
    // Sekarang tiap akses memicu NativeLibrary.ensureLoaded(): load terjadi
    // saat pertama kali dibutuhkan (JS thread), hasilnya di-cache. Semua
    // `if (engineAvailable)` di bawah tidak berubah.
    private val engineAvailable: Boolean
        get() = NativeLibrary.ensureLoaded()

    // USB Direct (2026-11-19): manager discovery + izin + fd. Dibuat di
    // sini (bukan di JS) supaya satu-satunya pintu JS adalah dua method
    // di bawah — dan supaya detach receiver hidup selama modul hidup.
    private val usbDirectManager = UsbDirectManager(reactApplicationContext)

    companion object {
        private const val TAG = "NativeDSPModule"

        // 🔥 FIX (2026-10-10): batas atas bass boost dalam dB.
        //
        // Slider "INTENSITY" di UI berjalan 0..1000 (persen). Nilai itu
        // dipetakan ke 0..kMaxBassBoostDb sebelum masuk engine C++. Dipilih 12
        // dB supaya sejajar dengan rentang band EQ di UI (-12..+12 dB);
        // nilai lebih besar akan mendorong limiter bekerja terus-menerus.
        private const val kMaxBassBoostDb = 12.0f
    }

    // ===================== JNI EXTERNAL FUNCTIONS =====================

    private external fun setNativeMasterGain(gain: Float)
    private external fun setNativeStereoWide(width: Float)
    private external fun setNativeEqualizerBand(band: Int, gain: Float)
    // (C-EQATOM, 2026-11-12): tulis massal 10 band dalam 1 panggilan JNI —
    // dulu setFullEqualizer loop 10x setNativeEqualizerBand, tiap panggilan
    // satu atomic store, jadi updateParameters() bisa membaca preset
    // setengah-jadi. Nama HARUS cocok dengan JNI di NativeDSPModule.cpp.
    private external fun setNativeEqualizerBands(gains: FloatArray)
    private external fun setNativeBassBoost(gain: Float)
    private external fun setNativeReverbPreset(preset: Int)
    private external fun setNativeHrtfEnabled(enabled: Boolean)
    // Crossfade (2026-11-20): detik 0..12, 0 = mati. Nama HARUS cocok
    // dengan JNI di NativeDSPModule.cpp (lihat setNativeHrtfEnabled
    // di atas).
    private external fun setNativeCrossfadeSeconds(seconds: Float)
    // Gapless (2026-11-20): pre-roll + trim priming/padding. Nama
    // HARUS cocok dengan JNI di NativeDSPModule.cpp.
    private external fun setNativeGaplessEnabled(enabled: Boolean)
    // Convolver — IR (2026-11-20): nama HARUS cocok dengan JNI di
    // NativeDSPModule.cpp (lihat setNativeHrtfEnabled di atas).
    private external fun setNativeConvolverEnabled(enabled: Boolean)
    // Return status kLoad* ConvolverNode (0 = Ok, 1 = FileError,
    // 2 = FormatError, 3 = TooLong, 4 = Silent, 5 = RateError, 6 = TooHot).
    private external fun nativeLoadConvolverIr(path: String): Int
    private external fun nativeClearConvolverIr()
    // IntArray 4 elemen: {loaded 0/1, sampleRateHz, taps, durationMs}.
    private external fun nativeGetConvolverIrInfo(): IntArray
    private external fun setNativeEqEnabled(enabled: Boolean)
    private external fun setNativeBalance(balance: Float)
    private external fun setNativeCrossfeedStrength(strength: Float)
    private external fun setNativeConvolverWetMix(value: Float)
    private external fun setNativeCompressorMakeupDb(value: Float)
    private external fun setNativeCompressorKneeDb(value: Float)
    private external fun setNativeCompressorReleaseMs(value: Float)
    private external fun setNativeCompressorAttackMs(value: Float)
    private external fun setNativeCompressorRatio(value: Float)
    private external fun setNativeCompressorThresholdDb(value: Float)
    private external fun setNativeCompressorEnabled(value: Boolean)
    private external fun setNativeLoudnessStrength(value: Float)
    private external fun setNativeDitherEnabled(value: Boolean)
    private external fun setNativeRightDelayMs(value: Float)
    private external fun setNativeLeftDelayMs(value: Float)
    private external fun setNativeInvertRightEnabled(value: Boolean)
    private external fun setNativeInvertLeftEnabled(value: Boolean)
    private external fun setNativeSwapChannelsEnabled(value: Boolean)
    private external fun setNativeMonoEnabled(value: Boolean)
    private external fun setNativeLowPassHz(value: Float)
    private external fun setNativeHighPassHz(value: Float)
    private external fun toggleNativeExclusiveMode(enabled: Boolean)

    // 🔥 Status stream aktual — lihat isExclusiveModeActive() di bawah.
    private external fun nativeIsExclusiveModeActive(): Boolean
    private external fun nativeGetActualSampleRate(): Int
    private external fun nativeGetHardwareSampleRate(): Int
    private external fun nativeIsRateHonored(): Boolean

    // Additional JNI functions (were missing before)
    private external fun setNativeLimiterEnabled(enabled: Boolean)
    private external fun setNativeSolfeggioFreq(freq: Float)
    private external fun setNativeBrainwaveFreq(freq: Float)
    private external fun setNativeBrainwaveIntensity(intensity: Float)
    private external fun setNativeSolfeggioEnabled(enabled: Boolean)
    private external fun setNativeResonanceIntensity(intensity: Float)

    // 🔥 Mode pemrosesan (BitPerfect=0, DSP=1, Immersive=2).
    //
    // JNI-nya sudah ada sejak lama (NativeDSPModule.cpp) tapi TIDAK PERNAH
    // di-expose ke Kotlin, sehingga mode ketiga mustahil dipilih dari JS.
    // Itu satu-satunya sebab enum ProcessingMode::Immersive tidak pernah
    // tercapai. Lihat docs/adr/0001-tiga-mode-satu-sumber-kebenaran.md.
    private external fun setNativeProcessingMode(mode: Int)

    // Sakelar pemrosesan DSP di jalur produksi.
    //
    // Sebelum 2026-10-07 AudioPipeline tidak pernah dipanggil saat memutar
    // lagu, jadi mode DSP tidak berefek. Menyalakannya mengubah suara yang
    // keluar, jadi dipisah supaya bisa dibandingkan dan dibalik tanpa revert.
    private external fun setNativeDSPProcessingEnabled(enabled: Boolean)

    // ===================== KOREKSI HEADPHONE (Fase D) =====================
    //
    // Teks preset AutoEQ/Squiglink dikirim utuh ke native. Parsing terjadi di
    // sana, di thread pemanggil (bukan audio thread) — lihat
    // AudioEngine::loadHeadphonePreset().
    //
    // nativeLoadHeadphonePreset mengembalikan false kalau preset cacat.
    // Pemanggil WAJIB memeriksa: preset ditolak, bukan diterapkan sebagian.
    private external fun nativeLoadHeadphonePreset(presetText: String): Boolean

    // Parse SAJA: memvalidasi tanpa mengubah state audio.
    // Mengembalikan jumlah filter aktif, atau -1 kalau preset ditolak.
    private external fun nativeValidateHeadphonePreset(presetText: String): Int
    private external fun nativeClearHeadphonePreset()
    private external fun setNativeHeadphoneCorrectionEnabled(enabled: Boolean)
    private external fun nativeIsHeadphoneCorrectionEnabled(): Boolean
    private external fun nativeIsDSPProcessingEnabled(): Boolean

    // ===================== TURBOMODULE METHODS =====================
    //
    // F7: parameter `sessionId` di setter di bawah diterima demi
    // kompatibilitas API, tapi SENGAJA DIABAIKAN — engine memegang satu
    // stream global tanpa state per-sesi. Jangan membangun logika yang
    // mengandalkan ID berbeda = state berbeda.

    override fun setEqualizer(band: Double, level: Double, sessionId: Double, promise: Promise) {
        if (!engineAvailable) { promise.resolve(false); return }
        try {
            setNativeEqualizerBand(band.toInt(), level.toFloat())
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setFullEqualizer(gains: ReadableArray, sessionId: Double, promise: Promise) {
        // C (follow-up logcat-4): ukur durasi NATIVE apply (masuk setter →
        // sebelum promise.resolve) — pemisah "waktu native" vs "hilir
        // resolve" untuk apply 0,8–2,5 dtk di JS. Bila native ≈ 0 ms
        // sementara JS detik-an, penundanya ada di antrean bridge /
        // kelaparan JS, bukan di engine.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setFullEqualizer native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            // (C-EQATOM, 2026-11-12): satu panggilan JNI untuk seluruh
            // preset — bukan 10x loop per band. Array parsial (< 10) hanya
            // menulis band yang dikirim, seperti perilaku lama.
            val count = minOf(gains.size(), 10)
            val bands = FloatArray(count) { i -> gains.getDouble(i).toFloat() }
            setNativeEqualizerBands(bands)
            Log.i(TAG, "[DSP-TIMING] setFullEqualizer native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setBassBoost(strength: Double, sessionId: Double, promise: Promise) {
        // C (follow-up logcat-4): ukur durasi NATIVE — lihat komentar di
        // setFullEqualizer.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setBassBoost native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            // 🔥 FIX (2026-10-10): konversi satuan.
            //
            // `strength` datang dari `HorizontalSlider` JS dengan rentang
            // 0..1000 (ditampilkan sebagai persen: value/10). Sebelumnya nilai
            // itu diteruskan APA ADANYA ke `setNativeBassBoost(gainDb)`, yang
            // membacanya sebagai dB — jadi slider di 50% berarti low-shelf
            // +500 dB di 100 Hz.
            //
            // Bug ini laten selama `AudioEngine::setBassBoost()` masih bodi
            // kosong. Begitu jalur itu disambungkan (commit f39ce5445), nilai
            // mentah 0..1000 akan langsung terdengar sebagai distorsi keras.
            //
            // Dipetakan ke 0..+12 dB supaya konsisten dengan rentang band EQ
            // di UI (-12..+12 dB). Normalisasi di sini, bukan di JS, supaya
            // API native tetap ber-dB — sama seperti `setVirtualizer` yang
            // membagi 1000 sebelum memanggil `setNativeStereoWide`.
            val gainDb = strength.toFloat() / 1000.0f * kMaxBassBoostDb
            setNativeBassBoost(gainDb)
            Log.i(TAG, "[DSP-TIMING] setBassBoost native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setVirtualizer(strength: Double, sessionId: Double, promise: Promise) {
        // C (follow-up logcat-4): ukur durasi NATIVE — lihat komentar di
        // setFullEqualizer.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setVirtualizer strength=$strength native=${(System.nanoTime() - t0) / 1_000_000}ms wall=${System.currentTimeMillis()} (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            // 🔥 FIX (2026-10-10): slider ini bernama "WIDTH" di UI, jadi harus
            // benar-benar MELEBARKAN.
            //
            // `StereoWidener` (dsp/StereoWidener.h) memakai skala:
            //     0.0 = mono   1.0 = stereo asli   2.0 = ultra wide
            // dan meng-clamp ke [0,2].
            //
            // Sebelumnya: `strength / 1000.0f` -> 0.0..1.0. Jadi slider hanya
            // bisa dari MONO sampai stereo asli, dan tidak pernah melebihi
            // aslinya. Namanya widener, perilakunya narrower.
            //
            // Sekarang: 0 -> 1.0 (tidak ada perubahan), 1000 -> 2.0 (ultra
            // wide). Rentang 0..1000 ini konvensi `android.media.audiofx.
            // Virtualizer.setStrength()`, tempat slider ini berasal - di sana
            // 0 berarti "tidak ada efek", bukan "mono".
            //
            // Sengaja BUKAN 0.0..2.0: kalau begitu, nilai default 0 (dan posisi
            // 50%) akan melebur stereo jadi mono hanya karena user menyalakan
            // EQ. Melebar tidak boleh menghilangkan stereo.
            val width = 1.0f + strength.toFloat() / 1000.0f
            setNativeStereoWide(width)
            Log.i(TAG, "[DSP-TIMING] setVirtualizer strength=$strength width=$width native=${(System.nanoTime() - t0) / 1_000_000}ms wall=${System.currentTimeMillis()}")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setReverbPreset(preset: Double, sessionId: Double, promise: Promise) {
        // C (follow-up logcat-4): ukur durasi NATIVE — lihat komentar di
        // setFullEqualizer.
        //
        // 2026-11-19: BUKAN stub lagi. Engine reverb beneran ada di C++
        // (ReverbNode Freeverb di DSPChain, sesudah widener, sebelum
        // gain/limiter) — preset 0..6 diteruskan lewat JNI, resolve(true)
        // bila engine tersedia. Preset 0 = tanpa reverb (node passthrough
        // bit-exact). Stub lama (resolve false, "tidak didukung engine
        // C++") dihapus bersama keputusan 2026-11-14 yang menyatakannya.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setReverbPreset native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            setNativeReverbPreset(preset.toInt())
            Log.i(TAG, "[DSP-TIMING] setReverbPreset native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setHrtfEnabled(enabled: Boolean, sessionId: Double, promise: Promise) {
        // HRTF (2026-11-19): virtual speaker ±30° (HRTFNode sesudah
        // reverb, sebelum gain). Toggle sendiri, DI LUAR preset EQ.
        // C (follow-up logcat-4): ukur durasi NATIVE — lihat komentar di
        // setFullEqualizer. sessionId diterima demi kompatibilitas API
        // tapi diabaikan native (F7: satu stream global).
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setHrtfEnabled enabled=$enabled native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            setNativeHrtfEnabled(enabled)
            Log.i(TAG, "[DSP-TIMING] setHrtfEnabled enabled=$enabled native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setCrossfadeSeconds(seconds: Double, sessionId: Double, promise: Promise) {
        // Crossfade (2026-11-20): durasi transisi antar lagu, detik
        // 0..12 (0 = mati). Diteruskan ke PlaybackController via JNI —
        // fade track hidup di sana, bukan di rantai DSP. sessionId
        // diterima demi kompatibilitas API tapi diabaikan native (F7:
        // satu stream global), sama seperti setHrtfEnabled di atas.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setCrossfadeSeconds seconds=$seconds native=${(System.nanoTime() - t0) / 1_000_000}ms wall=${System.currentTimeMillis()} (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            setNativeCrossfadeSeconds(seconds.toFloat())
            Log.i(TAG, "[DSP-TIMING] setCrossfadeSeconds seconds=$seconds native=${(System.nanoTime() - t0) / 1_000_000}ms wall=${System.currentTimeMillis()}")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setGaplessEnabled(enabled: Boolean, sessionId: Double, promise: Promise) {
        // Gapless (2026-11-20): pre-roll track berikutnya + trim
        // priming/padding encoder. Diteruskan ke PlaybackController via
        // JNI — pre-roll + trim hidup di sana, bukan di rantai DSP.
        // sessionId diterima demi kompatibilitas API tapi diabaikan
        // native (F7: satu stream global), sama seperti
        // setCrossfadeSeconds di atas.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setGaplessEnabled enabled=$enabled native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            setNativeGaplessEnabled(enabled)
            Log.i(TAG, "[DSP-TIMING] setGaplessEnabled enabled=$enabled native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    // ===================== CONVOLVER — IMPULSE RESPONSE (2026-11-20) =====================
    // IR .wav pilihan user (ConvolverNode sesudah reverb, sebelum HRTF).
    // Toggle sendiri, DI LUAR preset EQ — pola setHrtfEnabled.
    // loadConvolverIr resolve status kLoad* ConvolverNode (0 = Ok,
    // 1 = FileError, 2 = FormatError, 3 = TooLong, 4 = Silent,
    // 5 = RateError, 6 = TooHot); pemanggil WAJIB memeriksa.
    override fun setConvolverEnabled(enabled: Boolean, sessionId: Double, promise: Promise) {
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setConvolverEnabled enabled=$enabled native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            setNativeConvolverEnabled(enabled)
            Log.i(TAG, "[DSP-TIMING] setConvolverEnabled enabled=$enabled native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun loadConvolverIr(path: String, promise: Promise) {
        if (!engineAvailable) {
            promise.resolve(1); return
        }
        try {
            promise.resolve(nativeLoadConvolverIr(path))
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun clearConvolverIr(promise: Promise) {
        if (!engineAvailable) {
            promise.resolve(false); return
        }
        try {
            nativeClearConvolverIr()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun getConvolverIrInfo(promise: Promise) {
        if (!engineAvailable) {
            val empty = Arguments.createMap()
            empty.putBoolean("loaded", false)
            empty.putBoolean("active", false)
            empty.putInt("sampleRateHz", 0)
            empty.putInt("taps", 0)
            empty.putInt("durationMs", 0)
            promise.resolve(empty); return
        }
        try {
            val info = nativeGetConvolverIrInfo()
            val result = Arguments.createMap()
            result.putBoolean("loaded", info.size > 0 && info[0] != 0)
            result.putInt("sampleRateHz", if (info.size > 1) info[1] else 0)
            result.putInt("taps", if (info.size > 2) info[2] else 0)
            result.putInt("durationMs", if (info.size > 3) info[3] else 0)
            result.putBoolean("active", info.size > 4 && info[4] != 0)
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setEqEnabled(enabled: Boolean, sessionId: Double, promise: Promise) {
        // Master EQ (P0-1, 2026-11-19): sakelar master "Pemrosesan DSP".
        // false = DSPChain passthrough bit-exact (DSPConfig.enabled).
        // sessionId diterima demi kompatibilitas API tapi diabaikan
        // native (F7: satu stream global) — sama seperti setHrtfEnabled.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setEqEnabled enabled=$enabled native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            setNativeEqEnabled(enabled)
            Log.i(TAG, "[DSP-TIMING] setEqEnabled enabled=$enabled native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun releaseAllFX(promise: Promise) {
        // Tidak ada alokasi efek khusus; bisa dianggap sukses
        promise.resolve(true)
    }

    // F7: SATU sesi untuk satu stream global. Dulu tiap panggil
    // generateAudioSessionId() baru + isNew: true permanen — kontrak "sesi"
    // fiktif, padahal engine tidak punya state per-sesi (parameter
    // sessionId di setter diterima demi kompatibilitas API tapi diabaikan).
    // Kini ID di-cache: panggilan pertama mengalokasikan dan isNew true,
    // panggilan berikut mengembalikan ID yang sama dengan isNew false.
    // Tidak ada pemanggil yang bergantung pada ID baru tiap panggil (ID
    // hanya dipakai sebagai token "native siap" + diteruskan ke setter yang
    // mengabaikannya; tidak ada AudioEffect yang dibuat dengan ID ini).
    private var cachedAudioSessionId: Int? = null

    override fun createAudioSession(promise: Promise) {
        try {
            val isNew = cachedAudioSessionId == null
            val sessionId = cachedAudioSessionId ?: generateAudioSessionId().also {
                cachedAudioSessionId = it
            }
            val result = Arguments.createMap()
            result.putInt("sessionId", sessionId)
            result.putBoolean("isNew", isNew)
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    // F14: method void di bawah (setBalance, setExclusiveMode) tidak bisa
    // memberi tahu JS kalau engine tidak tersedia (tidak ada Promise
    // untuk resolve false / reject) — tapi jangan buang diam-diam: catat
    // di logcat supaya "efek tidak jalan" (mis. Solfeggio/retune) bisa
    // dilacak, bukan ditebak. setMasterGain SUDAH Promise (P1-9,
    // 2026-11-19) sehingga tidak termasuk di sini lagi.
    override fun setMasterGain(gain: Double, promise: Promise) {
        // P1-9 (2026-11-19): Promise<boolean> supaya keberhasilan apply
        // bisa diverifikasi seperti setter lain. Pola setHrtfEnabled:
        // engine-unavailable -> resolve(false), bukan reject.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] setMasterGain gain=$gain native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            setNativeMasterGain(gain.toFloat())
            Log.i(TAG, "[DSP-TIMING] setMasterGain gain=$gain native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun applyDspEffects(
        gains: ReadableArray,
        bass: Double,
        virtualizer: Double,
        reverb: Double,
        hrtf: Boolean,
        crossfade: Double,
        convolverEnabled: Boolean,
        masterGain: Double,
        balance: Double,
        crossfeedStrength: Double,
        highPassHz: Double,
        lowPassHz: Double,
        monoEnabled: Boolean,
        swapChannelsEnabled: Boolean,
        invertLeftEnabled: Boolean,
        invertRightEnabled: Boolean,
        leftDelayMs: Double,
        rightDelayMs: Double,
        ditherEnabled: Boolean,
        loudnessStrength: Double,
        compressorEnabled: Boolean,
        compressorThresholdDb: Double,
        compressorRatio: Double,
        compressorAttackMs: Double,
        compressorReleaseMs: Double,
        compressorKneeDb: Double,
        compressorMakeupDb: Double,
        convolverWetMix: Double,
        gaplessEnabled: Boolean,
        sessionId: Double,
        promise: Promise,
    ) {
        // (2026-11-20, fix drag pile-up logcat #9): SATU panggilan
        // bridge untuk seluruh apply — pengganti Promise.all 8 setter di
        // applyAllEffectsToNative. Round-trip idle median ~1,2 dtk membuat
        // 8 round-trip per apply mahal; di sini 10 nilai diterapkan lewat
        // JNI yang sama dengan setter individual (konversi satuan
        // disalin persis: bass 0..1000 -> 0..kMaxBassBoostDb dB,
        // virtualizer 0..1000 -> width 1.0..2.0, gains max 10 band;
        // balance -1..1 dan crossfeed 0..1 diteruskan apa adanya —
        // clamp sudah di JS (clampBalance/clampCrossfeedStrength) dan
        // di AudioState). Balance + crossfeed masuk batch 2026-12-01
        // (fix celah restore jalur batch, opsi (a)): sebelumnya keduanya
        // hanya ada di jalur legacy, jadi nilai persist tidak sampai ke
        // native saat boot / EQ dinyalakan.
        // Urutan = urutan array effects di applyAllEffectsToNative
        // (balance + crossfeed + gapless terakhir, seperti di sana).
        // Gapless masuk batch 2026-12-02; setter/JNI yang sama dengan
        // setGaplessEnabled individual dipakai ulang.
        // IR convolver TIDAK dimuat di sini — JS memuatnya dulu bila ada
        // (preloadConvolverIr), lalu toggle-nya ikut batch ini.
        // sessionId diterima demi kompatibilitas API tapi diabaikan
        // native (F7: satu stream global), sama seperti setter lain.
        val t0 = System.nanoTime()
        if (!engineAvailable) {
            Log.i(TAG, "[DSP-TIMING] applyDspEffects native=${(System.nanoTime() - t0) / 1_000_000}ms (engine unavailable)")
            promise.resolve(false); return
        }
        try {
            val count = minOf(gains.size(), 10)
            val bands = FloatArray(count) { i -> gains.getDouble(i).toFloat() }
            setNativeEqualizerBands(bands)
            setNativeBassBoost(bass.toFloat() / 1000.0f * kMaxBassBoostDb)
            setNativeStereoWide(1.0f + virtualizer.toFloat() / 1000.0f)
            setNativeReverbPreset(reverb.toInt())
            setNativeHrtfEnabled(hrtf)
            setNativeCrossfadeSeconds(crossfade.toFloat())
            setNativeConvolverEnabled(convolverEnabled)
            setNativeMasterGain(masterGain.toFloat())
            setNativeBalance(balance.toFloat())
            setNativeCrossfeedStrength(crossfeedStrength.toFloat())
            setNativeHighPassHz(highPassHz.toFloat())
            setNativeLowPassHz(lowPassHz.toFloat())
            setNativeMonoEnabled(monoEnabled)
            setNativeSwapChannelsEnabled(swapChannelsEnabled)
            setNativeInvertLeftEnabled(invertLeftEnabled)
            setNativeInvertRightEnabled(invertRightEnabled)
            setNativeLeftDelayMs(leftDelayMs.toFloat())
            setNativeRightDelayMs(rightDelayMs.toFloat())
            setNativeDitherEnabled(ditherEnabled)
            setNativeLoudnessStrength(loudnessStrength.toFloat())
            setNativeCompressorEnabled(compressorEnabled)
            setNativeCompressorThresholdDb(compressorThresholdDb.toFloat())
            setNativeCompressorRatio(compressorRatio.toFloat())
            setNativeCompressorAttackMs(compressorAttackMs.toFloat())
            setNativeCompressorReleaseMs(compressorReleaseMs.toFloat())
            setNativeCompressorKneeDb(compressorKneeDb.toFloat())
            setNativeCompressorMakeupDb(compressorMakeupDb.toFloat())
            setNativeConvolverWetMix(convolverWetMix.toFloat())
            setNativeGaplessEnabled(gaplessEnabled)
            Log.i(TAG, "[DSP-TIMING] applyDspEffects native=${(System.nanoTime() - t0) / 1_000_000}ms")
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setBalance(balance: Double) {
        if (engineAvailable) setNativeBalance(balance.toFloat())
        else Log.w(TAG, "setBalance dibuang: engine native tidak tersedia")
    }

    // Crossfeed (2026-12-01): setter void tanpa sessionId (engine
    // global, seperti setBalance di atas) — gagal hanya dicatat (F14).
    override fun setCrossfeedStrength(strength: Double) {
        if (engineAvailable) setNativeCrossfeedStrength(strength.toFloat())
        else Log.w(TAG, "setCrossfeedStrength dibuang: engine native tidak tersedia")
    }

    override fun setHighPassHz(value: Double) {
        if (engineAvailable) setNativeHighPassHz(value.toFloat())
        else Log.w(TAG, "setHighPassHz dibuang: engine native tidak tersedia")
    }

    override fun setLowPassHz(value: Double) {
        if (engineAvailable) setNativeLowPassHz(value.toFloat())
        else Log.w(TAG, "setLowPassHz dibuang: engine native tidak tersedia")
    }

    override fun setMonoEnabled(value: Boolean) {
        if (engineAvailable) setNativeMonoEnabled(value)
        else Log.w(TAG, "setMonoEnabled dibuang: engine native tidak tersedia")
    }

    override fun setSwapChannelsEnabled(value: Boolean) {
        if (engineAvailable) setNativeSwapChannelsEnabled(value)
        else Log.w(TAG, "setSwapChannelsEnabled dibuang: engine native tidak tersedia")
    }

    override fun setInvertLeftEnabled(value: Boolean) {
        if (engineAvailable) setNativeInvertLeftEnabled(value)
        else Log.w(TAG, "setInvertLeftEnabled dibuang: engine native tidak tersedia")
    }

    override fun setInvertRightEnabled(value: Boolean) {
        if (engineAvailable) setNativeInvertRightEnabled(value)
        else Log.w(TAG, "setInvertRightEnabled dibuang: engine native tidak tersedia")
    }

    override fun setLeftDelayMs(value: Double) {
        if (engineAvailable) setNativeLeftDelayMs(value.toFloat())
        else Log.w(TAG, "setLeftDelayMs dibuang: engine native tidak tersedia")
    }

    override fun setRightDelayMs(value: Double) {
        if (engineAvailable) setNativeRightDelayMs(value.toFloat())
        else Log.w(TAG, "setRightDelayMs dibuang: engine native tidak tersedia")
    }

    override fun setDitherEnabled(value: Boolean) {
        if (engineAvailable) setNativeDitherEnabled(value)
        else Log.w(TAG, "setDitherEnabled dibuang: engine native tidak tersedia")
    }

    override fun setLoudnessStrength(value: Double) {
        if (engineAvailable) setNativeLoudnessStrength(value.toFloat())
        else Log.w(TAG, "setLoudnessStrength dibuang: engine native tidak tersedia")
    }

    override fun setCompressorEnabled(value: Boolean) {
        if (engineAvailable) setNativeCompressorEnabled(value)
        else Log.w(TAG, "setCompressorEnabled dibuang: engine native tidak tersedia")
    }

    override fun setCompressorThresholdDb(value: Double) {
        if (engineAvailable) setNativeCompressorThresholdDb(value.toFloat())
        else Log.w(TAG, "setCompressorThresholdDb dibuang: engine native tidak tersedia")
    }

    override fun setCompressorRatio(value: Double) {
        if (engineAvailable) setNativeCompressorRatio(value.toFloat())
        else Log.w(TAG, "setCompressorRatio dibuang: engine native tidak tersedia")
    }

    override fun setCompressorAttackMs(value: Double) {
        if (engineAvailable) setNativeCompressorAttackMs(value.toFloat())
        else Log.w(TAG, "setCompressorAttackMs dibuang: engine native tidak tersedia")
    }

    override fun setCompressorReleaseMs(value: Double) {
        if (engineAvailable) setNativeCompressorReleaseMs(value.toFloat())
        else Log.w(TAG, "setCompressorReleaseMs dibuang: engine native tidak tersedia")
    }

    override fun setCompressorKneeDb(value: Double) {
        if (engineAvailable) setNativeCompressorKneeDb(value.toFloat())
        else Log.w(TAG, "setCompressorKneeDb dibuang: engine native tidak tersedia")
    }

    override fun setCompressorMakeupDb(value: Double) {
        if (engineAvailable) setNativeCompressorMakeupDb(value.toFloat())
        else Log.w(TAG, "setCompressorMakeupDb dibuang: engine native tidak tersedia")
    }

    override fun setConvolverWetMix(value: Double) {
        if (engineAvailable) setNativeConvolverWetMix(value.toFloat())
        else Log.w(TAG, "setConvolverWetMix dibuang: engine native tidak tersedia")
    }

    override fun setExclusiveMode(enabled: Boolean) {
        if (engineAvailable) toggleNativeExclusiveMode(enabled)
        else Log.w(TAG, "setExclusiveMode dibuang: engine native tidak tersedia")
    }

    // =============================================
    // USB DIRECT — backend output kedua (UAC2)
    // =============================================
    //
    // isUsbDirectAvailable(): ada perangkat audio USB tercolok. TRUE di
    // sini BELUM berarti bisa dipakai — daftar Kotlin memuat UAC1 juga
    // (CM108 csheva ikut terdaftar); verifikasi UAC2 yang sebenarnya
    // terjadi di open() native (parser bcdADC), dan setUsbDirectEnabled
    // mencoba perangkat berikut bila yang pertama ditolak.
    //
    // setUsbDirectEnabled(true): cari DAC -> minta izin -> open -> pindah
    // output ke USB. Resolve false bila tidak ada DAC / izin ditolak /
    // open gagal / start gagal — AAudio tetap jalan seperti sekarang.
    // Resolve true hanya bila USB benar-benar streaming. Tidak ada UI
    // toggle di ronde ini (menunggu bukti device); pemakaian lewat API
    // modul ini.
    override fun isUsbDirectAvailable(): Boolean {
        return try {
            usbDirectManager.findAudioDevices().isNotEmpty()
        } catch (e: Exception) {
            Log.w(TAG, "isUsbDirectAvailable gagal: ${e.message}")
            false
        }
    }

    override fun setUsbDirectEnabled(enabled: Boolean, promise: Promise) {
        if (!enabled) {
            try {
                usbDirectManager.close()
                promise.resolve(true)
            } catch (e: Exception) {
                promise.reject("USB_ERROR", e.message)
            }
            return
        }
        if (!engineAvailable) {
            promise.resolve(false)
            return
        }
        // open() blocking ringan (control transfer + ioctl) — JANGAN di
        // main thread. Izin diminta di thread ini; callback izin jalan di
        // main, lalu open() dilempar lagi ke thread latar.
        Thread {
            try {
                val devices = usbDirectManager.findAudioDevices()
                if (devices.isEmpty()) {
                    resolveOnMain(promise, false)
                    return@Thread
                }
                val rate = nativeGetActualSampleRate()
                val wantedRate = if (rate > 0) rate else 48000
                tryOpenDevices(devices, 0, wantedRate, promise)
            } catch (e: Exception) {
                promise.reject("USB_ERROR", e.message)
            }
        }.start()
    }

    // Coba perangkat satu per satu: UAC1 ditolak native (bcdADC), izin
    // ditolak user, atau open gagal — lanjut ke perangkat berikut, bukan
    // langsung menyerah (user bisa punya dongle UAC1 + DAC UAC2 bersamaan).
    private fun tryOpenDevices(
        devices: List<UsbDevice>,
        index: Int,
        wantedRate: Int,
        promise: Promise,
    ) {
        if (index >= devices.size) {
            resolveOnMain(promise, false)
            return
        }
        val device = devices[index]
        usbDirectManager.requestPermission(device) { granted ->
            if (!granted) {
                tryOpenDevices(devices, index + 1, wantedRate, promise)
                return@requestPermission
            }
            Thread {
                usbDirectManager.open(device, wantedRate) { err ->
                    if (err != null) {
                        Log.w(TAG, "USB Direct open gagal (${device.deviceName}): $err")
                        tryOpenDevices(devices, index + 1, wantedRate, promise)
                    } else if (!usbDirectManager.start()) {
                        Log.w(TAG, "USB Direct start gagal (${device.deviceName})")
                        usbDirectManager.close()
                        tryOpenDevices(devices, index + 1, wantedRate, promise)
                    } else {
                        Log.i(TAG, "USB Direct aktif: ${device.deviceName} @ ${wantedRate} Hz")
                        resolveOnMain(promise, true)
                    }
                }
            }.start()
        }
    }

    // Promise React Native diselesaikan dari main thread (resolve dari
    // thread latar tidak dijamin di semua versi RN).
    private fun resolveOnMain(promise: Promise, value: Boolean) {
        Handler(Looper.getMainLooper()).post { promise.resolve(value) }
    }

    /**
     * Pilih mode pemrosesan: 0 = BitPerfect, 1 = DSP, 2 = Immersive.
     *
     * Live: mode dibaca dari Atomic di AudioState setiap buffer, jadi
     * perubahan berlaku pada frame berikutnya tanpa restart stream. Kalau
     * sakelar DSP produksi mati (lihat setDSPProcessingEnabled), pilihan ini
     * tersimpan tapi belum berpengaruh ke PCM.
     */
    override fun setProcessingMode(mode: Double) {
        if (engineAvailable) setNativeProcessingMode(mode.toInt())
        else Log.w(TAG, "setProcessingMode dibuang: engine native tidak tersedia")
    }

    // ===================== KOREKSI HEADPHONE (Fase D) =====================

    /**
     * Muat preset koreksi headphone dari teks (format AutoEQ/Squiglink).
     *
     * Parsing terjadi di native, di thread pemanggil — BUKAN di audio thread.
     * Resolve `true` kalau preset terpasang, `false` kalau ditolak.
     *
     * Preset cacat DITOLAK, tidak diterapkan sebagian: kalau ada baris filter
     * yang gagal dibaca, tidak ada satu pun filter yang dipasang. Pemanggil
     * harus memeriksa hasilnya dan memberi tahu user.
     */
    override fun loadHeadphonePreset(presetText: String, promise: Promise) {
        if (!engineAvailable) {
            promise.reject("DSP_UNAVAILABLE", "Engine tidak tersedia")
            return
        }

        try {
            val ok = nativeLoadHeadphonePreset(presetText)
            promise.resolve(ok)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    /**
     * Parse saja: memvalidasi teks preset TANPA memasangnya.
     *
     * Dipakai alur impor: user menempel teks, kita periksa dulu, baru ia
     * memutuskan menyimpan. Tanpa jalur ini, satu-satunya cara memvalidasi
     * adalah [loadHeadphonePreset], yang sekaligus langsung mengubah suara.
     *
     * Resolve jumlah filter aktif, atau `-1` kalau preset ditolak.
     */
    override fun validateHeadphonePreset(presetText: String, promise: Promise) {
        if (!engineAvailable) {
            promise.resolve(-1)
            return
        }

        try {
            promise.resolve(nativeValidateHeadphonePreset(presetText))
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun clearHeadphonePreset(promise: Promise) {
        if (!engineAvailable) {
            promise.reject("DSP_UNAVAILABLE", "Engine tidak tersedia")
            return
        }

        try {
            nativeClearHeadphonePreset()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    override fun setHeadphoneCorrectionEnabled(enabled: Boolean) {
        if (engineAvailable) setNativeHeadphoneCorrectionEnabled(enabled)
        else Log.w(TAG, "setHeadphoneCorrectionEnabled dibuang: engine native tidak tersedia")
    }

    override fun isHeadphoneCorrectionEnabled(promise: Promise) {
        if (!engineAvailable) {
            promise.resolve(false)
            return
        }

        try {
            promise.resolve(nativeIsHeadphoneCorrectionEnabled())
        } catch (e: Exception) {
            promise.reject("DSP_ERROR", e.message)
        }
    }

    /**
     * Nyalakan/matikan pemrosesan DSP (AudioPipeline) di jalur produksi.
     *
     * Sebelum 2026-10-07 pipeline tidak pernah dipanggil saat memutar lagu,
     * jadi mode DSP/Immersive tidak berefek dan bit-perfect hanya benar
     * secara kebetulan. Menyalakannya mengubah suara yang keluar - karena itu
     * terpisah dan bisa dibalik tanpa build ulang.
     */
    override fun setDSPProcessingEnabled(enabled: Boolean) {
        if (engineAvailable) setNativeDSPProcessingEnabled(enabled)
        else Log.w(TAG, "setDSPProcessingEnabled dibuang: engine native tidak tersedia")
    }

    override fun isDSPProcessingEnabled(): Boolean =
        if (engineAvailable) nativeIsDSPProcessingEnabled() else false

    // 🔥 Status stream AKTUAL — bukan yang diminta.
    // AAudio bisa menolak exclusive; UI butuh tahu untuk jujur ke user
    // bahwa bit-perfect tidak tercapai. Lihat docs/WORKFLOW.md.
    override fun isExclusiveModeActive(): Boolean =
        if (engineAvailable) nativeIsExclusiveModeActive() else false

    override fun getActualSampleRate(): Double =
        if (engineAvailable) nativeGetActualSampleRate().toDouble() else 0.0

    // F2 (2026-11-16): laju HARDWARE stream. 0 = belum dibuka / tidak
    // diketahui — UI menampilkan "—", bukan menebak.
    override fun getHardwareSampleRate(): Double =
        if (engineAvailable) nativeGetHardwareSampleRate().toDouble() else 0.0

    // C3.3 (Batch 18 susulan): laju stream == laju file? Fallback true
    // bila engine belum tersedia — jangan menuduh resampling saat status
    // belum bisa dibaca (cabang unavailable yang bicara).
    override fun isRateHonored(): Boolean =
        if (engineAvailable) nativeIsRateHonored() else true

    // ===================== ADDITIONAL METHODS =====================

    override fun setLimiterEnabled(enabled: Boolean) {
        if (engineAvailable) setNativeLimiterEnabled(enabled)
        else Log.w(TAG, "setLimiterEnabled dibuang: engine native tidak tersedia")
    }

    override fun setSolfeggioFreq(freq: Double) {
        if (engineAvailable) setNativeSolfeggioFreq(freq.toFloat())
        else Log.w(TAG, "setSolfeggioFreq dibuang: engine native tidak tersedia")
    }

    override fun setBrainwaveFreq(freq: Double) {
        if (engineAvailable) setNativeBrainwaveFreq(freq.toFloat())
        else Log.w(TAG, "setBrainwaveFreq dibuang: engine native tidak tersedia")
    }

    override fun setBrainwaveIntensity(intensity: Double) {
        if (engineAvailable) setNativeBrainwaveIntensity(intensity.toFloat())
        else Log.w(TAG, "setBrainwaveIntensity dibuang: engine native tidak tersedia")
    }

    override fun setSolfeggioEnabled(enabled: Boolean) {
        if (engineAvailable) setNativeSolfeggioEnabled(enabled)
        else Log.w(TAG, "setSolfeggioEnabled dibuang: engine native tidak tersedia")
    }

    override fun setResonanceIntensity(intensity: Double) {
        if (engineAvailable) setNativeResonanceIntensity(intensity.toFloat())
        else Log.w(TAG, "setResonanceIntensity dibuang: engine native tidak tersedia")
    }

    // ===================== PRIVATE HELPER =====================

    private fun generateAudioSessionId(): Int {
        val audioManager = reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        return audioManager.generateAudioSessionId()
    }
}
