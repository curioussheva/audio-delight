#include "DitherNode.h"

#include <cmath>

namespace pristine {

void DitherNode::prepare(int, int) {
    reset();
}

void DitherNode::reset() {
    mAmount = mTarget ? 1.0f : 0.0f;
    mStateL = 0x12345678u;
    mStateR = 0x9abcdef0u;
}

void DitherNode::applyConfig(const DSPConfig& config) {
    mTarget = config.ditherEnabled;
}

float DitherNode::nextTpdf(uint32_t& state) {
    auto nextUniform = [&state]() {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        return static_cast<float>(state >> 8) *
            (1.0f / 16777216.0f);
    };
    return (nextUniform() - nextUniform()) * kLsb16;
}

void DitherNode::process(float* left, float* right, int frames) {
    if (!left || !right || frames <= 0) return;
    const float target = mTarget ? 1.0f : 0.0f;
    if (target <= kSettledEps && mAmount <= kSettledEps) {
        mAmount = 0.0f;
        return;
    }
    for (int i = 0; i < frames; ++i) {
        if (std::fabs(target - mAmount) > kSettledEps) {
            mAmount += (target - mAmount) * kSmooth;
        } else {
            mAmount = target;
        }
        left[i] += nextTpdf(mStateL) * mAmount;
        right[i] += nextTpdf(mStateR) * mAmount;
    }
}

} // namespace pristine
