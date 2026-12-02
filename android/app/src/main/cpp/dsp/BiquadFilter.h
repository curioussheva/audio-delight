#pragma once

namespace pristine {

// =====================================================
// BIQUAD COEFFICIENTS
// =====================================================

struct BiquadCoefficients {
    double b0 = 1.0;
    double b1 = 0.0;
    double b2 = 0.0;
    double a1 = 0.0;
    double a2 = 0.0;
};

// =====================================================
// BIQUAD FILTER
// Direct Form II Transposed
// RBJ Audio EQ Cookbook coefficients
// =====================================================

class BiquadFilter {
public:

    // =============================================
    // COEFFICIENTS
    // =============================================

    void setCoefficients(
        const BiquadCoefficients& c
    );

    [[nodiscard]]
    const BiquadCoefficients&
    getCoefficients() const;

    // =============================================
    // FILTER DESIGN
    // =============================================

    // B13-K2: mengembalikan false bila parameter ditolak (sample rate
    // tak valid atau freq/Q/gainDb tak hingga) — koefisien lama
    // dipertahankan. Bila lolos, parameter di-clamp (freq [1, 0.49*sr],
    // Q [0.1, 20], gain [-40, +40] dB) lalu koefisien dihitung.
    bool setPeakingEQ(
        float freq,
        float Q,
        float gainDb,
        float sampleRate
    );

    bool setLowShelf(
        float freq,
        float Q,
        float gainDb,
        float sampleRate
    );

    // 🔥 FIX (2026-10-10): high shelf — cerminan `setLowShelf` (RBJ cookbook).
    //
    // Sebelumnya tidak ada, padahal `dsp/filters/ToneControl.h:33` sudah
    // memanggilnya sejak lama. Karena `ToneControl` nol pemanggil, badan member
    // non-template yang didefinisikan in-class tidak pernah di-emit → error
    // kompilasi laten, tidak terlihat sampai kelas itu benar-benar dipakai.
    //
    // Dibutuhkan preset AutoEQ/Squiglink: tipe `HSC` (high shelf) hampir selalu
    // ada. Lihat docs/HEADPHONE_CORRECTION.md §8.1.
    //
    // B13-K2: `Q` di sini adalah Q (bentuk alpha = sin(w0)/(2*Q), sama
    // seperti peaking/low shelf dan seperti yang dipakai AutoEQ) — BUKAN
    // slope S RBJ. Bentuk S lama dihapus karena sqrt-nya bisa negatif
    // → NaN (mis. Q=2/+30 dB, Q=4/+15 dB).
    bool setHighShelf(
        float freq,
        float Q,
        float gainDb,
        float sampleRate
    );

    // Bandpass RBJ (constant 0 dB peak gain) — untuk SolfeggioResonator
    // (I1-double). Validasi + clamp sama seperti setter lain (designOk);
    // koefisien + state double (B13-K2-double). Q tetap 4.0 di pemakai.
    bool setBandpass(
        float freq,
        float Q,
        float sampleRate
    );

    // High/low-pass RBJ (2026-12-02). Wrapper HighPassFilter /
    // LowPassFilter sudah memanggil kedua method ini sejak lama,
    // tetapi deklarasi + definisinya belum ada (stub laten: baru
    // gagal kompilasi saat wrapper benar-benar dipakai).
    bool setHighPass(
        float freq,
        float Q,
        float sampleRate
    );

    bool setLowPass(
        float freq,
        float Q,
        float sampleRate
    );

    // =============================================
    // PROCESS
    // =============================================

    // B13-K2-double: state + koefisien double — presisi filter bass di
    // laju tinggi (mis. 30 Hz @192 kHz, cos(w0) ~1: float mengkuantisasi
    // koefisien, double tidak). Input/output tetap float (jalur audio).
    inline float process(
        float x
    ) noexcept {

        const double xd = x;

        const double y =
            coeffs.b0 * xd + z1;

        z1 =
            coeffs.b1 * xd -
            coeffs.a1 * y +
            z2;

        z2 =
            coeffs.b2 * xd -
            coeffs.a2 * y;

        return static_cast<float>(y);
    }

    // =============================================
    // RESET
    // =============================================

    inline void reset() noexcept {
        z1 = 0.0;
        z2 = 0.0;
    }

private:

    BiquadCoefficients coeffs;

    double z1 = 0.0;
    double z2 = 0.0;
};

} // namespace pristine
