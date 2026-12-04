#pragma once

#include "BiquadFilter.h"
#include "graph/DSPNode.h"

namespace pristine {

// Loudness compensation Fletcher-Munson sesudah EQ, sebelum widener.
// Mengikuti master gain efektif: faktor 1 di -12 dB, 1/3 di 0 dB,
// 0 di >=+6 dB. Low shelf 100 Hz maks +8 dB, high shelf 8 kHz maks
// +5 dB, Q=0,707. Strength 0 + settle = passthrough bit-exact.
class LoudnessNode : public DSPNode {
public:
    void prepare(int sampleRate, int maxFrames) override;
    void reset() override;
    void process(float* left, float* right, int frames) override;
    void applyConfig(const DSPConfig& config) override;

private:
    void targetGains(float& bassDb, float& trebleDb) const;
    void updateCoefficients();

    BiquadFilter mBassL;
    BiquadFilter mBassR;
    BiquadFilter mTrebleL;
    BiquadFilter mTrebleR;

    int mSampleRate = 48000;
    float mStrength = 0.0f;
    float mMasterGain = 1.0f;
    float mAmount = 0.0f;
    float mCurrentBassDb = 0.0f;
    float mCurrentTrebleDb = 0.0f;
    // R3-OPT-2: gain terakhir yang koefisien shelf-nya sudah
    // didesain (NaN = belum / laju berubah). Lihat FilterNode.
    float mDesignedBassDb = 0.0f;
    float mDesignedTrebleDb = 0.0f;
    bool mCoefficientsDesigned = false;

    static constexpr float kSmooth = 0.002f;
    static constexpr float kSettledEps = 1e-4f;
    static constexpr int kSubBlock = 32;
};

} // namespace pristine
