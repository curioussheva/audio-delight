// =====================================================
// scripts/test_convolver.cpp
// =====================================================
//
// Uji convolver / impulse response loader (2026-11-20):
//   [1] UniformPartitionedConvolver multi-partisi vs konvolusi
//       langsung (IR 1000 tap, chunk 1..1920, latensi 1 blok).
//   [2] Jalur satu-partisi (HRTF) tidak berubah.
//   [3] Live swap kernel saat audio jalan (generation bump).
//   [4] IRLoader: WAV mono16 / stereo24 / float-NaN / garbage /
//       missing / sunyi / laju / terlalu panjang.
//   [5] ConvolverNode: bypass bit-exact (tanpa IR, toggle OFF,
//       IR dihapus), IR identitas = tunda 1 blok, resample.
//   [6] DSPChain: convolver idle = rantai tak berubah; load IR via
//       chain (status + info tap/durasi); load gagal transaksional
//       (IR/kernel lama utuh); preload + IR inert sesudah ganti laju.
//   [7] Konkuren: load/clear/info vs prepare/rebuild, dan publish
//       pasangan kernel vs process (L/R tidak pernah beda kernel).
//   [8] HRTF laju tinggi (96/192 kHz multi-partisi) + gain wet
//       antar-laju; gain IR convolver antar-laju stream.
//   [9] R3-OPT-2: Filter/Loudness settle (snap + cache koefisien)
//       tidak mengubah bunyi sesudah settle.
//
// Bangun & jalankan:
//   g++ -std=c++17 -O2 -pthread -I android/app/src/main/cpp \
//     scripts/test_convolver.cpp \
//     android/app/src/main/cpp/dsp/convolution/UniformPartitionedConvolver.cpp \
//     android/app/src/main/cpp/dsp/convolution/ConvolverNode.cpp \
//     android/app/src/main/cpp/dsp/convolution/IRLoader.cpp \
//     android/app/src/main/cpp/fft/FFTPlan.cpp \
//     android/app/src/main/cpp/dsp/DSPChain.cpp \
//     android/app/src/main/cpp/dsp/graph/DSPGraph.cpp \
//     android/app/src/main/cpp/dsp/tone/EQNode.cpp \
//     android/app/src/main/cpp/dsp/tone/GainNode.cpp \
//     android/app/src/main/cpp/dsp/tone/ReverbNode.cpp \
//     android/app/src/main/cpp/dsp/hrtf/HRTFNode.cpp \
//     android/app/src/main/cpp/dsp/spatial/StereoWidenerNode.cpp \
//     android/app/src/main/cpp/dsp/dynamics/LimiterNode.cpp \
//     android/app/src/main/cpp/dsp/EQProcessor.cpp \
//     android/app/src/main/cpp/dsp/BiquadFilter.cpp \
//     android/app/src/main/cpp/dsp/headphone/HeadphoneCorrectionNode.cpp \
//     android/app/src/main/cpp/dsp/BiquadCascade.cpp \
//     android/app/src/main/cpp/dsp/ChannelUtilityNode.cpp \
//     android/app/src/main/cpp/dsp/filters/FilterNode.cpp \
//     android/app/src/main/cpp/dsp/LoudnessNode.cpp \
//     android/app/src/main/cpp/dsp/headphone/CrossfeedProcessor.cpp \
//     android/app/src/main/cpp/dsp/dynamics/CompressorNode.cpp \
//     android/app/src/main/cpp/dsp/DitherNode.cpp \
//     -o "$TMPDIR/test_convolver" && "$TMPDIR/test_convolver"

#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <thread>
#include <vector>

#include "core/DSPConfig.h"
#include "dsp/DSPChain.h"
#include "dsp/convolution/ConvolverNode.h"
#include "dsp/convolution/IRLoader.h"
#include "dsp/convolution/UniformPartitionedConvolver.h"
#include "dsp/hrtf/HRTFNode.h"
#include "dsp/filters/FilterNode.h"
#include "dsp/LoudnessNode.h"

using namespace pristine;

static int gPass = 0;
static int gFail = 0;

static void check(const char* what, bool ok) {
    std::printf("  [%s] %s\n", ok ? "PASS" : "FAIL", what);
    if (ok) gPass++; else gFail++;
}

static bool nearly(float a, float b, float tol = 1e-4f) {
    return std::fabs(a - b) <= tol;
}

static unsigned gRandState = 12345;
static float frand() {
    gRandState = gRandState * 1664525u + 1013904223u;
    return ((gRandState >> 8) & 0xFFFFFF) / 8388608.0f - 1.0f;
}

// Konvolusi langsung (referensi): out[n] = sum in[n-k]*ir[k].
static std::vector<float> directConv(
    const std::vector<float>& in,
    const std::vector<float>& ir
) {
    std::vector<float> out(in.size(), 0.0f);
    for (size_t n = 0; n < in.size(); ++n) {
        for (size_t k = 0; k < ir.size() && k <= n; ++k) {
            out[n] += in[n - k] * ir[k];
        }
    }
    return out;
}

