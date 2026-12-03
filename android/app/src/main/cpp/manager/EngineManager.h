#pragma once

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "../core/AudioEngine.h"
#include "../core/AudioState.h"
#include "../core/Export.h"
#include "../devices/AudioDeviceManager.h"
#include "../playback/PlaybackController.h"
#include "../usb/UsbDirectOutput.h"

namespace pristine {

class PRISTINE_EXPORT EngineManager {
public:

    static EngineManager& get();

    AudioEngine& engine();

    playback::PlaybackController&
    playback();

    AudioState&
    state();

    // lifecycle
    void start();

    // (setRequestedSampleRate() + requestedSampleRate() dihapus 2026-11-10:
    // 0 caller di seluruh tree — override laju eksplisit tidak pernah
    // terhubung ke JNI/UI. Laju stream selalu berasal dari laju file lewat
    // resolveRequestedRate().)

    // =====================================================
    // PERANGKAT OUTPUT
    // =====================================================
    //
    // Memilih perangkat output yang dipakai stream. Id adalah id numerik
    // Android (AudioDeviceInfo.getId()), bukan string.
    //
    // Kalau stream sedang berjalan, stream ditutup dan dibuka ulang di
    // perangkat baru - pilihan device hanya berlaku saat stream dibuka.
    //
    // 0 = hapus preferensi, kembalikan pemilihan ke Android.
    // Mengembalikan false kalau id tidak ada di daftar device yang dikenal.
    bool setRequestedDeviceId(int32_t deviceId);

    // Id perangkat yang diminta. 0 = tidak ada preferensi (sistem memilih).
    int32_t requestedDeviceId() const;

    // Id perangkat yang BENAR-BENAR dipakai stream. 0 = dipilih sistem.
    int32_t actualDeviceId() const;

    // true kalau permintaan device dihormati (atau memang tidak ada permintaan).
    // false = pilihan device tidak berlaku; UI tidak boleh mengaku memakai DAC.
    bool isDeviceHonored() const;

    // true kalau jalur yang berjalan memang tidak bisa bit-perfect (speaker
    // internal, jack, Bluetooth, atau OpenSLES). Beda dari isExclusive() yang
    // false baik saat "memang tidak mungkin" maupun "mungkin tapi ditolak".
    bool isPathInherentlyLossy() const;

    // true kalau laju stream yang berjalan SAMA dengan laju file - tidak ada
    // konversi sama sekali di jalur ini.
    //
    // Beda dari AudioDeviceManager::deviceSupportsRate() yang menjawab
    // "apakah perangkat mendukung laju ini" sebelum stream dibuka; yang ini
    // menjawab dari stream yang BENAR-BENAR terbuka, jadi ia tidak bisa
    // berbohong saat perangkat menolak laju yang diminta.
    //
    // false kalau tidak ada laju file yang diketahui.
    bool isRateHonored() const;

    // Perangkat yang SEDANG berjalan, sebagai descriptor.
    // `id` kosong kalau stream memakai perangkat default sistem (atau belum
    // dibuka) - UI tidak boleh menampilkan nama DAC dalam keadaan itu.
    AudioDeviceDescriptor currentOutputDevice() const;

