#pragma once

#include <cstdint>

#include "graph/DSPNode.h"

namespace pristine {

// Dither TPDF ±1 LSB 16-bit, node TERAKHIR sesudah limiter.
// Output stream app float; kuantisasi 16-bit terjadi di hilir
// (DAC CM108 / jalur sistem), jadi yang ditambahkan di sini noise
// TPDF-nya saja tanpa requantize float. Mati + settle = passthrough
// bit-exact biaya nol.
class DitherNode : public DSPNode {
public:
    void prepare(int sampleRate, int maxFrames) override;
    void reset() override;
    void process(float* left, float* right, int frames) override;
    void applyConfig(const DSPConfig& config) override;

private:
    float nextTpdf(uint32_t& state);

    bool mTarget = false;
    float mAmount = 0.0f;
    uint32_t mStateL = 0x12345678u;
    uint32_t mStateR = 0x9abcdef0u;

    static constexpr float kSmooth = 0.002f;
    static constexpr float kSettledEps = 1e-4f;
    static constexpr float kLsb16 = 1.0f / 32768.0f;
};

} // namespace pristine
