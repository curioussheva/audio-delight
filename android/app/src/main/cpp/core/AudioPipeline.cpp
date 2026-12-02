// =====================================================
// core/AudioPipeline.cpp
// =====================================================

#include "AudioPipeline.h"

#include "PanLaw.h"

#include <android/log.h>
#include <algorithm>
#include <cmath>

namespace pristine {

// =====================================================
// CONSTRUCTOR
// =====================================================

AudioPipeline::AudioPipeline() = default;

// =====================================================
// PREPARE
// =====================================================

void AudioPipeline::prepare(
    int32_t sampleRate,
    int32_t maxFrames
) {

    // (mSampleRate/mMaxFrames dihapus 2026-11-10: hanya ditulis, tidak
    // pernah dibaca. Parameter langsung diteruskan ke bawah.)
    //
    // (C-MODESW, 2026-11-12): mSampleRate disimpan lagi — durasi fade-in
    // ganti mode dihitung darinya (lihat onModeChanged). mMaxFrames tetap
    // tidak disimpan: tidak ada pemakai.
    mSampleRate = sampleRate;

    // (C-MODESW): prepare() membangun ulang graph DSP (node BARU dengan
    // state default), jadi tidak ada mode "sebelumnya" yang perlu
    // dibandingkan — buffer pertama sesudah prepare() hanya mencatat mode,
    // tanpa reset dan tanpa fade (lihat mModeSeen).
    mModeSeen = false;
    mFadeFramesRemaining = 0;
    mFadeFramesTotal = 0;

    // (C-SMOOTH): buka prime gain Immersive — buffer pertama sesudah
    // prepare() langsung di target, tanpa sapuan dari nilai lama.
    mGainPrimed = false;

    // 🔥 FIX (2026-11-11, DSP-M1): prepare() membangun ulang graph DSP
    // (DSPChain::prepare -> buildGraph: 5 node BARU dengan state default),
    // jadi config yang sudah diterapkan ke node lama HILANG. Guard dedup
    // applyDSPConfig() membandingkan config baru dengan mAppliedConfig yang
    // masih sama -> return dini, config tidak pernah dikirim ulang ke node
    // baru. Akibatnya tiap reopen stream (mode toggle, cabut/colok device,
    // ganti laju) diam-diam mematikan EQ/koreksi headphone sampai user
    // mengubah sesuatu. Reset guard di sini supaya applyDSPConfig berikutnya
    // (buffer pertama sesudah reopen) menerapkan ulang config ke node baru.
    mConfigApplied = false;

    // (Batch 18 C1): reset yang sama untuk guard jalur Immersive —
    // prepare() node (mImmersiveCorrection.prepare) menghapus
    // mHasApplied-nya, jadi config harus dikirim ulang ke node baru di
    // buffer pertama sesudah reopen, apa pun isi snapshot lama.
    mImmersiveConfigApplied = false;

    mDSP.prepare(
        sampleRate,
        maxFrames
    );

    // (B-HPIMM, 2026-11-15): node koreksi rantai Immersive disiapkan di
    // sini juga — prepare() membangun ulang graph DSP, jadi node ini
    // harus ikut disiapkan supaya laju sample-nya benar saat
    // applyConfig pertama menghitung koefisien.
    mImmersiveCorrection.prepare(
        sampleRate,
        maxFrames
    );

    // Immersive ikut disiapkan di sini, bukan saat mode dipilih: perpindahan
    // mode harus bisa terjadi live, dan menyiapkan rantai resonan di audio
    // thread saat user menekan tombol berarti alokasi + perhitungan koefisien
    // di jalur realtime.
    mImmersive.prepare(sampleRate);
}

// =====================================================
// RESET
// =====================================================

void AudioPipeline::reset() {

    mDSP.reset();

    // (B-HPIMM, 2026-11-15): state biquad koreksi Immersive ikut
    // dibersihkan — sama seperti mDSP.reset() untuk node koreksi DSP.
    // Preset yang terpasang (mApplied di node) TIDAK dihapus: applyConfig
    // berikutnya mengenalinya sebagai "sama" dan meng-enable kembali
    // node dengan koefisien yang sama di atas state yang sudah nol.
    mImmersiveCorrection.reset();

    mImmersive.reset();

    // (C-MODESW): state rantai baru dibersihkan, jadi tidak ada mode
    // "sebelumnya" yang perlu dibandingkan — sama seperti prepare():
    // buffer pertama sesudah reset() hanya mencatat mode, tanpa reset
    // ulang dan tanpa fade. Tanpa ini, play pertama sesudah stop()
    // (AudioEngine::stop -> reset()) akan fade-in 8 ms di awal lagu.
    mModeSeen = false;
    mFadeFramesRemaining = 0;
    mFadeFramesTotal = 0;

    // (C-SMOOTH): sama seperti prepare() — buffer pertama sesudah reset()
    // langsung di target gain.
    mGainPrimed = false;
}

// =====================================================
// PROCESS
// =====================================================

// =====================================================
// CATAT MODE (C-MODESW + C-CLEAN(e))
// =====================================================
//
// Deteksi ganti mode live: dulu inline di process(), sekarang fungsi
// sendiri supaya jalur shortcut BitPerfect (applyPipeline, yang melewati
// process() sepenuhnya) tetap menjalankan logika yang sama persis.
//
// Dulu tidak ada jejak mode sebelumnya: config mode lain baru dikirim
// di buffer pertama sesudah switch (applyDSPConfig + dedup
// dspConfigEquals), sementara rantai tujuan berjalan dengan state
// biquad/resonator STALE dari terakhir kali mode itu aktif — bisa di
// laju/config berbeda — dan transien step-response-nya terdengar
// sebagai klik/pop. Sekarang mode dibandingkan di sini (satu-satunya
// choke point: satu-satunya pemanggil process() di AudioCallback —
// jalur live (applyPipeline) — lewat sini dengan params yang sama
// per buffer; jalur shortcut memanggil noteMode() langsung).
//
// Hanya saat BENAR-BENAR berubah: onModeChanged() mereset rantai
// tujuan + mempersenjatai fade-in. Mode sama -> tidak ada reset,
// tidak ada fade, biaya nol kecuali satu banding enum.
void AudioPipeline::noteMode(
    ProcessingMode mode
) noexcept {

    if (!mModeSeen) {
        // Buffer pertama sejak prepare()/reset(): node masih segar,
        // hanya catat mode.
        mLastMode = mode;
        mModeSeen = true;
        // DIAGNOSTIK SEMENTARA (2026-11-20, bug 01:24): mode awal pipeline
        // sesudah prepare(). Satu baris per prepare — bukan per buffer.
        // Hapus baris ini bila tes penentu selesai.
        // 0=BitPerfect 1=DSP 2=Immersive (AudioTypes.h).
        __android_log_print(ANDROID_LOG_INFO, "AudioPipeline",
            "[MODE-DIAG] noteMode initial mode=%d", static_cast<int>(mode));
    } else if (mode != mLastMode) {
        // DIAGNOSTIK SEMENTARA (2026-11-20, bug 01:24): pipeline
        // BENAR-BENAR menerapkan mode baru — baris ini yang membuktikan
        // switch immersive→DSP sampai ke rantai audio (atau tidak:
        // kalau baris ini absen sesudah [DIAG] mode-switch, pipeline
        // tidak pernah melihat mode baru). Hapus bila tes selesai.
        __android_log_print(ANDROID_LOG_INFO, "AudioPipeline",
            "[MODE-DIAG] noteMode from=%d to=%d (chain reset + fade-in)",
            static_cast<int>(mLastMode), static_cast<int>(mode));
        onModeChanged(mode);
        mLastMode = mode;
    }
}

void AudioPipeline::process(
    float* left,
    float* right,
    int32_t frames,
    const DSPParameters& params
) noexcept {

    // (C-MODESW, 2026-11-12): deteksi ganti mode live — lihat noteMode().
    noteMode(params.processingMode);

    switch (
        params.processingMode
    ) {

        case ProcessingMode::BitPerfect:

            processBitPerfect(
                left,
                right,
                frames
            );

            break;

        case ProcessingMode::DSP:

            processDSP(
                left,
                right,
                frames,
                params
            );

            break;

        case ProcessingMode::Immersive:

            processImmersive(
                left,
                right,
                frames,
                params
            );

            break;

        default:

            // (C-CAST, 2026-11-12): nilai liar TIDAK PERNAH boleh sampai
            // ke sini (JNI + EngineManager menolaknya), tapi switch tanpa
            // default dulu berarti mode tak dikenal = buffer lewat tanpa
            // perlakuan yang jelas. Fail-safe: perlakukan sebagai
            // BitPerfect — processBitPerfect() adalah no-op, buffer
            // diteruskan utuh tanpa DSP apa pun. BUKAN DSP/Immersive:
            // nilai liar tidak boleh diam-diam diproses sebagai mode
            // apa pun. Tanpa log di sini: jalur audio thread, per buffer
            // — log akan membanjiri logcat.
            processBitPerfect(
                left,
                right,
                frames
            );

            break;
    }
}

// =====================================================
// GANTI MODE LIVE (C-MODESW, 2026-11-12)
// =====================================================
//
// Dua langkah saat mode benar-benar berubah:
//
//   1. RESET RANTAI TUJUAN — state biquad EQ/koreksi headphone
//      (DSPChain) atau resonator Solfeggio/brainwave (ImmersiveStage)
//      dari terakhir kali mode itu aktif adalah STALE: bisa ditulis di
//      laju sample atau config berbeda, dan biquad dengan z1/z2 lama
//      yang langsung memproses sinyal baru menghasilkan transien
//      step-response (klik/pop). Hanya rantai TUJUAN yang direset —
//      rantai lama dibiarkan apa adanya: kalau user kembali ke mode
//      itu nanti, giliran mode itu yang direset sebagai tujuan, jadi
//      tidak ada state lama yang pernah dipakai langsung.
//      Reset di sini TANPA alokasi (hanya menolkan state node yang
//      sudah ada), jadi aman di audio thread; prepare() sudah
//      mengalokasikan node di luar jalur realtime.
//
//   2. FADE-IN 8 ms — reset saja tidak cukup: biquad/resonator dengan
//      state nol yang langsung memproses sinyal keras tetap punya
//      step-response di frame-frame pertama. Fade-in linear 0 -> 1
//      menutupi transien itu. Durasi 8 ms: 384 frame @48 kHz (96 kHz
//      -> 768, 192 kHz -> 1536; semuanya masih dalam satu chunk
//      kMax 1920) — cukup panjang untuk menutupi transien biquad,
//      cukup pendek untuk tidak terdengar sebagai dip/gap.
//
//   KENAPA FADE-IN, BUKAN DRY/WET CROSSFADE: crossfade butuh rantai
//   LAMA tetap jalan paralel selama fade (CPU ganda + output rantai
//   lama — yang state-nya stale dan baru saja dibuang — dicampur
//   kembali ke output, persis artefak yang mau dihilangkan). Fade-in
//   hanya menyentuh output rantai tujuan, tanpa menjalankan apa pun
//   yang lain.
//
//   KENAPA BITPERFECT TANPA FADE: BitPerfect tidak punya state (tidak
//   ada yang direset) dan HARUS bit-exact — mengalikan output dengan
//   ramp gain berapa pun akan merusak bit-perfectness. Loncatan dari
//   terproses ke mentah saat pindah KE BitPerfect adalah sifat
//   pergantian mode itu sendiri, bukan state stale, jadi tidak ada
//   yang perlu ditutupi di sini.
void AudioPipeline::onModeChanged(
    ProcessingMode mode
) noexcept {

    switch (mode) {

        case ProcessingMode::DSP:
            mDSP.reset();
            break;

        case ProcessingMode::Immersive:
            mImmersive.reset();
            // (B-HPIMM, 2026-11-15): rantai tujuan di sini termasuk node
            // koreksi Immersive — state biquad-nya dari terakhir kali
            // mode ini aktif adalah STALE, sama seperti resonator.
            mImmersiveCorrection.reset();
            break;

        case ProcessingMode::BitPerfect:
            // Stateless + bit-exact: tidak ada reset, tidak ada fade.
            mFadeFramesRemaining = 0;
            mFadeFramesTotal = 0;
            return;

        default:
            // (C-CAST, 2026-11-12): mode liar tidak punya rantai untuk
            // direset dan tidak boleh mempersenjatai fade — keluar tanpa
            // menyentuh state apa pun. process() menangani mode ini
            // sebagai passthrough BitPerfect (lihat default di sana).
            return;
    }

    // 8 ms dalam frame. Fallback 48 kHz bila prepare() belum pernah
    // dipanggil (mSampleRate <= 0) — process() tanpa prepare praktis
    // tidak terjadi (DSPChain memagari mPrepared), tapi jangan pernah
    // membagi/mengali dengan laju yang belum valid.
    const int32_t rate = mSampleRate > 0 ? mSampleRate : 48000;
    mFadeFramesTotal = (rate * 8) / 1000;
    if (mFadeFramesTotal <= 0) {
        mFadeFramesTotal = 1;
    }
    mFadeFramesRemaining = mFadeFramesTotal;
}

void AudioPipeline::applyModeSwitchFade(
    float* left,
    float* right,
    int32_t frames
) noexcept {

    if (mFadeFramesRemaining <= 0 || frames <= 0) {
        return;
    }

    // Fade bisa membentang lebih dari satu chunk (chunk pendek / laju
    // tinggi): hanya fade min(frames, sisa), simpan sisanya untuk chunk
    // berikutnya. Gain dihitung dari posisi absolut dalam fade, bukan
    // dari posisi dalam chunk, supaya ramp tetap linear 0 -> 1 walau
    // terpotong di batas chunk.
    const int32_t n = std::min(frames, mFadeFramesRemaining);
    const int32_t doneBefore =
        mFadeFramesTotal - mFadeFramesRemaining;

    for (int32_t i = 0; i < n; ++i) {
        const float gain =
            static_cast<float>(doneBefore + i + 1) /
            static_cast<float>(mFadeFramesTotal);
        left[i] *= gain;
        right[i] *= gain;
    }

    mFadeFramesRemaining -= n;
}

// =====================================================
// BIT PERFECT
// =====================================================

void AudioPipeline::processBitPerfect(
    float*,
    float*,
    int32_t
) noexcept {

    // intentionally bypass all DSP
}

// =====================================================
// DSP
// =====================================================

void AudioPipeline::processDSP(
    float* left,
    float* right,
    int32_t frames,
    const DSPParameters& params
) noexcept {

    // 🔥 FIX (2026-10-10): dulu parameter di sini TIDAK diberi nama dan tidak
    // dipakai sama sekali — `mDSP.process()` jalan dengan `DSPChain::mConfig`
    // default, sehingga EQ/gain/width semuanya identity.
    applyDSPConfig(params);

    mDSP.process(
        left,
        right,
        frames
    );

    // (C-MODESW): fade-in 8 ms sesudah ganti mode ke DSP — menutupi
    // transien step-response biquad yang baru direset. No-op bila tidak
    // ada fade aktif.
    applyModeSwitchFade(left, right, frames);
}

// =====================================================
// KONFIGURASI DSP
// =====================================================

namespace {

// Bandingkan config yang akan dikirim dengan yang sudah terpasang.
//
// Hanya field yang benar-benar DIBACA node `DSPChain` yang ikut dibandingkan:
// EQ 10 band, bass boost, master gain, balance, stereo width, limiter.
// Field immersive (solfeggioFreq, brainwaveFreq, resonanceIntensity) tidak
// ikut — `ImmersiveStage` membacanya langsung dari `DSPParameters`, bukan
// lewat `DSPConfig`.
bool dspConfigEquals(
    const DSPConfig& a,
    const DSPConfig& b
) noexcept {

    if (a.enabled != b.enabled) return false;
    if (a.limiterEnabled != b.limiterEnabled) return false;
    if (a.mode != b.mode) return false;

    if (a.masterGain != b.masterGain) return false;
    if (a.balance != b.balance) return false;
    if (a.stereoWidth != b.stereoWidth) return false;
    if (a.bassBoost != b.bassBoost) return false;
    // Reverb (2026-11-19): preset WAJIB dibandingkan — tanpa ini ganti
    // preset tidak terkirim ke rantai (flag lain tidak berubah, config
    // dianggap sama, suara diam — bug senyap yang sama seperti koreksi
    // headphone di bawah).
    if (a.reverbPreset != b.reverbPreset) return false;
    // HRTF (2026-11-19): flag WAJIB dibandingkan — alasan yang sama
    // persis: tanpa ini toggle HRTF tidak terkirim ke rantai.
    if (a.hrtfEnabled != b.hrtfEnabled) return false;
    // Convolver (2026-11-20): flag WAJIB dibandingkan — alasan yang
    // sama persis: tanpa ini toggle convolver tidak terkirim ke rantai.
    if (a.convolverEnabled != b.convolverEnabled) return false;
    // Crossfeed (2026-12-01): strength WAJIB dibandingkan — alasan
    // yang sama persis: tanpa ini slider crossfeed tidak terkirim ke
    // rantai.
    if (a.crossfeedStrength != b.crossfeedStrength) return false;
    if (a.convolverWetMix != b.convolverWetMix) return false;
    if (a.compressorMakeupDb != b.compressorMakeupDb) return false;
    if (a.compressorKneeDb != b.compressorKneeDb) return false;
    if (a.compressorReleaseMs != b.compressorReleaseMs) return false;
    if (a.compressorAttackMs != b.compressorAttackMs) return false;
    if (a.compressorRatio != b.compressorRatio) return false;
    if (a.compressorThresholdDb != b.compressorThresholdDb) return false;
    if (a.compressorEnabled != b.compressorEnabled) return false;
    if (a.loudnessStrength != b.loudnessStrength) return false;
    if (a.ditherEnabled != b.ditherEnabled) return false;
    if (a.rightDelayMs != b.rightDelayMs) return false;
    if (a.leftDelayMs != b.leftDelayMs) return false;
    if (a.invertRightEnabled != b.invertRightEnabled) return false;
    if (a.invertLeftEnabled != b.invertLeftEnabled) return false;
    if (a.swapChannelsEnabled != b.swapChannelsEnabled) return false;
    if (a.monoEnabled != b.monoEnabled) return false;
    if (a.lowPassHz != b.lowPassHz) return false;
    if (a.highPassHz != b.highPassHz) return false;

    for (int i = 0; i < 10; ++i) {
        if (a.eqGain[i] != b.eqGain[i]) return false;
    }

    // 🔥 FASE D (2026-10-10): preset koreksi headphone WAJIB dibandingkan.
    //
    // Tanpa ini, memilih headphone lain saat koreksi sudah aktif tidak akan
    // terkirim ke rantai — flag-nya tidak berubah, jadi config dianggap sama.
    // Bug-nya senyap: UI berubah, suara tidak.
    if (a.headphoneCorrectionEnabled != b.headphoneCorrectionEnabled) {
        return false;
    }

    if (a.headphonePreset.preampDb != b.headphonePreset.preampDb) {
        return false;
    }

    if (a.headphonePreset.filterCount != b.headphonePreset.filterCount) {
        return false;
    }

    // (C-I2, 2026-11-12): defense-in-depth — filterCount diklaim 0..16
    // (dan sudah dijepit di AudioState::headphonePreset()), tapi fungsi ini
    // membandingkan dua DSPConfig apa pun, dan loop di bawah mengindeks
    // filters[i] di KEDUA sisi tanpa guard. Jepit batas loop ke kapasitas
    // array; filterCount valid (≤ 16) tidak berubah. Kedua sisi sudah
    // dipastikan sama di atas, jadi satu batas cukup.
    const int filterCount = std::min(
        a.headphonePreset.filterCount,
        HeadphonePresetData::kMaxFilters
    );

    for (int i = 0; i < filterCount; ++i) {

        const auto& fa = a.headphonePreset.filters[i];
        const auto& fb = b.headphonePreset.filters[i];

        if (fa.type != fb.type) return false;
        if (fa.freqHz != fb.freqHz) return false;
        if (fa.q != fb.q) return false;
        if (fa.gainDb != fb.gainDb) return false;
    }

    return true;
}

// (Batch 18 C1): bandingkan config koreksi headphone yang akan dikirim
// ke instans Immersive dengan yang sudah dikirim.
//
// Hanya dua field headphone yang dibaca mImmersiveCorrection —
// headphoneCorrectionEnabled + headphonePreset — jadi hanya keduanya
// yang dibandingkan. Pola field-by-field preset-nya sama dengan
// dspConfigEquals di atas (termasuk jepit filterCount ke kMaxFilters);
// field DSPConfig lain selalu default di kedua sisi config ini, jadi
// tidak ikut dibandingkan.
bool immersiveCorrectionConfigEquals(
    const DSPConfig& a,
    const DSPConfig& b
) noexcept {

    if (a.headphoneCorrectionEnabled != b.headphoneCorrectionEnabled) {
        return false;
    }

    if (a.headphonePreset.preampDb != b.headphonePreset.preampDb) {
        return false;
    }

    if (a.headphonePreset.filterCount != b.headphonePreset.filterCount) {
        return false;
    }

    // (C-I2): jepit batas loop ke kapasitas array — sama seperti
    // dspConfigEquals. Kedua sisi sudah dipastikan sama di atas, jadi
    // satu batas cukup.
    const int filterCount = std::min(
        a.headphonePreset.filterCount,
        HeadphonePresetData::kMaxFilters
    );

    for (int i = 0; i < filterCount; ++i) {

        const auto& fa = a.headphonePreset.filters[i];
        const auto& fb = b.headphonePreset.filters[i];

        if (fa.type != fb.type) return false;
        if (fa.freqHz != fb.freqHz) return false;
        if (fa.q != fb.q) return false;
        if (fa.gainDb != fb.gainDb) return false;
    }

    return true;
}

} // namespace

void AudioPipeline::applyDSPConfig(
    const DSPParameters& params
) noexcept {

    // Master EQ (P0-1, 2026-11-19): sakelar master "Pemrosesan DSP".
    // false = DSPChain passthrough bit-exact (DSPConfig.enabled).
    // dspConfigEquals SUDAH membandingkan field ini, jadi toggle
    // terkirim lewat dedup yang sama seperti flag lain.
    mDspConfig.enabled = params.eqEnabled;
    mDspConfig.limiterEnabled = params.limiterEnabled;
    mDspConfig.mode = params.processingMode;

    mDspConfig.masterGain = params.masterGain;
    mDspConfig.balance = params.balance;
    mDspConfig.stereoWidth = params.stereoWidth;
    mDspConfig.bassBoost = params.bassBoostGain;
    mDspConfig.reverbPreset = params.reverbPreset;
    mDspConfig.hrtfEnabled = params.hrtfEnabled;
    mDspConfig.convolverEnabled = params.convolverEnabled;
    mDspConfig.crossfeedStrength = params.crossfeedStrength;
    mDspConfig.convolverWetMix = params.convolverWetMix;
    mDspConfig.compressorMakeupDb = params.compressorMakeupDb;
    mDspConfig.compressorKneeDb = params.compressorKneeDb;
    mDspConfig.compressorReleaseMs = params.compressorReleaseMs;
    mDspConfig.compressorAttackMs = params.compressorAttackMs;
    mDspConfig.compressorRatio = params.compressorRatio;
    mDspConfig.compressorThresholdDb = params.compressorThresholdDb;
    mDspConfig.compressorEnabled = params.compressorEnabled;
    mDspConfig.loudnessStrength = params.loudnessStrength;
    mDspConfig.ditherEnabled = params.ditherEnabled;
    mDspConfig.rightDelayMs = params.rightDelayMs;
    mDspConfig.leftDelayMs = params.leftDelayMs;
    mDspConfig.invertRightEnabled = params.invertRightEnabled;
    mDspConfig.invertLeftEnabled = params.invertLeftEnabled;
    mDspConfig.swapChannelsEnabled = params.swapChannelsEnabled;
    mDspConfig.monoEnabled = params.monoEnabled;
    mDspConfig.lowPassHz = params.lowPassHz;
    mDspConfig.highPassHz = params.highPassHz;

    for (int i = 0; i < 10; ++i) {
        mDspConfig.eqGain[i] = params.eqGains[i];
    }

    // 🔥 FASE D (2026-10-10): preset koreksi headphone ikut dikirim.
    //
    // Bandingkan juga di dspConfigEquals — preset berubah tanpa flag berubah
    // harus tetap terkirim, kalau tidak, memilih headphone lain saat koreksi
    // sudah aktif tidak akan terdengar.
    mDspConfig.headphoneCorrectionEnabled =
        params.headphoneCorrectionEnabled;

    mDspConfig.headphonePreset =
        params.headphonePreset;

    // `enabled` DULU sengaja selalu true (komentar lama, dihapus P0-1
    // 2026-11-19): flag `dspEnabled` lama tidak punya pemanggil di JS
    // dan defaultnya false (dihapus B12-W7), jadi hardcode true adalah
    // satu-satunya cara rantai jalan. Sekarang gerbangnya adalah
    // `params.eqEnabled` — sakelar master yang DIDORONG dari JS
    // (setEqEnabled) dan defaultnya true, jadi perilaku lama
    // dipertahankan untuk jalur yang tidak pernah menyetelnya.
    //
    // Lihat docs/DSP_CHAIN_AUDIT.md § "dspEnabled/limiterEnabled".

    if (mConfigApplied && dspConfigEquals(mDspConfig, mAppliedConfig)) {
        return;
    }

    mDSP.applyConfig(mDspConfig);

    mAppliedConfig = mDspConfig;
    mConfigApplied = true;
}

// =====================================================
// CONVOLVER — IMPULSE RESPONSE (2026-11-20)
// =====================================================

int AudioPipeline::loadConvolverIr(
    const std::string& path
) {

    return mDSP.loadConvolverIr(path);
}

void AudioPipeline::clearConvolverIr() {

    mDSP.clearConvolverIr();
}

DSPChain::ConvolverIrInfo AudioPipeline::convolverIrInfo() const {

    return mDSP.convolverIrInfo();
}

bool AudioPipeline::convolverIrLoaded() const {

    return mDSP.convolverIrLoaded();
}

int AudioPipeline::convolverIrSampleRateHz() const {

    return mDSP.convolverIrSampleRateHz();
}

int AudioPipeline::convolverIrTaps() const {

    return mDSP.convolverIrTaps();
}

int AudioPipeline::convolverIrDurationMs() const {

    return mDSP.convolverIrDurationMs();
}

// =====================================================
// KOREKSI HEADPHONE — RANTAI IMMERSIVE (B-HPIMM, 2026-11-15)
// =====================================================
//
// Hanya dua field headphone yang dikirim ke mImmersiveCorrection; field
// DSPConfig lain dibiarkan default — node hanya membaca
// headphoneCorrectionEnabled + headphonePreset (lihat
// HeadphoneCorrectionNode::applyConfig), jadi tidak ada yang lain yang
// bisa bocor ke rantai Immersive lewat sini.
//
// BIT-PERFECT GATE — kenapa tidak ada pemeriksaan mode di sini:
//
//   1. Jalur live: AudioCallback::applyPipeline (AudioCallback.cpp)
//      memeriksa mState.processingMode() SEBELUM updateParameters() dan
//      mPipeline.process(): bila BitPerfect, ia hanya mensanitasi +
//      memberi makan visualizer lalu return — fungsi ini tidak pernah
//      dipanggil, mParams membeku, dan tidak ada satu node pun yang jalan.
//   2. Dispatch: AudioPipeline::process() mengarahkan BitPerfect ke
//      processBitPerfect() yang no-op; processImmersive() — satu-satunya
//      pemanggil fungsi ini — hanya terjangkau bila
//      params.processingMode == ProcessingMode::Immersive.
//   3. Upstream: EngineManager::setProcessingMode() memanggil
//      PlaybackController::setProcessingAllowed(mode != BitPerfect),
//      yang memaksa rasio retune/laju playback efektif 1,0 di render()
//      — gerbang independen di hulu decoder, sebelum buffer sampai ke
//      pipeline.
//
// Ketiganya independen: menghapus salah satu saja masih menyisakan dua
// lapis. Tidak ada yang perlu ditutup — dan TIDAK ADA pemeriksaan
// processingAllowed_ di sini karena AudioPipeline tidak memiliki akses
// ke PlaybackController; menambahkannya akan mengikat pipeline ke state
// yang bukan miliknya tanpa menambah keamanan.
void AudioPipeline::applyImmersiveCorrectionConfig(
    const DSPParameters& params
) noexcept {

    DSPConfig config;

    config.headphoneCorrectionEnabled =
        params.headphoneCorrectionEnabled;

    config.headphonePreset =
        params.headphonePreset;

    // (Batch 18 C1): guard dedup — sama seperti applyDSPConfig().
    //
    // Tanpa guard ini, preset yang GAGAL dirancang ulang tiap buffer:
    // node TIDAK mencatat mApplied saat gagal (B15-H1, disengaja),
    // jadi dedup internal node tidak pernah cocok dan `staged`
    // (hingga 16 filter, ≤ 64 trig double + 1 powf) dihitung ulang
    // di audio thread setiap buffer.
    //
    // Snapshot di sini mencatat config yang sudah DIKIRIM ke node,
    // persis mAppliedConfig jalur DSP — BUKAN "berhasil dipasang".
    // Ini TIDAK membuka kembali B15-H1: snapshot tinggal di pipeline
    // dan tidak menyentuh mApplied/mHasApplied node, jadi jalur dedup
    // `same` -> setEnabled(true) node tidak pernah melihat preset
    // gagal sebagai "sudah diterapkan". Preset gagal dicoba sekali
    // per perubahan config, lalu dilewati sampai config berubah.
    // Kegagalan deterministik per (preset, laju): laju ikut
    // dibandingkan di bawah, dan prepare() me-reset guard ini, jadi
    // ganti laju (stream reopen) tetap mencoba ulang.
    if (mImmersiveConfigApplied &&
        mImmersiveAppliedSampleRate == mSampleRate &&
        immersiveCorrectionConfigEquals(
            config, mImmersiveAppliedConfig)) {
        return;
    }

    mImmersiveCorrection.applyConfig(config);

    mImmersiveAppliedConfig = config;
    mImmersiveAppliedSampleRate = mSampleRate;
    mImmersiveConfigApplied = true;
}

// =====================================================
// IMMERSIVE
// =====================================================

void AudioPipeline::processImmersive(
    float* left,
    float* right,
    int32_t frames,
    const DSPParameters& params
) noexcept {

    // =============================================
    // TIGA MODE TERPISAH - IMMERSIVE TANPA DSPChain
    // =============================================
    //
    // Sebelumnya blok ini memanggil `applyDSPConfig(params)` lalu
    // `mDSP.process()` lebih dulu, sehingga EQ, bass boost, dan pelebar
    // stereo IKUT memproses di mode Immersive. Akibatnya mode tidak
    // benar-benar terpisah: kontrol EQ diam-diam mengubah suara immersive.
    //
    // Sekarang immersive murni: hanya rantai resonansinya sendiri, DITAMBAH
    // koreksi headphone (B-HPIMM, 2026-11-15) — BUKAN lewat DSPChain, tapi
    // lewat instans HeadphoneCorrectionNode sendiri (mImmersiveCorrection)
    // di akhir rantai, di bawah. EQ, bass boost, pelebar stereo, dan
    // limiter node tetap TIDAK jalan di mode ini.
    //
    // Master gain dan balance tetap berlaku, karena keduanya soal LEVEL dan
    // PANORAMA output, bukan karakter suara. Tanpa keduanya, slider volume
    // di mode immersive akan diam saja.

    // =============================================
    // IMMERSIVE CHAIN
    // =============================================
    //
    // Rantai nyata (Solfeggio -> Harmonic -> Spatial -> Brainwave).
    //
    // (C-I1, 2026-11-12): rantai jalan DULU, master gain & balance
    // SESUDAHNYA. Urutan lama (gain dulu, rantai sesudah) punya dua
    // cacat: (a) resonator/exciter/spatial memproses sinyal yang sudah
    // dilemahkan masterGain, bukan full-level; (b) tone brainwave yang
    // DITAMBAHKAN BrainwaveGenerator::generate() di akhir rantai
    // (ImmersiveStage::process tahap 4, `+=`) tidak pernah diskalakan
    // masterGain — volume slider diam terhadap tone. Sekarang tone ikut
    // diskalakan gain/balance seperti seluruh output.
    mImmersive.process(
        left,
        right,
        frames,
        params
    );

    // ---- Koreksi headphone: TERAKHIR di rantai Immersive --------------
    //
    // (B-HPIMM, 2026-11-15): koreksi diterapkan ke sinyal FINAL sesudah
    // Solfeggio -> Harmonic -> Spatial -> Brainwave — sama alasannya
    // dengan posisi koreksi di DSPChain (netralisasi alat, bukan selera),
    // tapi di sini ia menutup rantai, bukan membukanya: resonator dan
    // exciter membentuk karakter dulu, koreksi meratakan respons alat di
    // ujung. Ditempatkan SEBELUM master gain & balance di bawah: keduanya
    // tetap tahap level terakhir (C-I1), dan filter biquad yang linear
    // komutatif terhadap gain — urutan terhadap gain tidak mengubah
    // respons, hanya menjaga invarian "gain/balance paling akhir".
    //
    // Gerbangnya flag yang SAMA dengan mode DSP
    // (params.headphoneCorrectionEnabled, dari AudioState lewat
    // AudioCallback::updateParameters) — node sendiri yang memeriksa
    // flag + keberadaan preset di applyConfig() dan menonaktifkan diri
    // bila salah satunya tidak ada, jadi process() di sini hanya jalan
    // bila node benar-benar aktif (pola yang sama dengan
    // DSPGraph yang melewati node nonaktif).
    //
    // Bit-Perfect TIDAK PERNAH sampai ke sini: AudioCallback::applyPipeline
    // mengembalikan buffer tanpa memanggil mPipeline.process() saat mode
    // BitPerfect, dan AudioPipeline::process() sendiri mengarahkan
    // BitPerfect ke processBitPerfect() yang no-op.
    applyImmersiveCorrectionConfig(params);

    if (mImmersiveCorrection.isEnabled()) {
        mImmersiveCorrection.process(
            left,
            right,
            frames
        );
    }

    // ---- Master gain & balance -------------------------------------------
    //
    // (C-PAN, 2026-11-12): hukum pan LINEAR lewat helper bersama
    // panLawLinear() (core/PanLaw.h) — sama dengan GainNode (mode DSP).
    // Dulu di sini constant-power cos/sin: tengah 0,7071 (-3,01 dB),
    // jadi pindah mode DSP -> Immersive di balance 0 terdengar sebagai
    // lompatan volume -3 dB. Alasan pemilihan hukum ada di PanLaw.h.
    //
    // (C-I1): blok ini dipindah ke SESUDAH mImmersive.process() —
    // lihat komentar di atas. Perilaku gain/balance sendiri tidak
    // berubah, hanya posisinya: seluruh output rantai, termasuk tone
    // brainwave, ikut diskalakan.
    const float gain = params.masterGain;
    const float bal = params.balance;
    const PanGains pan = panLawLinear(bal);
    const float gainL = gain * pan.left;
    const float gainR = gain * pan.right;

    // (C-SMOOTH, 2026-11-12): one-pole per sample, konstanta dan ambang
    // yang SAMA dengan SpatialFieldProcessor::process() dan GainNode
    // (kSmooth = 0,002f, ~10 ms @48 kHz; ambang 1e-4f). Dulu blok ini
    // mengalikan gain target seketika per buffer — zipper noise saat
    // slider volume/balance digeser di mode Immersive.
    //
    // Prime pertama kali supaya buffer pertama langsung di target (pola
    // SpatialFieldProcessor). Nilai akhir TIDAK berubah: begitu sampai,
    // gain persis target.
    constexpr float kSmooth = 0.002f;

    if (!mGainPrimed) {
        mSmoothGainL = gainL;
        mSmoothGainR = gainR;
        mGainPrimed = true;
    }

    const bool gainChanging =
        std::fabs(mSmoothGainL - gainL) > 1e-4f ||
        std::fabs(mSmoothGainR - gainR) > 1e-4f;

    // Lewati kalau benar-benar netral (gain 1,0 DAN balance 0) DAN tidak
    // sedang menyapu kembali ke netral, supaya tidak ada pembulatan tak
    // perlu.
    //
    // (C-PAN): kondisi lama `gainL != 1.0f || gainR != 1.0f` praktis
    // mati di hukum cosinus — gainL == gainR == 1,0 hanya bila
    // gain = √2 dan balance = 0 — jadi loop selalu jalan walau netral.
    // Cek input langsung ini ekuivalen di hukum linear (gainL/gainR
    // == 1,0 tepat saat gain == 1,0 dan balance == 0) dan jujur soal
    // kapan skip terjadi.
    if (gain != 1.0f || bal != 0.0f || gainChanging) {
        for (int32_t i = 0; i < frames; ++i) {
            mSmoothGainL +=
                std::fabs(gainL - mSmoothGainL) > 1e-4f
                    ? (gainL - mSmoothGainL) * kSmooth
                    : (gainL - mSmoothGainL);
            mSmoothGainR +=
                std::fabs(gainR - mSmoothGainR) > 1e-4f
                    ? (gainR - mSmoothGainR) * kSmooth
                    : (gainR - mSmoothGainR);
            left[i] *= mSmoothGainL;
            right[i] *= mSmoothGainR;
        }
    }

    // (C-MODESW): fade-in 8 ms sesudah ganti mode ke Immersive — menutupi
    // transien step-response resonator yang baru direset. No-op bila tidak
    // ada fade aktif.
    applyModeSwitchFade(left, right, frames);
}

} // namespace pristine 