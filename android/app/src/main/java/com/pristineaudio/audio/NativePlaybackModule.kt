package com.pristineaudio.audio

import com.facebook.react.bridge.*
import com.pristineaudio.app.NativePlaybackModuleSpec
import com.pristineaudio.NativeLibrary
import com.pristineaudio.playback.PlaybackNativeBridge

// =====================================================
// MIGRASI TURBOMODULE (E5, 2026-12-01) — modul KEDUA yang bermigrasi
// (sesudah NativeDSPModule, E4).
// =====================================================
//
// Dulu: ReactContextBaseJavaModule + @ReactMethod (jalur interop legacy).
// Kini: mengimplementasikan generated spec codegen
// (com.pristineaudio.app.NativePlaybackModuleSpec, dari
// src/specs/NativePlaybackModule.ts) dan didaftarkan lewat
// PristineAudioTurboPackage (BaseReactPackage) — BUKAN lagi lewat
// PristineAudioPackage legacy. Tidak ada perubahan perilaku: semua bodi
// method disalin persis; yang berubah hanya signature (codegen meng-emit
// `double` untuk semua `number` TS) dan konversi di perbatasan:
//
//   - Int lama (setRepeatMode, jumpTo)            -> param Double + .toInt()
//   - Float lama (setPlaybackRate, setPitchRatio)  -> param Double + .toFloat()
//   - getStatus/getCurrentIndex/getQueueSize       -> return Double (.toDouble())
//   - getPosition (Double) / seek (Double)         -> tidak ada konversi
//
// @ReactMethod TIDAK ditulis di override: JavaModuleWrapper.findMethods()
// membaca anotasi dari kelas spec abstrak (superclass), bukan dari
// subclass — begitu pola codegen RN 0.83 bekerja. getName() juga sudah
// diimplementasikan spec (NAME = "NativePlaybackModule").
//
// PERBEDAAN PENTING vs E4 (DSP): modul ini didaftarkan dengan
// needsEagerInit = true di PristineAudioTurboPackage — BUKAN lazy.
// Alasannya: companion `instance` di bawah adalah SATU-SATUNYA jalan
// perintah transport dari service / notifikasi / headset
// (PlaybackNativeBridge → *FromService → JNI), dan JS TIDAK PERNAH
// memanggil modul ini langsung (0 importer spec; jalur JS →
// NativePlaybackService → bridge). Dengan lazy, instance tetap null
// sampai JS pertama memanggil modul ini — yang tidak pernah terjadi —
// sehingga semua perintah dari notifikasi/headset mati diam-diam.
// Eager init (ReactInstanceManager.java:1505-1508) membuat modul saat
// ReactContext dibuat, persis seperti registrasi legacy dulu.
//
// getCurrentTrackInfo TETAP Kotlin-only (getCurrentTrackInfoFromService,
// dipakai PlaybackNativeBridge → MediaSessionManager untuk metadata
// notifikasi headless) — 0 pemanggil JS, jadi tidak diekspos ke spec.
// Event native→JS tetap lewat PlaybackNativeBridge → RCTDeviceEventEmitter
// global (bukan lewat modul ini); addListener/removeListeners tidak ada.
class NativePlaybackModule(
    context: ReactApplicationContext
) : NativePlaybackModuleSpec(context) {

    companion object {
        // (E5) NAME dihapus — nama kini dari spec
        // (NativePlaybackModuleSpec.NAME = "NativePlaybackModule").
        // `instance` DIPERTAHANKAN: load-bearing untuk PlaybackNativeBridge
        // (service / notifikasi / headset) — lihat catatan eager di atas.
        @Volatile
        var instance: NativePlaybackModule? = null
    }

    init {
        instance = this
        // 🔥 LAZY LOAD (2026-11-10): System.loadLibrary TIDAK lagi di sini.
        // Dulu load di init memuat ~40MB .so di main thread saat modul
        // dibuat (cold start). Sekarang load terjadi di ensureNativeReady(),
        // saat pertama kali ada panggilan native (JS thread).
        // Registrasi event emitter (panggilan JNI) ikut pindah ke sana —
        // tidak bisa di init karena butuh library sudah termuat.
    }

    // (B15-K-a, 2026-11-15): invalidate() TIDAK lagi membersihkan companion
    // instance. Regresi B13-W14: instance = null saat ReactContext hancur
    // (mis. service restart START_STICKY tanpa ReactContext) membuat semua
    // perintah transport dari notifikasi/headset via PlaybackNativeBridge
    // mati diam-diam, padahal engine C++ masih hidup — `external fun` JNI
    // dipanggil lewat objek modul dan instance "basi" tetap bisa memanggilnya
    // selama objeknya hidup. Jadi instance dipertahankan supaya bridge/service
    // tetap bisa memanggil JNI; yang dimatikan hanya flag jsAlive milik
    // instance ini, sehingga emit ke JS (yang butuh ReactContext hidup)
    // ditolak, sementara modul baru (instance baru) tidak ikut mati —
    // jsAlive adalah properti per-instance, bukan companion.
    override fun invalidate() {
        jsAlive = false
        super.invalidate()
    }

    // (B15-K-a): true selama ReactContext milik instance ini masih hidup.
    // Dimatikan di invalidate(); dibaca PlaybackNativeBridge.emit*() untuk
    // menolak emit ke JS yang sudah mati. Transport (play/pause/dll.) TIDAK
    // memakai flag ini — harus tetap jalan selama engine C++ hidup.
    @Volatile
    var jsAlive = true

    @Volatile
    private var emitterRegistered = false

    /**
     * Gerbang transport: pastikan library native termuat.
     *
     * F10: fungsi ini DULU juga mendaftarkan event emitter di dalamnya dan
     * tetap return true saat registrasi itu gagal — transport jalan normal
     * sementara event onNativeTrackEnded/onPlaybackTrackChanged hilang
     * diam-diam. Degradasi itu sendiri BENAR (emitter hanya untuk event
     * native→JS; play/pause/seek tidak membutuhkannya — mengembalikan
     * false di sini justru mematikan SELURUH playback lewat
     * playFromService), tapi kontraknya bohong: return true mengklaim
     * "native siap" termasuk emitter. Kini dipisah: gerbang ini hanya
     * menjawab "library termuat" (transport); registrasi emitter jalan
     * best-effort di ensureEmitterRegistered() dan kegagalannya dicatat di
     * log — event hilang tetap mungkin bila penyebabnya persisten, tapi
     * tidak lagi disamarkan sebagai "siap".
     */
    private fun ensureNativeReady(): Boolean {
        if (!NativeLibrary.ensureLoaded()) return false
        ensureEmitterRegistered()
        return true
    }

    /**
     * Best-effort: daftarkan emitter event native→JS (sekali; dicoba ulang
     * tiap panggilan bila gagal — mis. JNI belum siap saat cold start).
     * Kegagalan TIDAK menggagalkan transport: play/pause/seek tetap jalan,
     * hanya event track-ended/track-changed yang hilang sampai registrasi
     * berhasil. Setiap kegagalan di-log (error) supaya kondisi persisten
     * (mis. nativeInitEventEmitter hilang dari .so) terlihat di logcat,
     * bukan ditebak dari "auto-advance tidak jalan".
     */
    private fun ensureEmitterRegistered() {
        if (emitterRegistered) return
        synchronized(this) {
            if (emitterRegistered) return
            try {
                nativeInitEventEmitter()
                emitterRegistered = true
            } catch (e: Throwable) {
                android.util.Log.e("NativePlaybackModule", "registrasi event emitter gagal", e)
            }
        }
    }

    // Native methods

    // 🔥 Akses context untuk bridge event (PlaybackNativeBridge.emit*).
    //
    // getReactApplicationContext() di BaseJavaModule adalah protected, jadi
    // PlaybackNativeBridge (object, bukan subclass) tidak bisa pakai itu
    // langsung — butuh property publik. Nama property TIDAK boleh
    // `reactApplicationContext`: Kotlin akan generate getter
    // getReactApplicationContext() yang menabrak method protected di superclass
    // ("Accidental override"). Pakai nama lain.
    val reactContext: ReactApplicationContext
        get() = reactApplicationContext

    // 🔥 Callback native→JS: decoder EOF. Di-emit dari C++ (thread decoder).
    // Tidak boleh crash kalau JS belum siap — bridge tolak kalau instance null.
    @JvmOverloads
    fun onNativeTrackEnded(uri: String?) {
        if (uri.isNullOrEmpty()) return
        android.util.Log.d("NativePlaybackModule", "onNativeTrackEnded: $uri")
        PlaybackNativeBridge.emitTrackEnded(uri)
        // F6 (logcat #25, 2026-11-16): auto-advance TIDAK PERNAH emit
        // track-changed ke JS (0/3) — satu-satunya emit ada di
        // MediaSessionManager.notifyQueueChanged(), yang hanya dipanggil
        // dari tombol next/prev notification. Akibatnya UI tetap
        // menampilkan lagu lama sampai sync berikutnya. C++ meng-emit
        // trackEnded SETELAH advance + loadTrack trek baru selesai
        // (PlaybackController::advanceWorkerLoop), jadi di titik ini
        // getCurrentTrack() sudah trek BARU. Emit hanya kalau antrean
        // memang maju (trek sekarang != trek yang berakhir) — di trek
        // terakhir dengan Repeat Off tidak ada trek baru.
        try {
            val cur = PlaybackNativeBridge.getCurrentTrack()
            val index = PlaybackNativeBridge.getCurrentIndex()
            if (!cur.isNullOrEmpty() && cur != uri) {
                PlaybackNativeBridge.emitTrackChanged(cur, index)
            }
        } catch (e: Exception) {
            android.util.Log.w("NativePlaybackModule", "onNativeTrackEnded emit track-changed: ${e.message}")
        }
    }

    private external fun nativeInitEventEmitter()
    private external fun nativePlay(): Boolean
    private external fun nativePause()
    private external fun nativeStop()
    private external fun nativeSeek(positionMs: Long)
    private external fun nativeGetPosition(): Long
    private external fun nativeGetStatus(): Int

    // Queue & navigasi (native yang memegang queue dan indeks)
    private external fun nativeGetCurrentIndex(): Int
    private external fun nativeGetQueueSize(): Int
    private external fun nativeJumpTo(index: Int): Boolean
    private external fun nativeNext()
    private external fun nativePrevious()
    private external fun nativeSetShuffle(enabled: Boolean)
    private external fun nativeSetRepeatMode(mode: Int)
    private external fun nativeSetPlaybackRate(rate: Float)
    // B17-S-c (2026-11-15): laju playback aktual untuk MediaSession.setState.
    private external fun nativeGetPlaybackRate(): Float
    // 🔥 FASE R (2026-11-11): retune — rasio pitch (1.0 = A=440).
    private external fun nativeSetPitchRatio(ratio: Float)
    private external fun nativeGetQueue(): Array<String>
    // B17-P-b (2026-11-15): startIndex — indeks lagu yang di-tap /
    // di-resume di antrean asli (JS tidak lagi me-rotate).
    // B17-headless (2026-11-15): metadata per trek (judul/artis/album/
    // artwork/durasi-ms), urutan + panjang SAMA dengan uris.
    private external fun nativeSetQueue(
        uris: Array<String>,
        sampleRates: IntArray,
        startIndex: Int,
        titles: Array<String>,
        artists: Array<String>,
        albums: Array<String>,
        artworkUris: Array<String>,
        durationsMs: IntArray,
    )
    private external fun nativeGetCurrentTrack(): String
    // B17-headless (2026-11-15): metadata trek aktif — Array 5 string:
    // [title, artist, album, artworkUri, durationMs]. Array kosong kalau
    // queue kosong / native belum siap. Nullable karena guarded<> JNI
    // mengembalikan nullptr di jalur FindClass gagal ganda (APK rusak).
    private external fun nativeGetCurrentTrackInfo(): Array<String>?

    // ========== React methods (override spec; TANPA @ReactMethod —
    // anotasi dibaca dari kelas spec abstrak, lihat header) ==========
    // play() mengembalikan Promise: kegagalan dekoder (mis. URI yang belum
    // di-resolve) harus sampai ke JS. Sebelumnya void, sehingga UI tetap
    // menampilkan "sedang diputar" padahal play() gagal di native.
    override fun play(promise: Promise) {
        if (!ensureNativeReady()) {
            promise.reject("NATIVE_UNAVAILABLE", "Engine native belum termuat")
            return
        }
        try {
            val ok = nativePlay()
            if (ok) {
                promise.resolve(null)
            } else {
                promise.reject("PLAY_FAILED", "native play() returned false")
            }
        } catch (e: Throwable) {
            promise.reject("PLAY_FAILED", e)
        }
    }

    override fun pause() {
        if (!ensureNativeReady()) return
        nativePause()
    }

    override fun stop() {
        if (!ensureNativeReady()) return
        nativeStop()
    }

    override fun seek(positionMs: Double) {
        if (!ensureNativeReady()) return
        nativeSeek(positionMs.toLong())
    }

    override fun next() {
        if (!ensureNativeReady()) return
        nativeNext()
    }

    override fun previous() {
        if (!ensureNativeReady()) return
        nativePrevious()
    }

    override fun setShuffle(enabled: Boolean) {
        if (!ensureNativeReady()) return
        nativeSetShuffle(enabled)
    }

    override fun setRepeatMode(mode: Double) {
        if (!ensureNativeReady()) return
        nativeSetRepeatMode(mode.toInt())
    }

    // 🔥 FIX (2026-11-10, P-M9): laju playback (WSOLA time-stretch).
    override fun setPlaybackRate(rate: Double) {
        if (!ensureNativeReady()) return
        nativeSetPlaybackRate(rate.toFloat())
    }

    // 🔥 FASE R (2026-11-11): retune — rasio pitch (phase vocoder).
    override fun setPitchRatio(ratio: Double) {
        if (!ensureNativeReady()) return
        nativeSetPitchRatio(ratio.toFloat())
    }

    // (Opsi B, 2026-11-13: @ReactMethod setQueue DIHAPUS — varian copy
    // tanpa batas (semua URI di-copy, tanpa timeout) dan TIDAK PERNAH
    // dipanggil JS (spec NativePlaybackModule tidak diimpor siapa pun;
    // JS memanggil NativePlaybackService.setQueue). Yang live hanya
    // setQueueFromService di bawah, yang meneruskan URI mentah ke JNI.
    // buildRateArray modul ikut terhapus — hanya dipakai setQueue ini.)

    // Non-void return → WAJIB isBlockingSynchronousMethod = true
    // (anotasi ada di spec; method sinkron tetap sinkron).
    // (E5) getStatus/getCurrentIndex/getQueueSize kini return Double —
    // codegen meng-emit `double` untuk semua `number` TS; JS menerima
    // `number` (48000.0 === 48000), jadi aman.
    override fun getPosition(): Double = if (ensureNativeReady()) nativeGetPosition().toDouble() else 0.0

    override fun getStatus(): Double = if (ensureNativeReady()) nativeGetStatus().toDouble() else 0.0

    override fun getQueue(): WritableArray {
        val queue = if (ensureNativeReady()) nativeGetQueue() else emptyArray<String>()
        val array = Arguments.createArray()
        for (item in queue) {
            array.pushString(item)
        }
        return array
    }

    override fun getCurrentTrack(): String = if (ensureNativeReady()) nativeGetCurrentTrack() else ""

    // Indeks trek aktif menurut NATIVE. -1 kalau queue kosong.
    override fun getCurrentIndex(): Double = if (ensureNativeReady()) nativeGetCurrentIndex().toDouble() else -1.0

    override fun getQueueSize(): Double = if (ensureNativeReady()) nativeGetQueueSize().toDouble() else 0.0

    // Pindah ke indeks tertentu di queue native. Promise, bukan sync, karena
    // ini memuat trek (menyentuh disk) dan bisa gagal.
    override fun jumpTo(index: Double, promise: Promise) {
        if (!ensureNativeReady()) {
            promise.reject("NATIVE_UNAVAILABLE", "Engine native belum termuat")
            return
        }
        try {
            if (nativeJumpTo(index.toInt())) {
                promise.resolve(null)
            } else {
                promise.reject("JUMP_FAILED", "nativeJumpTo($index) gagal - indeks tidak valid?")
            }
        } catch (e: Throwable) {
            promise.reject("JUMP_FAILED", e)
        }
    }

    // (Opsi B, 2026-11-13: fnv1a64Hex + resolveContentUri DIHAPUS —
    // copy ke cache di sisi Kotlin. Satu-satunya pemakai adalah setQueue
    // modul yang ikut dihapus di atas. Penamaan cache `audio_<fnv1a64>`
    // tetap hidup di C++ (ContentUriResolver, fallback copy) dan di TS
    // (cacheNaming.ts, dipakai queueNavigation.ts).)

    // ========== Service-friendly methods (tanpa React) ==========
    fun playFromService(): Boolean = if (ensureNativeReady()) nativePlay() else false
    fun pauseFromService() { if (ensureNativeReady()) nativePause() }
    fun stopFromService() { if (ensureNativeReady()) nativeStop() }
    fun seekFromService(positionMs: Long) { if (ensureNativeReady()) nativeSeek(positionMs) }
    fun nextFromService() { if (ensureNativeReady()) nativeNext() }
    fun previousFromService() { if (ensureNativeReady()) nativePrevious() }
    fun setShuffleFromService(enabled: Boolean) { if (ensureNativeReady()) nativeSetShuffle(enabled) }
    fun setRepeatModeFromService(mode: Int) { if (ensureNativeReady()) nativeSetRepeatMode(mode) }
    fun setPlaybackRateFromService(rate: Float) { if (ensureNativeReady()) nativeSetPlaybackRate(rate) }
    // B17-S-c (2026-11-15): laju playback aktual (native = source of truth,
    // benar juga saat headless). 1.0f kalau native belum siap.
    fun getPlaybackRateFromService(): Float = if (ensureNativeReady()) nativeGetPlaybackRate() else 1.0f
    fun setPitchRatioFromService(ratio: Float) { if (ensureNativeReady()) nativeSetPitchRatio(ratio) }
    fun getQueueFromService(): Array<String> = if (ensureNativeReady()) nativeGetQueue() else emptyArray()
    fun setQueueFromService(
        uris: Array<String>,
        sampleRates: IntArray = IntArray(uris.size),
        startIndex: Int = 0,
        titles: Array<String> = Array(uris.size) { "" },
        artists: Array<String> = Array(uris.size) { "" },
        albums: Array<String> = Array(uris.size) { "" },
        artworkUris: Array<String> = Array(uris.size) { "" },
        durationsMs: IntArray = IntArray(uris.size),
    ) {
        if (ensureNativeReady()) {
            nativeSetQueue(
                uris, sampleRates, startIndex,
                titles, artists, albums, artworkUris, durationsMs,
            )
        }
    }
    fun getCurrentTrackFromService(): String = if (ensureNativeReady()) nativeGetCurrentTrack() else ""
    // B17-headless: metadata trek aktif untuk MediaSessionManager
    // (notifyQueueChanged). Array kosong kalau native belum siap / JNI
    // mengembalikan null.
    fun getCurrentTrackInfoFromService(): Array<String> =
        if (ensureNativeReady()) nativeGetCurrentTrackInfo() ?: emptyArray()
        else emptyArray()
    fun getPositionFromService(): Double = if (ensureNativeReady()) nativeGetPosition().toDouble() else 0.0
    fun getStatusFromService(): Int = if (ensureNativeReady()) nativeGetStatus() else 0
    fun getCurrentIndexFromService(): Int = if (ensureNativeReady()) nativeGetCurrentIndex() else -1
    fun getQueueSizeFromService(): Int = if (ensureNativeReady()) nativeGetQueueSize() else 0
    fun jumpToFromService(index: Int): Boolean = if (ensureNativeReady()) nativeJumpTo(index) else false
} 