    // =====================================================
    // REOPEN STREAM (dipakai setelah device berubah)
    // =====================================================
    //
    // Menutup dan membuka ulang stream TANPA membuang posisi pemutaran.
    //
    // KENAPA INI PERLU (bug "audio mati setelah colok headset", 2026-10-08)
    //
    // `onDeviceRemoved()` meminta recovery saat headset dicabut (worker yang
    // menutup + membuka ulang stream, bukan callback). Stream hanya
    // dibuka oleh `start()`, dan `start()` hanya dipanggil dari `nativePlay()`.
    // Saat user menekan play lagi, `hasDecoder()` masih true (decoder tidak
    // dibuang saat stream ditutup), sehingga `loadTrack()` DILEWATI - dan
    // `PlaybackController` tetap memegang state lama (queue PCM kosong, clock
    // ter-reset) terhadap stream baru. Hasilnya: stream jalan, callback jalan,
    // tapi `render()` mengembalikan senyap. Tidak ada error, tidak ada log -
    // audio "mati" begitu saja.
    //
    // Dulu bug ini tidak muncul karena `getController()` menyalakan engine di
    // SETIAP JNI call, jadi stream selalu sudah terbuka lebih awal. Fix
    // 2026-10-07 yang menunda start justru membukanya.
    //
    // Fungsi ini menutup dan membuka ulang stream, lalu MEMUAT ULANG track
    // yang sama supaya decoder benar-benar mengisi queue untuk stream baru.
    // Posisi dikembalikan setelahnya, jadi pemutaran tidak melompat ke awal.
    //
    // Aman dipanggil saat stream tidak berjalan (hanya memastikan terbuka).
    //
    // KONTRAK LOCK (fix 2026-11-10, BLOCKER B1): fungsi ini MENGAMBIL
    // mMutex sendiri (lock_guard di badan fungsi). JANGAN PERNAH memanggilnya
    // saat mMutex sudah dipegang — std::mutex bukan rekursif, jadi itu
    // deadlock. Pemanggil yang memegang lock HARUS lock.unlock() dulu
    // (lihat setRequestedDeviceId / onDeviceRemoved / setExclusiveMode).
    void reopenStreamPreservingPlayback();

    // Dipanggil setiap loadTrack() berhasil (via PlaybackController).
    // Meminta reopen (lewat worker requestStreamRecovery) kalau laju yang
    // SEHARUSNYA dipakai (dari laju file / override eksplisit) berbeda dari
    // laju stream yang berjalan — inilah perbaikan M1 (bit-perfect hilang
    // diam-diam saat ganti track). TIDAK PERNAH reopen sinkron di sini
    // (PB6-B1): listener ini berjalan di dalam loadTrack() yang memegang
    // loadTrackMutex_, sementara reopen butuh mMutex dulu — urutan lock
    // terbalik = deadlock ABBA. Idempotent: kalau stream sudah di laju yang
    // benar, tidak melakukan apa-apa. Tidak melakukan apa-apa juga kalau
    // stream tidak berjalan (start() berikutnya sudah memakai laju file)
    // atau kalau sebuah reopen sedang berjalan (mReopening).
    // (C-W6-mgr, 2026-11-12): tidak meminta reopen untuk pasangan
    // (perangkat, laju) yang sudah TERBUKTI tidak dihormati — lihat
    // mDishonoredRateKey. Audio tetap jalan di laju stream yang ada.
    void onTrackLoaded();

    // Device dicabut saat stream berjalan (dari AudioDeviceCallback).
    //
    // Kalau stream sedang memakai device itu - atau device itu yang diminta -
    // stream dibuka ulang di perangkat yang tersisa lewat worker recovery
    // (requestStreamRecovery). TANPA lock dan TANPA reopen sinkron di sini
    // (B13-K1, 2026-11-14): callback jalan di HandlerThread "pristine-device"
    // dan mMutex bisa dipegang reopen selama detik — lock di sini = callback
    // macet / ANR. Pemanggil tidak menunggu reopen selesai. Tanpa ini stream
    // tetap menunjuk device yang sudah tidak ada: audio berhenti atau keluar
    // di perangkat hantu, dan itu terjadi tepat saat kabel DAC tersentuh.
    //
    // Aman dipanggil untuk device mana pun: kalau tidak relevan, tidak ada
    // yang dilakukan.
    void onDeviceRemoved(int32_t deviceId);

    // (play()/pause() dihapus 2026-11-10: 0 caller. JNI memakai
    // gPlaybackController->play()/pause() langsung. EngineManager::stop()
    // juga dihapus: engine hanya di-stop lewat mEngine.stop() di reopen().)

