// =====================================================
// dsp/convolution/ConvolverNode.cpp
// =====================================================
//
// Convolver / impulse response loader. Lihat header untuk kontrak
// lengkap.
//
// SPDX-License-Identifier: MIT

#include "ConvolverNode.h"

#include <algorithm>
#include <cmath>
#include <cstring>

// Log Android — pola yang sama dengan HRTFNode.cpp: NDK
// mendefinisikan PRISTINE_HAVE_LIBLOG lewat CMakeLists; di luar
// build Android LOGD menjadi no-op sehingga file ini bisa
// dikompilasi di mesin host untuk pengujian.
#if defined(PRISTINE_HAVE_LIBLOG)
#include <android/log.h>
#define LOGD(...) __android_log_print(ANDROID_LOG_DEBUG, "ConvolverNode", __VA_ARGS__)
#else
#define LOGD(...) do {} while (0)
#endif

namespace pristine {

namespace {

// Setengah lebar jendela resample, dalam sampel input.
// Sama dengan HRTFNode (matematika yang sama — lihat header).
constexpr int kResampleHalfWidth = 16;

double blackmanWindow(double t) {
    // t dalam [-1, 1].
    return 0.42 - 0.5 * std::cos(M_PI * (t + 1.0))
        + 0.08 * std::cos(2.0 * M_PI * (t + 1.0));
}

double sinc(double x) {
    if (std::fabs(x) < 1e-9) {
        return 1.0;
    }
    return std::sin(M_PI * x) / (M_PI * x);
}

} // namespace

// =====================================================
// PREPARE
// =====================================================

void ConvolverNode::prepare(
    int sampleRate,
    int maxFrames
) {

    mSampleRate = sampleRate > 0 ? sampleRate : 48000;
    mMaxFrames = maxFrames > 0 ? maxFrames : 1920;

    mTmpL.assign(static_cast<size_t>(mMaxFrames), 0.0f);
    mTmpR.assign(static_cast<size_t>(mMaxFrames), 0.0f);

    {
        // Install pending di dalam prepare kedua convolver harus
        // terserialisasi terhadap publish/clear kandidat.
        std::lock_guard<std::mutex> lock(mKernelPublishMutex);
        mConvL.prepare(mSampleRate);
        mConvR.prepare(mSampleRate);
        mInstalledGeneration.store(
            mIrGeneration.load(std::memory_order_acquire),
            std::memory_order_release
        );
    }

    // Rebuild kernel dari IR asli untuk laju stream ini (ganti track
    // / reopen bisa membawa laju baru). Gagal (IR tidak muat sesudah
    // resample) = node inert: convolver tanpa kernel = passthrough,
    // bukan bisu. IR asli tetap tersimpan — laju kembali normal,
    // prepare() berikut me-rebuild lagi.
    const bool staged = stageKernelForRate(mSampleRate);
    (void)staged; // hanya dipakai LOGD (no-op di host)
    mSeenGeneration = -1;

    // Mulai dari wet 0: enable pertama selalu fade-in bersih.
    // mWetTarget TIDAK disentuh — milik applyConfig.
    mWetCurrent = 0.0f;

    LOGD(
        "prepare: rate=%d maxFrames=%d ir=%s staged=%s taps=%d",
        mSampleRate,
        mMaxFrames,
        hasIr() ? "loaded" : "none",
        staged ? "ok" : "no",
        irTapsForRate(mSampleRate)
    );
}

// =====================================================
// RESET
// =====================================================

void ConvolverNode::reset() {

    // Reset TIDAK menyentuh wet berjalan (pola ReverbNode/HRTFNode):
    // reset() dipanggil DSPGraph saat output non-finite atau ganti
    // mode — menyamakan wet ke target di sini akan memotong fade yang
    // sedang berjalan. Yang dibersihkan hanya delay line convolver.
    resetConvolvers();
}

void ConvolverNode::resetConvolvers() {
    mConvL.reset();
    mConvR.reset();
}

// =====================================================
// KANDIDAT IR — PREPARE / PUBLISH TRANSAKSIONAL
// =====================================================

int ConvolverNode::prepareIrCandidate(
    const std::vector<float>& samples,
    int sampleRateHz,
    int streamRateHz,
    PreparedIrCandidate& out
) {

    if (samples.empty() || sampleRateHz <= 0) {
        return kLoadFormatError;
    }
    for (float sample : samples) {
        if (!std::isfinite(sample)) {
            return kLoadFormatError;
        }
    }
    if (streamRateHz <= 0 || streamRateHz > 768000) {
        return kLoadRateError;
    }

    const long long outLenWide = std::llround(
        static_cast<double>(samples.size()) *
        static_cast<double>(streamRateHz) /
        static_cast<double>(sampleRateHz)
    );
    if (
        outLenWide < 1 ||
        outLenWide >
            UniformPartitionedConvolver::kMaxMultiKernelLength
    ) {
        return kLoadTooLong;
    }
    const int outLen = static_cast<int>(outLenWide);

    PreparedIrCandidate candidate;
    candidate.source = samples;
    candidate.sampleRateHz = sampleRateHz;

    std::vector<float> resampled(
        static_cast<size_t>(outLen),
        0.0f
    );
    if (sampleRateHz == streamRateHz) {
        resampled = samples;
    } else if (!resampleKernel(
            samples.data(),
            static_cast<int>(samples.size()),
            sampleRateHz,
            resampled.data(),
            outLen,
            streamRateHz
        )
    ) {
        return kLoadFormatError;
    }

    // Skala kernel diskrit antar-laju (sama seperti HRTFNode):
    // h_d[k] = dt * h(k*dt), jadi tap hasil resample sinyal harus
    // dikali inRate/outRate supaya transfer function IR sama di
    // laju stream berapa pun. Tanpa faktor ini IR yang sama di
    // stream 96 kHz berbunyi 2x (+6 dB) lebih panas daripada di
    // 48 kHz (tap 2x, nilai sama) dan mendorong limiter.
    if (sampleRateHz != streamRateHz) {
        const float rateScale =
            static_cast<float>(sampleRateHz)
            / static_cast<float>(streamRateHz);
        for (float& sample : resampled) {
            sample *= rateScale;
        }
    }

    // Kedua kanal disiapkan sampai tuntas SEBELUM publish. Kernel
    // mono yang sama dipakai L/R, tetapi tiap convolver memiliki
    // spektrumnya sendiri; kegagalan salah satu di sini berarti
    // tidak ada slot pending yang disentuh.
    if (
        !UniformPartitionedConvolver::preparePartitionedKernel(
            resampled.data(),
            outLen,
            candidate.left
        ) ||
        !UniformPartitionedConvolver::preparePartitionedKernel(
            resampled.data(),
            outLen,
            candidate.right
        )
    ) {
        return kLoadFormatError;
    }

    out = std::move(candidate);
    return kLoadOk;
}

bool ConvolverNode::publishIrCandidate(
    PreparedIrCandidate&& candidate
) {

    // Validasi kontrak kandidat SEBELUM lock/commit. Kandidat
    // produksi selalu datang dari prepareIrCandidate(), tetapi API
    // ini tidak boleh mengklaim aktif untuk kandidat kosong,
    // parsial, atau L/R yang tidak sepasang.
    if (
        candidate.source.empty() ||
        candidate.sampleRateHz <= 0 ||
        !candidate.left.isValid() ||
        !candidate.right.isValid() ||
        candidate.left.partitions != candidate.right.partitions ||
        candidate.left.length != candidate.right.length
    ) {
        return false;
    }
    for (float sample : candidate.source) {
        if (!std::isfinite(sample)) {
            return false;
        }
    }

    PreparedIrCandidate retired;
    {
        std::lock_guard<std::mutex> publishLock(
            mKernelPublishMutex
        );
        {
            std::lock_guard<std::mutex> irLock(mIrMutex);
            if (
                candidate.checkSourceGeneration &&
                candidate.expectedSourceGeneration !=
                    mIrGeneration.load(std::memory_order_acquire)
            ) {
                return false;
            }

            // Publish berpasangan selagi audio thread tidak bisa
            // memasang salah satu kanal (process hanya try-lock
            // mutex yang sama). Sesudah titik ini tidak ada
            // operasi yang bisa gagal: hanya swap vector/int dan
            // store atomic.
            const bool publishedL =
                mConvL.publishPreparedPartitionedKernel(
                    std::move(candidate.left)
                );
            const bool publishedR =
                mConvR.publishPreparedPartitionedKernel(
                    std::move(candidate.right)
                );
            if (!publishedL || !publishedR) {
                // Tidak terjangkau sesudah validasi di atas; bila
                // kontrak berubah, jangan klaim source/kernel aktif.
                mKernelActive.store(
                    false,
                    std::memory_order_release
                );
                return false;
            }

            std::swap(mIrOriginal, candidate.source);
            mIrRateHz = candidate.sampleRateHz;
            mIrGeneration.fetch_add(
                1,
                std::memory_order_acq_rel
            );
            mIrLoaded.store(true, std::memory_order_release);
            mKernelActive.store(true, std::memory_order_release);
        }
        retired = std::move(candidate);
    }
    // Buffer lama di `retired` dihancurkan di thread pemanggil,
    // sesudah mutex publish dilepas.
    return true;
}

// =====================================================
// SET IR SOURCE
// =====================================================

void ConvolverNode::setIrSource(
    const std::vector<float>& samples,
    int sampleRateHz
) {

    std::lock_guard<std::mutex> lock(mIrMutex);
    mIrOriginal = samples;
    mIrRateHz = sampleRateHz;
    mIrGeneration.fetch_add(1, std::memory_order_acq_rel);
    mIrLoaded.store(
        !samples.empty() && sampleRateHz > 0,
        std::memory_order_release
    );
    // Source baru belum tentu usable pada laju stream ini; hanya
    // stageKernelForRate() yang boleh menandai kernel aktif.
    mKernelActive.store(false, std::memory_order_release);
}

// =====================================================
// STAGE KERNEL DARI SOURCE TERSIMPAN
// =====================================================

bool ConvolverNode::stageKernelForRate(int streamRateHz) {

    std::vector<float> original;
    int originalRate = 0;
    uint64_t generation = 0;
    {
        std::lock_guard<std::mutex> lock(mIrMutex);
        generation =
            mIrGeneration.load(std::memory_order_acquire);
        if (!mIrLoaded.load(std::memory_order_acquire)) {
            original.clear();
        } else {
            original = mIrOriginal;
            originalRate = mIrRateHz;
        }
    }

    PreparedIrCandidate candidate;
    const int status = original.empty()
        ? kLoadFormatError
        : prepareIrCandidate(
              original,
              originalRate,
              streamRateHz,
              candidate
          );
    if (status != kLoadOk) {
        // Source/master dipertahankan, tetapi jangan klaim kernel
        // aktif pada laju ini dan jangan biarkan kandidat pending
        // lama terpasang belakangan. Kernel aktif lama (bila ada)
        // digerbangi mKernelActive=false di process().
        std::lock_guard<std::mutex> publishLock(
            mKernelPublishMutex
        );
        std::lock_guard<std::mutex> irLock(mIrMutex);
        if (
            generation ==
            mIrGeneration.load(std::memory_order_acquire)
        ) {
            mConvL.clearPendingKernel();
            mConvR.clearPendingKernel();
            mKernelActive.store(false, std::memory_order_release);
        }
        LOGD(
            "stageKernelForRate: rate %d gagal status %d — "
            "kernel inert, source dipertahankan",
            streamRateHz,
            status
        );
        return false;
    }

    candidate.expectedSourceGeneration = generation;
    candidate.checkSourceGeneration = true;
    return publishIrCandidate(std::move(candidate));
}

// =====================================================
// RESAMPLE KERNEL
// =====================================================

bool ConvolverNode::resampleKernel(
    const float* in,
    int inLen,
    int inRate,
    float* out,
    int outLen,
    int outRate
) {

    if (
        !in || !out
        || inLen <= 0 || outLen <= 0
        || inRate <= 0 || outRate <= 0
    ) {
        return false;
    }

    // Blackman-windowed sinc, satu jalan. fc = cutoff anti-alias
    // dalam satuan Nyquist input (downsample: fc < 1).
    const double ratio =
        static_cast<double>(inRate) / static_cast<double>(outRate);
    const double fc = std::min(
        1.0,
        static_cast<double>(outRate) / static_cast<double>(inRate)
    );
    const int A = kResampleHalfWidth;

    for (int j = 0; j < outLen; ++j) {
        const double p = static_cast<double>(j) * ratio;
        const int center = static_cast<int>(std::floor(p));
        double sum = 0.0;
        for (int k = center - A + 1; k <= center + A; ++k) {
            const double x = p - static_cast<double>(k);
            const double w = blackmanWindow(x / static_cast<double>(A));
            const double h = fc * sinc(fc * x) * w;
            const double xv =
                (k >= 0 && k < inLen)
                    ? static_cast<double>(in[k])
                    : 0.0;
            sum += xv * h;
        }
        out[j] = static_cast<float>(sum);
    }

    for (int j = 0; j < outLen; ++j) {
        if (!std::isfinite(out[j])) {
            return false;
        }
    }
    return true;
}

// =====================================================
// CLEAR IR
// =====================================================

void ConvolverNode::clearIr() {

    // Urutan lock sama dengan publish: publish -> mIrMutex.
    // Pending dibatalkan selagi audio thread tidak bisa memasang
    // pasangan kernel; kernel aktif dibiarkan untuk fade-out.
    std::lock_guard<std::mutex> publishLock(mKernelPublishMutex);
    mConvL.clearPendingKernel();
    mConvR.clearPendingKernel();

    std::lock_guard<std::mutex> lock(mIrMutex);
    mIrOriginal.clear();
    mIrRateHz = 0;
    mIrGeneration.fetch_add(1, std::memory_order_acq_rel);
    mIrLoaded.store(false, std::memory_order_release);
    mKernelActive.store(false, std::memory_order_release);
}

// =====================================================
// INFO
// =====================================================

int ConvolverNode::irTapsForRate(int streamRateHz) const {

    std::lock_guard<std::mutex> lock(mIrMutex);
    if (
        !mIrLoaded.load(std::memory_order_acquire) ||
        mIrOriginal.empty() ||
        mIrRateHz <= 0 ||
        streamRateHz <= 0
    ) {
        return 0;
    }
    return static_cast<int>(
        std::llround(
            static_cast<double>(mIrOriginal.size()) *
            static_cast<double>(streamRateHz) /
            static_cast<double>(mIrRateHz)
        )
    );
}

// =====================================================
// PROCESS
// =====================================================

void ConvolverNode::process(
    float* left,
    float* right,
    int frames
) {

    if (!left || !right || frames <= 0) {
        return;
    }

    // Pasang pasangan kernel pending SEBELUM membaca generasi di
    // bawah — kalau tidak, generasi baru terlihat satu panggilan
    // terlambat dan wet yang sudah settle ditenggelamkan lagi
    // tanpa sebab. Hanya try-lock: bila publish/clear sedang
    // berjalan, pending dipasang pada buffer berikutnya dan gate
    // generasi di bawah menenggelamkan wet buffer ini. Audio thread
    // tidak pernah menunggu FFT/resample/load.
    if (mKernelPublishMutex.try_lock()) {
        const bool installedL = mConvL.installPendingKernel();
        const bool installedR = mConvR.installPendingKernel();
        if (installedL && installedR) {
            mInstalledGeneration.store(
                mIrGeneration.load(std::memory_order_acquire),
                std::memory_order_release
            );
        }
        mKernelPublishMutex.unlock();
    }

    // Swap kernel terdeteksi (IR baru terpasang): tenggelamkan wet
    // potongan ekor kernel lama. Generasi awal -1 supaya kernel
    // pertama sesudah prepare() juga terdeteksi (wet sudah 0 dari
    // prepare(), jadi tidak ada efek samping).
    const int generation = mConvL.kernelGeneration();
    if (generation != mSeenGeneration) {
        mSeenGeneration = generation;
        mWetCurrent = 0.0f;
    }

    // Target efektif dibaca tiap buffer (bukan hanya di applyConfig):
    // clearIr() dari thread UI tidak memanggil applyConfig — tanpa
    // ini, IR yang sudah dihapus tetap berbunyi sampai ada perubahan
    // config lain. mIrLoaded/mKernelActive atomic, jadi aman
    // dibaca audio thread. Kernel inert sesudah ganti laju tidak
    // boleh berbunyi hanya karena master IR masih tersimpan.
    const bool kernelInstalled =
        mInstalledGeneration.load(std::memory_order_acquire) ==
        mIrGeneration.load(std::memory_order_acquire);
    const bool irLive =
        mIrLoaded.load(std::memory_order_acquire) &&
        mKernelActive.load(std::memory_order_acquire) &&
        kernelInstalled;
    if (
        mIrLoaded.load(std::memory_order_acquire) &&
        mKernelActive.load(std::memory_order_acquire) &&
        !kernelInstalled
    ) {
        // Kernel baru sudah dipublish tetapi belum terpasang
        // (try-lock gagal): jangan bunyikan kernel lama seolah
        // kernel baru, termasuk ekor fade-nya.
        mWetCurrent = 0.0f;
    }
    const float target =
        (mEnabledTarget && irLive)
            ? std::clamp(mWetMixTarget, 0.0f, 1.0f)
            : 0.0f;

    // Wet settle di 0: passthrough bit-exact, biaya NOL. (Pola yang
    // sama dengan ReverbNode preset 0 / HRTFNode wet 0.)
    if (
        target <= kSettledEps
        && mWetCurrent <= kSettledEps
        && !(mEnabledTarget && irLive)
    ) {
        return;
    }
    // Enabled + IR hidup + mix 0: convolver tetap diproses supaya
    // ekornya mutakhir saat mix dinaikkan (bukan ekor basi).

    int offset = 0;
    int remaining = frames;
    while (remaining > 0) {
        const int n = std::min(remaining, mMaxFrames);

        // Kedua convolver menunda tepat satu blok (sama) — hasil
        // penjumlahannya tetap selaras waktu. Tanpa kernel (belum
        // ada IR / rebuild gagal): process() convolver = passthrough,
        // jadi campuran di bawah = dry apa adanya.
        // Auto-install per kanal dimatikan: pasangan pending hanya
        // dipasang bersama di awal process() node ini.
        mConvL.process(left + offset, mTmpL.data(), n, false);
        mConvR.process(right + offset, mTmpR.data(), n, false);

        for (int i = 0; i < n; ++i) {
            // Haluskan wet one-pole (pola GainNode/ReverbNode/HRTFNode):
            // toggle tidak mengklik. Di dalam ambang, snap persis.
            if (std::fabs(target - mWetCurrent) > kSettledEps) {
                mWetCurrent +=
                    (target - mWetCurrent) * kSmooth;
            } else {
                mWetCurrent = target;
            }

            const float dryL = left[offset + i];
            const float dryR = right[offset + i];

            left[offset + i] =
                dryL * (1.0f - mWetCurrent) +
                mTmpL[static_cast<size_t>(i)] * mWetCurrent;
            right[offset + i] =
                dryR * (1.0f - mWetCurrent) +
                mTmpR[static_cast<size_t>(i)] * mWetCurrent;
        }

        offset += n;
        remaining -= n;
    }
}

// =====================================================
// APPLY CONFIG
// =====================================================

void ConvolverNode::applyConfig(
    const DSPConfig& config
) {

    // SENGAJA TIDAK memakai setEnabled(): graph melewatkan node
    // yang disabled, sehingga fade-out tidak mungkin terjadi
    // (potong keras = klik). Node selalu dikunjungi graph; yang
    // diatur hanya target wet — early-return di process() yang
    // memberi passthrough bit-exact saat settle di 0.
    const bool target = config.convolverEnabled;
    mWetMixTarget = std::clamp(config.convolverWetMix, 0.0f, 1.0f);
    if (target != mEnabledTarget) {
        if (target) {
            // OFF -> ON: bersihkan state convolver dulu (pola
            // ReverbNode 0 -> preset / HRTFNode OFF -> ON) — ekor
            // basi dari pemakaian sebelumnya tidak boleh meledak
            // keluar.
            resetConvolvers();
        }
        mEnabledTarget = target;
    }
}

} // namespace pristine
