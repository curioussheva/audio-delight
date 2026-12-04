package com.pristineaudio

import android.content.ContentUris
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.util.Log
import android.os.Process
import com.facebook.react.bridge.*
import com.pristineaudio.app.NativeMediaStoreModuleSpec
import java.util.concurrent.Executors

// ============================================================
// MIGRASI TURBOMODULE (E9, 2026-12-02) — modul KEENAM yang bermigrasi
// (sesudah DSP E4, Playback E5, PlaybackService E6,
// VisualizerBridge E7, Analyzer E8).
// ============================================================
//
// Dulu: ReactContextBaseJavaModule + @ReactMethod (jalur interop legacy).
// Kini: mengimplementasikan generated spec codegen
// (com.pristineaudio.app.NativeMediaStoreModuleSpec, dari
// src/specs/NativeMediaStoreModule.ts) dan didaftarkan lewat
// PristineAudioTurboPackage (BaseReactPackage) — BUKAN lagi lewat
// PristineAudioPackage legacy. Tidak ada perubahan perilaku: bodi method
// disalin persis; signature cocok persis dengan spec codegen
// (queryAudioFiles(Promise), getAlbumArtUri(String, Promise) — TIDAK ada
// param `number` TS, jadi TIDAK ada konversi double→Int di perbatasan).
//
// @ReactMethod TIDAK ditulis di override: JavaModuleWrapper.findMethods()
// membaca anotasi dari kelas spec abstrak (superclass), bukan dari
// subclass — begitu pola codegen RN 0.83 bekerja. getName() juga sudah
// diimplementasikan spec (NAME = "MediaStoreModule").
//
// TEMUAN NAMA FILE (E9): spec lama `src/specs/MediaStoreModule.ts`
// TIDAK PERNAH dilihat codegen — `filterJSFile` (combine-utils.js)
// mensyaratkan nama file `^(Native.+|.+NativeComponent)`; satu-satunya
// spec yang melanggar. File di-rename ke NativeMediaStoreModule.ts;
// NAMA MODUL tetap "MediaStoreModule" (string getEnforcing — spec hasil
// generate: class NativeMediaStoreModuleSpec, NAME = "MediaStoreModule").
// Importer JS cuma satu (wrapper native/MediaStoreModule.ts) — path
// import-nya diperbarui, pemakaian tidak berubah.
//
// needsEagerInit = false (LAZY, seperti E4/E6/E7/E8): tidak ada pihak
// Kotlin/Java yang bergantung pada instance modul ini — companion hanya
// NAME (tanpa `instance`), 0 referensi `MediaStoreModule.` sebagai kelas
// di tree Kotlin, tidak ada event native→JS (spec hanya 2 method).
// JS (wrapper native/MediaStoreModule.ts, dipakai scanner/enricher/dll.)
// satu-satunya pemanggil — lazy aman, paritas lifecycle dengan legacy
// terjaga (modul dibuat saat JS pertama memanggil).

