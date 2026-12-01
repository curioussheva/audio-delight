// =====================================================
// dsp/headphone/CrossfeedProcessor.h
// =====================================================
//
// Crossfeed headphone (2026-12-01) — ala Meier/Linkwitz: bocoran
// kanal kiri -> kanan (dan sebaliknya) lewat delay pendek + low-pass
// satu-pole, supaya headphone tidak terlalu "di dalam kepala"
// (mendekati dengar speaker: telinga kiri ikut mendengar speaker
// kanan, tertunda + teredam frekuensi tinggi).
//
// ALGORITMA (Meier-style, parameter terdokumentasi):
//   Jalur silang per kanal: lawan -> delay 0,3 ms -> low-pass
//   satu-pole fc 700 Hz -> campur.
//     delay 0,3 ms ~ ITD speaker ±30° (r/c * (θ + sin θ), r ≈ 8,75 cm).
//     fc 700 Hz ~ head-shadow: frekuensi tinggi lebih terhalang kepala.
//   L_out = direct * L + cross * LP(delay(R))
//   R_out = direct * R + cross * LP(delay(L))
//     cross  = 0,5 * strength        (0..0,5)
//     direct = 1 - 0,25 * strength   (kompensasi: konten mono naik
//       maks +1,9 dB di strength 1, bukan +3,5 dB tanpa kompensasi;
//       limiter 0,98 tetap jaring pengaman terakhir).
//   strength 0..1 (0 = mati).
//
// KOREKSI ATAS VERSI LAMA: process() lama HANYA blend sederhana
// (campur L/R tanpa delay dan tanpa low-pass; mPrevL/mPrevR tidak
// dipakai) — itu BUKAN crossfeed, dan kelas ini 0 pemakai di pipeline
// (stub terkompilasi — pola berbahaya menurut repo AGENTS.md).
// Versi ini menggantikannya dengan crossfeed yang benar + wiring ke
// rantai (DSPChain, sesudah ConvolverNode, sebelum HRTFNode).
//
// RANTAI: sesudah ConvolverNode, sebelum HRTFNode (keputusan 2026-12-01):
//   - Sesudah widener/reverb/convolver: penyempitan crossfeed berlaku
//     untuk mix AKHIR — kalau duduk sebelum widener, widener (mid/side)
//     akan melebarkan lagi hasil crossfeed; kalau sebelum reverb,
//     ekor reverb yang ter-dekorelasi akan mengembalikan lebar di
//     bagian basah. Duduk di ujung tahap spasial menjaga efeknya utuh.
//   - Sebelum HRTF: HRTF merender virtual speaker dari mix yang sudah
//     di-crossfeed; kalau duduk SESUDAH HRTF, bocoran silang akan
//     mengaburkan cue interaural (ITD/ILD) HRIR. Crossfeed + HRTF
//     bersamaan = kumulatif (image makin sempit + ter-spatialisasi);
//     user memilih satu atau keduanya, satu perubahan per waktu (A/B).
//   - Sebelum gain: master gain mengatur level AKHIR termasuk crossfeed.
//   - Sebelum limiter: limiter menangkap puncak campuran.
//
// KONTRAK (pola HRTFNode):
//   - Node SELALU enabled di graph; applyConfig hanya mengatur target
//     strength. Alasannya: graph melewatkan node yang disabled,
//     sehingga fade-out tidak mungkin terjadi (potong keras = klik).
//     Dengan pola ini perubahan strength dihaluskan one-pole ~10 ms.
//   - Strength settle di 0 -> process() langsung return: passthrough
//     bit-exact, biaya NOL — sama seperti HRTFNode wet 0.
//   - OFF -> ON: delay line + state low-pass dibersihkan dulu (ekor
//     basi dari pemakaian sebelumnya tidak boleh meledak keluar).
//   - Bit-perfect: node hanya hidup di DSPChain (processDSP);
//     processBitPerfect() no-op dan fast path melewatkan
//     updateParameters() — bypass struktural, bukan flag.
//
// SPDX-License-Identifier: MIT

#pragma once

#include <cstdint>
#include <vector>

#include "../graph/DSPNode.h"

namespace pristine { namespace dsp {

class CrossfeedProcessor : public DSPNode {
public:
    void prepare(
        int sampleRate,
        int maxFrames
    ) override;

    void reset() override;

    void process(
        float* left,
        float* right,
        int frames
    ) override;

    void applyConfig(
        const DSPConfig& config
    ) override;

    // Untuk host test / diagnostik.
    void setStrength(float strength); // 0..1
    inline float strengthCurrent() const { return mStrengthCurrent; }
    inline float strengthTarget() const { return mStrengthTarget; }
    inline int delaySamples() const { return mDelaySamples; }

private:
    // Delay jalur silang: 0,3 ms (~ITD speaker ±30°).
    static constexpr float kDelayMs = 0.3f;
    // Low-pass satu-pole jalur silang: 700 Hz (head-shadow).
    static constexpr float kLowPassHz = 700.0f;
    // Buffer delay melingkar: 0,3 ms muat sampai ~426 kHz.
    static constexpr int kDelayBufferSize = 128;

    // Sama dengan HRTFNode / GainNode / ReverbNode (~10 ms @48 kHz).
    static constexpr float kSmooth = 0.002f;
    static constexpr float kSettledEps = 1e-4f;

    void clearDelayAndFilter();

    int mSampleRate = 48000;
    int mDelaySamples = 0;
    float mLpAlpha = 0.0f;

    // Delay line melingkar per kanal (menyimpan input mentah).
    std::vector<float> mDelayL;
    std::vector<float> mDelayR;
    int mDelayWrite = 0;

    // State low-pass satu-pole jalur silang: mLpFromL = LP(delayed L)
    // (tujuan: kanal kanan), mLpFromR = LP(delayed R) (tujuan: kiri).
    float mLpFromL = 0.0f;
    float mLpFromR = 0.0f;

    float mStrengthTarget = 0.0f;
    float mStrengthCurrent = 0.0f;
};

}} // namespace
