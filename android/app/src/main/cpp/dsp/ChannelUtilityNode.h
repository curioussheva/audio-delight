#pragma once

#include "graph/DSPNode.h"

#include <vector>

namespace pristine {

// Utilitas kanal dua tahap:
// - Early (awal rantai): swap/invert/delay koreksi kanal.
// - Late (sesudah HRTF, sebelum gain): mono downmix, supaya hasil
//   akhir benar-benar mono walau reverb/HRTF membuat perbedaan L/R.
// Semua transisi dihaluskan; mati + settle = passthrough bit-exact.
class ChannelUtilityNode : public DSPNode {
public:
    enum class Stage { Early, Late };

    explicit ChannelUtilityNode(Stage stage) : mStage(stage) {}

    void prepare(int sampleRate, int maxFrames) override;
    void reset() override;
    void process(float* left, float* right, int frames) override;
    void applyConfig(const DSPConfig& config) override;

private:
    Stage mStage;
    int mSampleRate = 48000;

    bool mMonoTarget = false;
    float mMonoAmount = 0.0f;
    bool mSwapTarget = false;
    float mSwapAmount = 0.0f;
    bool mInvertLeftTarget = false;
    bool mInvertRightTarget = false;
    float mInvertLeftGain = 1.0f;
    float mInvertRightGain = 1.0f;
    float mLeftDelayTargetMs = 0.0f;
    float mRightDelayTargetMs = 0.0f;
    float mLeftDelayCurrentMs = 0.0f;
    float mRightDelayCurrentMs = 0.0f;
    float mLeftDelayAmount = 0.0f;
    float mRightDelayAmount = 0.0f;
    std::vector<float> mLeftDelayBuffer;
    std::vector<float> mRightDelayBuffer;
    int mDelayWriteIndex = 0;

    float readDelay(
        const std::vector<float>& buffer,
        float delayMs
    ) const;

    static constexpr float kSmooth = 0.002f;
    static constexpr float kSettledEps = 1e-4f;
};

} // namespace pristine
