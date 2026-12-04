#pragma once

#include "../graph/DSPNode.h"
#include "HighPassFilter.h"
#include "LowPassFilter.h"

namespace pristine {

// High/low-pass Butterworth Q=0,707 sesudah koreksi headphone,
// sebelum EQ user. HP 0 Hz = mati; LP >=20 kHz = mati. Keduanya
// mati + fade settle = passthrough bit-exact biaya nol. Cutoff
// dihaluskan log-domain per subblok dan wet/dry per sampel supaya
// slider/toggle tidak mengklik atau zipper.
class FilterNode : public DSPNode {
public:
    void prepare(int sampleRate, int maxFrames) override;
    void reset() override;
    void process(float* left, float* right, int frames) override;
    void applyConfig(const DSPConfig& config) override;

private:
    void updateCoefficients();

    HighPassFilter mHighPassL;
    HighPassFilter mHighPassR;
    LowPassFilter mLowPassL;
    LowPassFilter mLowPassR;

    int mSampleRate = 48000;
    float mTargetHighPassHz = 0.0f;
    float mTargetLowPassHz = 20000.0f;
    float mCurrentHighPassHz = 100.0f;
    float mCurrentLowPassHz = 20000.0f;
    float mHighPassAmount = 0.0f;
    float mLowPassAmount = 0.0f;
    // R3-OPT-2: cutoff terakhir yang koefisiennya sudah didesain.
    // updateCoefficients() melewati redesign bila current tidak
    // berubah dari nilai ini. -1 = belum didesain / laju berubah
    // (prepare menginvalidasi, karena koefisien tergantung laju).
    float mDesignedHighPassHz = -1.0f;
    float mDesignedLowPassHz = -1.0f;

    static constexpr float kSmooth = 0.002f;
    static constexpr float kSettledEps = 1e-4f;
    static constexpr int kSubBlock = 32;
};

} // namespace pristine