// =====================================================
// [1] Multi-partisi vs konvolusi langsung
// =====================================================
static void testMultiPartition() {
    std::printf("\n[1] Multi-partisi vs konvolusi langsung\n");

    std::vector<float> ir(1000);
    for (auto& v : ir) v = frand() * 0.5f;
    std::vector<float> in(5000);
    for (auto& v : in) v = frand();
    const std::vector<float> ref = directConv(in, ir);

    UniformPartitionedConvolver conv;
    conv.prepare(48000);
    check("setKernelPartitioned(1000 tap) ok",
          conv.setKernelPartitioned(ir.data(), 1000));

    // Streaming dengan chunk aneh (ala Oboe): 1, 7, 256, 333, 1920...
    std::vector<float> out(5000, 0.0f);
    int pos = 0;
    const int sizes[] = {1, 7, 256, 333, 1920, 5, 1000, 1278};
    int si = 0;
    while (pos < 5000) {
        int n = sizes[si++ % 8];
        if (pos + n > 5000) n = 5000 - pos;
        conv.process(in.data() + pos, out.data() + pos, n);
        pos += n;
    }

    // Latensi tepat 1 blok: out[n] == ref[n-256]; 256 pertama nol.
    float maxErr = 0.0f;
    for (int n = 256; n < 5000; ++n) {
        maxErr = std::max(maxErr, std::fabs(out[n] - ref[n - 256]));
    }
    float maxHead = 0.0f;
    for (int n = 0; n < 256; ++n) {
        maxHead = std::max(maxHead, std::fabs(out[n]));
    }
    check("4 partisi terpasang", conv.numPartitions() == 4);
    check("output = ref tertunda 256 (err < 1e-3)",
          maxErr < 1e-3f);
    check("256 sampel pertama = 0 (latensi 1 blok)",
          maxHead < 1e-6f);

    // Batas: 98305 tap ditolak, 98304 diterima.
    std::vector<float> tooLong(
        UniformPartitionedConvolver::kMaxMultiKernelLength + 1, 0.0f);
    check("kernel 98305 tap ditolak",
          !conv.setKernelPartitioned(
              tooLong.data(),
              (int)tooLong.size()));
    check("kernel lama dipertahankan sesudah tolak",
          conv.numPartitions() == 4);
}

// =====================================================
// [2] Satu partisi (jalur HRTF) tidak berubah
// =====================================================
static void testSinglePartition() {
    std::printf("\n[2] Satu partisi (jalur HRTF)\n");

    std::vector<float> ir(200);
    for (auto& v : ir) v = frand() * 0.5f;
    std::vector<float> in(2000);
    for (auto& v : in) v = frand();
    const std::vector<float> ref = directConv(in, ir);

    UniformPartitionedConvolver conv;
    conv.prepare(48000);
    check("setKernel(200 tap) ok",
          conv.setKernel(ir.data(), 200));
    std::vector<float> out(2000, 0.0f);
    conv.process(in.data(), out.data(), 2000);
    float maxErr = 0.0f;
    for (int n = 256; n < 2000; ++n) {
        maxErr = std::max(maxErr, std::fabs(out[n] - ref[n - 256]));
    }
    check("1 partisi, output = ref tertunda 256 (err < 1e-3)",
          conv.numPartitions() == 1 && maxErr < 1e-3f);

    // Tanpa kernel = passthrough (tidak membisukan audio).
    UniformPartitionedConvolver empty;
    empty.prepare(48000);
    std::vector<float> outEmpty(512, 0.0f);
    empty.process(in.data(), outEmpty.data(), 512);
    bool identical = true;
    for (int i = 0; i < 512; ++i) {
        if (outEmpty[i] != in[i]) identical = false;
    }
    check("tanpa kernel = passthrough bit-exact", identical);
}

// =====================================================
// [3] Live swap kernel
// =====================================================
static void testLiveSwap() {
    std::printf("\n[3] Live swap kernel\n");

    std::vector<float> irA(512, 0.0f);
    irA[0] = 0.5f; // identitas × 0,5
    UniformPartitionedConvolver conv;
    conv.prepare(48000);
    check("kernel A terpasang",
          conv.setKernelPartitioned(irA.data(), 512));

    std::vector<float> in(3000, 0.0f);
    in[0] = 1.0f; // impuls
    std::vector<float> out(3000, 0.0f);
    conv.process(in.data(), out.data(), 3000);
    check("impuls A keluar di 256 × 0,5",
          nearly(out[256], 0.5f, 1e-4f));

    // Stage kernel B saat audio "jalan", lalu proses lagi.
    std::vector<float> irB(512, 0.0f);
    irB[0] = 1.0f; // identitas × 1
    const int genBefore = conv.kernelGeneration();
    check("kernel B di-stage",
          conv.setKernelPartitioned(irB.data(), 512));
    std::vector<float> in2(3000, 0.0f);
    in2[0] = 1.0f;
    std::vector<float> out2(3000, 0.0f);
    conv.process(in2.data(), out2.data(), 3000);
    check("generasi naik 1 saat swap",
          conv.kernelGeneration() == genBefore + 1);
    check("impuls B keluar di 256 × 1,0",
          nearly(out2[256], 1.0f, 1e-4f));
}

// =====================================================
// [4] IRLoader
// =====================================================
static void w16(std::vector<uint8_t>& b, uint16_t v) {
    b.push_back(v & 0xFF);
    b.push_back((v >> 8) & 0xFF);
}
static void w32(std::vector<uint8_t>& b, uint32_t v) {
    b.push_back(v & 0xFF);
    b.push_back((v >> 8) & 0xFF);
    b.push_back((v >> 16) & 0xFF);
    b.push_back((v >> 24) & 0xFF);
}
static void tag(std::vector<uint8_t>& b, const char* t) {
    for (int i = 0; i < 4; ++i) b.push_back((uint8_t)t[i]);
}
static std::vector<uint8_t> makeWav(
    int format, int ch, int rate, int bits,
    const std::vector<uint8_t>& data,
    bool withJunkChunk = false
) {
    std::vector<uint8_t> b;
    tag(b, "RIFF");
    const size_t sizePos = b.size();
    w32(b, 0);
    tag(b, "WAVE");
    if (withJunkChunk) {
        tag(b, "LIST");
        w32(b, 5);
        b.push_back('a'); b.push_back('b'); b.push_back('c');
        b.push_back('d'); b.push_back('e'); b.push_back(0);
    }
    tag(b, "fmt ");
    w32(b, 16);
    w16(b, (uint16_t)format);
    w16(b, (uint16_t)ch);
    w32(b, (uint32_t)rate);
    w32(b, (uint32_t)(rate * ch * bits / 8));
    w16(b, (uint16_t)(ch * bits / 8));
    w16(b, (uint16_t)bits);
    tag(b, "data");
    w32(b, (uint32_t)data.size());
    b.insert(b.end(), data.begin(), data.end());
    const uint32_t riffSize = (uint32_t)(b.size() - 8);
    b[sizePos] = riffSize & 0xFF;
    b[sizePos + 1] = (riffSize >> 8) & 0xFF;
    b[sizePos + 2] = (riffSize >> 16) & 0xFF;
    b[sizePos + 3] = (riffSize >> 24) & 0xFF;
    return b;
}
static bool writeFile(const char* path, const std::vector<uint8_t>& b) {
    FILE* f = std::fopen(path, "wb");
    if (!f) return false;
    std::fwrite(b.data(), 1, b.size(), f);
    std::fclose(f);
    return true;
}

