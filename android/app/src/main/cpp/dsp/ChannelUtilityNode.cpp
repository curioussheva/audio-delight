#include "ChannelUtilityNode.h"

#include <cmath>

namespace pristine {

void ChannelUtilityNode::prepare(int sampleRate, int) {
    mSampleRate = sampleRate > 0 ? sampleRate : 48000;
    reset();
}

void ChannelUtilityNode::reset() {
    mMonoAmount = mMonoTarget ? 1.0f : 0.0f;
    mSwapAmount = mSwapTarget ? 1.0f : 0.0f;
    mInvertLeftGain = mInvertLeftTarget ? -1.0f : 1.0f;
    mInvertRightGain = mInvertRightTarget ? -1.0f : 1.0f;
}

void ChannelUtilityNode::applyConfig(const DSPConfig& config) {
    mMonoTarget = config.monoEnabled;
    mSwapTarget = config.swapChannelsEnabled;
    mInvertLeftTarget = config.invertLeftEnabled;
    mInvertRightTarget = config.invertRightEnabled;
}

void ChannelUtilityNode::process(float* left, float* right, int frames) {
    if (!left || !right || frames <= 0) return;
    if (mStage == Stage::Early) {
        const float target = mSwapTarget ? 1.0f : 0.0f;
        const float leftGainTarget = mInvertLeftTarget ? -1.0f : 1.0f;
        const float rightGainTarget = mInvertRightTarget ? -1.0f : 1.0f;
        if (target <= kSettledEps && mSwapAmount <= kSettledEps &&
            std::fabs(leftGainTarget - mInvertLeftGain) <= kSettledEps &&
            std::fabs(rightGainTarget - mInvertRightGain) <= kSettledEps &&
            mInvertLeftGain == 1.0f && mInvertRightGain == 1.0f) {
            mSwapAmount = 0.0f;
            return;
        }
        for (int i = 0; i < frames; ++i) {
            if (std::fabs(target - mSwapAmount) > kSettledEps) {
                mSwapAmount += (target - mSwapAmount) * kSmooth;
            } else {
                mSwapAmount = target;
            }
            if (std::fabs(leftGainTarget - mInvertLeftGain) > kSettledEps) {
                mInvertLeftGain +=
                    (leftGainTarget - mInvertLeftGain) * kSmooth;
            } else {
                mInvertLeftGain = leftGainTarget;
            }
            if (std::fabs(rightGainTarget - mInvertRightGain) > kSettledEps) {
                mInvertRightGain +=
                    (rightGainTarget - mInvertRightGain) * kSmooth;
            } else {
                mInvertRightGain = rightGainTarget;
            }
            const float l = left[i];
            const float r = right[i];
            left[i] = (l + (r - l) * mSwapAmount) * mInvertLeftGain;
            right[i] = (r + (l - r) * mSwapAmount) * mInvertRightGain;
        }
        return;
    }
    const float target = mMonoTarget ? 1.0f : 0.0f;
    if (target <= kSettledEps && mMonoAmount <= kSettledEps) {
        mMonoAmount = 0.0f;
        return;
    }
    for (int i = 0; i < frames; ++i) {
        if (std::fabs(target - mMonoAmount) > kSettledEps) {
            mMonoAmount += (target - mMonoAmount) * kSmooth;
        } else {
            mMonoAmount = target;
        }
        const float l = left[i];
        const float r = right[i];
        const float mono = (l + r) * 0.5f;
        left[i] = l + (mono - l) * mMonoAmount;
        right[i] = r + (mono - r) * mMonoAmount;
    }
}

} // namespace pristine
