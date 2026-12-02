#include "CompressorNode.h"

#include <algorithm>
#include <cmath>

namespace pristine {

void CompressorNode::prepare(int sampleRate, int) {
    mSampleRate = sampleRate > 0 ? sampleRate : 48000;
    reset();
}

void CompressorNode::reset() {
    mAmount = mEnabledTarget ? 1.0f : 0.0f;
    mEnvelope = 0.0f;
    mCurrentGain = 1.0f;
}

void CompressorNode::applyConfig(const DSPConfig& config) {
    const bool wasOff = !mEnabledTarget;
    mEnabledTarget = config.compressorEnabled;
    mThresholdDb = config.compressorThresholdDb;
    mRatio = config.compressorRatio;
    mAttackMs = config.compressorAttackMs;
    mReleaseMs = config.compressorReleaseMs;
    mKneeDb = config.compressorKneeDb;
    mMakeupDb = config.compressorMakeupDb;
    if (wasOff && mEnabledTarget && mAmount <= kSettledEps) {
        mEnvelope = 0.0f;
        mCurrentGain = 1.0f;
    }
}

float CompressorNode::gainReductionDb(float levelDb) const {
    const float over = levelDb - mThresholdDb;
    const float slope = 1.0f - 1.0f / std::max(1.0f, mRatio);
    if (mKneeDb <= 0.0f) {
        return over > 0.0f ? over * slope : 0.0f;
    }
    if (over <= -mKneeDb * 0.5f) return 0.0f;
    if (over >= mKneeDb * 0.5f) return over * slope;
    const float x = over + mKneeDb * 0.5f;
    return slope * x * x / (2.0f * mKneeDb);
}

void CompressorNode::process(float* left, float* right, int frames) {
    if (!left || !right || frames <= 0) return;
    const float target = mEnabledTarget ? 1.0f : 0.0f;
    if (target <= kSettledEps && mAmount <= kSettledEps) {
        mAmount = 0.0f;
        return;
    }
    const float attackCoeff = std::exp(
        -1.0f /
        (std::max(1.0f, mAttackMs) * 0.001f *
         static_cast<float>(mSampleRate))
    );
    const float releaseCoeff = std::exp(
        -1.0f /
        (std::max(1.0f, mReleaseMs) * 0.001f *
         static_cast<float>(mSampleRate))
    );

    for (int i = 0; i < frames; ++i) {
        if (std::fabs(target - mAmount) > kSettledEps) {
            mAmount += (target - mAmount) * kSmooth;
        } else {
            mAmount = target;
        }
        const float l = left[i];
        const float r = right[i];
        const float peak = std::max(std::fabs(l), std::fabs(r));
        const float coeff =
            peak > mEnvelope ? attackCoeff : releaseCoeff;
        mEnvelope = coeff * mEnvelope + (1.0f - coeff) * peak;
        const float levelDb =
            20.0f * std::log10(std::max(1e-9f, mEnvelope));
        const float targetGain = std::pow(
            10.0f,
            (-gainReductionDb(levelDb) + mMakeupDb) / 20.0f
        );
        mCurrentGain += (targetGain - mCurrentGain) * kSmooth;
        const float gain =
            1.0f + (mCurrentGain - 1.0f) * mAmount;
        left[i] = l * gain;
        right[i] = r * gain;
    }
}

} // namespace pristine