static void testIRLoader() {
    std::printf("\n[4] IRLoader\n");
    WavIrData out;

    // Mono 16-bit 44,1 kHz (+ chunk junk ganjil sebelum fmt).
    {
        std::vector<uint8_t> d;
        auto s16 = [&](int16_t v) { w16(d, (uint16_t)v); };
        s16(0); s16(16384); s16(-16384); s16(32767);
        check("tulis mono16",
              writeFile("/tmp/pristine-test-ir-mono16.wav",
                        makeWav(1, 1, 44100, 16, d, true)));
        check("mono16 Ok",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-mono16.wav",
                                    out) == IrLoadStatus::Ok);
        check("mono16 rate + jumlah",
              out.sampleRateHz == 44100 && out.samples.size() == 4);
        check("mono16 +0,5 / -0,5",
              nearly(out.samples[1], 0.5f, 1e-6f) &&
              nearly(out.samples[2], -0.5f, 1e-6f));
    }
    // Stereo 24-bit: mix (L+R)/2.
    {
        std::vector<uint8_t> d;
        auto s24 = [&](int32_t v) {
            d.push_back(v & 0xFF);
            d.push_back((v >> 8) & 0xFF);
            d.push_back((v >> 16) & 0xFF);
        };
        s24(4194304); s24(-4194304);
        s24(8388607); s24(8388607);
        writeFile("/tmp/pristine-test-ir-st24.wav",
                  makeWav(1, 2, 48000, 24, d));
        check("stereo24 Ok + mix mono",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-st24.wav",
                                    out) == IrLoadStatus::Ok &&
              out.samples.size() == 2 &&
              nearly(out.samples[0], 0.0f, 1e-6f) &&
              nearly(out.samples[1], 1.0f, 1e-5f));
    }
    // Float NaN, garbage, missing, sunyi, laju, terlalu panjang.
    {
        std::vector<uint8_t> d;
        const float nan = std::nanf("");
        uint32_t bits = 0;
        std::memcpy(&bits, &nan, 4);
        w32(d, bits);
        writeFile("/tmp/pristine-test-ir-nan.wav",
                  makeWav(3, 1, 48000, 32, d));
        check("float NaN -> FormatError",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-nan.wav",
                                    out) == IrLoadStatus::FormatError);
        std::vector<uint8_t> g(100, 0x41);
        writeFile("/tmp/pristine-test-ir-garbage.wav", g);
        check("garbage -> FormatError",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-garbage.wav",
                                    out) == IrLoadStatus::FormatError);
        check("missing -> FileError",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-nope.wav",
                                    out) == IrLoadStatus::FileError);
        std::vector<uint8_t> z(8, 0);
        writeFile("/tmp/pristine-test-ir-zero.wav",
                  makeWav(1, 1, 48000, 16, z));
        check("all-zero -> Silent",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-zero.wav",
                                    out) == IrLoadStatus::Silent);
        std::vector<uint8_t> r;
        w16(r, 1000);
        writeFile("/tmp/pristine-test-ir-rate.wav",
                  makeWav(1, 1, 4000, 16, r));
        check("rate 4000 -> RateError",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-rate.wav",
                                    out) == IrLoadStatus::RateError);
        std::vector<uint8_t> big(11 * 8000 * 2, 0);
        big[0] = 1;
        writeFile("/tmp/pristine-test-ir-long.wav",
                  makeWav(1, 1, 8000, 16, big));
        check("11 detik -> TooLong",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-long.wav",
                                    out) == IrLoadStatus::TooLong);
    }
    // Batas peak float: tepat 16x diterima, di atasnya TooHot.
    // Stereo finite raksasa searah juga TooHot (jumlah mix bisa
    // overflow), bukan lolos sebagai kernel poison.
    {
        auto f32 = [](std::vector<uint8_t>& d, float v) {
            uint32_t bits = 0;
            std::memcpy(&bits, &v, 4);
            w32(d, bits);
        };
        std::vector<uint8_t> atLimit;
        f32(atLimit, IRLoader::kMaxPeakAmplitude);
        writeFile("/tmp/pristine-test-ir-peak16.wav",
                  makeWav(3, 1, 48000, 32, atLimit));
        check("float peak tepat 16x -> Ok",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-peak16.wav",
                                    out) == IrLoadStatus::Ok &&
              out.samples.size() == 1 &&
              out.samples[0] == IRLoader::kMaxPeakAmplitude);

        std::vector<uint8_t> hot;
        f32(hot, 1.0e30f);
        writeFile("/tmp/pristine-test-ir-toohot.wav",
                  makeWav(3, 1, 48000, 32, hot));
        check("float peak 1e30 -> TooHot",
              IRLoader::loadWavMono("/tmp/pristine-test-ir-toohot.wav",
                                    out) == IrLoadStatus::TooHot);

        std::vector<uint8_t> hotStereo;
        f32(hotStereo, 1.0e30f);
        f32(hotStereo, 1.0e30f);
        writeFile("/tmp/pristine-test-ir-toohot-stereo.wav",
                  makeWav(3, 2, 48000, 32, hotStereo));
        check("stereo float raksasa searah -> TooHot",
              IRLoader::loadWavMono(
                  "/tmp/pristine-test-ir-toohot-stereo.wav",
                  out) == IrLoadStatus::TooHot);

        std::vector<uint8_t> justHot;
        f32(justHot, -16.1f);
        writeFile("/tmp/pristine-test-ir-justhot.wav",
                  makeWav(3, 1, 48000, 32, justHot));
        check("float peak -16,1 -> TooHot",
              IRLoader::loadWavMono(
                  "/tmp/pristine-test-ir-justhot.wav",
                  out) == IrLoadStatus::TooHot);

        std::vector<uint8_t> oneSideHot;
        f32(oneSideHot, 33.0f);
        f32(oneSideHot, 0.0f);
        writeFile("/tmp/pristine-test-ir-onesidehot.wav",
                  makeWav(3, 2, 48000, 32, oneSideHot));
        check("stereo satu sisi 33 (mono 16,5) -> TooHot",
              IRLoader::loadWavMono(
                  "/tmp/pristine-test-ir-onesidehot.wav",
                  out) == IrLoadStatus::TooHot);
    }
}

