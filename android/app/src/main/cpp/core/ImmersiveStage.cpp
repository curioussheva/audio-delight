// =====================================================
// core/ImmersiveStage.cpp
// =====================================================

#include "ImmersiveStage.h"

namespace pristine {

// =====================================================
// FREQUENCY -> BRAINWAVE BAND
// =====================================================
//
// Batas band psikoakustik standar. Dipakai untuk menerjemahkan brainwaveFreq
// (Hz) menjadi tipe binaural beat.
dsp::BrainwaveType ImmersiveStage::mapFrequencyToBrainwaveType(float hz) {

    if (hz < 4.0f)  return dsp::BrainwaveType::DELTA;
    if (hz < 8.0f)  return dsp::BrainwaveType::THETA;
    if (hz < 13.0f) return dsp::BrainwaveType::ALPHA;
    if (hz < 30.0f) return dsp::BrainwaveType::BETA;

    return dsp::BrainwaveType::GAMMA;
}

// =====================================================
// PREPARE
// =====================================================

void ImmersiveStage::prepare(int32_t sampleRate) {

    // (C-PREP, 2026-11-12): laju tidak valid = stage TIDAK prepared.
    // Return dini saja tidak cukup: bila prepare() valid sudah pernah
    // dipanggil, mPrepared tetap true dengan mSampleRate lama dan
    // process() terus memproses dengan koefisien laju lama (resonator
    // Solfeggio, DC blocker exciter, brainwave pakai mSampleRate) —
    // sementara pemanggil (AudioPipeline::prepare) sudah menganggap
    // laju baru yang berlaku. Bersihkan flag supaya process() passthrough
    // aman sampai prepare() valid berikutnya; mSampleRate lama tidak
    // dibaca selama mPrepared false (gate di process()).
    if (sampleRate <= 0) {
        mPrepared = false;
        return;
    }

    mSampleRate = sampleRate;

    // Solfeggio menghitung koefisien filter dari frekuensi target relatif
    // terhadap sample rate; exciter menghitung koefisien DC blocker-nya dari
    // laju yang sama (DSP-M3); spatial menskala tap ambience-nya dari laju
    // yang sama (B15-I3). Brainwave tidak stateful terhadap laju
    // (menerimanya per panggilan).
    mSolfeggio.prepare(sampleRate);
    mHarmonic.prepare(sampleRate);
    mSpatial.prepare(sampleRate);

    mPrepared = true;
}

// =====================================================
// PROCESS
// =====================================================
//
// Urutan tahap disengaja:
//
//   Solfeggio -> Harmonic -> Spatial -> Brainwave
//
// Resonansi lebih dulu supaya harmonisa yang ditambahkan exciter ikut
// memperkaya resonansinya, bukan sebaliknya (exciter sebelum filter resonan
// akan menghasilkan harmonisa yang lalu diredam). Spatial setelah keduanya
// supaya pelebaran stereo ikut menyebarkan hasilnya. Brainwave terakhir karena
// ia MENAMBAHKAN sinyal, bukan memproses yang ada - menambahkan beat lebih awal
// akan ikut terdistorsi exciter.
void ImmersiveStage::process(
    float* left,
    float* right,
    int32_t numFrames,
    const DSPParameters& params
) {

    if (!mPrepared || !left || !right || numFrames <= 0) {
        // Belum prepare (stream belum dibuka) = lewatkan tanpa memproses.
        // Lebih baik audio keluar tanpa efek immersive daripada tidak keluar.
        return;
    }

    // Off template mematikan seluruh karakter Solfeggio yang digerakkan
    // resonanceIntensity: resonator, harmonic exciter, dan kedalaman
    // spatial. Lebar stereo dari widener dan binaural tetap independen.
    const float resonanceIntensity =
        params.solfeggioEnabled ? params.resonanceIntensity : 0.0f;

    // ---- 1. Solfeggio resonance -------------------------------------------

    mSolfeggio.setFrequency(params.solfeggioFreq);
    mSolfeggio.setIntensity(resonanceIntensity);

    mSolfeggio.process(left, right, numFrames);

    // ---- 2. Harmonic exciter ----------------------------------------------
    //
    // Drive diturunkan dari intensitas resonansi: intensitas 0 = tanpa efek,
    // supaya slider yang sama mengendalikan seluruh karakter immersive.
    // Maksimum 12 dB (bukan 24) supaya tidak mendominasi sinyal sumber.
    mHarmonic.setDrive(resonanceIntensity * 12.0f);

    mHarmonic.process(left, right, numFrames);

    // ---- 3. Spatial field --------------------------------------------------
    //
    // Width 0 = jangan lebar-kan di sini. Sejak immersive berhenti memakai
    // `DSPChain`, pelebar stereo sepenuhnya tugas spasial ini. Nilai width
    // dibaca dari parameter yang sama dengan mode DSP supaya slider-nya tidak
    // terasa "mati" saat pindah mode.

    mSpatial.setWidth(params.stereoWidth);

    // Depth: seberapa banyak ruang ditambahkan. Diikat ke intensitas resonansi
    // supaya satu kontrol mengendalikan seluruh karakter immersive, tapi
    // maksimum 0.4 - lebih dari itu ruangnya menenggelamkan sumber.
    mSpatial.setDepth(resonanceIntensity * 0.4f);

    mSpatial.process(left, right, numFrames);

    // ---- 4. Brainwave generator -------------------------------------------
    //
    // brainwaveFreq 0 = tidak ada binaural beat. Volumenya slider sendiri,
    // terpisah dari intensitas resonansi Solfeggio.
    if (params.brainwaveFreq > 0.0f) {
        mBrainwave.setType(
            mapFrequencyToBrainwaveType(params.brainwaveFreq)
        );

        mBrainwave.setVolume(params.brainwaveIntensity);

        mBrainwave.generate(
            left,
            right,
            numFrames,
            static_cast<float>(mSampleRate)
        );
    }
}

// =====================================================
// RESET
// =====================================================

void ImmersiveStage::reset() {

    mSolfeggio.reset();
    mBrainwave.reset();
    mHarmonic.reset();
    mSpatial.reset();
}

} // namespace pristine
