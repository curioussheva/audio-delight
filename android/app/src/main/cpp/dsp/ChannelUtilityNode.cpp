#include "ChannelUtilityNode.h"

#include <cmath>

namespace pristine {

void ChannelUtilityNode::prepare(int sampleRate, int) {
    mSampleRate = sampleRate > 0 ? sampleRate : 48000;
    reset();
}

void ChannelUtilityNode::reset() {
    mMonoAmount = mMonoTarget ? 1.0f : 0.0f;
}

void ChannelUtilityNode::applyConfig(const DSPConfig& config) {
    mMonoTarget = config.monoEnabled;
}

void ChannelUtilityNode::process(float* left, float* right, int frames) {
    if (!left || !right || frames <= 0 || mStage != Stage::Late) return;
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