// =====================================================
// [5] ConvolverNode
// =====================================================
static void testConvolverNode() {
    std::printf("\n[5] ConvolverNode\n");

    DSPConfig config;
    config.enabled = true;
    config.convolverEnabled = true;

    // Tanpa IR + enabled = passthrough bit-exact (impuls di n=0).
    {
        ConvolverNode node;
        node.prepare(48000, 1920);
        node.applyConfig(config);
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 1.0f; r[0] = 1.0f;
        node.process(l.data(), r.data(), 1024);
        check("tanpa IR + enabled = passthrough (impuls di 0)",
              l[0] == 1.0f && r[0] == 1.0f && l[256] == 0.0f);
    }

    // IR identitas + enabled: impuls keluar tertunda 1 blok (256)
    // sesudah wet settle (dorong 5000 nol dulu supaya fade ~10 ms
    // selesai: wet -> 1).
    {
        ConvolverNode node;
        node.prepare(48000, 1920);
        const std::vector<float> ir = {1.0f};
        node.setIrSource(ir, 48000);
        node.prepare(48000, 1920);
        node.applyConfig(config);
        std::vector<float> zl(5000, 0.0f), zr(5000, 0.0f);
        node.process(zl.data(), zr.data(), 5000);
        check("wet settle ke 1 sesudah fade",
              node.wetCurrent() > 0.99f);
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 1.0f; r[0] = 1.0f;
        node.process(l.data(), r.data(), 1024);
        // l[0] tidak persis 0: wet asimtotik (~0,99995 sesudah 5000
        // sampel) masih melewatkan dry ~4,5e-05 — itu fade, bukan
        // bocor; toleransi 1e-3.
        check("IR identitas: impuls keluar di 256",
              nearly(l[256], 1.0f, 1e-3f) &&
              nearly(r[256], 1.0f, 1e-3f) && l[0] < 1e-3f);
    }

    // Toggle OFF dengan IR terpasang = passthrough bit-exact.
    {
        ConvolverNode node;
        node.prepare(48000, 1920);
        const std::vector<float> ir = {1.0f};
        node.setIrSource(ir, 48000);
        node.prepare(48000, 1920);
        DSPConfig off = config;
        off.convolverEnabled = false;
        node.applyConfig(off);
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 1.0f; r[0] = 1.0f;
        node.process(l.data(), r.data(), 1024);
        check("toggle OFF + IR = passthrough bit-exact",
              l[0] == 1.0f && r[0] == 1.0f && l[256] == 0.0f);
    }

    // Clear IR saat enabled = kembali passthrough (fade-out, lalu
    // bit-exact: dorong cukup banyak nol supaya wet settle ke 0).
    {
        ConvolverNode node;
        node.prepare(48000, 1920);
        const std::vector<float> ir = {1.0f};
        node.setIrSource(ir, 48000);
        node.prepare(48000, 1920);
        node.applyConfig(config);
        std::vector<float> zl(5000, 0.0f), zr(5000, 0.0f);
        node.process(zl.data(), zr.data(), 5000);
        node.clearIr();
        node.process(zl.data(), zr.data(), 5000);
        check("clear IR -> wet kembali 0",
              node.wetCurrent() < 1e-3f);
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 1.0f; r[0] = 1.0f;
        node.process(l.data(), r.data(), 1024);
        check("sesudah clear = passthrough bit-exact",
              l[0] == 1.0f && r[0] == 1.0f && l[256] == 0.0f);
    }

    // Kandidat transaksional: prepare kandidat gagal / belum
    // publish tidak mengubah kernel lama; publish mengganti L/R
    // bersama.
    {
        ConvolverNode node;
        node.prepare(48000, 1920);
        const std::vector<float> ir = {1.0f};
        node.setIrSource(ir, 48000);
        node.prepare(48000, 1920);
        node.applyConfig(config);
        std::vector<float> zl(5000, 0.0f), zr(5000, 0.0f);
        node.process(zl.data(), zr.data(), 5000);

        ConvolverNode::PreparedIrCandidate bad;
        const std::vector<float> tooLong(
            UniformPartitionedConvolver::kMaxMultiKernelLength + 1,
            0.0f);
        check("kandidat terlalu panjang -> TooLong",
              ConvolverNode::prepareIrCandidate(
                  tooLong, 48000, 48000, bad) ==
                  ConvolverNode::kLoadTooLong);

        ConvolverNode::PreparedIrCandidate half;
        const std::vector<float> halfIr = {0.5f};
        check("kandidat 0,5 disiapkan tanpa publish",
              ConvolverNode::prepareIrCandidate(
                  halfIr, 48000, 48000, half) ==
                  ConvolverNode::kLoadOk);

        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 1.0f; r[0] = 1.0f;
        node.process(l.data(), r.data(), 1024);
        check("sebelum publish kernel lama L/R utuh",
              nearly(l[256], 1.0f, 1e-3f) &&
              nearly(r[256], 1.0f, 1e-3f));

        check("publish kandidat L/R berhasil",
              node.publishIrCandidate(std::move(half)));
        node.process(zl.data(), zr.data(), 5000);
        std::fill(l.begin(), l.end(), 0.0f);
        std::fill(r.begin(), r.end(), 0.0f);
        l[0] = 1.0f; r[0] = 1.0f;
        node.process(l.data(), r.data(), 1024);
        check("sesudah publish kernel baru L/R sama",
              nearly(l[256], 0.5f, 1e-3f) &&
              nearly(r[256], 0.5f, 1e-3f));

        ConvolverNode::PreparedIrCandidate invalid;
        check("kandidat kosong ditolak publish",
              !node.publishIrCandidate(std::move(invalid)) &&
              node.hasIr() && node.kernelActive());

        ConvolverNode::PreparedIrCandidate partial;
        check("kandidat parsial disiapkan untuk uji publish",
              ConvolverNode::prepareIrCandidate(
                  halfIr, 48000, 48000, partial) ==
                  ConvolverNode::kLoadOk);
        partial.right =
            UniformPartitionedConvolver::PreparedPartitionedKernel{};
        check("kandidat R invalid ditolak publish",
              !node.publishIrCandidate(std::move(partial)) &&
              node.hasIr() && node.kernelActive());

        ConvolverNode::PreparedIrCandidate stale;
        check("kandidat generasi basi disiapkan untuk uji publish",
              ConvolverNode::prepareIrCandidate(
                  ir, 48000, 48000, stale) ==
                  ConvolverNode::kLoadOk);
        stale.expectedSourceGeneration = 999999;
        stale.checkSourceGeneration = true;
        check("kandidat generasi basi ditolak publish",
              !node.publishIrCandidate(std::move(stale)) &&
              node.hasIr() && node.kernelActive());
    }

    // Node yang sama menjadi inert sesudah laju naik: kernel lama
    // tidak boleh berbunyi; laju kembali normal mengaktifkan lagi.
    {
        ConvolverNode node;
        node.prepare(48000, 1920);
        std::vector<float> ir(48000, 0.0f);
        ir[0] = 1.0f;
        node.setIrSource(ir, 48000);
        node.prepare(48000, 1920);
        node.applyConfig(config);
        std::vector<float> zl(5000, 0.0f), zr(5000, 0.0f);
        node.process(zl.data(), zr.data(), 5000);
        check("node IR 1 dtk aktif @48k",
              node.hasIr() && node.kernelActive());

        node.prepare(192000, 1920);
        check("node sama inert @192k, source dipertahankan",
              node.hasIr() && !node.kernelActive());
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 0.5f; r[0] = 0.5f;
        node.process(l.data(), r.data(), 1024);
        check("node inert = passthrough, kernel lama diam",
              l[0] == 0.5f && r[0] == 0.5f &&
              l[256] == 0.0f && r[256] == 0.0f);

        node.prepare(48000, 1920);
        check("node aktif lagi @48k",
              node.hasIr() && node.kernelActive());
    }

    // Resample: IR 2205 tap @22050 Hz -> 4800 tap @48 kHz.
    {
        ConvolverNode node;
        node.prepare(48000, 1920);
        const std::vector<float> ir(2205, 0.0f);
        node.setIrSource(ir, 22050);
        check("taps 22050->48000 = 4800",
              node.irTapsForRate(48000) == 4800);
        check("taps 22050->44100 = 4410",
              node.irTapsForRate(44100) == 4410);
    }
}

