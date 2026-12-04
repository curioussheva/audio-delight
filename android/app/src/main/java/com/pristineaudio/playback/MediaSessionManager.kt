package com.pristineaudio.playback

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.media.app.NotificationCompat.MediaStyle
import com.pristineaudio.app.R
import com.pristineaudio.widget.WidgetPlaybackState
import com.pristineaudio.widget.WidgetStateStore

class MediaSessionManager(private val service: PlaybackService) {

    companion object {
        const val CHANNEL_ID = "pristine_playback"
        const val NOTIFICATION_ID = 1001
    }

    private val context: Context = service

    private var lastTitle: String = "PristineAudio"
    private var lastArtist: String = "Playing..."
    private var lastIsPlaying: Boolean = false
    // Durasi + posisi terakhir untuk widget BESAR (progress bar). Durasi
    // diisi updateMetadata (satu-satunya tempat durasi diketahui);
    // posisi diisi updatePlaybackState (~1/detik, watcher JS). Posisi
    // terkuantisasi ke detik penuh saat dipublikasikan (lihat
    // publishWidgetState) supaya state widget berubah paling sering
    // 1/detik — watcher JS sendiri menembak tiap ~500 ms.
    private var lastDurationMs: Long = 0L
    private var lastPositionMs: Long = 0L
    // (Cleanup-4): nilai repeat/shuffle terakhir yang diketahui
    // MediaSession — payload event native→JS membawa kedua nilai, jadi
    // satu perubahan (mis. repeat dari lock screen) ikut mengirim shuffle
    // yang sedang berlaku, dan sebaliknya.
    private var lastRepeatMode: Int = 0
    private var lastShuffle: Boolean = false
    private var lastArtwork: android.graphics.Bitmap? = null
    // URI artwork terakhir yang diminta updateMetadata — widget hanya
    // membuang artwork lama bila URI ini berganti, bukan tiap
    // play/pause atau publish ulang metadata yang sama.
    private var lastArtworkUri: String? = null

    // Turunan 256px dari lastArtwork untuk setLargeIcon notifikasi — dibuat
    // sekali saat artwork selesai di-decode, bukan di-scale ulang tiap
    // buildNotification(). Dibersihkan bersama lastArtwork.
    private var lastArtworkIcon: android.graphics.Bitmap? = null

    // F13: kunci untuk bitmap artwork. buildNotification() membaca
    // lastArtworkIcon di thread pemanggil refreshNotification()/
    // startForeground() (bridge / command / main), sementara
    // updateMetadata()/loadArtwork() mengganti + me-recycle bitmap itu dari
    // thread lain. Tanpa kunci, recycle bisa terjadi di antara baca dan
    // parcel notify()/startForeground() -> crash "recycled bitmap".
    // Kunci dipegang selama build+parcel dan selama ganti+recycle; IPC-nya
    // singkat, dan kunci ini tidak pernah diambil bersarang (tidak ada
    // deadlock).
    private val artworkLock = Any()

    // Executor untuk decode artwork (IO + bitmap decode butuh background thread).
    // Single-threaded: decode artwork tidak butuh paralel, dan urutan tetap.
    private val artworkExecutor = java.util.concurrent.Executors.newSingleThreadExecutor()

    // Nomor permintaan artwork terakhir. Dinaikkan tiap updateMetadata();
    // task decode yang selesai dengan id lama (track sudah berganti) membuang
    // hasilnya supaya artwork track lama tidak menimpa track baru.
    // Executor single-thread FIFO, jadi urutan selesai tetap berurutan —
    // yang dijaga di sini adalah staleness, bukan out-of-order completion.
    private val artworkRequestId = java.util.concurrent.atomic.AtomicInteger(0)

    // true setelah release() pertama; release() kedua jadi no-op.
    @Volatile
    private var released = false

    // Artwork di-decode sekali pada ukuran metadata (1024px), lalu ikon
    // notifikasi 256px diturunkan dari bitmap itu tanpa baca ulang disk.
    // Dua ukuran karena dua pemakaian: METADATA_KEY_ART tampil besar di
    // lock screen (320px terlalu kecil/blur), sedangkan setLargeIcon
    // notifikasi cukup 256px — bitmap 1024px di sana boros memory.
    // Full-res album art bisa ribuan px — boros memory dan lambat.
    private val ARTWORK_METADATA_MAX_DIM = 1024
    private val ARTWORK_LARGE_ICON_MAX_DIM = 256

