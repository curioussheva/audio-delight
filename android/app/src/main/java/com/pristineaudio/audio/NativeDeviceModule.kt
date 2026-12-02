package com.pristineaudio.audio

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo as AndroidAudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import com.facebook.react.bridge.*
import com.pristineaudio.NativeLibrary
import com.pristineaudio.app.NativeDeviceModuleSpec

// ============================================================
// MIGRASI TURBOMODULE (E10, 2026-12-02) — modul KETUJUH dan TERAKHIR
// yang bermigrasi (sesudah DSP E4, Playback E5, PlaybackService E6,
// VisualizerBridge E7, Analyzer E8, MediaStore E9). Migrasi
// TurboModule SELESAI — 0 modul legacy tersisa.
// ============================================================
//
// Dulu: ReactContextBaseJavaModule + @ReactMethod (jalur interop legacy).
// Kini: mengimplementasikan generated spec codegen
// (com.pristineaudio.app.NativeDeviceModuleSpec, dari
// src/specs/NativeDeviceModule.ts) dan didaftarkan lewat
// PristineAudioTurboPackage (BaseReactPackage) — BUKAN lagi lewat
// PristineAudioPackage legacy. Tidak ada perubahan perilaku: bodi method
// disalin persis; signature cocok persis dengan spec codegen (7/7,
// termasuk addListener/removeListeners — removeListeners(count: number)
// -> param Double, pola E6; TIDAK ada konversi lain: semua param String
// + Promise, return lewat Promise).
//
// @ReactMethod TIDAK ditulis di override: JavaModuleWrapper.findMethods()
// membaca anotasi dari kelas spec abstrak (superclass), bukan dari
// subclass — begitu pola codegen RN 0.83 bekerja. getName() juga sudah
// diimplementasikan spec (NAME = "NativeDeviceModule"). @ReactModule
// dihapus (milik spec sekarang).
//
// initialize() dipertahankan verbatim (override lifecycle
// ReactContextBaseJavaModule — BUKAN method spec): nativeInitAppContext +
// registerDeviceCallback tetap jalan saat modul dibuat. invalidate()
// dipertahankan (lepas callback + quitSafely deviceThread).
//
// needsEagerInit = false (LAZY, seperti E4/E6/E7/E8/E9): tidak ada pihak
// Kotlin/Java yang bergantung pada instance modul ini — companion hanya
// NAME (tanpa `instance`), 0 referensi `NativeDeviceModule.` sebagai
// kelas di tree Kotlin, tidak ada `getNativeModule(...)` di tree.
// Event "PristineDeviceChange" tetap mengalir lewat
// RCTDeviceEventEmitter (emitDeviceEvent) — spec mendeklarasikan
// addListener/removeListeners (pola NativePlaybackService E6). JS
// memanaskan modul ini di boot (_layout: listDevices() warm-up, F2) —
// modul dibuat saat warm-up, initialize() jalan di sana, dan listDevices
// me-resync daftar device — paritas lifecycle dengan legacy terjaga
// (legacy dibuat saat bridge init; jendela di antaranya tertutup
// warm-up + re-sync).
class NativeDeviceModule(reactContext: ReactApplicationContext) :
    NativeDeviceModuleSpec(reactContext) {

    // 🔥 LAZY LOAD (2026-11-10): System.loadLibrary TIDAK lagi di init.
    // Load terjadi di NativeLibrary.ensureLoaded(), saat pertama kali ada
    // panggilan native (JS thread) — bukan di main thread saat cold start.
    // Setiap method di bawah memanggil ensureLoaded() dulu sebelum JNI.

    private external fun nativeGetDevices(): Array<Any>
    private external fun nativeSetActiveDevice(deviceId: String): Boolean
    private external fun nativeOnDeviceAdded(deviceId: String)
    private external fun nativeOnDeviceRemoved(deviceId: String)
    private external fun nativeGetActiveDeviceStatus(): IntArray
    // (C-HIDDEN, 2026-11-12): satu-satunya init Context native — meneruskan
    // applicationContext ke native sekali saat app start; native menyimpan
    // global ref-nya untuk AudioDeviceManager + ContentUriResolver sebagai
    // pengganti ActivityThread.currentApplication() (@hide / non-SDK).
    // JNI_OnLoad tidak bisa menyediakan Context (hanya menerima JavaVM).
    private external fun nativeInitAppContext(context: Context)

    /**
     * Perangkat yang SEDANG mengeluarkan suara (hasil stream, bukan yang
     * diminta). null kalau stream memilih sendiri atau belum dibuka.
     */
    private external fun nativeGetCurrentOutputDevice(): AudioDeviceInfo?

    // ============================================================
    // AUDIO DEVICE CALLBACK
    // ============================================================
    //
    // Tanpa ini, DAC yang dicolok SAAT APP BERJALAN tidak terdeteksi: laju
    // stream tetap memakai device lama sampai app dibuka ulang. Itu bikin
    // bit-perfect gagal secara diam-diam ketika user mencolok DAC di tengah
    // pemutaran.
    //
    // Callback didaftarkan sekali saat module dibuat, dan dilepas saat
    // destroy. Handler dipakai karena AudioDeviceCallback butuh Looper.
    private val audioManager: AudioManager? by lazy {
        reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    }

    private var deviceCallback: AudioDeviceCallback? = null

    // (B13-K1, 2026-11-14): callback device jalan di HandlerThread sendiri,
    // BUKAN main thread — rantai callback -> JNI (nativeOnDeviceAdded/
    // nativeOnDeviceRemoved) + EngineManager tidak boleh memblokir main
    // thread (ANR saat headset dicabut). Thread dibuat sekali saat module
    // dibuat; dilepas di invalidate() lewat quitSafely().
    private val deviceThread = android.os.HandlerThread("pristine-device").apply { start() }
    private val deviceHandler by lazy { Handler(deviceThread.looper) }

    private fun registerDeviceCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        if (deviceCallback != null) return

        val am = audioManager ?: return
        val cb = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AndroidAudioDeviceInfo>) {
                for (d in addedDevices) {
                    android.util.Log.i("NativeDeviceModule",
                        "device ditambah: id=${d.id} type=${d.type} name=${d.productName}")
                    try {
                        if (NativeLibrary.ensureLoaded()) nativeOnDeviceAdded(d.id.toString())
                    } catch (e: Throwable) {
                        android.util.Log.e("NativeDeviceModule", "nativeOnDeviceAdded gagal", e)
                    }
                }
                emitDeviceListChanged()
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AndroidAudioDeviceInfo>) {
                for (d in removedDevices) {
                    android.util.Log.i("NativeDeviceModule",
                        "device dicabut: id=${d.id} type=${d.type} name=${d.productName}")
                    try {
                        if (NativeLibrary.ensureLoaded()) nativeOnDeviceRemoved(d.id.toString())
                    } catch (e: Throwable) {
                        android.util.Log.e("NativeDeviceModule", "nativeOnDeviceRemoved gagal", e)
                    }
                }
                emitDeviceListChanged()
            }
        }

        am.registerAudioDeviceCallback(cb, deviceHandler)
        deviceCallback = cb
        android.util.Log.i("NativeDeviceModule", "AudioDeviceCallback terdaftar")
    }

    private fun unregisterDeviceCallback() {
        val am = audioManager
        val cb = deviceCallback
        if (am != null && cb != null) {
            try {
                am.unregisterAudioDeviceCallback(cb)
                android.util.Log.i("NativeDeviceModule", "AudioDeviceCallback dilepas")
            } catch (e: Exception) {
                android.util.Log.w("NativeDeviceModule", "unregister gagal: ${e.message}")
            }
        }
        deviceCallback = null
    }

    /**
     * Beri tahu JS kalau daftar device berubah. Pemakai di sisi JS bisa
     * mendengarkan lewat NativeEventEmitter nama "PristineDeviceChange".
     * Kalau tidak ada listener, ini hanya no-op.
     *
     * Memakai reactApplicationContext.emitDeviceEvent() alih-alih
     * getJSModule(RCTDeviceEventEmitter::class.java) karena yang kedua adalah
     * kelas generik dan Kotlin tidak bisa menyimpulkan argumen tipenya
     * ("Cannot infer type for this parameter"). emitDeviceEvent sudah
     * menangani hal yang sama tanpa masalah tipe.
     */
    private fun emitDeviceListChanged() {
        try {
            reactApplicationContext.emitDeviceEvent("PristineDeviceChange", null)
        } catch (e: Exception) {
            android.util.Log.w("NativeDeviceModule", "emit gagal: ${e.message}")
        }
    }

    override fun initialize() {
        super.initialize()
        // (C-HIDDEN, 2026-11-12): init Context native DULU, sebelum
        // registerDeviceCallback() — callback memanggil JNI
        // (nativeOnDeviceAdded/Removed, butuh Context) saat device berubah,
        // dan JS belum bisa memanggil getDevices() sebelum initialize()
        // selesai. Kalau library gagal dimuat, panggilan JNI itu gagal aman
        // di sisi native dengan log, bukan crash.
        // (F8: komentar lama menyebut refreshDevices() di sini — method itu
        // tidak pernah dipanggil siapa pun dan kini dihapus.)
        if (NativeLibrary.ensureLoaded()) {
            try {
                nativeInitAppContext(reactApplicationContext.applicationContext)
            } catch (e: Throwable) {
                android.util.Log.e("NativeDeviceModule", "nativeInitAppContext gagal", e)
            }
        }
        registerDeviceCallback()
    }

    override fun invalidate() {
        unregisterDeviceCallback()
        deviceThread.quitSafely()
        super.invalidate()
    }

    // ============================================================
    // REACT METHODS
    // ============================================================

    override fun getDevices(promise: Promise) {
        // Sebelumnya fungsi ini hanya `promise.resolve(Arguments.createArray())`
        // tanpa memanggil JNI sama sekali, sehingga daftar device SELALU kosong
        // walau native-nya sudah benar. Sekarang JNI benar-benar dipanggil.
        if (!NativeLibrary.ensureLoaded()) {
            promise.reject("NATIVE_UNAVAILABLE", "Engine native belum termuat")
            return
        }
        try {
            val devices = nativeGetDevices()
            val array = Arguments.createArray()

            for (item in devices) {
                val map = Arguments.createMap()
                // F8: nativeGetDevices SELALU mengembalikan AudioDeviceInfo
                // (C++ membangun NewObjectArray dengan deviceClass itu; gagal
                // = array kosong, bukan elemen asing). Cabang fallback lama
                // (id=name=item.toString(), sampleRate 48000) adalah data
                // fabrikasi yang tak terjangkau — dihapus: elemen asing kini
                // melempar dan ditangkap catch di bawah (reject), bukan
                // disamarkan jadi perangkat "unknown".
                val info = item as AudioDeviceInfo
                map.putString("id", info.id)
                map.putString("name", info.name)
                map.putString("type", info.type)
                map.putInt("sampleRate", info.sampleRate)
                map.putBoolean("exclusive", info.exclusive)
                map.putBoolean("isUsb", info.isUsb)
                array.pushMap(map)
            }

            android.util.Log.i("NativeDeviceModule",
                "getDevices: ${devices.size} device dikembalikan ke JS")
            promise.resolve(array)
        } catch (e: Throwable) {
            promise.reject("DEVICE_LIST_FAILED", e)
        }
    }

    override fun setActiveDevice(deviceId: String, promise: Promise) {
        if (!NativeLibrary.ensureLoaded()) {
            promise.reject("NATIVE_UNAVAILABLE", "Engine native belum termuat")
            return
        }
        try {
            // Native sekaligus meneruskan pilihan ke engine (menutup & membuka
            // ulang stream di perangkat ini) dan mengembalikan true hanya kalau
            // id-nya benar-benar ada di daftar device.
            val ok = nativeSetActiveDevice(deviceId)
            promise.resolve(ok)
        } catch (e: Throwable) {
            promise.reject("DEVICE_ERROR", e.message)
        }
    }

    /**
     * Status perangkat yang BENAR-BENAR dipakai stream.
     *
     * Mengembalikan { requested, actual, honored, pathLossy, rateHonored }:
     *   - requested:   id yang diminta (0 = tidak ada preferensi)
     *   - actual:      id yang benar-benar dipakai stream (0 = dipilih sistem)
     *   - honored:     true kalau permintaan device dihormati
     *   - pathLossy:   true kalau jalur ini memang TIDAK BISA bit-perfect
     *                  (speaker internal, jack, Bluetooth, OpenSLES) - jadi
     *                  exclusive yang ditolak bukan kegagalan, melainkan batas
     *   - rateHonored: true kalau laju stream sama dengan laju file
     *
     * Dipakai UI untuk jujur: jangan tampilkan "DAC aktif" kalau stream
     * ternyata masih keluar di perangkat lain, dan jangan tampilkan
     * "bit-perfect" kalau sampelnya di-resample.
     * Sebelumnya tidak ada cara membedakan "sedang memakai DAC" dari
     * "mengira memakai DAC".
     */
    override fun getActiveDeviceStatus(promise: Promise) {
        if (!NativeLibrary.ensureLoaded()) {
            promise.reject("NATIVE_UNAVAILABLE", "Engine native belum termuat")
            return
        }
        try {
            val status = nativeGetActiveDeviceStatus()
            val map = Arguments.createMap()
            map.putInt("requested", status.getOrElse(0) { 0 })
            map.putInt("actual", status.getOrElse(1) { 0 })
            // F9: default honored DULU 1 (true) saat array pendek — berbohong
            // ("permintaan dihormati") bila suatu hari array pendek benar
            // terjadi. C++ selalu mengembalikan tepat 5 elemen atau nullptr
            // (nullptr -> NPE -> reject), jadi jalur ini tak terjangkau hari
            // ini; default disamakan dengan rateHonored (0/false): kalau
            // tidak tahu, jangan klaim dihormati.
            map.putBoolean("honored", status.getOrElse(2) { 0 } == 1)
            map.putBoolean("pathLossy", status.getOrElse(3) { 0 } == 1)
            map.putBoolean("rateHonored", status.getOrElse(4) { 0 } == 1)
            promise.resolve(map)
        } catch (e: Throwable) {
            promise.reject("DEVICE_STATUS_FAILED", e)
        }
    }

    /**
     * Perangkat yang SEDANG mengeluarkan suara.
     *
     * Beda penting dari getDevices(): itu daftar yang TERSEDIA, ini satu
     * perangkat yang benar-benar dipakai. Kalau pilihan DAC tidak dihormati,
     * di sini yang muncul speaker internal - dan UI tidak bisa menyebut nama
     * DAC yang salah.
     *
     * resolve(null) kalau stream memilih sendiri atau belum dibuka.
     */
    override fun getCurrentOutputDevice(promise: Promise) {
        if (!NativeLibrary.ensureLoaded()) {
            promise.reject("NATIVE_UNAVAILABLE", "Engine native belum termuat")
            return
        }
        try {
            val device = nativeGetCurrentOutputDevice()
            if (device == null) {
                promise.resolve(null)
                return
            }
            val map = Arguments.createMap()
            map.putString("id", device.id)
            map.putString("name", device.name)
            map.putString("type", device.type)
            map.putInt("sampleRate", device.sampleRate)
            map.putBoolean("exclusive", device.exclusive)
            map.putBoolean("isUsb", device.isUsb)
            promise.resolve(map)
        } catch (e: Throwable) {
            promise.reject("CURRENT_DEVICE_FAILED", e)
        }
    }

    /**
     * Status jalur A2DP: terhubung atau tidak, dan ke perangkat apa.
     *
     * A2DP SELALU lossy - bit-perfect tidak mungkin lewat Bluetooth.
     *
     * Codec (aktif maupun didukung) TIDAK bisa dibaca dari app biasa:
     * `getCodecStatus()` bukan API publik, dan `getSupportedCodecTypes()`
     * butuh izin signature-level BLUETOOTH_PRIVILEGED. Lihat catatan di
     * BluetoothA2dpStatus.kt.
     */
    override fun getBluetoothCodec(promise: Promise) {
        try {
            val status = BluetoothA2dpStatus.read(reactApplicationContext)
            val map = Arguments.createMap()
            map.putBoolean("connected", status.connected)
            map.putString("deviceName", status.deviceName)
            map.putString("address", status.address)
            promise.resolve(map)
        } catch (e: Throwable) {
            promise.reject("BLUETOOTH_STATUS_FAILED", e)
        }
    }

    // F4: wajib untuk NativeEventEmitter supaya tidak warning di JS.
    // Event "PristineDeviceChange" di-emit dari AudioDeviceCallback
    // (emitDeviceListChanged) saat perangkat dicolok/dicabut; tanpa dua
    // method ini RN mencatat warning tiap kali JS mendaftarkan listener.
    // Method kosong — event tetap mengalir lewat RCTDeviceEventEmitter.
    override fun addListener(eventName: String) {}

    override fun removeListeners(count: Double) {}
}