// =====================================================
// [6] DSPChain
// =====================================================
static void testDSPChain() {
    std::printf("\n[6] DSPChain\n");

    // Convolver idle (tanpa IR) = rantai tak berubah (bit-exact).
    {
        DSPChain chain;
        chain.prepare(48000, 1920);
        DSPConfig config;
        config.enabled = true;
        config.convolverEnabled = true;
        chain.applyConfig(config);
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        // Impuls 0,5 (bukan 1,0): limiter ambang 0,98 akan
        // melembutkan impuls 1,0 — itu tugas limiter, bukan convolver.
        l[0] = 0.5f; r[0] = 0.5f;
        chain.process(l.data(), r.data(), 1024);
        check("chain tanpa IR + enabled = bit-exact",
              l[0] == 0.5f && r[0] == 0.5f && l[256] == 0.0f);
        check("chain tanpa IR: loaded=false",
              !chain.convolverIrLoaded());
    }

    // Load IR identitas via chain: status + info.
    {
        std::vector<uint8_t> d;
        w16(d, 32767); // satu tap ~1,0
        writeFile("/tmp/pristine-test-ir-id.wav",
                  makeWav(1, 1, 48000, 16, d));
        DSPChain chain;
        chain.prepare(48000, 1920);
        const int status =
            chain.loadConvolverIr("/tmp/pristine-test-ir-id.wav");
        check("chain load IR identitas -> Ok",
              status == ConvolverNode::kLoadOk);
        check("chain info: loaded + 48k + 1 tap + 0 ms",
              chain.convolverIrLoaded() &&
              chain.convolverIrSampleRateHz() == 48000 &&
              chain.convolverIrTaps() == 1 &&
              chain.convolverIrDurationMs() == 0);

        // IR terlalu panjang sesudah resample (2,5 dtk @48k = 120000
        // tap > 98304) ditolak DAN IR lama dipertahankan.
        std::vector<uint8_t> big(120000 * 2, 0);
        big[0] = 1;
        writeFile("/tmp/pristine-test-ir-25s.wav",
                  makeWav(1, 1, 48000, 16, big));
        const int statusLong =
            chain.loadConvolverIr("/tmp/pristine-test-ir-25s.wav");
        check("IR 2,5 dtk -> TooLong",
              statusLong == ConvolverNode::kLoadTooLong);
        check("IR lama dipertahankan sesudah tolak",
              chain.convolverIrLoaded() &&
              chain.convolverIrTaps() == 1);

        // File garbage -> FormatError, IR lama tetap.
        const int statusBad = chain.loadConvolverIr(
            "/tmp/pristine-test-ir-garbage.wav");
        check("garbage -> FormatError, IR lama tetap",
              statusBad == ConvolverNode::kLoadFormatError &&
              chain.convolverIrLoaded());

        // TooHot juga transaksional: metadata snapshot dan kernel
        // L/R lama tetap berbunyi sesudah load gagal.
        DSPConfig config;
        config.enabled = true;
        config.convolverEnabled = true;
        chain.applyConfig(config);
        std::vector<float> zl(5000, 0.0f), zr(5000, 0.0f);
        chain.process(zl.data(), zr.data(), 5000);
        const int statusHot = chain.loadConvolverIr(
            "/tmp/pristine-test-ir-toohot.wav");
        const auto infoAfterHot = chain.convolverIrInfo();
        check("TooHot -> status jujur, snapshot lama utuh",
              statusHot == ConvolverNode::kLoadTooHot &&
              infoAfterHot.loaded && infoAfterHot.active &&
              infoAfterHot.sampleRateHz == 48000 &&
              infoAfterHot.taps == 1);
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 0.5f; r[0] = 0.5f;
        chain.process(l.data(), r.data(), 1024);
        check("sesudah TooHot kernel lama L/R tetap sama",
              nearly(l[256], 0.5f, 1e-3f) &&
              nearly(r[256], 0.5f, 1e-3f) &&
              l[0] < 1e-3f && r[0] < 1e-3f);

        // Clear.
        chain.clearConvolverIr();
        const auto infoAfterClear = chain.convolverIrInfo();
        check("clear -> snapshot loaded/active false, taps=0",
              !infoAfterClear.loaded && !infoAfterClear.active &&
              infoAfterClear.sampleRateHz == 0 &&
              infoAfterClear.taps == 0 &&
              infoAfterClear.durationMs == 0);
    }

    // IR 44,1 kHz 1 detik via chain @48k: taps ~48000, durasi 1000 ms.
    {
        std::vector<uint8_t> d(44100 * 2, 0);
        d[0] = 1;
        writeFile("/tmp/pristine-test-ir-1s441.wav",
                  makeWav(1, 1, 44100, 16, d));
        DSPChain chain;
        chain.prepare(48000, 1920);
        check("chain load IR 44,1k 1 dtk -> Ok",
              chain.loadConvolverIr(
                  "/tmp/pristine-test-ir-1s441.wav") ==
              ConvolverNode::kLoadOk);
        check("chain info: 48000 tap, 1000 ms",
              chain.convolverIrTaps() == 48000 &&
              chain.convolverIrDurationMs() == 1000);
    }

    // Preload sebelum prepare pertama: kandidat divalidasi pada
    // laju yang diketahui, master di-commit, lalu prepare men-stage
    // kernel fisiknya.
    {
        DSPChain chain;
        check("preload sebelum prepare -> Ok",
              chain.loadConvolverIr(
                  "/tmp/pristine-test-ir-id.wav") ==
              ConvolverNode::kLoadOk);
        const auto preloadInfo = chain.convolverIrInfo();
        check("preload info loaded/active prospektif, 1 tap",
              preloadInfo.loaded && preloadInfo.active &&
              preloadInfo.taps == 1);
        chain.prepare(48000, 1920);
        const auto preparedInfo = chain.convolverIrInfo();
        check("sesudah prepare kernel preload aktif",
              preparedInfo.loaded && preparedInfo.active &&
              preparedInfo.taps == 1);
    }

    // Clear sesudah load tetapi sebelum pending terpasang:
    // kandidat yang dihapus tidak boleh muncul di process berikut.
    {
        DSPChain chain;
        chain.prepare(48000, 1920);
        chain.loadConvolverIr("/tmp/pristine-test-ir-id.wav");
        chain.clearConvolverIr();
        DSPConfig config;
        config.enabled = true;
        config.convolverEnabled = true;
        chain.applyConfig(config);
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 0.5f; r[0] = 0.5f;
        chain.process(l.data(), r.data(), 1024);
        const auto info = chain.convolverIrInfo();
        check("clear sebelum install = passthrough + info kosong",
              l[0] == 0.5f && r[0] == 0.5f &&
              l[256] == 0.0f && r[256] == 0.0f &&
              !info.loaded && !info.active && info.taps == 0);
    }

    // Ganti laju membuat IR tersimpan inert: loaded tetap true
    // (master dipertahankan), active=false + taps/durasi 0, audio
    // passthrough. Laju kembali normal -> kernel aktif lagi.
    {
        std::vector<uint8_t> d(48000 * 2, 0);
        d[0] = 1;
        writeFile("/tmp/pristine-test-ir-1s48.wav",
                  makeWav(1, 1, 48000, 16, d));
        DSPChain chain;
        chain.prepare(48000, 1920);
        check("load IR 1 dtk @48k -> Ok",
              chain.loadConvolverIr(
                  "/tmp/pristine-test-ir-1s48.wav") ==
              ConvolverNode::kLoadOk);

        chain.prepare(192000, 1920);
        const auto inertInfo = chain.convolverIrInfo();
        check("prepare 192k: loaded tapi inert, taps=0",
              inertInfo.loaded && !inertInfo.active &&
              inertInfo.sampleRateHz == 48000 &&
              inertInfo.taps == 0 &&
              inertInfo.durationMs == 0);

        DSPConfig config;
        config.enabled = true;
        config.convolverEnabled = true;
        chain.applyConfig(config);
        std::vector<float> l(1024, 0.0f), r(1024, 0.0f);
        l[0] = 0.5f; r[0] = 0.5f;
        chain.process(l.data(), r.data(), 1024);
        check("IR inert @192k = passthrough, bukan kernel lama",
              l[0] == 0.5f && r[0] == 0.5f &&
              l[256] == 0.0f && r[256] == 0.0f);

        chain.prepare(48000, 1920);
        const auto activeInfo = chain.convolverIrInfo();
        check("prepare kembali 48k: kernel aktif lagi",
              activeInfo.loaded && activeInfo.active &&
              activeInfo.taps == 48000 &&
              activeInfo.durationMs == 1000);
    }
}