    // =====================================================
    // IDLE-CLOSE STREAM (B12-W5, 2026-11-13)
    // =====================================================
    //
    // Menutup stream sesudah 60 detik idle (pause/stop) — hemat baterai +
    // lepas DAC. Dipanggil dari JNI transport (NativePlaybackModule):
    // nativePause/nativeStop -> armIdleClose(), nativePlay ->
    // cancelIdleClose(). EngineManager tidak punya play()/pause() sendiri
    // (dihapus 2026-11-10), jadi trigger-nya memang dari sana.
    //
    // KENAPA SETTING DSP/EQ SELAMAT (dibuktikan dari kode sebelum landing):
    // setting tinggal di AudioEngine::mState (AudioState, member by-value
    // AudioEngine — AudioEngine.h), bukan di pipeline/stream; AudioEngine
    // hidup sebagai member singleton EngineManager dan tidak pernah
    // di-recreate. AudioEngine::stop() (AudioEngine.cpp:262-271) hanya
    // setRunning(false) + controller stop/close + reset() =
    // mPipeline.reset() + mMetrics.reset(); reset()
    // (AudioPipeline.cpp:76-94) hanya membersihkan STATE node DSP
    // (biquad/resonator) + flag mode/fade, tidak menyentuh satu pun field
    // AudioState. start() memanggil mPipeline.prepare() yang membangun
    // ulang graph DSP DAN me-reset guard mConfigApplied = false
    // (AudioPipeline.cpp:49-60, fix DSP-M1) supaya config diterapkan ulang
    // ke node baru; tiap buffer AudioCallback::updateParameters()
    // (AudioCallback.cpp:303) membaca ulang SEMUA setting dari mState dan
    // AudioPipeline::applyDSPConfig() menerapkannya. Jadi stop + start
    // berikutnya memakai setting yang sama persis.
    //
    // Resume sesudah idle-close: pause mempertahankan decoder + queue +
    // posisi (PlaybackController::pause: worker di-pause, queue
    // dipertahankan); play() lewat getControllerAndStartEngine() hanya
    // memuat track bila belum ada decoder, lalu EngineManager::start().
    // Stop menghancurkan decoder seperti biasa — play berikutnya memuat
    // ulang dari awal, sama seperti perilaku stop hari ini.
    void armIdleClose();
    void cancelIdleClose();

    // dsp
    void setLimiterEnabled(bool enabled);
    void setEqBand(int band, float gainDb);
    // (C-EQATOM, 2026-11-12): tulis massal `count` band pertama (1..10)
    // dalam satu transaksi seqlock di AudioState.
    void setEqBands(const float* gains, int count);
    void setBassBoost(float gainDb);
    void setReverbPreset(int preset);
    void setHrtfEnabled(bool enabled);
    // Crossfade (2026-11-20): detik 0..12, diteruskan langsung ke
    // PlaybackController (bukan DSPChain/AudioState — fade track
    // hidup di controller, bukan di rantai efek).
    void setCrossfadeSeconds(float seconds);
    // Gapless (2026-11-20): pre-roll + trim priming/padding,
    // diteruskan langsung ke PlaybackController (bukan DSPChain).
    void setGaplessEnabled(bool enabled);
    void setEqEnabled(bool enabled);

    // Convolver — IR (2026-11-20). loadConvolverIr return status
    // kLoad* ConvolverNode (angka sama dengan IrLoadStatus /
    // ConvolverIrStatus JS).
    void setConvolverEnabled(bool enabled);
    int loadConvolverIr(const std::string& path);
    void clearConvolverIr();
    // Snapshot info dalam satu pengambilan mutex DSPChain.
    DSPChain::ConvolverIrInfo convolverIrInfo() const;
    bool convolverIrLoaded() const;
    int convolverIrSampleRateHz() const;
    int convolverIrTaps() const;
    int convolverIrDurationMs() const;

    // =============================================
    // KOREKSI HEADPHONE (Fase D)
    // =============================================
    //
    // `presetText` = teks preset AutoEQ/Squiglink. Parsing di thread pemanggil.
    // Mengembalikan false kalau preset cacat — pemanggil WAJIB memeriksa.
    bool loadHeadphonePreset(const std::string& presetText,
                             const std::string& name = "");

