#include "ChannelUtilityNode.h"

#include <algorithm>
#include <cmath>

namespace pristine {

void ChannelUtilityNode::prepare(int sampleRate, int) {
    mSampleRate = sampleRate > 0 ? sampleRate : 48000;
    const size_t delaySize =
        static_cast<size_t>(std::ceil(mSampleRate * 0.020f)) + 2;
    mLeftDelayBuffer.assign(delaySize, 0.0f);
    mRightDelayBuffer.assign(delaySize, 0.0f);
    mDelayWriteIndex = 0;
    reset();
}

float ChannelUtilityNode::readDelay(
    const std::vector<float>& buffer,
    float delayMs
) const {
    if (buffer.empty()) return 0.0f;
    const float delaySamples =
        std::clamp(delayMs, 0.0f, 20.0f) *
        static_cast<float>(mSampleRate) / 1000.0f;
    const float readPos =
        static_cast<float>(mDelayWriteIndex) - delaySamples;
    const int base = static_cast<int>(std::floor(readPos));
    const float frac = readPos - static_cast<float>(base);
    const int size = static_cast<int>(buffer.size());
    const int i0 = ((base % size) + size) % size;
    const int i1 = (i0 + 1) % size;
    return buffer[static_cast<size_t>(i0)] * (1.0f - frac) +
        buffer[static_cast<size_t>(i1)] * frac;
}

void ChannelUtilityNode::reset() {
    mMonoAmount = mMonoTarget ? 1.0f : 0.0f;
    mSwapAmount = mSwapTarget ? 1.0f : 0.0f;
    mInvertLeftGain = mInvertLeftTarget ? -1.0f : 1.0f;
    mInvertRightGain = mInvertRightTarget ? -1.0f : 1.0f;
    mLeftDelayCurrentMs = mLeftDelayTargetMs;
    mRightDelayCurrentMs = mRightDelayTargetMs;
    mLeftDelayAmount = mLeftDelayTargetMs > 0.0f ? 1.0f : 0.0f;
    mRightDelayAmount = mRightDelayTargetMs > 0.0f ? 1.0f : 0.0f;
    std::fill(mLeftDelayBuffer.begin(), mLeftDelayBuffer.end(), 0.0f);
    std::fill(mRightDelayBuffer.begin(), mRightDelayBuffer.end(), 0.0f);
    mDelayWriteIndex = 0;
}

void ChannelUtilityNode::applyConfig(const DSPConfig& config) {
    mMonoTarget = config.monoEnabled;
    mSwapTarget = config.swapChannelsEnabled;
    mInvertLeftTarget = config.invertLeftEnabled;
    mInvertRightTarget = config.invertRightEnabled;
    if (mLeftDelayTargetMs <= 0.0f && config.leftDelayMs > 0.0f &&
        mLeftDelayAmount <= kSettledEps) {
        std::fill(mLeftDelayBuffer.begin(), mLeftDelayBuffer.end(), 0.0f);
        mLeftDelayCurrentMs = config.leftDelayMs;
    }
    if (mRightDelayTargetMs <= 0.0f && config.rightDelayMs > 0.0f &&
        mRightDelayAmount <= kSettledEps) {
        std::fill(mRightDelayBuffer.begin(), mRightDelayBuffer.end(), 0.0f);
        mRightDelayCurrentMs = config.rightDelayMs;
    }
    mLeftDelayTargetMs = config.leftDelayMs;
    mRightDelayTargetMs = config.rightDelayMs;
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
            mInvertLeftGain == 1.0f && mInvertRightGain == 1.0f &&
            mLeftDelayTargetMs <= 0.0f && mRightDelayTargetMs <= 0.0f &&
            mLeftDelayAmount <= kSettledEps &&
            mRightDelayAmount <= kSettledEps) {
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
            float outL =
                (l + (r - l) * mSwapAmount) * mInvertLeftGain;
            float outR =
                (r + (l - r) * mSwapAmount) * mInvertRightGain;

            const float leftDelayTarget =
                mLeftDelayTargetMs > 0.0f ? 1.0f : 0.0f;
            const float rightDelayTarget =
                mRightDelayTargetMs > 0.0f ? 1.0f : 0.0f;
            mLeftDelayAmount +=
                (leftDelayTarget - mLeftDelayAmount) * kSmooth;
            mRightDelayAmount +=
                (rightDelayTarget - mRightDelayAmount) * kSmooth;
            if (std::fabs(leftDelayTarget - mLeftDelayAmount) <=
                kSettledEps) {
                mLeftDelayAmount = leftDelayTarget;
            }
            if (std::fabs(rightDelayTarget - mRightDelayAmount) <=
                kSettledEps) {
                mRightDelayAmount = rightDelayTarget;
            }
            mLeftDelayCurrentMs +=
                (mLeftDelayTargetMs - mLeftDelayCurrentMs) * kSmooth;
            mRightDelayCurrentMs +=
                (mRightDelayTargetMs - mRightDelayCurrentMs) * kSmooth;

            if (!mLeftDelayBuffer.empty()) {
                mLeftDelayBuffer[static_cast<size_t>(mDelayWriteIndex)] =
                    outL;
                mRightDelayBuffer[static_cast<size_t>(mDelayWriteIndex)] =
                    outR;
                const float delayedL =
                    readDelay(mLeftDelayBuffer, mLeftDelayCurrentMs);
                const float delayedR =
                    readDelay(mRightDelayBuffer, mRightDelayCurrentMs);
                outL += (delayedL - outL) * mLeftDelayAmount;
                outR += (delayedR - outR) * mRightDelayAmount;
                mDelayWriteIndex =
                    (mDelayWriteIndex + 1) %
                    static_cast<int>(mLeftDelayBuffer.size());
            }
            left[i] = outL;
            right[i] = outR;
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