class MediaStoreModule(private val reactContext: ReactApplicationContext) :
    NativeMediaStoreModuleSpec(reactContext) {

    // F2: query MediaStore adalah kerja berat dan sinkron — jalan di
    // executor latar sendiri (pola yang sama dengan NativeAnalyzerModule), bukan di thread bridge, supaya pause/seek/
    // getPosition tidak antre di belakang scan ratusan lagu. Single-thread:
    // dua scan berurutan tidak saling berebut; promise tetap diselesaikan
    // sekali per panggilan (aman dari thread mana pun).
    private val scanExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
            runnable.run()
        }, "MediaStoreScan")
    }

    override fun queryAudioFiles(promise: Promise) {
        scanExecutor.execute { queryAudioFilesInternal(promise) }
    }

    private fun queryAudioFilesInternal(promise: Promise) {
        val startedAt = System.currentTimeMillis()
        try {
            val projection = mutableListOf(
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.DISPLAY_NAME,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST,
                MediaStore.Audio.Media.ALBUM,
                MediaStore.Audio.Media.ALBUM_ID,
                MediaStore.Audio.Media.DURATION,
                MediaStore.Audio.Media.DATE_ADDED,
                MediaStore.Audio.Media.YEAR,
                MediaStore.Audio.Media.TRACK,
                MediaStore.Audio.Media.MIME_TYPE,
                MediaStore.Audio.Media.SIZE,
            ).apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    add(MediaStore.Audio.Media.RELATIVE_PATH)
                }
                // GENRE tersedia di Android 10+ (API 30 = R)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    add(MediaStore.Audio.Media.GENRE)
                }
                // SEL-2: ALBUM_ARTIST tersedia di API 30+ (R) — kunci
                // pengelompokan kompilasi. Di bawah R kolom tidak ada:
                // jangan sertakan ke projection (query gagal) dan
                // albumArtist dibiarkan null di bawah.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    add(MediaStore.Audio.Media.ALBUM_ARTIST)
                    // BITRATE: nilai terindeks MediaStore (bps) — dibaca
                    // dari cursor, BUKAN MediaMetadataRetriever per lagu.
                    add(MediaStore.Audio.Media.BITRATE)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    // SAMPLERATE / BITS_PER_SAMPLE: kolom terindeks
                    // API 31+. Di bawah itu / bila null, field teknis
                    // dikirim 0 = belum diketahui dan diisi enrichment
                    // (analisis file per lagu, ter-pacing), bukan scan.
                    add(MediaStore.Audio.Media.SAMPLERATE)
                    add(MediaStore.Audio.Media.BITS_PER_SAMPLE)
                }
            }.toTypedArray()

            // JANGAN saring durasi di sini: lagu pendek/intro/interlude
            // (<=10 dtk) dan file yang durasinya tidak diketahui
            // MediaStore (DURATION 0/NULL, mis. sebagian FLAC/DSD)
            // adalah lagu sah — filter DURATION > 10000 dulu membuangnya
            // diam-diam, jadi folder berisi 18 file hanya menampilkan
            // 14. IS_MUSIC penjaga ringtone/notifikasi/alarm, tapi TIDAK
            // cukup: file .irs (impulse response convolver) ikut
            // IS_MUSIC dan membengkakkan scan jadi 14.441 file
            // (log 2026-12-04). Allowlist ekstensi audio yang didukung
            // decoder adalah penjaga kedua — cermin songFileFilter.ts.
            val songExtensions = listOf(
                "mp3", "flac", "wav", "m4a", "mp4", "aac", "ogg", "opus",
                "alac", "aiff", "aif", "dsd", "dsf", "dff", "wma", "ape",
                "mka",
            )
            val selection = "${MediaStore.Audio.Media.IS_MUSIC} != 0 AND (" +
                songExtensions.joinToString(" OR ") {
                    "${MediaStore.Audio.Media.DISPLAY_NAME} LIKE ?"
                } + ")"
            val selectionArgs = songExtensions.map { "%.$it" }.toTypedArray()

            val sortOrder = "${MediaStore.Audio.Media.TITLE} ASC"

            val cursor: Cursor? = reactContext.contentResolver.query(
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                projection,
                selection,
                selectionArgs,
                sortOrder
            )

            // F2: cursor null (provider error) = gagal, bukan "0 lagu".
            // Dulu `cursor?.use {}` dilewati begitu saja lalu resolve([]) —
            // sukses palsu yang dibaca wrapper JS sebagai "semua lagu
            // terhapus" dan bisa mengosongkan library (kontrak wrapper:
            // kegagalan harus dilempar, [] berarti device tak punya lagu).
            if (cursor == null) {
                promise.reject(
                    "MEDIASTORE_ERROR",
                    "MediaStore query returned null cursor",
                )
                return
            }

            val result = Arguments.createArray()

            cursor.use { c ->
                val idCol       = c.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                val nameCol     = c.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
                val titleCol    = c.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE)
                val artistCol   = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST)
                val albumCol    = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM)
                val albumIdCol  = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM_ID)
                val durationCol = c.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION)
                val dateCol     = c.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_ADDED)
                val yearCol     = c.getColumnIndexOrThrow(MediaStore.Audio.Media.YEAR)
                val trackCol    = c.getColumnIndexOrThrow(MediaStore.Audio.Media.TRACK)
                val mimeCol     = c.getColumnIndexOrThrow(MediaStore.Audio.Media.MIME_TYPE)
                val sizeCol     = c.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE)
                val relPathCol  = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
                    c.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH) else -1
                val genreCol    = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                    c.getColumnIndex(MediaStore.Audio.Media.GENRE) else -1
                val albumArtistCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                    c.getColumnIndex(MediaStore.Audio.Media.ALBUM_ARTIST) else -1
                val bitrateCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                    c.getColumnIndex(MediaStore.Audio.Media.BITRATE) else -1
                val sampleRateCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
                    c.getColumnIndex(MediaStore.Audio.Media.SAMPLERATE) else -1
                val bitsPerSampleCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
                    c.getColumnIndex(MediaStore.Audio.Media.BITS_PER_SAMPLE) else -1

                while (c.moveToNext()) {
                    val id      = c.getLong(idCol)
                    val albumId = c.getLong(albumIdCol)

                    val contentUri = ContentUris.withAppendedId(
                        MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id
                    ).toString()
                    
                    val artworkUri = ContentUris.withAppendedId(
                        Uri.parse("content://media/external/audio/albumart"), albumId
                    ).toString()

                    val folder = if (relPathCol >= 0) {
                        c.getString(relPathCol)?.trimEnd('/')?.substringAfterLast('/') ?: "Music"
                    } else "Music"

                    val genre = if (genreCol >= 0) {
                        c.getString(genreCol)?.takeIf {
                            it.isNotBlank() && it != "<unknown>"
                        } ?: "Unknown Genre"
                    } else "Unknown Genre"

                    // SEL-2: album artist dari MediaStore (API 30+).
                    // null di bawah R atau bila ROM tidak menyediakannya
                    // — JS memperlakukannya sebagai "tidak diketahui",
                    // bukan sebagai bukti album biasa.
                    val albumArtist = if (albumArtistCol >= 0) {
                        c.getString(albumArtistCol)?.takeIf {
                            it.isNotBlank() && it != "<unknown>"
                        }
                    } else null

                    // ── Fix codec: prioritaskan extension filename ──────────
                    val filename = c.getString(nameCol) ?: ""
                    val ext      = filename.substringAfterLast('.', "").uppercase()
                    val mime     = c.getString(mimeCol) ?: "audio/mpeg"
                    val codec    = when (ext) {
                        "FLAC"       -> "FLAC"
                        "WAV"        -> "WAV"
                        "M4A", "MP4" -> "M4A"
                        "OGG"        -> "OGG"
                        "OPUS"       -> "OPUS"
                        "AAC"        -> "AAC"
                        "DSF", "DSD" -> "DSD"
                        "DFF"        -> "DFF"
                        "ALAC"       -> "ALAC"
                        "MP3"        -> "MP3"
                        else         -> when {
                            mime.contains("flac", true) -> "FLAC"
                            mime.contains("wav",  true) -> "WAV"
                            mime.contains("ogg",  true) -> "OGG"
                            mime.contains("opus", true) -> "OPUS"
                            mime.contains("mp4",  true) -> "M4A"
                            mime.contains("aac",  true) -> "AAC"
                            else                        -> "MP3"
                        }
                    }

                    val durationSec = c.getLong(durationCol) / 1000.0

                    val song = Arguments.createMap().apply {
                        putString("id",         id.toString())
                        putString("uri",        contentUri)
                        putString("filename",   filename)
                        putString("title",      c.getString(titleCol)?.takeIf { it.isNotBlank() }
                            ?: filename.substringBeforeLast('.'))
                        putString("artist",     c.getString(artistCol)?.takeIf {
                            it.isNotBlank() && it != "<unknown>"
                        } ?: "Unknown Artist")
                        putString("album",      c.getString(albumCol)?.takeIf {
                            it.isNotBlank() && it != "<unknown>"
                        } ?: "Unknown Album")
                        // SEL-2: ALBUM_ID di-query sejak dulu tapi tidak
                        // pernah dikirim ke JS (NativeSong.albumId selalu
                        // undefined) — kini dikirim, bersama ALBUM_ARTIST.
                        putLong("albumId", albumId)
                        putString("albumArtist", albumArtist)
                        putString("artworkUri", artworkUri)
                        putString("folder",     folder)
                        putString("genre",      genre)
                        putString("codec",      codec)
                        putString("mimeType",   mime)
                        putDouble("duration",   durationSec)
                        putDouble("dateAdded",  c.getLong(dateCol).toDouble())
                        putDouble("fileSize",   c.getLong(sizeCol).toDouble())
                        putInt("year",          c.getInt(yearCol))
                        putInt("trackNumber",   c.getInt(trackCol) % 1000)
                        putInt("discNumber",    c.getInt(trackCol) / 1000)
                        // Teknis dari kolom terindeks saja. BITRATE
                        // MediaStore dalam bps -> kbps seperti dulu.
                        // Null / kolom tak ada -> 0 (belum diketahui,
                        // BUKAN nilai palsu 44100/16): enrichment
                        // mengisinya per lagu bila perlu, dan penulis
                        // DB tidak menimpa nilai lama yang sudah tahu
                        // dengan 0 (lihat scanBatchWriter/scanner).
                        putInt("bitrate", if (bitrateCol >= 0 && !c.isNull(bitrateCol))
                            c.getInt(bitrateCol) / 1000 else 0)
                        putInt("sampleRate", if (sampleRateCol >= 0 && !c.isNull(sampleRateCol))
                            c.getInt(sampleRateCol) else 0)
                        putInt("bitDepth", if (bitsPerSampleCol >= 0 && !c.isNull(bitsPerSampleCol))
                            c.getInt(bitsPerSampleCol) else 0)
                    }

                    result.pushMap(song)
                }
            }

            Log.i(
                "MediaStoreModule",
                "queryAudioFiles: ${result.size()} lagu " +
                    "${System.currentTimeMillis() - startedAt} ms (tanpa retriever per lagu)",
            )
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("MEDIASTORE_ERROR", e.message, e)
        }
    }

    override fun getAlbumArtUri(albumId: String, promise: Promise) {
        val uri = ContentUris.withAppendedId(
            Uri.parse("content://media/external/audio/albumart"),
            albumId.toLongOrNull() ?: 0L
        ).toString()
        promise.resolve(uri)
    }

    override fun onCatalystInstanceDestroy() {
        // Jangan tinggalkan thread scan hidup setelah bridge mati (pola F12).
        scanExecutor.shutdownNow()
    }
} 
