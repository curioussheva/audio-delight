// =====================================================
// dsp/DSPChain.cpp
// Final Production-Oriented Version
// =====================================================

#include "DSPChain.h"

#include "ChannelUtilityNode.h"
#include "DitherNode.h"
#include "LoudnessNode.h"
#include "convolution/IRLoader.h"
#include "dynamics/CompressorNode.h"
#include "dynamics/LimiterNode.h"
#include "filters/FilterNode.h"
#include "headphone/CrossfeedProcessor.h"
#include "headphone/HeadphoneCorrectionNode.h"
#include "hrtf/HRTFNode.h"
#include "spatial/StereoWidenerNode.h"
#include "tone/EQNode.h"
#include "tone/GainNode.h"
#include "tone/ReverbNode.h"

#include <cmath>

namespace pristine {

// =====================================================
// PREPARE
// =====================================================

void DSPChain::prepare(
    int sampleRate,
    int maxFrames
) {

    // Rebuild graph tidak boleh balapan dengan load/clear/info IR:
    // buildGraph menghancurkan node lama dan membaca master copy.
    // Mutex ini tidak pernah diambil process() audio thread;
    // lifecycle stream tetap yang memastikan prepare tidak jalan
    // bersamaan dengan render graph lama.
    std::lock_guard<std::mutex> lock(mConvolverMutex);

    mPrepared = false;
    mSampleRate = sampleRate;
    mMaxFrames = maxFrames;

    // =========================================
    // BUILD DSP GRAPH
    // =========================================

    buildGraph();

    // =========================================
    // PREPARE GRAPH
    // =========================================

    mGraph.prepare(
        sampleRate,
        maxFrames
    );

    mPrepared = true;
}

// =====================================================
// RESET
// =====================================================

void DSPChain::reset() {

    mGraph.reset();
}

// =====================================================
// APPLY CONFIG
// =====================================================

void DSPChain::applyConfig(
    const DSPConfig& config
) {

    mConfig = config;

    mGraph.applyConfig(
        config
    );
}

// =====================================================
// PROCESS
// =====================================================

void DSPChain::process(
    float* left,
    float* right,
    int frames
) {

    if (!mPrepared) {
        return;
    }

    if (!mConfig.enabled) {
        return;
    }

    mGraph.process(
        left,
        right,
        frames
    );
}

// =====================================================
// CONVOLVER — IMPULSE RESPONSE (2026-11-20)
// =====================================================

int DSPChain::loadConvolverIr(
    const std::string& path
) {

    // Parse + validasi format/peak di LUAR mutex: file bisa besar
    // dan prepare/reopen/info tidak perlu menunggu baca disk.
    WavIrData data;
    const IrLoadStatus status =
        IRLoader::loadWavMono(path, data);
    if (status != IrLoadStatus::Ok) {
        return static_cast<int>(status);
    }

    std::lock_guard<std::mutex> lock(mConvolverMutex);

    // Graph sudah pernah di-prepare tetapi node convolver tidak
    // ada (addNode gagal): kandidat tidak bisa menjadi kernel
    // aktif pada graph ini. Tolak tanpa commit, jangan klaim Ok.
    if (mPrepared && !mConvolver) {
        return ConvolverNode::kLoadFormatError;
    }

    // Siapkan kandidat L/R penuh pada laju stream SAAT INI sebelum
    // menyentuh master copy, source node, atau slot pending.
    // Terlalu panjang sesudah resample / resample gagal / FFT
    // gagal = status jujur + IR lama utuh.
    ConvolverNode::PreparedIrCandidate candidate;
    const int candidateStatus =
        ConvolverNode::prepareIrCandidate(
            data.samples,
            data.sampleRateHz,
            mSampleRate,
            candidate
        );
    if (candidateStatus != ConvolverNode::kLoadOk) {
        return candidateStatus;
    }

    // Publish ke node hidup dulu. Sesudah publish berhasil, commit
    // master copy hanya swap vector + tulis int/bool (noexcept),
    // jadi tidak ada jendela metadata baru dengan kernel lama.
    // Bila belum ada node (preload sebelum prepare pertama),
    // kandidat yang sudah terbukti muat pada laju yang diketahui
    // dibuang dan master copy saja yang di-commit; buildGraph +
    // prepare berikutnya yang men-stage kernelnya.
    if (mConvolver &&
        !mConvolver->publishIrCandidate(std::move(candidate))) {
        return ConvolverNode::kLoadFormatError;
    }

    std::swap(mIrOriginal, data.samples);
    mIrRateHz = data.sampleRateHz;
    mIrLoaded = true;
    return ConvolverNode::kLoadOk;
}

void DSPChain::clearConvolverIr() {

    std::lock_guard<std::mutex> lock(mConvolverMutex);

    // Node dulu (batalkan pending + loaded/active false), baru
    // master copy. Info menunggu mutex yang sama, jadi snapshot
    // tidak pernah melihat separuh clear.
    if (mConvolver) {
        mConvolver->clearIr();
    }
    mIrOriginal.clear();
    mIrRateHz = 0;
    mIrLoaded = false;
}

DSPChain::ConvolverIrInfo DSPChain::convolverIrInfo() const {

    std::lock_guard<std::mutex> lock(mConvolverMutex);

    ConvolverIrInfo info;
    info.loaded = mIrLoaded;
    info.sampleRateHz = mIrLoaded ? mIrRateHz : 0;
    if (
        !mIrLoaded ||
        mIrOriginal.empty() ||
        mIrRateHz <= 0 ||
        mSampleRate <= 0
    ) {
        return info;
    }

    const long long tapsWide = std::llround(
        static_cast<double>(mIrOriginal.size()) *
        static_cast<double>(mSampleRate) /
        static_cast<double>(mIrRateHz)
    );
    const bool fits =
        tapsWide >= 1 &&
        tapsWide <=
            UniformPartitionedConvolver::kMaxMultiKernelLength;

    // Node hidup adalah sumber kebenaran kernel aktif. Sebelum
    // prepare pertama belum ada kernel fisik, jadi active berarti
    // kandidat terbukti muat pada laju yang diketahui saat load.
    // Graph prepared tanpa node tidak pernah active.
    info.active =
        fits &&
        (mConvolver
            ? mConvolver->kernelActive()
            : !mPrepared);
    if (!info.active) {
        return info;
    }

    info.taps = static_cast<int>(tapsWide);
    info.durationMs = static_cast<int>(
        std::llround(
            static_cast<double>(info.taps) * 1000.0 /
            static_cast<double>(mSampleRate)
        )
    );
    return info;
}

// =====================================================
// BUILD GRAPH
// =====================================================

void DSPChain::buildGraph() {

    // =========================================
    // CLEAR OLD GRAPH
    // =========================================

    // Pointer live di-nol-kan SEBELUM node lama dihancurkan;
    // diisi lagi saat node convolver baru ditambahkan di bawah.
    // (Seluruh buildGraph berjalan di bawah mConvolverMutex dari
    // prepare(), jadi load/clear/info tidak bisa melihat pointer
    // ini di tengah rebuild.)
    mConvolver = nullptr;
    mGraph.clear();

    // =========================================
    // HEADPHONE CORRECTION STAGE
    // =========================================
    //
    // 🔥 FASE D (2026-10-10): diletakkan SEBELUM EQNode.
    //
    // Koreksi headphone = netralisasi alat; EQ user = selera. Urutan ini sama
    // dengan AutoEQ + Equalizer APO. Kalau dibalik, setiap kali ganti
    // headphone, tuning user harus diulang dari nol.
    //
    // Node ini melewati buffer tanpa perubahan kalau koreksi dimatikan atau
    // belum ada preset terpasang (lihat applyConfig).

    // Utilitas kanal awal (swap/invert/delay) sebelum koreksi.
    mGraph.addNode(
        std::make_unique<ChannelUtilityNode>(
            ChannelUtilityNode::Stage::Early
        )
    );

    mGraph.addNode(
        std::make_unique<
            HeadphoneCorrectionNode
        >()
    );

    // FILTER HP/LP (2026-12-02): sesudah koreksi headphone,
    // sebelum EQ user — buang rumble/desisi dulu, baru bentuk nada.
    mGraph.addNode(
        std::make_unique<FilterNode>()
    );

    // =========================================
    // TONE STAGE
    // =========================================

    mGraph.addNode(
        std::make_unique<EQNode>()
    );

    // LOUDNESS (2026-12-02): sesudah EQ, sebelum widener.
    mGraph.addNode(
        std::make_unique<LoudnessNode>()
    );

    // =========================================
    // SPATIAL STAGE
    // =========================================

    mGraph.addNode(
        std::make_unique<
            StereoWidenerNode
        >()
    );

    // =========================================
    // REVERB STAGE (2026-11-19)
    // =========================================
    //
    // Freeverb (Schroeder-Moorer) sesudah widener, sebelum gain +
    // limiter. Urutan ini disengaja:
    //   - Sesudah widener: ekor reverb ikut mendapat lebar stereo
    //     (widener melebarkan sinyal kering; reverb yang ditaruh
    //     sebelumnya akan terdengar sempit di tengah).
    //   - Sebelum gain: master gain mengatur level AKHIR termasuk
    //     ekor — slider gain 0 benar-benar membisukan segalanya.
    //   - Sebelum limiter: limiter menangkap puncak campuran
    //     kering+basah (reverb bisa menaikkan puncak sesaat).
    // Preset 0 = node passthrough bit-exact (biaya NOL sesudah fade),
    // jadi rantai tanpa reverb berperilaku persis seperti sebelumnya.

    mGraph.addNode(
        std::make_unique<
            ReverbNode
        >()
    );

    // =========================================
    // CONVOLVER STAGE — IMPULSE RESPONSE (2026-11-20)
    // =========================================
    //
    // IR .wav pilihan user (concert hall, tube amp, karakter
    // headphone — ala convolver ViPER4Android) sesudah reverb,
    // sebelum HRTF. Urutan ini disengaja:
    //   - Sesudah reverb: IR *adalah* ruangnya — menaruh convolver
    //     sebelum reverb berarti ekor Freeverb menimpa ruang IR;
    //     sesudah reverb, IR membentuk ruang AKHIR dari seluruh mix
    //     (kering + widener + ekor reverb). Memakai keduanya
    //     bersamaan = dua ruang bertumpuk; biasanya pakai salah satu.
    //   - Sebelum HRTF: ekor IR ikut ter-spatialisasi sebagai
    //     virtual speaker — alasan yang sama persis dengan HRTF
    //     sesudah reverb. Kalau convolver duduk sesudah HRTF, sinyal
    //     binaural yang sudah jadi dikonvolusi lagi dengan IR mono
    //     (ruang di atas ruang yang sudah ter-spatialisasi).
    //   - Sebelum gain: master gain mengatur level AKHIR termasuk
    //     IR; slider gain 0 tetap membisukan segalanya.
    //   - Sebelum limiter: limiter menangkap puncak campuran
    //     kering+IR (IR panas bisa menaikkan puncak sesaat).
    // Toggle OFF / belum ada IR = node passthrough bit-exact
    // (biaya NOL sesudah fade), jadi rantai tanpa convolver
    // berperilaku persis seperti sebelumnya. Bit-perfect tidak
    // tersentuh: node hanya hidup di DSPChain (processDSP),
    // processBitPerfect() no-op.

    {
        auto convolver =
            std::make_unique<ConvolverNode>();
        ConvolverNode* raw = convolver.get();
        if (mGraph.addNode(std::move(convolver))) {
            mConvolver = raw;

            // IR yang sudah dimuat sebelum graph ini dibangun (load
            // sebelum engine start / sesudah prepare sebelumnya)
            // diserahkan ke node segar — node me-rebuild kernel di
            // prepare() untuk laju stream saat itu.
            if (mIrLoaded) {
                mConvolver->setIrSource(mIrOriginal, mIrRateHz);
            }
        }
    }

    // =========================================
    // CROSSFEED STAGE (2026-12-01)
    // =========================================
    //
    // Bocoran L<->R lewat delay 0,3 ms + low-pass 700 Hz (ala
    // Meier) sesudah convolver, sebelum HRTF. Urutan ini disengaja:
    //   - Sesudah widener: crossfeed menyempitkan image — kalau
    //     duduk SEBELUM widener, widener (mid/side) akan melebarkan
    //     lagi hasil crossfeed; duduk sesudahnya, efeknya berlaku
    //     untuk mix yang sudah dilebarkan.
    //   - Sesudah reverb + convolver: ekor ruang ikut di-crossfeed
    //     (seluruh mix yang terdengar jadi "speaker"), bukan hanya
    //     sinyal kering — kalau sebelum reverb, ekor yang
    //     ter-dekorelasi mengembalikan lebar di bagian basah.
    //   - Sebelum HRTF: HRTF merender virtual speaker dari mix yang
    //     sudah di-crossfeed; kalau duduk SESUDAH HRTF, bocoran
    //     silang akan mengaburkan cue interaural (ITD/ILD) HRIR.
    //     Crossfeed + HRTF bersamaan = kumulatif (image makin
    //     sempit + ter-spatialisasi) — user memilih satu atau
    //     keduanya, satu perubahan per waktu (A/B).
    //   - Sebelum gain: master gain mengatur level AKHIR termasuk
    //     crossfeed; slider gain 0 tetap membisukan segalanya.
    //   - Sebelum limiter: limiter menangkap puncak campuran.
    // Strength 0 = node passthrough bit-exact (biaya NOL sesudah
    // fade), jadi rantai tanpa crossfeed berperilaku persis seperti
    // sebelumnya. Bit-perfect tidak tersentuh: node hanya hidup di
    // DSPChain (processDSP), processBitPerfect() no-op.

    mGraph.addNode(
        std::make_unique<
            dsp::CrossfeedProcessor
        >()
    );

    // =========================================
    // HRTF STAGE (2026-11-19)
    // =========================================
    //
    // Virtual speaker ±30° (HRIR KEMAR, SADIE II DFC) sesudah reverb,
    // sebelum gain + limiter. Urutan ini disengaja (keputusan user):
    //   - Sesudah widener: HRTF me-render mix yang sudah dilebarkan
    //     (keduanya komplementer, bukan pilihan).
    //   - Sesudah reverb: ekor reverb ikut ter-spatialisasi — kalau
    //     HRTF duduk sebelum reverb, sinyal kering di luar kepala
    //     sementara ekornya tetap stereo di dalam kepala.
    //   - Sebelum gain: master gain mengatur level AKHIR termasuk
    //     trim HRIR (+0,39 dB); slider gain 0 tetap membisukan
    //     segalanya.
    //   - Sebelum limiter: limiter menangkap puncak campuran (dua
    //     virtual speaker bisa menaikkan puncak sesaat).
    // Toggle OFF = node passthrough bit-exact (biaya NOL sesudah
    // fade), jadi rantai tanpa HRTF berperilaku persis seperti
    // sebelumnya. Bit-perfect tidak tersentuh: node hanya hidup di
    // DSPChain (processDSP), processBitPerfect() no-op.

    mGraph.addNode(
        std::make_unique<
            HRTFNode
        >()
    );

    // MONO DOWNMIX (2026-12-02): sesudah HRTF, sebelum gain —
    // hasil akhir benar-benar mono.
    mGraph.addNode(
        std::make_unique<ChannelUtilityNode>(
            ChannelUtilityNode::Stage::Late
        )
    );

    // =========================================
    // GAIN STAGE
    // =========================================

    mGraph.addNode(
        std::make_unique<
            GainNode
        >()
    );

    // KOMPRESOR (2026-12-02): sesudah gain, sebelum limiter.
    mGraph.addNode(
        std::make_unique<CompressorNode>()
    );

    // =========================================
    // DYNAMICS STAGE
    // =========================================

    mGraph.addNode(
        std::make_unique<
            LimiterNode
        >()
    );

    // DITHER (2026-12-02): tahap terakhir sesudah limiter.
    mGraph.addNode(
        std::make_unique<DitherNode>()
    );
}

} // namespace pristine