    private val sessionCallback = object : MediaSessionCompat.Callback() {
        override fun onPlay() {
            // 🔥 FIX (2026-10-10): tombol play dari notification/lock screen
            // harus update UI JS, tidak cuma native. Sebelumnya hanya
            // PlaybackNativeBridge.play() — UI React tetap nunjukin "paused"
            // sampai polling 500ms berikutnya, dan syncFromNative tidak
            // dipanggil sama sekali.
            PlaybackNativeBridge.play()
            notifyPlaybackStateChanged()
        }

        override fun onPause() {
            // 🔥 FIX (2026-10-10): sama — pause dari notif harus sync ke JS.
            PlaybackNativeBridge.pause()
            notifyPlaybackStateChanged()
        }

        override fun onSkipToNext() {
            // Tombol next di notification / lock screen TIDAK lewat React.
            // Bridge emit event ke JS supaya UI langsung update tanpa polling.
            PlaybackNativeBridge.next()
            notifyQueueChanged()
        }

        override fun onSkipToPrevious() {
            PlaybackNativeBridge.previous()
            notifyQueueChanged()
        }

        override fun onSeekTo(pos: Long) {
            PlaybackNativeBridge.seek(pos)
            notifyPlaybackStateChanged()
        }

        override fun onStop() {
            PlaybackNativeBridge.stop()
            notifyPlaybackStateChanged()
        }

        // B17-S-d: lock screen / Android Auto repeat/shuffle selama ini
        // no-op — ACTION_SET_REPEAT_MODE / ACTION_SET_SHUFFLE_MODE sudah
        // dideklarasikan di playbackStateBuilder tapi callback-nya tidak
        // pernah di-override. Mapping ke kontrak native mirror
        // updateRepeatMode/updateShuffleMode (koreksi 2026-11-11):
        // repeat 0=off, 1=track (ONE), 2=all; shuffle true=ALL.
        // (Cleanup-4): updateRepeatMode/updateShuffleMode di bawah juga
        // emit event native→JS (onPlaybackRepeatShuffleChanged) supaya
        // UI React langsung tahu — dulu JS re-sync lewat jalurnya sendiri.
        override fun onSetRepeatMode(repeatMode: Int) {
            val mode = when (repeatMode) {
                PlaybackStateCompat.REPEAT_MODE_ONE -> 1
                PlaybackStateCompat.REPEAT_MODE_ALL -> 2
                else -> 0
            }
            PlaybackNativeBridge.setRepeatMode(mode)
            updateRepeatMode(mode)
        }

        override fun onSetShuffleMode(shuffleMode: Int) {
            val enabled = shuffleMode == PlaybackStateCompat.SHUFFLE_MODE_ALL
            PlaybackNativeBridge.setShuffle(enabled)
            updateShuffleMode(enabled)
        }
    }

    // Beri tahu JS kalau trek berganti dari sisi native (notification/lock
    // screen). Native advance sudah update queue + load track baru; JS perlu
    // sync supaya UI React tidak menampilkan lagu lama.
    //
    // Dulu ini cuma refreshNotification() (gambar ulang notifikasi doang),
    // namanya menyesatkan. Sekarang juga emit event ke JS lewat bridge.
    // 🔥 FIX (2026-10-10): play/pause/seek/stop dari notification/lock screen
    // juga harus sync ke JS — tidak cuma ganti trek. emitPlaybackStateChanged
    // kasih tahu React supaya tombol UI langsung berubah, tanpa nunggu
    // polling 500ms yang bisa terlihat telat.
    private fun notifyPlaybackStateChanged() {
        try {
            val isPlaying = PlaybackNativeBridge.isPlaying()
            // Widget (dan tombol notifikasi) butuh nilai ini juga saat JS
            // mati: play/pause dari lock screen / headset sebelumnya tidak
            // memperbarui lastIsPlaying, jadi tombol bisa menampilkan
            // ikon yang salah sampai JS sync berikutnya.
            lastIsPlaying = isPlaying
            PlaybackNativeBridge.emitPlaybackStateChanged(isPlaying)
            refreshNotification()
            publishWidgetState(isPlaying = isPlaying)
        } catch (e: Exception) {
            android.util.Log.w("MediaSessionManager", "notifyPlaybackStateChanged: ${e.message}")
        }
    }