// =====================================================
// [7] Konkuren — serialisasi lifecycle + publish pasangan
// =====================================================
static bool infoInvariant(const DSPChain::ConvolverIrInfo& info) {
    if (!info.loaded) {
        return !info.active && info.sampleRateHz == 0 &&
            info.taps == 0 && info.durationMs == 0;
    }
    if (info.sampleRateHz != 48000) {
        return false;
    }
    if (!info.active) {
        return info.taps == 0 && info.durationMs == 0;
    }
    return info.taps == 1 || info.taps == 2;
}

static void testConcurrency() {
    std::printf("\n[7] Konkuren\n");

    // IR A: 1 tap identitas. IR B: 2 tap, tap pertama 0,5.
    std::vector<uint8_t> a;
    w16(a, 32767);
    writeFile("/tmp/pristine-test-ir-conc-a.wav",
              makeWav(1, 1, 48000, 16, a));
    std::vector<uint8_t> b;
    w16(b, 16384);
    w16(b, 0);
    writeFile("/tmp/pristine-test-ir-conc-b.wav",
              makeWav(1, 1, 48000, 16, b));

    // Load/clear/info bersamaan dengan prepare/rebuild berulang.
    // Process SENGAJA tidak ikut di bagian ini: lifecycle stream
    // produksi menghentikan render sebelum prepare/reopen; yang
    // dibuktikan di sini adalah serialisasi IR vs rebuild.
    {
        DSPChain chain;
        chain.prepare(48000, 1920);
        chain.loadConvolverIr("/tmp/pristine-test-ir-conc-a.wav");

        std::atomic<bool> start{false};
        std::atomic<bool> ok{true};
        auto waitStart = [&start]() {
            while (!start.load(std::memory_order_acquire)) {
                std::this_thread::yield();
            }
        };

        std::thread prepareThread([&]() {
            waitStart();
            for (int i = 0; i < 120; ++i) {
                chain.prepare(i % 2 ? 44100 : 48000, 1920);
            }
        });
        std::thread loadThread([&]() {
            waitStart();
            for (int i = 0; i < 240; ++i) {
                if (i % 3 == 0) {
                    chain.clearConvolverIr();
                } else {
                    const int status = chain.loadConvolverIr(
                        i % 3 == 1
                            ? "/tmp/pristine-test-ir-conc-a.wav"
                            : "/tmp/pristine-test-ir-conc-b.wav");
                    if (status != ConvolverNode::kLoadOk) {
                        ok.store(false, std::memory_order_release);
                    }
                }
                if (!infoInvariant(chain.convolverIrInfo())) {
                    ok.store(false, std::memory_order_release);
                }
            }
        });
        std::thread infoThread([&]() {
            waitStart();
            for (int i = 0; i < 1000; ++i) {
                if (!infoInvariant(chain.convolverIrInfo())) {
                    ok.store(false, std::memory_order_release);
                }
            }
        });

        start.store(true, std::memory_order_release);
        prepareThread.join();
        loadThread.join();
        infoThread.join();

        chain.prepare(48000, 1920);
        const int status =
            chain.loadConvolverIr("/tmp/pristine-test-ir-conc-a.wav");
        const auto info = chain.convolverIrInfo();
        check("load/clear/info vs prepare/rebuild konsisten",
              ok.load(std::memory_order_acquire) &&
              status == ConvolverNode::kLoadOk &&
              info.loaded && info.active && info.taps == 1);
    }

    // Publish pasangan kernel bersamaan dengan process: input L/R
    // identik harus selalu keluar identik (kernel L/R tidak pernah
    // beda generasi) dan finite.
    {
        DSPChain chain;
        chain.prepare(48000, 1920);
        DSPConfig config;
        config.enabled = true;
        config.convolverEnabled = true;
        chain.applyConfig(config);
        chain.loadConvolverIr("/tmp/pristine-test-ir-conc-a.wav");

        std::atomic<bool> stop{false};
        std::atomic<bool> ok{true};
        std::atomic<long long> buffers{0};
        std::thread processThread([&]() {
            std::vector<float> l(256), r(256);
            unsigned state = 99991;
            while (!stop.load(std::memory_order_acquire)) {
                for (int i = 0; i < 256; ++i) {
                    state = state * 1664525u + 1013904223u;
                    const float v =
                        ((state >> 8) & 0xFFFF) / 131072.0f - 0.25f;
                    l[static_cast<size_t>(i)] = v;
                    r[static_cast<size_t>(i)] = v;
                }
                chain.process(l.data(), r.data(), 256);
                for (int i = 0; i < 256; ++i) {
                    if (!std::isfinite(l[static_cast<size_t>(i)]) ||
                        l[static_cast<size_t>(i)] !=
                            r[static_cast<size_t>(i)]) {
                        ok.store(false, std::memory_order_release);
                        break;
                    }
                }
                buffers.fetch_add(1, std::memory_order_relaxed);
            }
        });

        for (int i = 0; i < 200; ++i) {
            if (i % 4 == 3) {
                chain.clearConvolverIr();
            } else {
                const int status = chain.loadConvolverIr(
                    i % 2
                        ? "/tmp/pristine-test-ir-conc-b.wav"
                        : "/tmp/pristine-test-ir-conc-a.wav");
                if (status != ConvolverNode::kLoadOk) {
                    ok.store(false, std::memory_order_release);
                }
            }
            if (!infoInvariant(chain.convolverIrInfo())) {
                ok.store(false, std::memory_order_release);
            }
        }
        stop.store(true, std::memory_order_release);
        processThread.join();

        check("publish L/R vs process: output identik + finite",
              ok.load(std::memory_order_acquire) &&
              buffers.load(std::memory_order_relaxed) > 0);
    }
}

