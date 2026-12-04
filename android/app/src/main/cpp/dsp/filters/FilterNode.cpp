#include "FilterNode.h"

#include <algorithm>
#include <cmath>

namespace pristine {

void FilterNode::prepare(int sampleRate, int) {
    mSampleRate = sampleRate > 0 ? sampleRate : 48000;
    const float rate = static_cast<float>(mSampleRate);
    mHighPassL.prepare(rate);
    mHighPassR.prepare(rate);
    mLowPassL.prepare(rate);
    mLowPassR.prepare(rate);
    // Koefisien tergantung laju: cache desain lama tidak berlaku.
    mDesignedHighPassHz = -1.0f;
    mDesignedLowPassHz = -1.0f;
    reset();
    mHighPassAmount = 0.0f;
    mLowPassAmount = 0.0f;
}

void FilterNode::reset() {
    mHighPassL.reset();
    mHighPassR.reset();
    mLowPassL.reset();
    mLowPassR.reset();
    if (mTargetHighPassHz > 0.0f) {
        mCurrentHighPassHz = mTargetHighPassHz;
        mHighPassAmount = 1.0f;
    }
    if (mTargetLowPassHz < 20000.0f) {
        mCurrentLowPassHz = mTargetLowPassHz;
        mLowPassAmount = 1.0f;
    }
    updateCoefficients();
}

void FilterNode::updateCoefficients() {
    // R3-OPT-2: jangan desain ulang biquad (sin/cos) bila cutoff
    // current sudah sama dengan yang terakhir didesain. Dulu
    // process() memanggil ini tiap subblok 32 sampel selamanya
    // karena current mendekati target asimtotik tanpa snap.
    if (mCurrentHighPassHz != mDesignedHighPassHz) {
        mHighPassL.setCutoff(mCurrentHighPassHz);
        mHighPassR.setCutoff(mCurrentHighPassHz);
        mDesignedHighPassHz = mCurrentHighPassHz;
    }
    if (mCurrentLowPassHz != mDesignedLowPassHz) {
        mLowPassL.setCutoff(mCurrentLowPassHz);
        mLowPassR.setCutoff(mCurrentLowPassHz);
        mDesignedLowPassHz = mCurrentLowPassHz;
    }
}

void FilterNode::applyConfig(const DSPConfig& config) {
    const bool highWasOff = mTargetHighPassHz <= 0.0f;
    const bool lowWasOff = mTargetLowPassHz >= 20000.0f;
    mTargetHighPassHz = config.highPassHz;
    mTargetLowPassHz = config.lowPassHz;
    if (highWasOff && mTargetHighPassHz > 0.0f &&
        mHighPassAmount <= kSettledEps) {
        mHighPassL.reset();
        mHighPassR.reset();
        mCurrentHighPassHz = mTargetHighPassHz;
    }
    if (lowWasOff && mTargetLowPassHz < 20000.0f &&
        mLowPassAmount <= kSettledEps) {
        mLowPassL.reset();
        mLowPassR.reset();
        mCurrentLowPassHz = mTargetLowPassHz;
    }
    updateCoefficients();
}

void FilterNode::process(float* left, float* right, int frames) {
    if (!left || !right || frames <= 0) return;
    const float highTarget = mTargetHighPassHz > 0.0f ? 1.0f : 0.0f;
    const float lowTarget = mTargetLowPassHz < 20000.0f ? 1.0f : 0.0f;
    if (highTarget <= kSettledEps && lowTarget <= kSettledEps &&
        mHighPassAmount <= kSettledEps &&
        mLowPassAmount <= kSettledEps) {
        mHighPassAmount = 0.0f;
        mLowPassAmount = 0.0f;
        return;
    }

    int offset = 0;
    while (offset < frames) {
        const int n = std::min(kSubBlock, frames - offset);
        // R3-OPT-2: haluskan hanya selagi current != target, lalu
        // snap persis di dalam epsilon relatif — sesudah settle
        // tidak ada lagi exp/log + redesign per subblok.
        if (highTarget > 0.0f &&
            mCurrentHighPassHz != mTargetHighPassHz) {
            const float ratio = mTargetHighPassHz /
                std::max(1.0f, mCurrentHighPassHz);
            mCurrentHighPassHz *= std::exp(std::log(ratio) * 0.08f);
            if (std::fabs(mCurrentHighPassHz - mTargetHighPassHz) <=
                std::max(0.01f, mTargetHighPassHz * 1e-4f)) {
                mCurrentHighPassHz = mTargetHighPassHz;
            }
        }
        if (lowTarget > 0.0f &&
            mCurrentLowPassHz != mTargetLowPassHz) {
            const float ratio = mTargetLowPassHz /
                std::max(1.0f, mCurrentLowPassHz);
            mCurrentLowPassHz *= std::exp(std::log(ratio) * 0.08f);
            if (std::fabs(mCurrentLowPassHz - mTargetLowPassHz) <=
                std::max(0.01f, mTargetLowPassHz * 1e-4f)) {
                mCurrentLowPassHz = mTargetLowPassHz;
            }
        }
        updateCoefficients();

        for (int i = 0; i < n; ++i) {
            if (std::fabs(highTarget - mHighPassAmount) > kSettledEps) {
                mHighPassAmount +=
                    (highTarget - mHighPassAmount) * kSmooth;
            } else {
                mHighPassAmount = highTarget;
            }
            if (std::fabs(lowTarget - mLowPassAmount) > kSettledEps) {
                mLowPassAmount +=
                    (lowTarget - mLowPassAmount) * kSmooth;
            } else {
                mLowPassAmount = lowTarget;
            }

            float l = left[offset + i];
            float r = right[offset + i];
            if (mHighPassAmount > kSettledEps) {
                const float fl = mHighPassL.process(l);
                const float fr = mHighPassR.process(r);
                l += (fl - l) * mHighPassAmount;
                r += (fr - r) * mHighPassAmount;
            }
            if (mLowPassAmount > kSettledEps) {
                const float fl = mLowPassL.process(l);
                const float fr = mLowPassR.process(r);
                l += (fl - l) * mLowPassAmount;
                r += (fr - r) * mLowPassAmount;
            }
            left[offset + i] = l;
            right[offset + i] = r;
        }
        offset += n;
    }
}

} // namespace pristine
