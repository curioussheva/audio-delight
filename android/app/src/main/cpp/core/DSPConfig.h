// =====================================================
// core/DSPConfig.h
// =====================================================

#pragma once

#include <array>

#include "AudioTypes.h"

namespace pristine {

// =====================================================
// DSP CONFIG
// Shared realtime-safe DSP parameter block
// =====================================================

struct DSPConfig {

    // =============================================
    // GLOBAL
    // =============================================

    bool enabled = true;

    bool limiterEnabled = true;

    ProcessingMode mode =
        ProcessingMode::DSP;

    // =============================================
    // OUTPUT
    // =============================================

    float masterGain =
        1.0f;

    float balance =
        0.0f;

    float stereoWidth =
        1.0f;

    // =============================================
    // EQUALIZER
    // =============================================

    std::array<float, 10> eqGain = {
        0.0f,
        0.0f,
        0.0f,
        0.0f,
        0.0f,
        0.0f,
        0.0f,
        0.0f,
        0.0f,
        0.0f
    };

    float bassBoost =
        0.0f;

    // =============================================
    // REVERB (2026-11-19)
    // =============================================
    //
    // Preset Android PresetReverb 0..6 (0 = Off). Daftar preset sama
    // dengan ReverbDropdown / REVERB_PRESET_MAP di JS; pemetaan ke
    // parameter filter ada di ReverbParams::fromPreset() (dsp/tone/
    // ReverbNode.h). Node membaca field ini lewat applyConfig.

    int reverbPreset =
        0;

    // =============================================
    // HRTF (2026-11-19)
    // =============================================
    //
    // Virtual speaker ±30° (HRTFNode, sesudah reverb, sebelum gain).
    // Toggle sendiri, DI LUAR preset EQ (keputusan user): preset
    // adalah kurva nada, tidak boleh diam-diam menghidupkan efek
    // spasial yang hanya bekerja di headphone.

    bool hrtfEnabled =
        false;

    // =============================================
    // CONVOLVER (2026-11-20)
    // =============================================
    //
    // Impulse response loader (ConvolverNode, sesudah reverb, sebelum
    // HRTF — lihat DSPChain::buildGraph). Toggle sendiri, DI LUAR
    // preset EQ (keputusan yang sama dengan HRTF): preset adalah
    // kurva nada, tidak boleh diam-diam menghidupkan efek ruang.
    // IR-nya sendiri TIDAK di sini (terlalu besar) — ia tinggal di
    // DSPChain dan dimuat lewat loadConvolverIr().
    //
    // Catatan nama: field `convolverEnabled` PERNAH ada di struct ini
    // dan dihapus 2026-11-10 karena tidak pernah dibaca (komentar lama
    // di bawah menyebutnya). Field ini BUKAN yang lama dihidupkan
    // kembali tanpa arti — sekarang ia DIBACA ConvolverNode::
    // applyConfig, jadi penghapusan lama itu tidak berlaku lagi.

    bool convolverEnabled =
        false;

    // =============================================
    // CROSSFEED (2026-12-01)
    // =============================================
    //
    // Bocoran L<->R lewat delay 0,3 ms + low-pass 700 Hz
    // (CrossfeedProcessor, sesudah convolver, sebelum HRTF — lihat
    // DSPChain::buildGraph). Strength 0..1, 0 = mati = passthrough
    // bit-exact. Toggle sendiri, DI LUAR preset EQ (keputusan yang
    // sama dengan HRTF): preset adalah kurva nada, tidak boleh
    // diam-diam menghidupkan efek spasial yang hanya bermakna di
    // headphone — di speaker crossfeed hanya menyempitkan stereo.

    float crossfeedStrength =
        0.0f;

    float highPassHz =
        0.0f;

    float lowPassHz =
        20000.0f;

    bool monoEnabled =
        false;

    bool swapChannelsEnabled =
        false;

    bool invertLeftEnabled =
        false;

    bool invertRightEnabled =
        false;

    float leftDelayMs =
        0.0f;

    float rightDelayMs =
        0.0f;

    bool ditherEnabled =
        false;

    float loudnessStrength =
        0.0f;

    bool compressorEnabled =
        false;

    float compressorThresholdDb =
        -18.0f;

    float compressorRatio =
        4.0f;

    float compressorAttackMs =
        10.0f;

    float compressorReleaseMs =
        200.0f;

    float compressorKneeDb =
        6.0f;

    float compressorMakeupDb =
        0.0f;

    float convolverWetMix =
        1.0f;

    // (Field immersiveEnabled/solfeggioFreq/brainwaveFreq/resonanceIntensity/
    // dihapus 2026-11-10: tidak pernah dibaca — ImmersiveStage
    // membaca parameter langsung dari DSPParameters, bukan lewat DSPConfig.
    // Lihat dspConfigEquals yang memang sengaja tidak membandingkannya.)

    // =============================================
    // HEADPHONE CORRECTION
    // =============================================
    //
    // 🔥 FASE D (2026-10-10): preset hasil parse ikut di sini supaya node
    // `HeadphoneCorrectionNode` bisa menerapkannya lewat jalur `applyConfig()`
    // yang sama dengan node lain — tanpa jalur samping.

    bool headphoneCorrectionEnabled =
        false;

    HeadphonePresetData headphonePreset;

    // =============================================
    // RESET
    // =============================================

    void reset() {

        enabled = true;

        limiterEnabled = true;

        mode =
            ProcessingMode::DSP;

        masterGain = 1.0f;
        balance = 0.0f;
        stereoWidth = 1.0f;

        eqGain.fill(0.0f);

        bassBoost = 0.0f;

        reverbPreset = 0;

        hrtfEnabled = false;

        convolverEnabled = false;

        crossfeedStrength = 0.0f;

        highPassHz = 0.0f;

        lowPassHz = 20000.0f;

        monoEnabled = false;

        swapChannelsEnabled = false;

        invertLeftEnabled = false;

        invertRightEnabled = false;

        leftDelayMs = 0.0f;

        rightDelayMs = 0.0f;

        ditherEnabled = false;

        loudnessStrength = 0.0f;

        compressorEnabled = false;

        compressorThresholdDb = -18.0f;

        compressorRatio = 4.0f;

        compressorAttackMs = 10.0f;

        compressorReleaseMs = 200.0f;

        compressorKneeDb = 6.0f;

        compressorMakeupDb = 0.0f;

        convolverWetMix = 1.0f;

        headphoneCorrectionEnabled =
            false;

        headphonePreset =
            HeadphonePresetData{};
    }
};

} // namespace pristine