// =====================================================
// [8] HRTF laju tinggi + gain antar-laju
// =====================================================
// DC steady-state sesudah wet settle = input * jumlah tap kernel
// (gain DC transfer function). Jumlah itu harus sama antar-laju
// stream: kernel diskrit diskala inRate/outRate saat resample.
// Tanpa skala, 96 kHz memberi 2x gain DC dari 48 kHz.
static float hrtfDcGain(int rate) {
    HRTFNode node;
    node.prepare(rate, 1920);
    if (!node.kernelsReady()) return -1.0f;
    DSPConfig config;
    config.hrtfEnabled = true;
    node.applyConfig(config);
    const int n = rate; // 1 detik: fade + ekor kernel lewat
    std::vector<float> l(static_cast<size_t>(n), 0.1f);
    std::vector<float> r(static_cast<size_t>(n), 0.1f);
    for (int pos = 0; pos < n; pos += 1920) {
        const int chunk = std::min(1920, n - pos);
        node.process(l.data() + pos, r.data() + pos, chunk);
    }
    return l[static_cast<size_t>(n - 1)] / 0.1f;
}

static void testHrtfHighRate() {
    std::printf("\n[8] HRTF laju tinggi + gain antar-laju\n");

    const float g48 = hrtfDcGain(48000);
    const float g96 = hrtfDcGain(96000);
    const float g192 = hrtfDcGain(192000);
    const float g441 = hrtfDcGain(44100);
    std::printf("  gain DC HRTF: 44,1k=%.4f 48k=%.4f 96k=%.4f 192k=%.4f\n",
                g441, g48, g96, g192);
    check("HRTF kernel siap @48k", g48 > 0.0f);
    check("HRTF kernel siap @96k (512 tap multi-partisi)", g96 > 0.0f);
    check("HRTF kernel siap @192k (1024 tap multi-partisi)", g192 > 0.0f);
    check("gain DC HRTF 96k ~= 48k (bukan 2x)",
          nearly(g96, g48, std::fabs(g48) * 0.15f + 1e-3f));
    check("gain DC HRTF 192k ~= 48k (bukan 4x)",
          nearly(g192, g48, std::fabs(g48) * 0.15f + 1e-3f));
    check("gain DC HRTF 44,1k ~= 48k",
          nearly(g441, g48, std::fabs(g48) * 0.15f + 1e-3f));

    // Convolver: IR decay @48k di stream 48k vs 96k — DC steady
    // harus sama antar-laju, bukan 2x di 96k. (IR delta 1 tap
    // tidak dipakai: resample-nya terpotong jadi 2 tap sinc
    // tanpa ekor, artefak truncasi bukan skala gain.)
    auto convDc = [](int streamRate) {
        ConvolverNode node;
        node.prepare(streamRate, 1920);
        std::vector<float> ir(4800, 0.0f);
        for (size_t i = 0; i < ir.size(); ++i) {
            ir[i] = 0.01f * std::exp(-static_cast<float>(i) / 480.0f);
        }
        node.setIrSource(ir, 48000);
        node.prepare(streamRate, 1920);
        DSPConfig config;
        config.convolverEnabled = true;
        config.convolverWetMix = 1.0f;
        node.applyConfig(config);
        const int n = streamRate;
        std::vector<float> l(static_cast<size_t>(n), 0.1f);
        std::vector<float> r(static_cast<size_t>(n), 0.1f);
        for (int pos = 0; pos < n; pos += 1920) {
            const int chunk = std::min(1920, n - pos);
            node.process(l.data() + pos, r.data() + pos, chunk);
        }
        return l[static_cast<size_t>(n - 1)];
    };
    const float c48 = convDc(48000);
    const float c96 = convDc(96000);
    const float c441 = convDc(44100);
    std::printf("  DC convolver IR decay: 44,1k=%.4f 48k=%.4f 96k=%.4f\n",
                c441, c48, c96);
    check("DC convolver @48k hidup", c48 > 0.01f);
    check("DC convolver @96k ~= 48k (bukan 2x)",
          nearly(c96, c48, std::fabs(c48) * 0.1f + 1e-3f));
    check("DC convolver @44,1k ~= 48k",
          nearly(c441, c48, std::fabs(c48) * 0.1f + 1e-3f));
}

