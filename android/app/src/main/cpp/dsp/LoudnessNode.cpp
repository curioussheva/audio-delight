#include "LoudnessNode.h"

#include <algorithm>
#include <cmath>

namespace pristine {

void LoudnessNode::prepare(int sampleRate, int) {
    mSampleRate = sampleRate > 0 ? sampleRate : 48000;
    // Koefisien shelf tergantung laju: invalidasi cache desain.
    mCoefficientsDesigned = false;
    reset();
}

void LoudnessNode::reset() {
    mBassL.reset();
    mBassR.reset();
    mTrebleL.reset();
    mTrebleR.reset();
    float bassDb = 0.0f;
    float trebleDb = 0.0f;
    targetGains(bassDb, trebleDb);
    mCurrentBassDb = bassDb;
    mCurrentTrebleDb = trebleDb;
    mAmount = mStrength > 0.0f ? 1.0f : 0.0f;
    updateCoefficients();
}

void LoudnessNode::targetGains(float& bassDb, float& trebleDb) const {
    const float gainDb = std::clamp(
        20.0f * std::log10(std::max(0.0001f, mMasterGain)),
        -12.0f,
        12.0f
    );
    const float factor = std::clamp((6.0f - gainDb) / 18.0f, 0.0f, 1.0f);
    const float amount = std::clamp(mStrength, 0.0f, 1.0f) * factor;
    bassDb = 8.0f * amount;
    trebleDb = 5.0f * amount;
}

void LoudnessNode::updateCoefficients() {
    // R3-OPT-2: lewati redesign shelf (pow/sin/cos/sqrt) bila gain
    // current sudah sama dengan yang terakhir didesain.
    if (mCoefficientsDesigned &&
        mCurrentBassDb == mDesignedBassDb &&
        mCurrentTrebleDb == mDesignedTrebleDb) {
        return;
    }
    const float rate = static_cast<float>(mSampleRate);
    mBassL.setLowShelf(100.0f, 0.707f, mCurrentBassDb, rate);
    mBassR.setLowShelf(100.0f, 0.707f, mCurrentBassDb, rate);
    mTrebleL.setHighShelf(8000.0f, 0.707f, mCurrentTrebleDb, rate);
    mTrebleR.setHighShelf(8000.0f, 0.707f, mCurrentTrebleDb, rate);
    mDesignedBassDb = mCurrentBassDb;
    mDesignedTrebleDb = mCurrentTrebleDb;
    mCoefficientsDesigned = true;
}

void LoudnessNode::applyConfig(const DSPConfig& config) {
    const bool wasOff = mStrength <= 0.0f;
    mStrength = config.loudnessStrength;
    mMasterGain = config.masterGain;
    if (wasOff && mStrength > 0.0f && mAmount <= kSettledEps) {
        mBassL.reset();
        mBassR.reset();
        mTrebleL.reset();
        mTrebleR.reset();
        float bassDb = 0.0f;
        float trebleDb = 0.0f;
        targetGains(bassDb, trebleDb);
        mCurrentBassDb = bassDb;
        mCurrentTrebleDb = trebleDb;
        updateCoefficients();
    }
}

void LoudnessNode::process(float* left, float* right, int frames) {
    if (!left || !right || frames <= 0) return;
    const float target = mStrength > 0.0f ? 1.0f : 0.0f;
    if (target <= kSettledEps && mAmount <= kSettledEps) {
        mAmount = 0.0f;
        return;
    }
    float targetBassDb = 0.0f;
    float targetTrebleDb = 0.0f;
    targetGains(targetBassDb, targetTrebleDb);

    int offset = 0;
    while (offset < frames) {
        const int n = std::min(kSubBlock, frames - offset);
        // R3-OPT-2: snap persis di dalam epsilon — sesudah settle
        // current == target dan updateCoefficients() jadi no-op,
        // bukan redesign shelf tiap subblok 32 sampel selamanya.
        if (mCurrentBassDb != targetBassDb) {
            mCurrentBassDb += (targetBassDb - mCurrentBassDb) * 0.08f;
            if (std::fabs(targetBassDb - mCurrentBassDb) <= 1e-4f) {
                mCurrentBassDb = targetBassDb;
            }
        }
        if (mCurrentTrebleDb != targetTrebleDb) {
            mCurrentTrebleDb +=
                (targetTrebleDb - mCurrentTrebleDb) * 0.08f;
            if (std::fabs(targetTrebleDb - mCurrentTrebleDb) <= 1e-4f) {
                mCurrentTrebleDb = targetTrebleDb;
            }
        }
        updateCoefficients();
        for (int i = 0; i < n; ++i) {
            if (std::fabs(target - mAmount) > kSettledEps) {
                mAmount += (target - mAmount) * kSmooth;
            } else {
                mAmount = target;
            }
            const float l = left[offset + i];
            const float r = right[offset + i];
            const float fl = mTrebleL.process(mBassL.process(l));
            const float fr = mTrebleR.process(mBassR.process(r));
            left[offset + i] = l + (fl - l) * mAmount;
            right[offset + i] = r + (fr - r) * mAmount;
        }
        offset += n;
    }
}

} // namespace pristine
