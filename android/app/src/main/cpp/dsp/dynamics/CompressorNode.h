#pragma once

#include "../graph/DSPNode.h"

namespace pristine {

// Kompresor stereo-linked sesudah master gain, sebelum limiter.
// Envelope peak attack/release, soft knee, makeup gain. Limiter
// 0,98 tetap jaring pengaman terakhir. Mati + settle = passthrough
// bit-exact biaya nol.
class CompressorNode : public DSPNode {
public:
    void prepare(int sampleRate, int maxFrames) override;
    void reset() override;
    void process(float* left, float* right, int frames) override;
    void applyConfig(const DSPConfig& config) override;

private:
    float gainReductionDb(float levelDb) const;

    int mSampleRate = 48000;
    bool mEnabledTarget = false;
    float mThresholdDb = -18.0f;
    float mRatio = 4.0f;
    float mAttackMs = 10.0f;
    float mReleaseMs = 200.0f;
    float mKneeDb = 6.0f;
    float mMakeupDb = 0.0f;

    float mAmount = 0.0f;
    float mEnvelope = 0.0f;
    float mCurrentGain = 1.0f;

    static constexpr float kSmooth = 0.002f;
    static constexpr float kSettledEps = 1e-4f;
};

} // namespace pristine