// =====================================================
// [9] R3-OPT-2 settle Filter/Loudness
// =====================================================
// Sesudah settle, output node yang dihaluskan dari nilai awal
// harus sama dengan node yang langsung di-reset ke target
// (koefisien akhir identik; snap tidak mengubah bunyi).
static void testOpt2Settle() {
    std::printf("\n[9] R3-OPT-2 settle Filter/Loudness\n");

    DSPConfig config;
    config.highPassHz = 120.0f;
    config.lowPassHz = 8000.0f;
    config.loudnessStrength = 0.8f;
    config.masterGain = 0.5f;

    auto runChain = [&config](bool settleFirst) {
        FilterNode filter;
        LoudnessNode loudness;
        filter.prepare(48000, 1920);
        loudness.prepare(48000, 1920);
        filter.applyConfig(config);
        loudness.applyConfig(config);
        if (!settleFirst) {
            // reset() menaruh current persis di target.
            filter.reset();
            loudness.reset();
        }
        const int n = 48000;
        std::vector<float> l(static_cast<size_t>(n));
        std::vector<float> r(static_cast<size_t>(n));
        for (int i = 0; i < n; ++i) {
            const float v = 0.3f * std::sin(
                2.0f * 3.14159265f * 440.0f * i / 48000.0f);
            l[static_cast<size_t>(i)] = v;
            r[static_cast<size_t>(i)] = v;
        }
        for (int pos = 0; pos < n; pos += 1920) {
            const int chunk = std::min(1920, n - pos);
            filter.process(l.data() + pos, r.data() + pos, chunk);
            loudness.process(l.data() + pos, r.data() + pos, chunk);
        }
        double energy = 0.0;
        for (int i = n - 4800; i < n; ++i) {
            energy += static_cast<double>(l[static_cast<size_t>(i)]) *
                      l[static_cast<size_t>(i)];
        }
        return std::sqrt(energy / 4800.0);
    };

    const double settled = runChain(true);
    const double direct = runChain(false);
    std::printf("  RMS ekor: settle=%.6f langsung=%.6f\n", settled, direct);
    check("Filter+Loudness settle = target langsung",
          std::fabs(settled - direct) < direct * 0.01);
    check("Filter+Loudness output hidup + finite",
          settled > 0.01 && std::isfinite(settled));
}

int main() {
    testMultiPartition();
    testSinglePartition();
    testLiveSwap();
    testIRLoader();
    testConvolverNode();
    testDSPChain();
    testConcurrency();
    testHrtfHighRate();
    testOpt2Settle();

    std::printf("\n========================================\n");
    std::printf("HASIL: %d lulus, %d gagal\n", gPass, gFail);
    std::printf("========================================\n");
    return gFail == 0 ? 0 : 1;
}