    // Widget home screen (4x1 dan besar): satu-satunya sumber update widget
    // adalah state/callback MediaSession di sini — BUKAN timer polling
    // (HyperOS battery saver bisa membekukan proses app; service foreground +
    // callback MediaSession tetap jalan selama playback). WidgetStateStore
    // menahan update kalau tidak ada yang berubah, jadi pemanggilan dari
    // jalur yang sering (updatePlaybackState ~1/detik) tidak membanjiri
    // launcher dengan IPC — kecuali posisi yang memang bergerak tiap detik
    // saat lagu jalan (itu yang menggerakkan progress bar widget besar;
    // saat pause posisi membeku dan tidak ada IPC). Artwork dikirim sebagai bitmap hasil decode
    // (store yang downscale ke 128px + menyalin), BUKAN content URI —
    // launcher tidak bisa membaca file privat app / URI MediaStore.
    // publish() tidak boleh throw ke pemanggil (jalur notifikasi).
    private fun publishWidgetState(
        isPlaying: Boolean = lastIsPlaying,
        artwork: android.graphics.Bitmap? = null,
        artworkChanged: Boolean = false,
        artworkCleared: Boolean = false,
    ) {
        try {
            // Posisi terkuantisasi ke detik penuh: watcher JS menembak
            // tiap ~500 ms, tapi progress widget hanya butuh bergerak
            // 1/detik. Dijepit ke durasi (posisi seek yang telat dari
            // watcher tidak boleh melampaui total).
            val positionSec = (lastPositionMs / 1000).coerceAtLeast(0L)
            val durationSec = (lastDurationMs / 1000).coerceAtLeast(0L)
            val positionMs = (if (durationSec > 0) minOf(positionSec, durationSec) else positionSec) * 1000
            WidgetStateStore.publish(
                context,
                WidgetPlaybackState(
                    lastTitle,
                    lastArtist,
                    isPlaying,
                    positionMs = positionMs,
                    durationMs = lastDurationMs,
                ),
                artwork,
                artworkChanged,
                artworkCleared,
            )
        } catch (e: Exception) {
            android.util.Log.w("MediaSessionManager", "publishWidgetState: ${e.message}")
        }
    }

    private fun notifyQueueChanged() {
        try {
            val cur = PlaybackNativeBridge.getCurrentTrack()
            val index = PlaybackNativeBridge.getCurrentIndex()
            if (!cur.isNullOrEmpty()) {
                // Emit ke JS: UI React langsung segarkan.
                PlaybackNativeBridge.emitTrackChanged(cur, index)
            }
            // B17-headless: metadata trek AKTIF dari native (TrackInfo,
            // diisi setQueue) — [title, artist, album, artworkUri,
            // durationMs]. Tanpa ini, notifikasi / lock screen tetap
            // menampilkan judul trek SEBELUMNYA saat Next ditekan dari
            // notification / headset selagi JS mati. JS yang hidup tetap
            // memanggil updateMetadata sendiri dari playSong; pemanggilan
            // ganda di sini tidak berbahaya (nilai sama, artwork
            // di-decode ulang dengan requestId baru).
            // Guard judul kosong: queue yang di-set tanpa metadata (mis.
            // testMatrix) tidak boleh menghapus metadata yang sudah tampil.
            val info = PlaybackNativeBridge.getCurrentTrackInfo()
            val title = info?.getOrNull(0).orEmpty()
            if (title.isNotEmpty()) {
                val artist = info?.getOrNull(1).orEmpty()
                val album = info?.getOrNull(2).orEmpty()
                val artwork = info?.getOrNull(3).orEmpty().ifEmpty { null }
                val durationMs = info?.getOrNull(4)?.toLongOrNull() ?: 0L
                updateMetadata(title, artist, album, durationMs, artwork)
            }
            // Notifikasi tetap di-refresh supaya tombol play/pause benar.
            refreshNotification()
        } catch (e: Exception) {
            android.util.Log.w("MediaSessionManager", "notifyQueueChanged: ${e.message}")
        }
    }