    // Parse saja. -1 kalau preset ditolak, selain itu jumlah filter aktif.
    // Tidak mengubah state audio.
    int validateHeadphonePreset(const std::string& presetText) const;
    void clearHeadphonePreset();
    void setHeadphoneCorrectionEnabled(bool enabled);
    bool isHeadphoneCorrectionEnabled() const;
    void setMasterGain(float gain);
    void setBalance(float balance);
    void setCrossfeedStrength(float strength);
    void setConvolverWetMix(float value);
    void setCompressorMakeupDb(float value);
    void setCompressorKneeDb(float value);
    void setCompressorReleaseMs(float value);
    void setCompressorAttackMs(float value);
    void setCompressorRatio(float value);
    void setCompressorThresholdDb(float value);
    void setCompressorEnabled(bool value);
    void setLoudnessStrength(float value);
    void setDitherEnabled(bool value);
    void setRightDelayMs(float value);
    void setLeftDelayMs(float value);
    void setInvertRightEnabled(bool value);
    void setInvertLeftEnabled(bool value);
    void setSwapChannelsEnabled(bool value);
    void setMonoEnabled(bool value);
    void setLowPassHz(float value);
    void setHighPassHz(float value);
    void setStereoWide(float width);

    // immersive
    void setSolfeggioFreq(float freq);
    void setBrainwaveFreq(float freq);
    void setBrainwaveIntensity(float intensity);
    void setSolfeggioEnabled(bool enabled);
    void setResonanceIntensity(float intensity);

    // mode
    void setProcessingMode(
        ProcessingMode mode
    );

    void setExclusiveMode(
        bool enabled
    );

    // =============================================
    // USB DIRECT — backend output kedua (UAC2)
    // =============================================
    //
    // Backend paralel Oboe (lihat usb/UsbDirectOutput.h): DAC UAC2
    // dibicarai langsung lewat usbdevfs, bypass AudioFlinger/AAudio.
    // Dipakai HANYA bila DAC UAC2 terdeteksi + user mengaktifkan; gagal
    // di titik mana pun -> AAudio tetap jalan seperti sekarang.
    //
    // Alur (Kotlin UsbDirectManager): usbDirectOpen(fd, rate) lalu
    // usbDirectStart(). Stop: usbDirectStop() — menutup USB dan membuka
    // ulang Oboe bila tadi berjalan (posisi dipertahankan, pola yang
    // sama dengan reopenStreamPreservingPlayback).
    //
    // Semua method aman dipanggil dari thread JNI/Kotlin mana pun;
    // usbDirectStop() TIDAK memegang mMutex saat reopen (B1).

    // Buka perangkat dari fd UsbDeviceConnection. `error` berisi pesan
    // bila gagal (mis. "bukan UAC2 (bcdADC=0x0100)"). Oboe tidak
    // disentuh — gagal open = tetap AAudio.
    bool usbDirectOpen(int fd, int32_t sampleRate, std::string& error);

    // Pindah output ke USB (tutup Oboe dulu, lalu streaming). true bila
    // sudah aktif / berhasil pindah; false bila belum open / start gagal
    // (Oboe dibuka ulang bila tadi berjalan — tidak ada keadaan senyap).
    bool usbDirectStart();

    // Kembali ke Oboe (tutup USB). Idempotent; aman dipanggil saat USB
    // tidak aktif (hanya menutup device bila ada yang terbuka).
    void usbDirectStop();

    bool isUsbDirectActive() const;

    // Statistik streaming terakhir sebagai JSON (IsoStats + active).
    std::string usbDirectStatsJson() const;

    // Status stream AKTUAL, bukan yang diminta. Lihat AudioEngine::isExclusive.
    bool isExclusive() const;
    int32_t actualSampleRate() const;
    // F2 (2026-11-16): laju HARDWARE stream (bukan laju sisi app) — supaya
    // UI bisa menampilkan laju yang benar-benar jalan di DAC/mixer.
    int32_t hardwareSampleRate() const;

    // (getStats() dihapus 2026-11-10: 0 caller.
    // C-DSPMETRIC, 2026-11-12: komentar lama di sini SALAH — "JNI membaca
    // engine().getStats() langsung" tidak benar. Grep seluruh repo: tidak
    // ada pemanggil getStats() di mana pun, JNI/Kotlin/TS sekalipun.)

private:

    EngineManager();

