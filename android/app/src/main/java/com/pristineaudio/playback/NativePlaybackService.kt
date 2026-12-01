package com.pristineaudio.playback

import com.facebook.react.bridge.*
import com.pristineaudio.app.NativePlaybackServiceSpec

// ============================================================
// MIGRASI TURBOMODULE (E6, 2026-12-01) — modul KETIGA yang bermigrasi
// (sesudah NativeDSPModule E4 dan NativePlaybackModule E5).
// ============================================================
//
// Dulu: ReactContextBaseJavaModule + @ReactMethod (jalur interop legacy).
// Kini: mengimplementasikan generated spec codegen
// (com.pristineaudio.app.NativePlaybackServiceSpec, dari
// src/specs/NativePlaybackService.ts) dan didaftarkan lewat
// PristineAudioTurboPackage (BaseReactPackage) — BUKAN lagi lewat
// PristineAudioPackage legacy. Tidak ada perubahan perilaku: semua bodi
// method disalin persis; yang berubah hanya signature (codegen meng-emit
// `double` untuk semua `number` TS) dan konversi di perbatasan:
//
//   - Int lama (setRepeatMode, jumpTo, updateRepeatMode,
//     removeListeners)                  -> param Double + .toInt()
//   - getCurrentIndex / getQueueSize      -> return Double (.toDouble())
//   - setQueue: titles/artists/albums/artworkUris/durationsMs
//     (ReadableArray? -> ReadableArray) -> non-null di spec codegen
//     (hanya sampleRates yang @Nullable); pemanggil JS wajib kirim
//     array (spec TS required) — testMatrix kirim [] bila kosong.
//   - seek / rate / ratio / durationMs   -> sudah Double, tidak ada
//     konversi baru.
//
// @ReactMethod TIDAK ditulis di override: JavaModuleWrapper.findMethods()
// membaca anotasi dari kelas spec abstrak (superclass), bukan dari
// subclass — begitu pola codegen RN 0.83 bekerja. getName() juga sudah
// diimplementasikan spec (NAME = "NativePlaybackService").
//
// needsEagerInit = false (LAZY, seperti E4 DSP): tidak ada pihak
// Kotlin/Java yang bergantung pada instance modul ini — companion tidak
// punya `instance`, tidak ada `getNativeModule(...)` di tree Kotlin,
// event native→JS di-emit PlaybackNativeBridge (objek Kotlin terpisah)
// lewat RCTDeviceEventEmitter global, dan foreground service
// (PlaybackService) dimulai via Intent dari startService() yang hanya
// dipanggil JS. JS satu-satunya pemanggil — lazy aman, paritas lifecycle
// dengan legacy terjaga (modul dibuat saat JS pertama memanggil).
class NativePlaybackService(
    context: ReactApplicationContext
) : NativePlaybackServiceSpec(context) {

    companion object {
        private const val LOG_TAG = "NativePlaybackService"
    }

    // ============================================================
    // SERVICE
    // ============================================================

    override fun startService() {
        val intent = android.content.Intent(reactApplicationContext, PlaybackService::class.java)
        reactApplicationContext.startForegroundService(intent)
    }

    override fun stopService() {
        val intent = android.content.Intent(reactApplicationContext, PlaybackService::class.java)
        reactApplicationContext.stopService(intent)
    }

    // ============================================================
    // TRANSPORT (unchanged)
    // ============================================================

    // reject kalau native play() mengembalikan false. Tanpa ini, kegagalan
    // dekoder (mis. URI yang belum di-resolve) hanya jadi log native, dan JS
    // tetap menandai lagu sebagai sedang diputar.
    override fun play(promise: Promise) {
        try {
            if (PlaybackNativeBridge.play()) {
                promise.resolve(null)
            } else {
                promise.reject("PLAY_FAILED", "native play() returned false - dekoder gagal membuka track")
            }
        } catch (e: Throwable) {
            promise.reject("PLAY_FAILED", e)
        }
    }

    override fun pause(promise: Promise) {
        try {
            PlaybackNativeBridge.pause()
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("PAUSE_FAILED", e)
        }
    }

    override fun stop(promise: Promise) {
        try {
            PlaybackNativeBridge.stop()
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("STOP_FAILED", e)
        }
    }

    override fun next(promise: Promise) {
        try {
            PlaybackNativeBridge.next()
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("NEXT_FAILED", e)
        }
    }

    override fun previous(promise: Promise) {
        try {
            PlaybackNativeBridge.previous()
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("PREVIOUS_FAILED", e)
        }
    }

    override fun seek(positionMs: Double, promise: Promise) {
        try {
            PlaybackNativeBridge.seek(positionMs.toLong())
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("SEEK_FAILED", e)
        }
    }

    override fun setShuffle(enabled: Boolean, promise: Promise) {
        try {
            PlaybackNativeBridge.setShuffle(enabled)
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("SET_SHUFFLE_FAILED", e)
        }
    }

    // Indeks trek aktif menurut native. Sync (tanpa Promise) karena ini
    // pembacaan cepat tanpa I/O - JS memakainya untuk menampilkan posisi di
    // queue, dan harus selalu akurat setelah next/prev/jumpTo.
    override fun getCurrentIndex(): Double = PlaybackNativeBridge.getCurrentIndex().toDouble()

    override fun getQueueSize(): Double = PlaybackNativeBridge.getQueueSize().toDouble()

    // Pindah ke indeks tertentu di queue NATIVE. Ini pengganti pola lama
    // "hitung indeks di JS lalu setQueue ulang", yang menimpa queue native
    // dan membuang urutan shuffle yang hanya diketahui native.
    override fun jumpTo(index: Double, promise: Promise) {
        try {
            if (PlaybackNativeBridge.jumpTo(index.toInt())) {
                promise.resolve(null)
            } else {
                promise.reject("JUMP_FAILED", "jumpTo($index) gagal - indeks tidak valid?")
            }
        } catch (e: Throwable) {
            promise.reject("JUMP_FAILED", e)
        }
    }

    override fun setRepeatMode(mode: Double, promise: Promise) {
        try {
            PlaybackNativeBridge.setRepeatMode(mode.toInt())
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("SET_REPEAT_FAILED", e)
        }
    }

    // 🔥 FIX (2026-11-10, P-M9): laju playback (WSOLA time-stretch).
    override fun setPlaybackRate(rate: Double, promise: Promise) {
        try {
            PlaybackNativeBridge.setPlaybackRate(rate.toFloat())
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("SET_RATE_FAILED", e)
        }
    }

    // 🔥 FASE R (2026-11-11): retune — rasio pitch (phase vocoder).
    // KOREKSI 2026-11-11: method ini TERTINGGAL di commit a5f0c887 —
    // setPitchRatio cuma ditambah di NativePlaybackModule (@ReactMethod,
    // modul yang JS tidak panggil) + bridge (0 caller), sementara modul
    // yang JS panggil (NativePlaybackService, NAME="NativePlaybackService")
    // tidak punya method ini → JS proxy "is not a function". Rantai
    // lengkap: spec → NativePlaybackService (@ReactMethod, Promise) →
    // PlaybackNativeBridge → NativePlaybackModule.setPitchRatioFromService
    // → JNI nativeSetPitchRatio → controller->setPitchRatio.
    override fun setPitchRatio(ratio: Double, promise: Promise) {
        try {
            PlaybackNativeBridge.setPitchRatio(ratio.toFloat())
            promise.resolve(null)
        } catch (e: Throwable) {
            promise.reject("SET_PITCH_RATIO_FAILED", e)
        }
    }

    // ============================================================
    // 🔥 SET QUEUE — RAW URI LANGSUNG KE NATIVE (opsi B, 2026-11-13)
    // ============================================================
    //
    // DULU (sampai 2026-11-13): pre-resolve Kotlin — 5 file pertama di-copy
    // ke cache (resolveContentUriToPath), sisanya deferred mentah, resolve
    // on-demand via resolveUri(). Masalahnya: copy itu jalan DI thread
    // native-modules (sampai 3 detik / 5 file), dan selama itu SEMUA promise
    // lain (pause/seek/getPosition) antre di belakangnya — salah satu sumber
    // jeda JS<->native (audit bridge 2026-11-13).
    //
    // SEKARANG: URI mentah diteruskan apa adanya. Sisi native yang membuka
    // content:// lewat fd+AVIO (FFmpegDecoder::onOpen, B9) tanpa copy, dengan
    // fallback salin-ke-cache di C++ (ContentUriResolver::resolve) kalau fd
    // gagal. Terbukti live di logcat #18/#19. Karena itu pre-resolve Kotlin
    // (loop + resolveContentUriToPath + resolveUri + fnv1a64Hex + batas
    // MAX_PRE_RESOLVE/RESOLVE_TIMEOUT_MS) DIHAPUS seluruhnya — termasuk
    // varian tanpa batas di NativePlaybackModule.setQueue dan
    // ContentCacheValidator (tidak ada lagi pemakai).
    //
    // `sampleRates` = laju file (Hz) per entry uris, boleh null.
    //
    // 🔥 FIX (2026-10-07): laju file diteruskan ke native supaya stream bisa
    // dibuka di laju track (bit-perfect), bukan laju tertinggi perangkat.
    // B17-P-b (2026-11-15): `startIndex` = indeks lagu yang di-tap /
    // di-resume di antrean ASLI (JS tidak lagi me-rotate queue supaya tap
    // jadi index 0). Diteruskan ke native; di luar batas → fallback 0
    // di TrackQueue. Double karena angka JS tiba sebagai Double di bridge
    // legacy; semua pemanggil JS wajib mengirim argumen ini eksplisit
    // (aritas @ReactMethod harus cocok — tidak ada default di bridge).
    // B17-headless (2026-11-15): metadata per trek (judul/artis/album/
    // artwork/durasi-ms) — urutan + panjang SAMA dengan `uris` (antrean
    // ASLI sebelum filter null). Dipasangkan ke `list` lewat rateIndexes
    // yang sama seperti laju, supaya entry yang dilewati `continue` tidak
    // menggeser metadata trek lain. Array boleh null / lebih pendek dari
    // uris — entri yang hilang jadi "" / 0 (lihat buildStringArray).
    // Arity @ReactMethod harus cocok dengan spec TS — semua pemanggil JS
    // wajib mengirim ke-8 argumen.
    override fun setQueue(
        uris: ReadableArray,
        sampleRates: ReadableArray?,
        startIndex: Double,
        titles: ReadableArray,
        artists: ReadableArray,
        albums: ReadableArray,
        artworkUris: ReadableArray,
        durationsMs: ReadableArray,
        promise: Promise,
    ) {
        try {
            val list = ArrayList<String>(uris.size())
            // Index asli tiap entry di `list`. `continue` di loop bawah bisa
            // melewati entry, jadi laju harus dipasangkan berdasarkan posisi
            // asli, bukan urutan push.
            val rateIndexes = ArrayList<Int>(uris.size())
            val startTime = System.currentTimeMillis()

            for (i in 0 until uris.size()) {
                val raw = uris.getString(i) ?: continue
                rateIndexes.add(i)
                list.add(raw)
            }

            val elapsed = System.currentTimeMillis() - startTime
            android.util.Log.i(
                LOG_TAG,
                "setQueue: total=${uris.size()}, startIndex=${startIndex.toInt()}, elapsed=${elapsed}ms"
            )

            // B17-P-b: `list` bisa lebih pendek dari `uris` kalau ada entry
            // null yang dilewati `continue` di atas — petakan startIndex
            // asli ke posisinya di `list` (rateIndexes = indeks asli tiap
            // entry yang dipertahankan). Lagu yang di-tap tidak ada di
            // `list` → fallback 0 (tidak pernah terjadi dari JS, yang
            // sudah memfilter lagu tanpa URI).
            val startInList = rateIndexes
                .indexOf(startIndex.toInt().coerceAtLeast(0))
                .takeIf { it >= 0 } ?: 0

            PlaybackNativeBridge.setQueue(
                list.toTypedArray(),
                buildRateArray(sampleRates, rateIndexes, list.size, "sampleRates"),
                startInList,
                buildStringArray(titles, rateIndexes, list.size, "titles"),
                buildStringArray(artists, rateIndexes, list.size, "artists"),
                buildStringArray(albums, rateIndexes, list.size, "albums"),
                buildStringArray(artworkUris, rateIndexes, list.size, "artworkUris"),
                buildRateArray(durationsMs, rateIndexes, list.size, "durationsMs"),
            )
            promise.resolve(null)
        } catch (e: Throwable) {
            android.util.Log.e(LOG_TAG, "setQueue failed", e)
            promise.reject("SET_QUEUE_FAILED", e)
        }
    }

    // Petakan metadata string ke posisi yang benar di queue hasil
    // resolve. Pola sama seperti buildRateArray: entry yang dilewati
    // (`continue`) tidak punya pasangan. Array null / lebih pendek /
    // berisi null / tipe salah → "" (bukan crash, bukan geser indeks).
    //
    // F15: "" di sini = "tidak diketahui" (kontrak C++ nativeSetQueue —
    // elemen hilang/pendek = "" / 0, tidak pernah crash). Yang dulu
    // ditelan diam-diam hanyalah *kesalahan tipe* per item (mis. null di
    // getInt/getString): kini dihitung dan di-log supaya bisa dilacak,
    // perilakunya tetap "" (bukan reject — satu entri metadata cacat
    // tidak boleh menggagalkan seluruh antrean).
    private fun buildStringArray(
        source: ReadableArray?,
        sourceIndexes: List<Int>,
        expectedSize: Int,
        field: String,
    ): Array<String> {
        val out = Array(expectedSize) { "" }
        if (source == null) return out
        var badEntries = 0
        for (i in 0 until minOf(sourceIndexes.size, expectedSize)) {
            val src = sourceIndexes[i]
            if (src < source.size()) {
                out[i] = try {
                    source.getString(src) ?: ""
                } catch (e: Exception) {
                    badEntries++
                    ""
                }
            }
        }
        if (badEntries > 0) {
            android.util.Log.w(
                LOG_TAG,
                "buildStringArray($field): $badEntries entri bertipe salah -> \"\"",
            )
        }
        return out
    }

    // Petakan laju file ke posisi yang benar di queue hasil resolve.
    // Entry yang dilewati (`continue`) tidak punya pasangan laju.
    //
    // F15: 0 = "laju tidak diketahui" — C++ (nativeSetQueue) memvalidasi
    // rentang 8000..768000 dan membiarkan 0 supaya engine mendeteksi
    // sendiri laju track itu; jadi "semua rate 0" AMAN (tiap track
    // self-detect), bukan kerusakan — caveat audit kini terverifikasi dari
    // kode C++. Sama seperti buildStringArray: hanya kesalahan tipe per
    // item yang di-log, perilaku tetap 0 (bukan reject).
    private fun buildRateArray(
        sampleRates: ReadableArray?,
        sourceIndexes: List<Int>,
        expectedSize: Int,
        field: String,
    ): IntArray {
        val rates = IntArray(expectedSize)
        if (sampleRates == null) return rates
        var badEntries = 0
        for (i in 0 until minOf(sourceIndexes.size, expectedSize)) {
            val src = sourceIndexes[i]
            if (src < sampleRates.size()) {
                rates[i] = try {
                    sampleRates.getInt(src)
                } catch (e: Exception) {
                    badEntries++
                    0
                }
            }
        }
        if (badEntries > 0) {
            android.util.Log.w(
                LOG_TAG,
                "buildRateArray($field): $badEntries entri bertipe salah -> 0",
            )
        }
        return rates
    }

    /**
     * Cleanup cache — hapus semua `audio_*` file yang menumpuk.
     * (Masih dipakai: C++ fallback copy (ContentUriResolver::resolve) tetap
     * menulis cache `audio_*` kalau fd+AVIO gagal — file itu dibersihkan di
     * sini. Yang dihapus opsi B hanyalah copy di sisi KOTLIN.)
     */
    override fun clearCache(promise: Promise) {
        try {
            val cacheDir = reactApplicationContext.cacheDir
            var deleted = 0
            var freedBytes = 0L

            cacheDir.listFiles()?.forEach { file ->
                if (file.name.startsWith("audio_") || file.name.startsWith("track_")) {
                    freedBytes += file.length()
                    if (file.delete()) deleted++
                }
            }

            android.util.Log.i(
                LOG_TAG,
                "clearCache: deleted=$deleted files, freed=${freedBytes / 1024 / 1024}MB"
            )
            promise.resolve(deleted)
        } catch (e: Exception) {
            promise.reject("CLEAR_CACHE_FAILED", e)
        }
    }

    // ============================================================
    // QUERY (unchanged — promise-based)
    // ============================================================

    override fun getPosition(promise: Promise) {
        try {
            promise.resolve(PlaybackNativeBridge.getPosition().toDouble())
        } catch (e: Throwable) {
            promise.reject("GET_POSITION_FAILED", e)
        }
    }

    override fun getStatus(promise: Promise) {
        try {
            promise.resolve(PlaybackNativeBridge.getStatus())
        } catch (e: Throwable) {
            promise.reject("GET_STATUS_FAILED", e)
        }
    }

    override fun getQueue(promise: Promise) {
        try {
            val queue = PlaybackNativeBridge.getQueue()
            promise.resolve(queue?.toList() ?: emptyList<String>())
        } catch (e: Throwable) {
            promise.reject("GET_QUEUE_FAILED", e)
        }
    }

    override fun getCurrentTrack(promise: Promise) {
        try {
            promise.resolve(PlaybackNativeBridge.getCurrentTrack() ?: "")
        } catch (e: Throwable) {
            promise.reject("GET_TRACK_FAILED", e)
        }
    }

    // ============================================================
    // MEDIA SESSION
    // ============================================================

    override fun updateMetadata(
        title: String,
        artist: String,
        album: String,
        durationMs: Double,
        artworkUri: String?,
        promise: Promise,
    ) {
        try {
            PlaybackNativeBridge.updateMetadata(title, artist, album, durationMs.toLong(), artworkUri)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("UPDATE_METADATA_FAILED", e)
        }
    }

    override fun updatePlaybackState(isPlaying: Boolean, positionMs: Double, promise: Promise) {
        try {
            PlaybackNativeBridge.updatePlaybackState(isPlaying, positionMs.toLong())
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("UPDATE_STATE_FAILED", e)
        }
    }

    // 🔥 MediaSession sync untuk shuffle/repeat (lock screen).
    override fun updateShuffleMode(enabled: Boolean, promise: Promise) {
        try {
            PlaybackNativeBridge.updateShuffleMode(enabled)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("UPDATE_SHUFFLE_FAILED", e)
        }
    }

    override fun updateRepeatMode(mode: Double, promise: Promise) {
        try {
            PlaybackNativeBridge.updateRepeatMode(mode.toInt())
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("UPDATE_REPEAT_FAILED", e)
        }
    }

    // 🔥 Wajib untuk NativeEventEmitter supaya tidak warning di JS.
    override fun addListener(eventName: String) {}

    override fun removeListeners(count: Double) {}

    // (Opsi B, 2026-11-13: seksi URI RESOLVER dihapus seluruhnya —
    // fnv1a64Hex + resolveContentUriToPath. Native membuka content://
    // lewat fd+AVIO; copy fallback ada di C++ ContentUriResolver.)
} 