    private val mediaSession: MediaSessionCompat =
        MediaSessionCompat(context, "PristineAudio").apply {
            // B16-M1: callback MediaSession jalan di command thread, BUKAN
            // main looper — callback memanggil bridge yang berakhir di JNI
            // loadTrack sinkron (risiko ANR kalau di main thread).
            // Yang dipanggil callback di sini aman di thread ini:
            // NotificationManager.notify dan MediaSessionCompat
            // (setPlaybackState/setMetadata) thread-safe; emit event ke JS
            // lewat RCTDeviceEventEmitter diantrekan ke JS thread oleh
            // bridge; refresh artwork sudah mem-post ke main looper.
            setCallback(sessionCallback, service.commandHandler)
            setFlags(
                MediaSessionCompat.FLAG_HANDLES_MEDIA_BUTTONS or
                    MediaSessionCompat.FLAG_HANDLES_TRANSPORT_CONTROLS
            )
        }

    private val playbackStateBuilder = PlaybackStateCompat.Builder()
        .setActions(
            PlaybackStateCompat.ACTION_PLAY or
                PlaybackStateCompat.ACTION_PAUSE or
                PlaybackStateCompat.ACTION_PLAY_PAUSE or
                PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
                PlaybackStateCompat.ACTION_SEEK_TO or
                PlaybackStateCompat.ACTION_SET_REPEAT_MODE or
                PlaybackStateCompat.ACTION_SET_SHUFFLE_MODE
        )