    // PB6-W6 (2026-11-12): destruktor KUSTOM, bukan = default.
    //
    // Urutan deklarasi member: mEngine (:310) sebelum mPlayback (:312),
    // jadi mPlayback dihancurkan DULU, baru ~AudioEngine() memanggil
    // stop(). Di antara keduanya callback Oboe masih bisa render() pada
    // mPlayback yang sudah hancur -> UAF. Body destruktor jalan SEBELUM
    // member mana pun dihancurkan, jadi mEngine.stop() di sini menutup
    // stream selagi mPlayback masih hidup.
    //
    // Jangkauan sempit: singleton Meyer, destruktor hanya jalan saat
    // proses exit (Android biasanya SIGKILL, destruktor tak jalan) —
    // tapi murah dan menutup satu-satunya jendela UAF ini.
    //
    // Double-stop aman: stop() idempotent — StreamController::stop()/
    // close() no-op kalau stream sudah null, reset() hanya clear +
    // atomic store 0. Jadi stop() di sini + stop() lagi dari
    // ~AudioEngine() saat mEngine dihancurkan tidak berbahaya.
    // Urutan deklarasi member SENGAJA tidak diubah.
    ~EngineManager();

    EngineManager(
        const EngineManager&
    ) = delete;

    EngineManager&
    operator=(
        const EngineManager&
    ) = delete;

    // Laju yang akan dipakai stream berikutnya, dalam Hz: laju file dari
    // controller (diisi loadTrack) -> 0 (biar engine deteksi sendiri).
    // Hanya membaca atomic, jadi aman dipanggil tanpa mMutex (dipakai juga
    // oleh onTrackLoaded() dan logging pasca-reopen).
    // Handler untuk stream yang DIPUTUS PAKSA sistem (onErrorAfterClose).

    int32_t resolveRequestedRate() const;

    // =====================================================
    // STREAM DIPUTUS PAKSA SISTEM
    // =====================================================
    //
    // Dipanggil dari THREAD OBOE (onErrorAfterClose), saat Oboe sedang
    // menutup stream, dan dari onTrackLoaded() saat laju file berubah
    // (PB6-B1: listener itu berjalan di dalam loadTrack() yang memegang
    // loadTrackMutex_, jadi reopen sinkron dari sana = deadlock ABBA).
    // TIDAK boleh reopen langsung di sini:
    //   - reopen menutup stream yang sedang ditutup Oboe -> deadlock,
    //   - reopen mengambil mMutex yang mungkin sedang dipegang thread lain.
    //
    // Karena itu fungsi ini hanya menandai dan menyerahkan pekerjaan ke worker
    // thread. Aman dipanggil dari thread audio: tanpa lock, tanpa alokasi.
    void requestStreamRecovery();

    // Worker yang benar-benar mengerjakan reopen. Berjalan di thread terpisah.
    void runStreamRecovery();

    // Worker idle-close (B12-W5): tidur kIdleCloseDelayMs tanpa memegang
    // lock, lalu menutup stream kalau generasi masih cocok + status bukan
    // Playing. Satu-satunya pemanggil: thread detached dari armIdleClose().
    void runIdleClose(uint64_t generation);

    // Perangkat yang akan dipakai stream berikutnya (id numerik Android).
    // Prioritas: override eksplisit (setRequestedDeviceId) -> perangkat aktif
    // dari AudioDeviceManager -> 0 (biarkan sistem memilih).
    // Hanya membaca atomic + AudioDeviceManager (bermutex sendiri), jadi aman
    // dipanggil tanpa mMutex.
    int32_t resolveRequestedDeviceId() const;

    // Laju yang didukung satu perangkat tertentu (dari AudioDeviceManager,
    // satu-satunya sumber data perangkat — C-R1).
    //
    // Dipakai alih-alih membaca perangkat output AKTIF menurut Android -
    // itu belum tentu perangkat yang kita minta (AudioFlinger memindahkan
    // rute setelah stream dibuka). Memakai daftar perangkat yang dipilih
    // membuat pemilihan laju tidak bergantung pada perangkat lain.
    //
    // Kosong = tidak diketahui ATAU perangkat mendukung laju sembarang;
    // audio::pickBestRate() memakai laju file apa adanya dalam kedua arti.
    std::vector<int32_t> supportedRatesFor(int32_t deviceId) const;

