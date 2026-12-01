// =====================================================
// dsp/headphone/CrossfeedProcessor.cpp
// =====================================================
//
// Crossfeed headphone ala Meier — lihat header untuk kontrak lengkap
// (algoritma, parameter, posisi rantai, bit-exact bypass).
//
// SPDX-License-Identifier: MIT

#include "CrossfeedProcessor.h"

#include <algorithm>
#include <cmath>

// Log Android — pola yang sama dengan HRTFNode.cpp: NDK
// mendefinisikan PRISTINE_HAVE_LIBLOG lewat CMakeLists; di luar
// build Android LOGD menjadi no-op sehingga file ini bisa
// dikompilasi di mesin host untuk pengujian.
#if defined(PRISTINE_HAVE_LIBLOG)
#include <android/log.h>
#define LOGD(...) __android_log_print(ANDROID_LOG_DEBUG, "CrossfeedProcessor", __VA_ARGS__)
#else
#define LOGD(...) do {} while (0)
#endif

namespace pristine { namespace dsp {

// =====================================================
// PREPARE
// =====================================================

void CrossfeedProcessor::prepare(
    int sampleRate,
    int maxFrames
) {
    (void)maxFrames; // Tanpa scratch per panggilan — delay line persisten.

    mSampleRate = sampleRate > 0 ? sampleRate : 48000;

    // Delay 0,3 ms dalam sampel pada laju stream saat ini.
    mDelaySamples = static_cast<int>(
        std::llround(
            static_cast<double>(kDelayMs) * 0.001
                * static_cast<double>(mSampleRate)
        )
    );
    if (mDelaySamples < 1) mDelaySamples = 1;
    if (mDelaySamples >= kDelayBufferSize) {
        mDelaySamples = kDelayBufferSize - 1;
    }

    // Koefisien low-pass satu-pole: alpha = 1 - exp(-2π fc / fs).
    mLpAlpha = 1.0f - std::exp(
        -2.0f * static_cast<float>(M_PI) * kLowPassHz
            / static_cast<float>(mSampleRate)
    );

    mDelayL.assign(static_cast<size_t>(kDelayBufferSize), 0.0f);
    mDelayR.assign(static_cast<size_t>(kDelayBufferSize), 0.0f);
    mDelayWrite = 0;
    mLpFromL = 0.0f;
    mLpFromR = 0.0f;

    // Mulai dari strength 0: enable pertama selalu fade-in bersih.
    // mStrengthTarget TIDAK disentuh — milik applyConfig.
    mStrengthCurrent = 0.0f;

    LOGD(
        "prepare: rate=%d delaySamples=%d lpAlpha=%.5f",
        mSampleRate,
        mDelaySamples,
        static_cast<double>(mLpAlpha)
    );
}

// =====================================================
// RESET
// =====================================================

void CrossfeedProcessor::reset() {
    // Reset TIDAK menyentuh strength berjalan (pola HRTFNode): reset()
    // dipanggil DSPGraph saat output non-finite atau ganti mode —
    // menyamakan strength ke target di sini akan memotong fade yang
    // sedang berjalan. Yang dibersihkan hanya delay line + low-pass.
    clearDelayAndFilter();
}

void CrossfeedProcessor::clearDelayAndFilter() {
    std::fill(mDelayL.begin(), mDelayL.end(), 0.0f);
    std::fill(mDelayR.begin(), mDelayR.end(), 0.0f);
    mDelayWrite = 0;
    mLpFromL = 0.0f;
    mLpFromR = 0.0f;
}

// =====================================================
// PROCESS
// =====================================================

void CrossfeedProcessor::process(
    float* left,
    float* right,
    int frames
) {
    if (!left || !right || frames <= 0) {
        return;
    }

    // Strength settle di 0: passthrough bit-exact, biaya NOL. (Pola
    // yang sama dengan HRTFNode wet 0.)
    if (
        mStrengthTarget <= kSettledEps
        && mStrengthCurrent <= kSettledEps
    ) {
        return;
    }

    for (int i = 0; i < frames; ++i) {
        // Haluskan strength one-pole (pola HRTFNode): slider tidak
        // mengklik. Di dalam ambang, snap persis.
        if (std::fabs(mStrengthTarget - mStrengthCurrent) > kSettledEps) {
            mStrengthCurrent +=
                (mStrengthTarget - mStrengthCurrent) * kSmooth;
        } else {
            mStrengthCurrent = mStrengthTarget;
        }

        const float l = left[i];
        const float r = right[i];

        // Tulis input mentah ke delay line, baca sampel 0,3 ms lalu.
        mDelayL[static_cast<size_t>(mDelayWrite)] = l;
        mDelayR[static_cast<size_t>(mDelayWrite)] = r;
        int readIdx = mDelayWrite - mDelaySamples;
        if (readIdx < 0) readIdx += kDelayBufferSize;
        const float delayedL =
            mDelayL[static_cast<size_t>(readIdx)];
        const float delayedR =
            mDelayR[static_cast<size_t>(readIdx)];
        mDelayWrite += 1;
        if (mDelayWrite >= kDelayBufferSize) mDelayWrite = 0;

        // Low-pass satu-pole pada sinyal silang yang tertunda.
        mLpFromR += mLpAlpha * (delayedR - mLpFromR);
        mLpFromL += mLpAlpha * (delayedL - mLpFromL);

        const float s = mStrengthCurrent;
        const float cross = 0.5f * s;
        const float direct = 1.0f - 0.25f * s;

        left[i] = direct * l + cross * mLpFromR;
        right[i] = direct * r + cross * mLpFromL;
    }
}

// =====================================================
// APPLY CONFIG
// =====================================================

void CrossfeedProcessor::applyConfig(
    const DSPConfig& config
) {
    // SENGAJA TIDAK memakai setEnabled(): graph melewatkan node
    // yang disabled, sehingga fade-out tidak mungkin terjadi
    // (potong keras = klik). Node selalu dikunjungi graph; yang
    // diatur hanya target strength — early-return di process() yang
    // memberi passthrough bit-exact saat settle di 0.
    const float target = std::clamp(config.crossfeedStrength, 0.0f, 1.0f);
    if (target != mStrengthTarget) {
        if (target > 0.0f && mStrengthCurrent <= kSettledEps) {
            // OFF -> ON: bersihkan state delay + low-pass dulu (pola
            // HRTFNode 0 -> 1) — ekor basi dari pemakaian sebelumnya
            // tidak boleh meledak keluar.
            clearDelayAndFilter();
        }
        mStrengthTarget = target;
    }
}

// =====================================================
// SETTER (host test / diagnostik)
// =====================================================

void CrossfeedProcessor::setStrength(float strength) {
    mStrengthTarget = std::clamp(strength, 0.0f, 1.0f);
}

}} // namespace