    fun startForeground() {
        createNotificationChannel()
        // F13: build+startForeground di bawah kunci artwork (alasan sama
        // dengan refreshNotification; di titik ini icon selalu null karena
        // service baru jalan, tapi bungkus tetap supaya tidak ada jalur
        // parcel bitmap di luar kunci).
        synchronized(artworkLock) {
            val notification = buildNotification()
            // Android 14+ (API 34) mewajibkan type eksplisit saat startForeground.
            // Tanpa type, sistem melempar MissingForegroundServiceTypeException
            // dan service langsung dimatikan - notification tidak pernah muncul.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                service.startForeground(
                    NOTIFICATION_ID,
                    notification,
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                )
            } else {
                service.startForeground(NOTIFICATION_ID, notification)
            }
        }

        // Aktifkan MediaSession supaya sistem mengenali ini sesi media.
        // Tanpa isActive = true, MediaStyle tidak diikat ke sesi dan
        // notification bisa tidak tampil sebagai kontrol media di lock screen.
        mediaSession.isActive = true

        android.util.Log.d("MediaSessionManager", "startForeground OK")
    }

    fun release() {
        if (released) return
        released = true
        mediaSession.isActive = false
        mediaSession.release()
        // Thread executor non-daemon: tanpa shutdown, thread-nya bocor
        // tiap siklus service. shutdownNow aman dipanggil ulang, tapi
        // guard released di atas sudah membuat release() kedua jadi no-op.
        artworkExecutor.shutdownNow()
        // F13: recycle bitmap artwork terakhir (tidak ada lagi yang
        // membangun notifikasi/metadata dari bitmap ini setelah release).
        clearArtwork()
    }

    // F13: keluarkan bitmap lama dari field lalu recycle. Dipanggil saat
    // track berganti (updateMetadata) dan saat service mati (release).
    // Dulu field hanya di-null-kan: bitmap ≤1024px tiap ganti trek dibuang
    // ke GC finalizer (churn memori native yang tidak perlu).
    // Guard alias: lastArtworkIcon bisa JADI lastArtwork yang sama
    // (downscaleToMaxDim mengembalikan src bila sudah <= 256px) — recycle
    // sekali saja. Recycle di luar kunci: field sudah null di dalam kunci,
    // dan pemegang referensi lama sudah selesai parcel (refreshNotification/
    // startForeground memegang kunci selama build+parcel).
    private fun clearArtwork() {
        val toRecycle = synchronized(artworkLock) {
            val oldArt = lastArtwork
            val oldIcon = lastArtworkIcon
            lastArtwork = null
            lastArtworkIcon = null
            listOfNotNull(oldArt, oldIcon.takeIf { it !== oldArt })
        }
        toRecycle.forEach { bmp ->
            if (!bmp.isRecycled) bmp.recycle()
        }
    }

    // 🔥 NEW: update metadata (judul, artist, durasi) + refresh notifikasi
    // Artwork: URI gambar (content:// album art, atau path file). Dibaca di
    // background (IO disk) supaya tidak memblokir thread yang panggil ini.
    fun updateMetadata(
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
        artworkUri: String?,
    ) {
        lastTitle = title
        lastArtist = artist
        lastDurationMs = durationMs.coerceAtLeast(0L)
        // Track baru: posisi kembali ke 0 (watcher berikutnya membawa
        // posisi benar; tanpa reset, widget besar sempat menampilkan
        // posisi lagu lama di atas durasi lagu baru).
        lastPositionMs = 0L

        // Track baru belum tentu punya artwork: bersihkan artwork track lama
        // supaya tidak tampil di notifikasi/lock screen track ini. Metadata
        // yang dibangun di bawah tidak membawa bitmap, dan buildNotification()
        // sudah skip setLargeIcon saat lastArtwork null.
        // Ikon 256px dibersihkan bersama bitmap metadata-nya (di-recycle,
        // lihat clearArtwork).
        clearArtwork()

        // Naikkan id permintaan; task decode membawa id ini + nilai
        // title/artist/album/duration yang DITANGKAP saat submit (parameter
        // fungsi, bukan field mutable lastTitle/lastArtist yang bisa berubah
        // sebelum task dieksekusi).
        val requestId = artworkRequestId.incrementAndGet()

        val metadata = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs)
            .build()

        mediaSession.setMetadata(metadata)
        mediaSession.isActive = true

        // Artwork di-update terpisah: decode bitmap butuh IO.
        // Skip kalau service sudah release (executor sudah shutdown —
        // execute() akan melempar RejectedExecutionException).
        if (!released && !artworkUri.isNullOrEmpty()) {
            artworkExecutor.execute {
                loadArtwork(artworkUri, requestId, title, artist, album, durationMs)
            }
        }

        refreshNotification()
        // URI artwork berganti: artwork lama dibuang store supaya
        // cover track sebelumnya tidak tampil; artwork track ini
        // menyusul dari loadArtwork(). Metadata yang sama dipublish
        // ulang (JS + notifyQueueChanged) tidak membuang apa pun.
        val artworkUriChanged = artworkUri != lastArtworkUri
        lastArtworkUri = artworkUri
        publishWidgetState(artworkCleared = artworkUriChanged)
    }

    // 🔥 NEW: update playback state (playing/paused, posisi) untuk slider lock screen
    fun updatePlaybackState(isPlaying: Boolean, positionMs: Long) {
        lastIsPlaying = isPlaying
        lastPositionMs = positionMs.coerceAtLeast(0L)
        applyPlaybackState(isPlaying, positionMs)
        // Widget besar menampilkan progress: publikasikan tiap tick supaya
        // bar bergerak (~1/detik, setelah kuantisasi di publishWidgetState).
        // Widget 4x1 tidak terpengaruh: store menahan update bila state
        // (judul/artis/isPlaying) tidak berubah — tapi posisi yang bergerak
        // memang mengubah state, jadi widget 4x1 ikut menerima IPC 1/detik
        // saat lagu jalan (biaya progress bar yang hidup; saat pause posisi
        // membeku dan tidak ada IPC). Dulu hanya saat play/pause berbalik.
        publishWidgetState()
    }

    // 🔥 NEW: shuffle/repeat di MediaSession supaya lock screen ikut.
    // repeat mode: 0=off, 1=track (One), 2=all (sesuai mapping JS di
    // playerStore + enum C++ PlaybackTypes.h). KOREKSI 2026-11-11 (J-M1):
    // peta lama (1=all, 2=track) TERBALIK terhadap native.
    //
    // CATATAN: setShuffleMode/setRepeatMode ada di MediaSessionCompat, BUKAN di
    // PlaybackStateCompat.Builder (Builder hanya punya setActions, setState,
    // setBufferedPosition, setExtras, dll). Builder tidak punya method ini,
    // jadi panggil di mediaSession — itu juga yang mengupdate state yang
    // terlihat di lock screen / Bluetooth / Android Auto.
    fun updateShuffleMode(enabled: Boolean) {
        mediaSession.setShuffleMode(
            if (enabled) PlaybackStateCompat.SHUFFLE_MODE_ALL
            else PlaybackStateCompat.SHUFFLE_MODE_NONE
        )
        refreshNotification()
        // (Cleanup-4): beri tahu JS — satu-satunya corong semua jalur
        // yang mengubah shuffle (lock screen via sessionCallback maupun
        // JS via NativePlaybackService ReactMethod). Emit hanya saat
        // nilai berubah; listener JS hanya set state (tanpa panggil
        // balik ke native), jadi tidak ada loop.
        if (enabled != lastShuffle) {
            lastShuffle = enabled
            PlaybackNativeBridge.emitRepeatShuffleChanged(lastRepeatMode, lastShuffle)
        }
    }

    fun updateRepeatMode(mode: Int) {
        val repeatMode = when (mode) {
            1 -> PlaybackStateCompat.REPEAT_MODE_ONE
            2 -> PlaybackStateCompat.REPEAT_MODE_ALL
            else -> PlaybackStateCompat.REPEAT_MODE_NONE
        }
        mediaSession.setRepeatMode(repeatMode)
        refreshNotification()
        // (Cleanup-4): sama seperti updateShuffleMode di atas.
        if (mode != lastRepeatMode) {
            lastRepeatMode = mode
            PlaybackNativeBridge.emitRepeatShuffleChanged(lastRepeatMode, lastShuffle)
        }
    }

    private fun applyPlaybackState(isPlaying: Boolean, positionMs: Long) {
        // B17-S-c (2026-11-15): rate aktual dari native, bukan hardcode 1.0f
        // (dulu scrubber lock screen meleset saat laju 1.5x). Fallback 1.0f
        // kalau bridge throw / modul belum siap — applyPlaybackState jalan
        // di command thread + jalur JS, jadi tidak boleh throw.
        val rate = try {
            PlaybackNativeBridge.getPlaybackRate()
        } catch (e: Exception) {
            android.util.Log.w("MediaSessionManager", "applyPlaybackState: rate fallback 1.0f: ${e.message}")
            1.0f
        }
        val state = playbackStateBuilder
            .setState(
                if (isPlaying) PlaybackStateCompat.STATE_PLAYING
                else PlaybackStateCompat.STATE_PAUSED,
                positionMs,
                rate
            )
            .build()

        mediaSession.setPlaybackState(state)
    }

    // internal, bukan private: PlaybackService memakainya untuk menyegarkan
    // notifikasi saat service di-start ulang oleh sistem (START_STICKY).
    fun refreshNotification() {
        // F13: build+notify di bawah kunci artwork — lihat komentar di
        // artworkLock: tanpa ini, clearArtwork() bisa me-recycle bitmap
        // yang sedang diparcel ke NotificationManager.
        synchronized(artworkLock) {
            val notification = buildNotification()
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.notify(NOTIFICATION_ID, notification)
        }
    }

    // ============================================================
    // 🔥 ARTWORK
    // ============================================================

    // Decode bitmap dari content:// (MediaStore album art) atau path file.
    // Dijalankan di artworkExecutor (background). Hasilnya dipakai untuk
    // METADATA_KEY_ART (lock screen background) + setLargeIcon (notification).
    //
    // title/artist/album/durationMs DITANGKAP saat submit di updateMetadata(),
    // bukan dibaca dari field mutable lastTitle/lastArtist di sini — field
    // itu sudah bisa berubah ke track berikutnya saat task ini dieksekusi.
    // requestId yang sudah tidak cocok dengan artworkRequestId berarti track
    // sudah berganti: hasil decode dibuang, metadata tidak disentuh.
    private fun loadArtwork(
        uri: String,
        requestId: Int,
        title: String,
        artist: String,
        album: String,
        durationMs: Long,
    ) {
        try {
            // Decode sekali pada ukuran metadata (1024px); ikon notifikasi
            // diturunkan dari bitmap ini, tanpa baca ulang disk.
            val bmp = decodeBitmapSafely(uri, ARTWORK_METADATA_MAX_DIM)
            if (bmp != null) {
                if (requestId != artworkRequestId.get()) {
                    // Stale: track sudah berganti selagi decode berjalan.
                    // Bitmap belum pernah dipublikasikan, aman di-recycle.
                    bmp.recycle()
                    return
                }
                // F13: publikasi bitmap + setMetadata di bawah kunci yang
                // sama dengan clearArtwork()/refreshNotification(): tanpa
                // ini, updateMetadata() bisa me-recycle bmp di antara
                // penugasan field dan parcel setMetadata().
                synchronized(artworkLock) {
                    lastArtwork = bmp
                    lastArtworkIcon = downscaleToMaxDim(bmp, ARTWORK_LARGE_ICON_MAX_DIM)

                    // Update metadata dengan artwork. putBitmap butuh ukuran
                    // yang wajar — biarkan sistem menangani scaling.
                    // Metadata dibangun dari nilai yang ditangkap saat submit,
                    // bukan dari field mutable atau metadata lama.
                    val metadata = MediaMetadataCompat.Builder()
                        .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
                        .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
                        .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album)
                        .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs)
                        .putBitmap(MediaMetadataCompat.METADATA_KEY_ART, bmp)
                        .build()

                    mediaSession.setMetadata(metadata)
                }

                // Artwork track ini selesai di-decode: kirim bitmap ke
                // widget (store menyalin + downscale ke 128px; bitmap ini
                // tetap milik MediaSessionManager dan bisa di-recycle saat
                // track berganti).
                publishWidgetState(artwork = bmp, artworkChanged = true)

                // Refresh notifikasi di main thread (notifikasi + UI lockscreen).
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    try {
                        refreshNotification()
                    } catch (e: Exception) {
                        android.util.Log.w("MediaSessionManager", "refresh setelah artwork: ${e.message}")
                    }
                }
            }
        } catch (e: Exception) {
            android.util.Log.w("MediaSessionManager", "loadArtwork($uri): ${e.message}")
        }
    }

    // Downscale bitmap ke sisi terpanjang <= maxDim, jaga aspect ratio.
    // Kalau sudah cukup kecil, kembalikan bitmap yang sama (tanpa salinan).
    private fun downscaleToMaxDim(
        src: android.graphics.Bitmap,
        maxDim: Int,
    ): android.graphics.Bitmap {
        val maxSide = maxOf(src.width, src.height)
        if (maxSide <= maxDim) return src
        val scale = maxDim.toFloat() / maxSide
        return android.graphics.Bitmap.createScaledBitmap(
            src,
            (src.width * scale).toInt().coerceAtLeast(1),
            (src.height * scale).toInt().coerceAtLeast(1),
            true,
        )
    }

    // Decode + downscale. Bitmap full-res dari album art bisa 4000x4000;
    // ukuran maksimum sisi terpanjang diatur pemanggil lewat maxDim.
    private fun decodeBitmapSafely(uri: String, maxDim: Int): android.graphics.Bitmap? {
        return try {
            val resolver = context.contentResolver
            val opts = android.graphics.BitmapFactory.Options().apply {
                inJustDecodeBounds = true
            }

            // Coba content:// dulu, fallback ke path file.
            try {
                resolver.openInputStream(android.net.Uri.parse(uri))?.use { input ->
                    android.graphics.BitmapFactory.decodeStream(input, null, opts)
                }
            } catch (e: Exception) {
                // Bukan content URI → coba path file langsung
                android.graphics.BitmapFactory.decodeFile(uri, opts)
            }

            if (opts.outWidth <= 0 || opts.outHeight <= 0) return null

            // Hitung sample size supaya sisi terpanjang <= maxDim.
            val maxDimSide = maxOf(opts.outWidth, opts.outHeight)
            var sampleSize = 1
            while (maxDimSide / sampleSize > maxDim) {
                sampleSize *= 2
            }

            val decodeOpts = android.graphics.BitmapFactory.Options().apply {
                inSampleSize = sampleSize
            }

            val bmp = try {
                resolver.openInputStream(android.net.Uri.parse(uri))?.use { input ->
                    android.graphics.BitmapFactory.decodeStream(input, null, decodeOpts)
                }
            } catch (e: Exception) {
                android.graphics.BitmapFactory.decodeFile(uri, decodeOpts)
            }

            bmp
        } catch (e: Exception) {
            android.util.Log.w("MediaSessionManager", "decodeBitmapSafely: ${e.message}")
            null
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "PristineAudio Playback",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Media playback controls"
                setShowBadge(false)
            }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            // B17-S-e: ikon kecil notifikasi HARUS monokrom (alpha-only).
            // android.R.drawable.ic_media_play selalu menampilkan glyph
            // "play" sistem di status bar, bahkan saat sedang memutar.
            // R.drawable.ic_notification = glyph not musik putih.
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(lastTitle)
            .setContentText(lastArtist)
            // setOngoing(true) = tidak bisa di-swipe. Wajib untuk kontrol media:
            // kalau bisa di-swipe, user kehilangan kontrol dan sistem
            // menganggap sesi sudah selesai.
            .setOngoing(true)
            // Prioritas rendah supaya tidak berisik, tapi tetap ada.
            .setPriority(NotificationCompat.PRIORITY_LOW)
            // Tampil di lock screen.
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            // Ikon kecil wajib ada dan tidak boleh 0; kalau ikon tidak valid,
            // di beberapa ROM notification GAGAL tampil tanpa error jelas.
            .setShowWhen(false)
            // Tap notification membuka aplikasi.
            .setContentIntent(activityPendingIntent())

        // 🔥 Artwork: gambar album di notifikasi (large icon) + lock screen.
        // lastArtwork di-set async oleh loadArtwork; null = belum ada artwork.
        // Large icon memakai turunan 256px yang di-cache (lastArtworkIcon),
        // bukan bitmap metadata 1024px — dan tidak di-scale ulang tiap refresh.
        lastArtworkIcon?.let { icon ->
            builder.setLargeIcon(icon)
        }

        builder.setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )

        // Android 12+: tandai bahwa notification ini milik foreground service.
        // Tanpa ini, di sebagian ROM notification tidak muncul atau hilang
        // saat service di-start ulang.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setForegroundServiceBehavior(
                NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE
            )
        }

        builder.addAction(
            android.R.drawable.ic_media_previous,
            "Previous",
            pendingIntentForAction(PlaybackService.ACTION_PREVIOUS)
        )
        // 🔥 FIX: tombol Play/Pause dynamic
        if (lastIsPlaying) {
            builder.addAction(
                android.R.drawable.ic_media_pause,
                "Pause",
                pendingIntentForAction(PlaybackService.ACTION_PAUSE)
            )
        } else {
            builder.addAction(
                android.R.drawable.ic_media_play,
                "Play",
                pendingIntentForAction(PlaybackService.ACTION_PLAY)
            )
        }
        builder.addAction(
            android.R.drawable.ic_media_next,
            "Next",
            pendingIntentForAction(PlaybackService.ACTION_NEXT)
        )

        // F3: aksi STOP — satu-satunya jalan keluar service dari notifikasi.
        // Sebelumnya notifikasi hanya prev/play-pause/next + setOngoing(true)
        // (tidak bisa di-swipe): buka app tanpa pernah memutar = service +
        // notifikasi + wake lock sampai timeout 60 mnt. ACTION_STOP sudah ada
        // dan benar (PlaybackService: stop sinkron + lepas wake lock +
        // stopForeground REMOVE + stopSelf); yang hilang hanya pemicunya.
        // Sengaja TIDAK masuk setShowActionsInCompactView(0, 1, 2): compact
        // view tetap prev/play/next, Stop hanya di notifikasi yang diperluas.
        builder.addAction(
            android.R.drawable.ic_menu_close_clear_cancel,
            "Stop",
            pendingIntentForAction(PlaybackService.ACTION_STOP)
        )

        return builder.build()
    }

    private fun pendingIntentForAction(action: String): PendingIntent {
        val intent = Intent(context, PlaybackService::class.java).apply {
            this.action = action
        }
        return PendingIntent.getService(
            context,
            action.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    // Tap notification -> buka MainActivity (bukan bikin instance baru).
    private fun activityPendingIntent(): PendingIntent {
        val launch = context.packageManager
            .getLaunchIntentForPackage(context.packageName)
            ?.apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
            }

        // Kalau launch intent tidak tersedia (kasus langka), ambil MainActivity
        // secara eksplisit supaya tap notification tidak jadi no-op.
        val intent = launch ?: Intent().apply {
            setClassName(context.packageName, "com.pristineaudio.app.MainActivity")
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }

        return PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }
} 