    // pickBestRate() terhadap daftar laju SATU perangkat — delegasi ke
    // pristine::audio::pickBestRate() (core/RateSelection.h), satu-satunya
    // implementasi aturan pemilihan laju. Aturannya: laju persis, lalu
    // pembagi bulat terbesar dari laju file, lalu laju tertinggi yang
    // tidak melebihi laju file, terakhir laju terendah perangkat.
    //
    // `deviceRates` kosong -> laju file apa adanya (tidak ada lagi fallback
    // ke daftar gabungan semua perangkat).
    int32_t pickBestRateFor(int32_t fileRate, const std::vector<int32_t>& deviceRates) const;

private:

    mutable std::mutex mMutex;

    // true selagi ada permintaan recovery yang belum diproses worker. Dipakai
    // untuk menggabungkan beberapa kejadian beruntun (colok-cabut-cepat) jadi
    // satu reopen, dan mencegah worker menumpuk.
    std::atomic<bool> mRecoveryPending{false};

    // true selagi worker recovery berjalan; dipakai sebagai guard supaya hanya
    // ada satu worker hidup pada satu waktu.
    std::atomic<bool> mRecoveryRunning{false};

    // (B12-W5, 2026-11-13): generasi idle-close — SATU-SATUNYA state timer.
    //
    // armIdleClose() dan cancelIdleClose() sama-sama menaikkan generasi;
    // worker runIdleClose() hanya menutup stream bila generasi yang ia
    // bawa masih sama dengan generasi saat ini. Jadi play (cancel) atau
    // arm baru selalu membatalkan worker lama, tanpa flag terpisah yang
    // bisa stuck: gagal spawn thread pun aman — generasi sudah naik,
    // tidak ada worker yatim yang bisa menutup stream.
    //
    // Sengaja TIDAK memakai pola dedup mRecoveryPending: di sini tiap arm
    // adalah jendela idle baru (pause kedua memperpanjang), dan worker
    // ganda yang tertidur tidak berbahaya — yang kalah generasi diam-diam
    // kembali lebih awal tanpa menyentuh apa pun.
    std::atomic<uint64_t> mIdleCloseGen{0};

    // (W3-mgr, 2026-11-12): budget GLOBAL percobaan recovery berurutan,
    // lintas worker. kMaxAttempts di runStreamRecovery() hanya membatasi
    // SATU worker (5x); worker lanjutan yang di-spawn di ekor loop
    // mendapat jatah baru, jadi kabel goyang / perangkat yang langsung
    // putus lagi sesudah reopen bisa merantai worker tanpa henti —
    // masing-masing stop/start + muat ulang + seek.
    //
    // "Selalu" di sini tidak mutlak: rantai berhenti sendiri kalau
    // perangkat berhenti memutus (tidak ada pending baru) atau reopen
    // melempar. Yang dibatasi adalah hantaman beruntunnya: percobaan
    // yang datang rapat dihitung; jeda tenang (= tidak ada percobaan
    // selama kQuietResetMs, proksi "recovery sukses / flapping reda")
    // me-reset hitungan ke 0. Melewati budget TIDAK membuang permintaan
    // — percobaan itu tetap jalan sesudah jeda cooldown — supaya stream
    // yang benar-benar mati tidak pernah terdampar tanpa pemicu
    // berikutnya. Hanya worker yang menyentuh keduanya (satu worker
    // hidup pada satu waktu, dijamin mRecoveryRunning), jadi load/store
    // atomic biasa cukup.
    std::atomic<int> mRecoveryConsecutiveAttempts{0};
    std::atomic<int64_t> mRecoveryLastAttemptMs{0};

    // true selagi reopenStreamPreservingPlayback() berjalan (M1, 2026-11-10).
    // onTrackLoaded() (yang dipanggil dari loadTrack, termasuk loadTrack DI
    // DALAM reopen) mengembalikan awal kalau flag ini true — mencegah
    // permintaan recovery sia-sia dari dalam reopen sendiri (sejak PB6-B1
    // handler tidak lagi reopen sinkron, jadi tidak ada lagi reentrancy
    // reopen-dari-reopen). Reopen sudah memakai laju terbaru, jadi tidak
    // ada yang terlewat saat flag ini aktif.
    std::atomic<bool> mReopening{false};

