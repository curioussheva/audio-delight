// =====================================================
// dsp/DSPChain.h
// Final Production-Oriented Version
// =====================================================

#pragma once

#include <mutex>
#include <string>
#include <vector>

#include "../core/DSPConfig.h"

#include "convolution/ConvolverNode.h"
#include "graph/DSPGraph.h"

namespace pristine {

class DSPChain {
public:

    // =================================================
    // LIFECYCLE
    // =================================================

    void prepare(
        int sampleRate,
        int maxFrames
    );

    void reset();

    // =================================================
    // CONFIG
    // =================================================

    void applyConfig(
        const DSPConfig& config
    );

    // =================================================
    // PROCESS
    // =================================================

    void process(
        float* left,
        float* right,
        int frames
    );

    // =================================================
    // CONVOLVER — IMPULSE RESPONSE (2026-11-20)
    // =================================================
    //
    // IR tinggal DI SINI (master copy), bukan hanya di node:
    // prepare() membangun ulang graph dengan node BARU, jadi node
    // sendiri tidak bisa jadi satu-satunya pemilik original.
    // buildGraph() menyerahkan original ke node segar
    // (setIrSource); node me-rebuild kernel di prepare() untuk
    // laju stream saat itu.
    //
    // mConvolverMutex menserialisasi prepare()/buildGraph()
    // terhadap load/clear/info IR. Parse file terjadi DI LUAR
    // mutex; yang dikunci hanya validasi laju saat ini, persiapan
    // kandidat kernel, publish, dan commit master copy. Audio
    // process() TIDAK mengambil mutex ini.
    //
    // loadConvolverIr() transaksional: kandidat L/R disiapkan
    // penuh dulu, dipublish berpasangan ke node hidup, baru master
    // copy diganti. Gagal di titik mana pun sebelum publish =
    // IR lama + metadata lama + kernel lama dipertahankan.
    // Return status kLoad* ConvolverNode (angka sama dengan
    // IrLoadStatus / ConvolverIrStatus JS).
    int loadConvolverIr(
        const std::string& path
    );

    // Hapus IR (master copy + node hidup). Toggle convolver tetap
    // dipegang DSPConfig (convolverEnabled) — clear hanya membuang
    // filenya dari rantai.
    void clearConvolverIr();

    // Snapshot info IR dalam SATU pengambilan mutex, supaya
    // loaded/rate/taps/duration tidak tercampur dari dua load
    // berbeda. loaded = master copy tersimpan; active = kernel
    // usable pada laju stream saat ini (atau, sebelum prepare
    // pertama, kandidat muat pada laju yang diketahui). Bila
    // loaded tetapi tidak active, taps/durationMs = 0: IR inert
    // tidak diklaim sebagai kernel yang sedang berbunyi.
    struct ConvolverIrInfo {
        bool loaded = false;
        bool active = false;
        int sampleRateHz = 0;
        int taps = 0;
        int durationMs = 0;
    };

    ConvolverIrInfo convolverIrInfo() const;

    bool convolverIrLoaded() const {
        return convolverIrInfo().loaded;
    }

    int convolverIrSampleRateHz() const {
        return convolverIrInfo().sampleRateHz;
    }

    int convolverIrTaps() const {
        return convolverIrInfo().taps;
    }

    int convolverIrDurationMs() const {
        return convolverIrInfo().durationMs;
    }

private:

    // =================================================
    // GRAPH
    // =================================================

    void buildGraph();

private:

    DSPGraph mGraph;

    DSPConfig mConfig;

    int mSampleRate = 48000;
    int mMaxFrames = 1920;

    bool mPrepared = false;

    // =================================================
    // CONVOLVER — IR MASTER COPY (2026-11-20)
    // =================================================

    // Serialisasi lifecycle graph vs IR. Dipegang prepare()
    // selama buildGraph()+graph prepare, dan load/clear/info
    // selama commit/baca state di bawah. Tidak pernah diambil
    // process() audio thread. Urutan lock: mutex ini ->
    // ConvolverNode publish mutex -> ConvolverNode mIrMutex.
    mutable std::mutex mConvolverMutex;

    // Node hidup di graph (nullptr sebelum buildGraph pertama).
    // TIDAK owning — graph yang memiliki node; pointer ini hanya
    // untuk meneruskan load/clear saat audio jalan. Hanya dibaca/
    // ditulis di bawah mConvolverMutex; di-nol-kan SEBELUM graph
    // lama dihancurkan di buildGraph().
    ConvolverNode* mConvolver = nullptr;

    // IR asli (laju file) + lajunya. Hanya diakses di bawah
    // mConvolverMutex — bukan audio thread (node membaca kopinya
    // sendiri).
    std::vector<float> mIrOriginal;
    int mIrRateHz = 0;
    bool mIrLoaded = false;
};

} // namespace pristine