    // (C-W6-mgr, 2026-11-12): "pelajaran" dari reopen yang terbukti sia-sia.
    //
    // Device bisa BERBOHONG soal laju: AudioDeviceInfo.getSampleRates()
    // mengklaim 96 kHz, pickBestRate() lalu meminta 96 kHz, tapi AAudio
    // membuka stream di 48 kHz. Tanpa pelajaran, onTrackLoaded() meminta
    // reopen di SETIAP loadTrack — dan reopen menghitung laju yang SAMA
    // dari klaim yang SAMA, jadi hasilnya SAMA: satu stop/start + muat
    // ulang + seek yang terbuang per track, selamanya.
    //
    // Isinya SATU pasangan (id perangkat aktual, laju yang diminta) yang
    // terakhir terbukti tidak dihormati, dikemas dalam satu atomic int64
    // supaya pasangan itu tidak bisa robek antar-thread (onTrackLoaded
    // jalan di thread loadTrack, reopen jalan di worker recovery):
    // bit atas = id perangkat, bit bawah = laju Hz. 0 = belum ada pelajaran.
    //
    // Kebijakan belajar (minimal, aman):
    //   - DICATAT di reopenStreamPreservingPlayback(), sesudah stream baru
    //     dibuka: laju yang diminta vs laju stream AKTUAL (AAudio,
    //     getSampleRate() — sumber yang sama dengan isRateHonored()).
    //     Hanya kalau keduanya > 0 DAN id perangkat aktual > 0.
    //   - DIPAKAI di onTrackLoaded(): pasangan yang sama tidak lagi
    //     meminta reopen — audio tetap jalan di laju stream yang ada
    //     (decoder sudah menargetkan laju itu), hanya bit-perfect yang
    //     tidak tercapai, dan itu memang keadaan sebenarnya.
    //   - BATAL dengan sendirinya kalau perangkat berganti (kunci memuat
    //     id perangkat aktual) atau laju yang diminta berubah (kunci
    //     memuat laju) — keduanya mendapat SATU percobaan reopen baru
    //     untuk belajar ulang. Kalau perangkat kemudian MENGHORMATI laju
    //     itu (mis. sesudah exclusive diaktifkan), reopen yang berhasil
    //     menghapus pelajaran yang cocok.
    //   - TIDAK PERNAH memblokir recovery putus-paksa: gerbang ini hanya
    //     ada di onTrackLoaded(), bukan di requestStreamRecovery() —
    //     handler onErrorAfterClose Oboe tetap bisa meminta reopen.
    //   - Hanya SATU slot: pelajaran terbaru menimpa yang lama. Perangkat
    //     yang berbohong soal DUA laju sekaligus harus belajar ulang
    //     sekali per pergantian laju — harga yang diterima demi tidak
    //     menambah struktur (tanpa map/set + lock baru).
    //   - Id perangkat aktual 0 (sistem memilih, tidak diketahui) tidak
    //     pernah dicatat/dipakai — perilaku lama dipertahankan di sana.
    std::atomic<int64_t> mDishonoredRateKey{0};

    AudioState mState;

    // Perangkat output yang diminta (id numerik Android).
    // 0 = belum ditentukan -> pakai perangkat aktif AudioDeviceManager, atau
    // biarkan sistem memilih kalau itu juga kosong.
    std::atomic<int32_t> mRequestedDeviceId{0};

    AudioEngine mEngine;

    playback::PlaybackController mPlayback;

    // USB Direct (2026-11-19): backend output kedua. unique_ptr supaya
    // device tidak dibangun sebelum ada fd (dan supaya close() di
    // destruktor body bisa jalan sebelum member dihancurkan — urutan
    // deklarasi: mUsbOutput sesudah mPlayback, jadi worker USB berhenti
    // SEBELUM PlaybackController dihancurkan).
    std::unique_ptr<usb::UsbDirectOutput> mUsbOutput;
    std::atomic<bool> mUsbDirectActive{false};
    // Apakah Oboe berjalan saat pindah ke USB (dibaca usbDirectStop
    // untuk memutuskan reopen). Ditulis/dibaca di bawah mMutex.
    bool mUsbDirectWasRunning = false;
    // Laju saat device USB dibuka — laju render USB. Atomic karena
    // actualSampleRate() membacanya dari thread JNI/visualizer tanpa
    // mMutex saat backend USB aktif.
    std::atomic<int32_t> mUsbDirectRate{0};
};

} // namespace pristine 


