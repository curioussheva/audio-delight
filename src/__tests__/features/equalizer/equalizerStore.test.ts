// src/__tests__/features/equalizer/equalizerStore.test.ts
//
// Fix G: throttle update store di setBandGain (leading + trailing, 100 ms).
// Store mengimpor react-native / AsyncStorage / modul native, jadi semuanya
// di-mock di sini — yang diuji hanya logika throttle store-nya. Native
// apply (J1-2) tidak berubah dan EQ dimatikan di test ini, jadi tidak ada
// panggilan native yang terlibat.

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
  },
}));

jest.mock("@/features/player/api/engine", () => ({ audioEngine: {} }));

jest.mock("@/features/equalizer/api/nativeInterface", () => ({
  __esModule: true,
  NativeDSPModule: {
    setFullEqualizer: jest.fn(async () => true),
    // N4: mock keempat setter efek — applyAllEffectsToNative kini
    // memanggil kelimanya saat EQ dinyalakan / session berganti.
    setBassBoost: jest.fn(async () => true),
    setVirtualizer: jest.fn(async () => true),
    setReverbPreset: jest.fn(async () => true),
    // HRTF (2026-11-19): flag dari hrtfStore, dipulihkan di sini.
    setHrtfEnabled: jest.fn(async () => true),
    // Master gain: Promise<boolean> di native (P1-9, 2026-11-19).
    setMasterGain: jest.fn(async () => true),
    // Stereo balance: void di native (2026-12-01).
    setBalance: jest.fn(),
    // Crossfeed: void di native (2026-12-01).
    setCrossfeedStrength: jest.fn(),
    setConvolverWetMix: jest.fn(),
    setCompressorMakeupDb: jest.fn(),
    setCompressorKneeDb: jest.fn(),
    setCompressorReleaseMs: jest.fn(),
    setCompressorAttackMs: jest.fn(),
    setCompressorRatio: jest.fn(),
    setCompressorThresholdDb: jest.fn(),
    setCompressorEnabled: jest.fn(),
    setLoudnessStrength: jest.fn(),
    setDitherEnabled: jest.fn(),
    setRightDelayMs: jest.fn(),
    setLeftDelayMs: jest.fn(),
    setInvertRightEnabled: jest.fn(),
    setInvertLeftEnabled: jest.fn(),
    setSwapChannelsEnabled: jest.fn(),
    setMonoEnabled: jest.fn(),
    setLowPassHz: jest.fn(),
    setHighPassHz: jest.fn(),
    // Sakelar master native (P0, 2026-11-19).
    setEqEnabled: jest.fn(async () => true),
    releaseAllFX: jest.fn(async () => true),
    createAudioSession: jest.fn(async () => ({ sessionId: -1, isNew: false })),
  },
}));

// HRTF store di-mock: modul aslinya mengimpor spec TurboModule langsung
// (getEnforcing) yang tidak ada di bawah mock react-native test ini.
// Flag bisa diubah per test supaya N4 membuktikan pemulihan HRTF.
const mockHrtfState = {
  isHrtfEnabled: false,
  setHrtfEnabled: jest.fn(async (v: boolean) => {
    mockHrtfState.isHrtfEnabled = v;
  }),
};

jest.mock("@/features/hrtf/store/hrtfStore", () => ({
  __esModule: true,
  useHrtfStore: {
    getState: () => mockHrtfState,
  },
}));

// Koreksi headphone di-mock dengan alasan yang sama: headphoneStore
// mengimpor spec TurboModule langsung. resetToDefault memanggil
// deactivate() dari store ini.
const mockHeadphone = { deactivate: jest.fn(async () => {}) };

// Convolver di-mock dengan alasan yang sama: convolverStore mengimpor
// spec TurboModule langsung + DocumentPicker + FileSystem.
// restoreToNative dipanggil applyAllEffectsToNative; setConvolverEnabled
// dipanggil resetToDefault.
const mockConvolverState = {
  isConvolverEnabled: false,
  ir: null as { name: string } | null,
  setConvolverEnabled: jest.fn(async (v: boolean) => {
    mockConvolverState.isConvolverEnabled = v;
  }),
  restoreToNative: jest.fn(async () => {}),
  // (2026-11-20, fix logcat #9): separuh pertama restoreToNative —
  // muat IR tanpa toggle; dipakai jalur batch applyDspEffects.
  preloadConvolverIr: jest.fn(async () => {}),
};

jest.mock("@/features/convolver/store/convolverStore", () => ({
  __esModule: true,
  useConvolverStore: {
    getState: () => mockConvolverState,
  },
  // EQ-20: dipanggil setAudioSessionId saat sesi berganti.
  resetConvolverIrLoaded: jest.fn(),
}));

// Crossfade di-mock dengan alasan yang sama: crossfadeStore mengimpor
// spec TurboModule langsung. restoreToNative dipanggil
// applyAllEffectsToNative + initialize.
const mockCrossfadeState = {
  crossfadeSeconds: 0,
  setCrossfadeSeconds: jest.fn(async (v: number) => {
    mockCrossfadeState.crossfadeSeconds = v;
  }),
  restoreToNative: jest.fn(async () => {}),
};

jest.mock("@/features/crossfade/store/crossfadeStore", () => ({
  __esModule: true,
  useCrossfadeStore: {
    getState: () => mockCrossfadeState,
  },
}));

// Gapless di-mock dengan alasan yang sama: gaplessStore mengimpor
// spec TurboModule langsung. restoreToNative dipanggil
// applyAllEffectsToNative + initialize.
const mockGaplessState = {
  gaplessEnabled: true,
  setGaplessEnabled: jest.fn(async (v: boolean) => {
    mockGaplessState.gaplessEnabled = v;
  }),
  restoreToNative: jest.fn(async () => {}),
};

jest.mock("@/features/gapless/store/gaplessStore", () => ({
  __esModule: true,
  useGaplessStore: {
    getState: () => mockGaplessState,
  },
}));

jest.mock("@/features/headphone/store/headphoneStore", () => ({
  __esModule: true,
  useHeadphoneStore: {
    getState: () => mockHeadphone,
  },
}));

// Muat ulang modul store per test supaya state throttle module-level
// (_eqStoreLastAt / timer / pending) selalu segar.
const loadStore = () => {
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("@/features/equalizer/store/equalizerStore")
    .useEqualizerStore as typeof import("@/features/equalizer/store/equalizerStore").useEqualizerStore;
};

describe("default master EQ (2026-12-02)", () => {
  it("instalasi baru: master ON, kurva Flat 0 dB", () => {
    const store = loadStore();
    expect(store.getState().isEQEnabled).toBe(true);
    expect(store.getState().activePresetId).toBe("flat");
    expect(store.getState().bands.every((b) => b.gain === 0)).toBe(true);
  });
});

describe("setBandGain store throttle (Fix G)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const gainAt = (store: ReturnType<typeof loadStore>, i: number) =>
    store.getState().bands[i]?.gain;

  it("leading: tick pertama langsung masuk store", () => {
    const store = loadStore();
    store.getState().setBandGain(0, 5);
    expect(gainAt(store, 0)).toBe(5);
    expect(store.getState().activePresetId).toBe("custom");
  });

  it("tick cepat dalam satu jendela digabung: store tidak update sampai trailing flush, nilai terakhir yang menang", () => {
    const store = loadStore();
    store.getState().setBandGain(0, 1); // leading
    store.getState().setBandGain(0, 2);
    store.getState().setBandGain(0, 3);
    store.getState().setBandGain(0, 4);
    expect(gainAt(store, 0)).toBe(1); // belum update di tiap tick
    jest.advanceTimersByTime(99);
    expect(gainAt(store, 0)).toBe(1); // belum flush
    jest.advanceTimersByTime(1);
    expect(gainAt(store, 0)).toBe(4); // trailing: nilai terbaru
  });

  it("perubahan band berbeda dalam satu jendela sama-sama kebawa flush", () => {
    const store = loadStore();
    store.getState().setBandGain(0, 1); // leading
    store.getState().setBandGain(1, 7); // pending, band lain
    store.getState().setBandGain(0, 2); // pending, band sama
    jest.advanceTimersByTime(100);
    expect(gainAt(store, 0)).toBe(2);
    expect(gainAt(store, 1)).toBe(7);
  });

  it("clamp ±10 tetap berlaku pada nilai pending (trailing)", () => {
    const store = loadStore();
    store.getState().setBandGain(0, 0); // leading
    store.getState().setBandGain(0, 50);
    jest.advanceTimersByTime(100);
    expect(gainAt(store, 0)).toBe(10);
  });

  it("setelah jendela habis, tick berikutnya leading lagi", () => {
    const store = loadStore();
    store.getState().setBandGain(0, 1);
    store.getState().setBandGain(0, 2);
    jest.advanceTimersByTime(100); // flush -> 2
    expect(gainAt(store, 0)).toBe(2);
    jest.advanceTimersByTime(100); // jendela baru
    store.getState().setBandGain(0, 3);
    expect(gainAt(store, 0)).toBe(3); // langsung, tanpa tunggu timer
  });

  it("applyPreset membatalkan pending: flush basi tidak menimpa preset", () => {
    const store = loadStore();
    store.getState().setBandGain(0, 1); // leading
    store.getState().setBandGain(0, 9); // pending
    store.getState().applyPreset("flat");
    expect(gainAt(store, 0)).toBe(0);
    jest.advanceTimersByTime(500);
    expect(gainAt(store, 0)).toBe(0); // tetap flat, bukan 9
    expect(store.getState().activePresetId).toBe("flat");
  });
});

describe("N4 — applyAllEffectsToNative mengirim kelima efek", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setFullEqualizer: jest.Mock;
      setBassBoost: jest.Mock;
      setVirtualizer: jest.Mock;
      setReverbPreset: jest.Mock;
      setHrtfEnabled: jest.Mock;
    };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("EQ dinyalakan lagi -> bass/widener/reverb ikut terkirim dengan nilai store", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setBassBoost(500);
    await store.getState().setVirtualizer(300);
    await store.getState().setReverb(2);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    const n = native();
    expect(n.setFullEqualizer).toHaveBeenCalledWith(
      expect.arrayContaining([0]),
      7,
    );
    expect(n.setBassBoost).toHaveBeenCalledWith(500, 7);
    expect(n.setVirtualizer).toHaveBeenCalledWith(300, 7);
    expect(n.setReverbPreset).toHaveBeenCalledWith(2, 7);
    // HRTF default OFF -> dikirim false (bukan tidak dikirim).
    expect(n.setHrtfEnabled).toHaveBeenCalledWith(false, 7);
  });

  it("HRTF ON di store sendiri -> ikut terkirim true saat EQ dinyalakan", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    mockHrtfState.isHrtfEnabled = true;
    try {
      await store.getState().setEQEnabled(true);
      expect(native().setHrtfEnabled).toHaveBeenCalledWith(true, 7);
    } finally {
      mockHrtfState.isHrtfEnabled = false;
    }
  });

  it("convolver restore ikut terpanggil saat EQ dinyalakan (load IR + toggle)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(mockConvolverState.restoreToNative).toHaveBeenCalled();
  });

  it("gapless restore ikut terpanggil saat EQ dinyalakan", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(mockGaplessState.restoreToNative).toHaveBeenCalled();
  });

  it("sakelar efek OFF -> efek itu dikirim 0, yang lain tetap nilainya", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setBassBoost(500);
    await store.getState().setVirtualizer(300);
    await store.getState().setBassEnabled(false);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    const n = native();
    expect(n.setBassBoost).toHaveBeenCalledWith(0, 7);
    expect(n.setVirtualizer).toHaveBeenCalledWith(300, 7);
  });

  it("satu efek gagal -> efek lain tetap terkirim", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setBassBoost(500);
    await store.getState().setVirtualizer(300);
    const n = native();
    jest.clearAllMocks();
    n.setVirtualizer.mockRejectedValueOnce(new Error("bridge down"));

    await store.getState().setEQEnabled(true);

    expect(n.setFullEqualizer).toHaveBeenCalled();
    expect(n.setBassBoost).toHaveBeenCalledWith(500, 7);
    expect(n.setVirtualizer).toHaveBeenCalledWith(300, 7);
    expect(n.setReverbPreset).toHaveBeenCalled();
  });

  it("Flat benar-benar netral: kurva rata + bass/widener/reverb ikut 0", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setBassBoost(500);
    await store.getState().setVirtualizer(300);
    await store.getState().setReverb(2);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();

    await store.getState().applyPreset("flat");

    const s = store.getState();
    expect(s.bands.every((b) => b.gain === 0)).toBe(true);
    expect(s.bassStrength).toBe(0);
    expect(s.virtualizerLevel).toBe(0);
    expect(s.reverbPreset).toBe(0);
    expect(s.activePresetId).toBe("flat");
    const n = native();
    expect(n.setBassBoost).toHaveBeenCalledWith(0, 7);
    expect(n.setVirtualizer).toHaveBeenCalledWith(0, 7);
    expect(n.setReverbPreset).toHaveBeenCalledWith(0, 7);
  });
});

describe("logcat #9 — batch applyDspEffects + fallback APK lama", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as unknown as Record<
      string,
      jest.Mock
    >;

  // Pasang metode batch di mock native SETELAH loadStore() — tiap
  // loadStore() me-reset modul dan membuat objek mock baru, jadi pasang
  // di beforeEach (objek lama) tidak akan terlihat store.
  const installBatch = (
    impl: (...args: unknown[]) => Promise<boolean> = async () => true,
  ) => {
    const mod = native();
    mod.applyDspEffects = jest.fn(impl);
    return mod.applyDspEffects;
  };

  it("batch dipakai bila tersedia: SATU panggilan, setter individual tidak dipanggil, IR di-preload", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setBassBoost(500);
    await store.getState().setVirtualizer(300);
    await store.getState().setReverb(2);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(batch).toHaveBeenCalledWith(
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      500,
      300,
      2,
      false,
      0,
      false,
      1,
      0,
      0,
      0,
      20000,
      false,
      false,
      false,
      false,
      0,
      0,
      false,
      0,
      false,
      -18,
      4,
      10,
      200,
      6,
      0,
      1,
      true,
      7,
    );
    const n = native();
    expect(n.setFullEqualizer).not.toHaveBeenCalled();
    expect(n.setBassBoost).not.toHaveBeenCalled();
    expect(n.setVirtualizer).not.toHaveBeenCalled();
    expect(n.setReverbPreset).not.toHaveBeenCalled();
    expect(n.setHrtfEnabled).not.toHaveBeenCalled();
    expect(n.setMasterGain).not.toHaveBeenCalled();
    // Balance + crossfeed ikut batch (fix celah restore 2026-12-01):
    // setter individual keduanya juga diam di jalur ini.
    expect(n.setBalance).not.toHaveBeenCalled();
    expect(n.setCrossfeedStrength).not.toHaveBeenCalled();
    // IR dimuat dulu (toggle ikut batch), restoreToNative TIDAK dipakai
    // jalur ini.
    expect(mockConvolverState.preloadConvolverIr).toHaveBeenCalled();
    expect(mockConvolverState.restoreToNative).not.toHaveBeenCalled();
  });

  it("batch membawa balance + crossfeed persist (fix celah restore 2026-12-01)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setBalance(-0.5);
    await store.getState().setCrossfeedStrength(0.6);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(batch).toHaveBeenCalledWith(
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      0,
      0,
      0,
      false,
      0,
      false,
      1,
      -0.5,
      0.6,
      0,
      20000,
      false,
      false,
      false,
      false,
      0,
      0,
      false,
      0,
      false,
      -18,
      4,
      10,
      200,
      6,
      0,
      1,
      true,
      7,
    );
    // Jalur batch: setter individual keduanya diam — nilai sampai ke
    // native lewat batch, tanpa user menggeser slider.
    const n = native();
    expect(n.setBalance).not.toHaveBeenCalled();
    expect(n.setCrossfeedStrength).not.toHaveBeenCalled();
  });

  it("batch membawa high-pass + low-pass persist (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setHighPassHz(80);
    await store.getState().setLowPassHz(12000);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    const args = batch.mock.calls[0];
    expect(args).toContain(80);
    expect(args).toContain(12000);
    const n = native();
    expect(n.setHighPassHz).not.toHaveBeenCalled();
    expect(n.setLowPassHz).not.toHaveBeenCalled();
    // Clamp: HP 1..19 -> 20, HP <=0 -> mati, LP di bawah 1 kHz -> 1 kHz.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("@/features/equalizer/store/equalizerStore");
    expect(mod.clampHighPassHz(10)).toBe(20);
    expect(mod.clampHighPassHz(0)).toBe(0);
    expect(mod.clampLowPassHz(100)).toBe(1000);
    expect(mod.clampLowPassHz(Number.NaN)).toBe(20000);
  });

  it("batch membawa mono persist (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setMonoEnabled(true);
    jest.clearAllMocks();
    await store.getState().setEQEnabled(true);
    expect(batch.mock.calls[0]).toContain(true);
    expect(native().setMonoEnabled).not.toHaveBeenCalled();
  });

  it("batch membawa swap kanal persist (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setSwapChannelsEnabled(true);
    jest.clearAllMocks();
    await store.getState().setEQEnabled(true);
    expect(batch.mock.calls[0]).toContain(true);
    expect(native().setSwapChannelsEnabled).not.toHaveBeenCalled();
  });

  it("batch membawa invert fasa L/R persist (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setInvertLeftEnabled(true);
    await store.getState().setInvertRightEnabled(true);
    jest.clearAllMocks();
    await store.getState().setEQEnabled(true);
    expect(
      batch.mock.calls[0].filter((v: unknown) => v === true).length,
    ).toBeGreaterThanOrEqual(3);
    expect(native().setInvertLeftEnabled).not.toHaveBeenCalled();
    expect(native().setInvertRightEnabled).not.toHaveBeenCalled();
  });

  it("batch membawa delay kanal persist (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setLeftDelayMs(2.5);
    await store.getState().setRightDelayMs(5);
    jest.clearAllMocks();
    await store.getState().setEQEnabled(true);
    expect(batch.mock.calls[0]).toContain(2.5);
    expect(batch.mock.calls[0]).toContain(5);
    expect(native().setLeftDelayMs).not.toHaveBeenCalled();
    expect(native().setRightDelayMs).not.toHaveBeenCalled();
  });

  it("batch membawa dither persist (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setDitherEnabled(true);
    jest.clearAllMocks();
    await store.getState().setEQEnabled(true);
    expect(batch.mock.calls[0]).toContain(true);
    expect(native().setDitherEnabled).not.toHaveBeenCalled();
  });

  it("batch + rumus loudness compensation (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setLoudnessStrength(0.5);
    jest.clearAllMocks();
    await store.getState().setEQEnabled(true);
    expect(batch.mock.calls[0]).toContain(0.5);
    expect(native().setLoudnessStrength).not.toHaveBeenCalled();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("@/features/equalizer/store/equalizerStore");
    expect(mod.loudnessCompensationDb(1, -12)).toEqual({
      bassDb: 8,
      trebleDb: 5,
    });
    expect(mod.loudnessCompensationDb(1, 0).bassDb).toBeCloseTo(8 / 3);
    expect(mod.loudnessCompensationDb(1, 12)).toEqual({
      bassDb: 0,
      trebleDb: 0,
    });
  });

  it("batch + rumus kompresor (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setCompressorEnabled(true);
    await store.getState().setCompressorThresholdDb(-12);
    await store.getState().setCompressorRatio(2);
    await store.getState().setCompressorAttackMs(5);
    await store.getState().setCompressorReleaseMs(100);
    await store.getState().setCompressorKneeDb(0);
    await store.getState().setCompressorMakeupDb(3);
    jest.clearAllMocks();
    await store.getState().setEQEnabled(true);
    const args = batch.mock.calls[0];
    expect(args).toContain(-12);
    expect(args).toContain(2);
    expect(args).toContain(5);
    expect(args).toContain(100);
    expect(args).toContain(3);
    expect(native().setCompressorEnabled).not.toHaveBeenCalled();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("@/features/equalizer/store/equalizerStore");
    expect(mod.compressorGainReductionDb(-24, -18, 4, 6)).toBe(0);
    expect(mod.compressorGainReductionDb(-6, -18, 4, 0)).toBeCloseTo(9);
    expect(mod.compressorGainReductionDb(-18, -18, 4, 6)).toBeCloseTo(
      0.5625,
    );
  });

  it("batch membawa wet/mix convolver persist (2026-12-02)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setConvolverWetMix(0.35);
    jest.clearAllMocks();
    await store.getState().setEQEnabled(true);
    expect(batch.mock.calls[0]).toContain(0.35);
    expect(native().setConvolverWetMix).not.toHaveBeenCalled();
  });

  it("fallback: metode batch tidak ada (APK lama) -> setter individual jalan seperti dulu", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    expect(
      (native() as Record<string, unknown>).applyDspEffects,
    ).toBeUndefined();
    await store.getState().setBassBoost(500);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    const n = native();
    expect(n.setFullEqualizer).toHaveBeenCalledWith(
      expect.arrayContaining([0]),
      7,
    );
    expect(n.setBassBoost).toHaveBeenCalledWith(500, 7);
    expect(mockConvolverState.restoreToNative).toHaveBeenCalled();
  });

  it("fallback: batch melempar -> setter individual menerapkan nilai yang sama (idempotent)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch(async () => {
      throw new Error("metode tidak ada di proxy");
    });
    await store.getState().setBassBoost(500);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(batch).toHaveBeenCalled();
    const n = native();
    expect(n.setFullEqualizer).toHaveBeenCalledWith(
      expect.arrayContaining([0]),
      7,
    );
    expect(n.setBassBoost).toHaveBeenCalledWith(500, 7);
  });

  it("batch resolve false (engine menolak) TIDAK di-fallback — setter individual tetap diam", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch(async () => false);
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(batch).toHaveBeenCalled();
    const n = native();
    expect(n.setFullEqualizer).not.toHaveBeenCalled();
    expect(n.setBassBoost).not.toHaveBeenCalled();
  });
});

describe("logcat #9 — bagian 3: throttle store set() slider efek", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as unknown as Record<
      string,
      jest.Mock
    >;

  // Pasang metode batch di mock native SETELAH loadStore() — lihat
  // describe batch di atas.
  const installBatch = (
    impl: (...args: unknown[]) => Promise<boolean> = async () => true,
  ) => {
    const mod = native();
    mod.applyDspEffects = jest.fn(impl);
    return mod.applyDspEffects;
  };

  it("leading: tick pertama langsung masuk store + native", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();
    await store.getState().setBassBoost(500);
    expect(store.getState().bassStrength).toBe(500);
    expect(native().setBassBoost).toHaveBeenCalledWith(500, 7);
  });

  it("tick cepat dalam satu jendela digabung: store tidak update sampai trailing flush, nilai terakhir yang menang", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setBassBoost(100); // leading
    await store.getState().setBassBoost(200);
    await store.getState().setBassBoost(300);
    await store.getState().setBassBoost(400);
    expect(store.getState().bassStrength).toBe(100); // belum update
    jest.advanceTimersByTime(99);
    expect(store.getState().bassStrength).toBe(100); // belum flush
    jest.advanceTimersByTime(1);
    expect(store.getState().bassStrength).toBe(400); // trailing: nilai terbaru
  });

  it("widener + gain ikut pola yang sama (satu jendela bersama)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setVirtualizer(100); // leading
    await store.getState().setMasterGain(1.5); // ikut jendela yang sama
    await store.getState().setVirtualizer(800);
    expect(store.getState().virtualizerLevel).toBe(100);
    expect(store.getState().masterGain).toBe(1);
    jest.advanceTimersByTime(100);
    expect(store.getState().virtualizerLevel).toBe(800);
    expect(store.getState().masterGain).toBe(1.5);
  });

  it("native tetap menerima nilai terakhir via pusher walau store set() digabung", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();
    await store.getState().setBassBoost(100); // leading: native (100, 7)
    await store.getState().setBassBoost(400); // trailing pusher dijadwalkan
    expect(native().setBassBoost).toHaveBeenCalledWith(100, 7);
    jest.advanceTimersByTime(100);
    expect(native().setBassBoost).toHaveBeenCalledWith(400, 7);
  });

  it("resetToDefault membatalkan flush skalar tertunda: nilai drag basi tidak menimpa reset", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();
    await store.getState().setBassBoost(100); // leading
    await store.getState().setBassBoost(900); // pending (store + pusher)
    await store.getState().resetToDefault();
    expect(store.getState().bassStrength).toBe(0);
    jest.advanceTimersByTime(500);
    expect(store.getState().bassStrength).toBe(0); // tetap 0, bukan 900
    expect(native().setBassBoost).not.toHaveBeenCalledWith(900, 7);
  });

  it("applyPreset sesudah tick drag: apply mengirim nilai preset, bukan nilai drag basi (N24 skalar)", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    const batch = installBatch();
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();
    await store.getState().setBassBoost(100); // leading
    await store.getState().setBassBoost(900); // pending: store masih 100

    store.getState().applyPreset("flat"); // flat: bass 0
    // apply fire-and-forget: beri giliran microtask supaya batch terpanggil.
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(batch).toHaveBeenCalledWith(
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      0,
      0,
      0,
      false,
      0,
      false,
      1,
      0,
      0,
      0,
      20000,
      false,
      false,
      false,
      false,
      0,
      0,
      false,
      0,
      false,
      -18,
      4,
      10,
      200,
      6,
      0,
      1,
      true,
      7,
    );
  });
});

describe("Item 7 — trailing flush saat drag dilepas", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as unknown as Record<
      string,
      jest.Mock
    >;

  // EQ nyala + session 7 supaya setter drag benar-benar mendorong native.
  const enableEq = async (store: ReturnType<typeof loadStore>) => {
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();
  };

  it("flushBandDrag: store + native langsung nilai akhir, timer tidak mengirim ulang", async () => {
    const store = loadStore();
    await enableEq(store);
    store.getState().setBandGain(0, 1); // leading: store 1 + native [1,...]
    store.getState().setBandGain(0, 4); // pending (store + apply)
    expect(store.getState().bands[0]?.gain).toBe(1); // belum flush
    store.getState().flushBandDrag();
    expect(store.getState().bands[0]?.gain).toBe(4); // langsung nilai akhir
    expect(native().setFullEqualizer).toHaveBeenCalledTimes(2);
    expect(native().setFullEqualizer).toHaveBeenLastCalledWith(
      [4, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      7,
    );
    jest.advanceTimersByTime(500);
    expect(native().setFullEqualizer).toHaveBeenCalledTimes(2); // tetap 2
  });

  it("flushBandDrag no-op bila tick terakhir sudah terkirim leading", async () => {
    const store = loadStore();
    await enableEq(store);
    store.getState().setBandGain(0, 3); // leading saja
    store.getState().flushBandDrag();
    expect(native().setFullEqualizer).toHaveBeenCalledTimes(1);
    expect(native().setFullEqualizer).toHaveBeenLastCalledWith(
      [3, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      7,
    );
    jest.advanceTimersByTime(500);
    expect(native().setFullEqualizer).toHaveBeenCalledTimes(1);
  });

  it("flushBassBoostDrag: pusher + store langsung nilai akhir, tanpa kiriman ganda", async () => {
    const store = loadStore();
    await enableEq(store);
    await store.getState().setBassBoost(100); // leading: native (100, 7)
    await store.getState().setBassBoost(400); // pending (pusher + store)
    expect(store.getState().bassStrength).toBe(100); // belum flush
    store.getState().flushBassBoostDrag();
    expect(store.getState().bassStrength).toBe(400); // langsung nilai akhir
    expect(native().setBassBoost).toHaveBeenCalledTimes(2);
    expect(native().setBassBoost).toHaveBeenLastCalledWith(400, 7);
    jest.advanceTimersByTime(500);
    expect(native().setBassBoost).toHaveBeenCalledTimes(2); // tetap 2
    store.getState().flushBassBoostDrag(); // flush kedua: idempotent
    expect(native().setBassBoost).toHaveBeenCalledTimes(2);
  });

  it("flushVirtualizerDrag: pola yang sama untuk pelebar stereo", async () => {
    const store = loadStore();
    await enableEq(store);
    await store.getState().setVirtualizer(100); // leading
    await store.getState().setVirtualizer(800); // pending
    store.getState().flushVirtualizerDrag();
    expect(store.getState().virtualizerLevel).toBe(800);
    expect(native().setVirtualizer).toHaveBeenCalledTimes(2);
    expect(native().setVirtualizer).toHaveBeenLastCalledWith(800, 7);
    jest.advanceTimersByTime(500);
    expect(native().setVirtualizer).toHaveBeenCalledTimes(2);
  });

  it("flushMasterGainDrag: native + store langsung nilai akhir, tanpa kiriman ganda", async () => {
    const store = loadStore();
    await enableEq(store);
    await store.getState().setMasterGain(1.25); // leading: native 1.25
    await store.getState().setMasterGain(2.0); // pending
    expect(store.getState().masterGain).toBe(1.25); // belum flush
    store.getState().flushMasterGainDrag();
    expect(store.getState().masterGain).toBe(2.0); // langsung nilai akhir
    expect(native().setMasterGain).toHaveBeenCalledTimes(2);
    expect(native().setMasterGain).toHaveBeenLastCalledWith(2.0);
    jest.advanceTimersByTime(500);
    expect(native().setMasterGain).toHaveBeenCalledTimes(2); // tetap 2
  });

  it("flushMasterGainDrag no-op bila tick terakhir sudah terkirim leading", async () => {
    const store = loadStore();
    await enableEq(store);
    await store.getState().setMasterGain(1.25); // leading saja
    store.getState().flushMasterGainDrag();
    expect(native().setMasterGain).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(500);
    expect(native().setMasterGain).toHaveBeenCalledTimes(1);
  });
});

describe("Master gain (2026-11-19) — store + native + log [DSP] Applied", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setMasterGain: jest.Mock;
      setReverbPreset: jest.Mock;
    };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("default 1.0 (netral)", () => {
    const store = loadStore();
    expect(store.getState().masterGain).toBe(1.0);
  });

  it("setMasterGain menyimpan + mendorong ke native saat EQ menyala", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();

    await store.getState().setMasterGain(1.25);

    expect(store.getState().masterGain).toBe(1.25);
    expect(native().setMasterGain).toHaveBeenCalledWith(1.25);
  });

  it("clamp −12..+12 dB: 9 -> ~3.98, -1 -> ~0.251", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);

    await store.getState().setMasterGain(9);
    expect(store.getState().masterGain).toBeCloseTo(3.981, 3);
    expect(native().setMasterGain).toHaveBeenLastCalledWith(
      expect.closeTo(3.981, 3),
    );

    // Throttle native 100 ms (P1-9): tunggu jendela lewat supaya panggilan
    // kedua jadi leading lagi, bukan trailing yang tertunda.
    await new Promise((r) => setTimeout(r, 120));
    await store.getState().setMasterGain(-1);
    expect(store.getState().masterGain).toBeCloseTo(0.251, 3);
    expect(native().setMasterGain).toHaveBeenLastCalledWith(
      expect.closeTo(0.251, 3),
    );
  });

  it("EQ mati -> native tidak dipanggil, tapi state tetap disimpan", async () => {
    const store = loadStore();
    await store.getState().setEQEnabled(false);
    jest.clearAllMocks();
    await store.getState().setMasterGain(1.2);
    expect(store.getState().masterGain).toBe(1.2);
    expect(native().setMasterGain).not.toHaveBeenCalled();
  });

  it("nyalakan EQ lagi -> gain ikut ter-restore + tercatat di log [DSP] Applied", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(false);
    await store.getState().setMasterGain(1.2);
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(native().setMasterGain).toHaveBeenCalledWith(1.2);
    const applied = logSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.includes("[DSP] Applied"))
      .at(-1);
    expect(applied).toContain("gain=1.20");
    logSpy.mockRestore();
  });

  it("resetToDefault mengembalikan gain ke 1.0", async () => {
    const store = loadStore();
    await store.getState().setMasterGain(0.5);
    await store.getState().resetToDefault();
    expect(store.getState().masterGain).toBe(1.0);
  });
});

describe("Stereo balance (2026-12-01) — store + native + log [DSP] Applied", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setBalance: jest.Mock;
    };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("default 0 (tengah)", () => {
    const store = loadStore();
    expect(store.getState().balance).toBe(0);
  });

  it("setBalance menyimpan + mendorong ke native saat EQ menyala", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();

    await store.getState().setBalance(-0.5);

    expect(store.getState().balance).toBe(-0.5);
    expect(native().setBalance).toHaveBeenCalledWith(-0.5);
  });

  it("clamp −1..+1: 2 -> 1, -2 -> -1", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);

    await store.getState().setBalance(2);
    expect(store.getState().balance).toBe(1);
    expect(native().setBalance).toHaveBeenLastCalledWith(1);

    // Throttle native 100 ms: tunggu jendela lewat supaya panggilan
    // kedua jadi leading lagi, bukan trailing yang tertunda.
    await new Promise((r) => setTimeout(r, 120));
    await store.getState().setBalance(-2);
    expect(store.getState().balance).toBe(-1);
    expect(native().setBalance).toHaveBeenLastCalledWith(-1);
  });

  it("EQ mati -> native tidak dipanggil, tapi state tetap disimpan", async () => {
    const store = loadStore();
    await store.getState().setEQEnabled(false);
    jest.clearAllMocks();
    await store.getState().setBalance(0.4);
    expect(store.getState().balance).toBe(0.4);
    expect(native().setBalance).not.toHaveBeenCalled();
  });

  it("nyalakan EQ lagi -> balance ikut ter-restore + tercatat di log [DSP] Applied", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(false);
    await store.getState().setBalance(-0.5);
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(native().setBalance).toHaveBeenCalledWith(-0.5);
    const applied = logSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.includes("[DSP] Applied"))
      .at(-1);
    expect(applied).toContain("bal=-0.50");
    logSpy.mockRestore();
  });

  it("resetToDefault mengembalikan balance ke 0", async () => {
    const store = loadStore();
    await store.getState().setBalance(0.6);
    await store.getState().resetToDefault();
    expect(store.getState().balance).toBe(0);
  });

  it("formatBalance + clampBalance: 0 -> Tengah, -0.5 -> Kiri 50, 0.25 -> Kanan 25", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { clampBalance, formatBalance } = require("@/features/equalizer/store/equalizerStore") as {
      clampBalance: (b: number) => number;
      formatBalance: (b: number) => string;
    };
    expect(formatBalance(0)).toBe("Tengah");
    expect(formatBalance(-0.5)).toBe("Kiri 50");
    expect(formatBalance(0.25)).toBe("Kanan 25");
    expect(clampBalance(2)).toBe(1);
    expect(clampBalance(-2)).toBe(-1);
    expect(clampBalance(NaN)).toBe(0);
  });
});

describe("Crossfeed (2026-12-01) — store + native + log [DSP] Applied", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setCrossfeedStrength: jest.Mock;
    };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("default 0 (mati)", () => {
    const store = loadStore();
    expect(store.getState().crossfeedStrength).toBe(0);
  });

  it("setCrossfeedStrength menyimpan + mendorong ke native saat EQ menyala", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();

    await store.getState().setCrossfeedStrength(0.5);

    expect(store.getState().crossfeedStrength).toBe(0.5);
    expect(native().setCrossfeedStrength).toHaveBeenCalledWith(0.5);
  });

  it("clamp 0..1: 2 -> 1, -1 -> 0", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);

    await store.getState().setCrossfeedStrength(2);
    expect(store.getState().crossfeedStrength).toBe(1);
    expect(native().setCrossfeedStrength).toHaveBeenLastCalledWith(1);

    // Throttle native 100 ms: tunggu jendela lewat supaya panggilan
    // kedua jadi leading lagi, bukan trailing yang tertunda.
    await new Promise((r) => setTimeout(r, 120));
    await store.getState().setCrossfeedStrength(-1);
    expect(store.getState().crossfeedStrength).toBe(0);
    expect(native().setCrossfeedStrength).toHaveBeenLastCalledWith(0);
  });

  it("EQ mati -> native tidak dipanggil, tapi state tetap disimpan", async () => {
    const store = loadStore();
    await store.getState().setEQEnabled(false);
    jest.clearAllMocks();
    await store.getState().setCrossfeedStrength(0.4);
    expect(store.getState().crossfeedStrength).toBe(0.4);
    expect(native().setCrossfeedStrength).not.toHaveBeenCalled();
  });

  it("nyalakan EQ lagi -> crossfeed ikut ter-restore + tercatat di log [DSP] Applied", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(false);
    await store.getState().setCrossfeedStrength(0.5);
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    jest.clearAllMocks();

    await store.getState().setEQEnabled(true);

    expect(native().setCrossfeedStrength).toHaveBeenCalledWith(0.5);
    const applied = logSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.includes("[DSP] Applied"))
      .at(-1);
    expect(applied).toContain("xfeed=0.50");
    logSpy.mockRestore();
  });

  it("resetToDefault mengembalikan crossfeed ke 0", async () => {
    const store = loadStore();
    await store.getState().setCrossfeedStrength(0.6);
    await store.getState().resetToDefault();
    expect(store.getState().crossfeedStrength).toBe(0);
  });

  it("formatCrossfeedStrength + clampCrossfeedStrength: 0 -> Mati, 0.5 -> 50%, 1 -> 100%", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { clampCrossfeedStrength, formatCrossfeedStrength } =
      require("@/features/equalizer/store/equalizerStore") as {
        clampCrossfeedStrength: (s: number) => number;
        formatCrossfeedStrength: (s: number) => string;
      };
    expect(formatCrossfeedStrength(0)).toBe("Mati");
    expect(formatCrossfeedStrength(0.5)).toBe("50%");
    expect(formatCrossfeedStrength(1)).toBe("100%");
    expect(clampCrossfeedStrength(2)).toBe(1);
    expect(clampCrossfeedStrength(-1)).toBe(0);
    expect(clampCrossfeedStrength(NaN)).toBe(0);
  });
});

describe("Master gain skala dB (2026-11-19) — preamp −12..+12 dB", () => {
  const helpers = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/store/equalizerStore") as {
      dbToGain: (db: number) => number;
      gainToDb: (gain: number) => number;
      formatMasterGainDb: (db: number) => string;
      clampMasterGainDb: (db: number) => number;
    };

  it("dbToGain: 0 dB = 1×, +12 dB ≈ 3.98×, −12 dB ≈ 0.251×", () => {
    const h = helpers();
    expect(h.dbToGain(0)).toBe(1);
    expect(h.dbToGain(12)).toBeCloseTo(3.981, 3);
    expect(h.dbToGain(-12)).toBeCloseTo(0.251, 3);
    expect(h.dbToGain(-6)).toBeCloseTo(0.501, 3);
  });

  it("gainToDb: 1× = 0 dB, 2× ≈ +6.02 dB, 0.5× ≈ −6.02 dB, 0 -> -Infinity", () => {
    const h = helpers();
    expect(h.gainToDb(1)).toBe(0);
    expect(h.gainToDb(2)).toBeCloseTo(6.021, 3);
    expect(h.gainToDb(0.5)).toBeCloseTo(-6.021, 3);
    expect(h.gainToDb(0)).toBe(-Infinity);
  });

  it("round-trip: dbToGain(gainToDb(x)) ≈ x dan sebaliknya", () => {
    const h = helpers();
    expect(h.dbToGain(h.gainToDb(1.5))).toBeCloseTo(1.5, 10);
    expect(h.gainToDb(h.dbToGain(-12))).toBeCloseTo(-12, 10);
    expect(h.gainToDb(h.dbToGain(3.52))).toBeCloseTo(3.52, 10);
  });

  it("clampMasterGainDb: 20 -> 12, -30 -> -12, NaN -> 0", () => {
    const h = helpers();
    expect(h.clampMasterGainDb(20)).toBe(12);
    expect(h.clampMasterGainDb(-30)).toBe(-12);
    expect(h.clampMasterGainDb(NaN)).toBe(0);
  });

  it("formatMasterGainDb: 0 -> '0 dB', 3.52 -> '+3.5 dB', -12 -> '−12 dB'", () => {
    const h = helpers();
    expect(h.formatMasterGainDb(0)).toBe("0 dB");
    expect(h.formatMasterGainDb(3.52)).toBe("+3.5 dB");
    expect(h.formatMasterGainDb(-12)).toBe("−12 dB");
    expect(h.formatMasterGainDb(12)).toBe("+12 dB");
    expect(h.formatMasterGainDb(0.04)).toBe("0 dB");
    expect(h.formatMasterGainDb(NaN)).toBe("0 dB");
  });

  it("migrate v2: nilai linear lama di-clamp (0 -> lantai −12 dB, 9 -> ~3.98, NaN -> 1.0)", () => {
    const store = loadStore();
    const migrate = store.persist.getOptions().migrate as (
      s: any,
      v: number,
    ) => any;

    expect(migrate({ masterGain: 0 }, 1).masterGain).toBeCloseTo(0.251, 3);
    expect(migrate({ masterGain: 1.5 }, 1).masterGain).toBe(1.5);
    expect(migrate({ masterGain: 9 }, 1).masterGain).toBeCloseTo(3.981, 3);
    expect(migrate({ masterGain: NaN }, 1).masterGain).toBe(1.0);
    expect(migrate({}, 1).masterGain).toBeUndefined();
  });
});

describe("resetToDefault + penanda DSP Guard (clean-cozy 2026-11-19)", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setHrtfEnabled: jest.Mock;
    };

  beforeEach(() => {
    jest.clearAllMocks();
    mockHrtfState.isHrtfEnabled = false;
  });

  it("reset mematikan HRTF + menonaktifkan koreksi headphone", async () => {
    const store = loadStore();
    mockHrtfState.isHrtfEnabled = true;
    await store.getState().resetToDefault();

    expect(mockHrtfState.setHrtfEnabled).toHaveBeenCalledWith(false);
    expect(mockHrtfState.isHrtfEnabled).toBe(false);
    expect(mockHeadphone.deactivate).toHaveBeenCalled();
  });

  it("reset mematikan convolver (toggle OFF, IR tetap tersimpan)", async () => {
    const store = loadStore();
    mockConvolverState.isConvolverEnabled = true;
    mockConvolverState.ir = { name: "Hall.wav" };
    try {
      await store.getState().resetToDefault();

      expect(mockConvolverState.setConvolverEnabled).toHaveBeenCalledWith(
        false,
      );
      expect(mockConvolverState.isConvolverEnabled).toBe(false);
      expect(mockConvolverState.ir).toEqual({ name: "Hall.wav" });
    } finally {
      mockConvolverState.isConvolverEnabled = false;
      mockConvolverState.ir = null;
    }
  });

  it("reset saat EQ menyala -> native menerima hrtf=0 lewat apply", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    mockHrtfState.isHrtfEnabled = true;
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();

    await store.getState().resetToDefault();

    expect(native().setHrtfEnabled).toHaveBeenCalledWith(false, 7);
  });

  it("penanda eqEnabledBeforeBitPerfect default null, bisa di-set dan dihapus", () => {
    const store = loadStore();
    expect(store.getState().eqEnabledBeforeBitPerfect).toBeNull();
    store.getState().setEqEnabledBeforeBitPerfect(true);
    expect(store.getState().eqEnabledBeforeBitPerfect).toBe(true);
    store.getState().setEqEnabledBeforeBitPerfect(false);
    expect(store.getState().eqEnabledBeforeBitPerfect).toBe(false);
    store.getState().setEqEnabledBeforeBitPerfect(null);
    expect(store.getState().eqEnabledBeforeBitPerfect).toBeNull();
  });

  it("penanda DIPERSIST (preferensi tahan restart)", () => {
    const store = loadStore();
    const partialize = store.persist.getOptions().partialize as (
      s: any,
    ) => Record<string, unknown>;
    store.getState().setEqEnabledBeforeBitPerfect(true);
    expect(partialize(store.getState())).toHaveProperty(
      "eqEnabledBeforeBitPerfect",
      true,
    );
  });
});

describe("setEQEnabled mendorong flag P0 ke native (clean-cozy)", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setEqEnabled: jest.Mock;
      setFullEqualizer: jest.Mock;
      releaseAllFX: jest.Mock;
    };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("EQ ON -> setEqEnabled(true) lalu apply; EQ OFF -> setEqEnabled(false), tanpa releaseAllFX", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);

    await store.getState().setEQEnabled(true);
    const n = native();
    expect(n.setEqEnabled).toHaveBeenCalledWith(true, 7);
    expect(n.setFullEqualizer).toHaveBeenCalled();
    expect(n.releaseAllFX).not.toHaveBeenCalled();

    jest.clearAllMocks();
    await store.getState().setEQEnabled(false);
    expect(n.setEqEnabled).toHaveBeenCalledWith(false, 7);
    expect(n.releaseAllFX).not.toHaveBeenCalled();
  });
});

describe("setMasterGain throttle native (P1-9, clean-cozy)", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setMasterGain: jest.Mock;
    };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("tick pertama langsung ke native, tick dalam jendela digabung ke trailing dengan nilai terakhir", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    const n = native();
    jest.clearAllMocks();

    // Leading: state + native langsung.
    await store.getState().setMasterGain(1.2);
    expect(store.getState().masterGain).toBe(1.2);
    expect(n.setMasterGain).toHaveBeenCalledTimes(1);
    expect(n.setMasterGain).toHaveBeenCalledWith(1.2);

    // Dalam jendela: state IKUT di-throttle (bagian 3, logcat #9) —
    // dulu state langsung, native belum; sekarang keduanya mengejar
    // lewat trailing flush yang sama.
    await store.getState().setMasterGain(1.3);
    await store.getState().setMasterGain(1.4);
    expect(store.getState().masterGain).toBe(1.2);
    expect(n.setMasterGain).toHaveBeenCalledTimes(1);

    // Trailing flush: hanya nilai terakhir yang terkirim (state + native).
    await jest.advanceTimersByTimeAsync(100);
    expect(store.getState().masterGain).toBe(1.4);
    expect(n.setMasterGain).toHaveBeenCalledTimes(2);
    expect(n.setMasterGain).toHaveBeenLastCalledWith(1.4);
  });

  it("EQ mati -> tidak ada dorongan native, state tetap tersimpan", async () => {
    const store = loadStore();
    await store.getState().setEQEnabled(false);
    jest.clearAllMocks();
    await store.getState().setMasterGain(1.5);
    expect(store.getState().masterGain).toBe(1.5);
    expect(native().setMasterGain).not.toHaveBeenCalled();
  });
});

describe("logcat #9 — tiga setter drag: throttle + fire-and-forget", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setBassBoost: jest.Mock;
      setVirtualizer: jest.Mock;
      setReverbPreset: jest.Mock;
    };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const enableEq = async (store: ReturnType<typeof loadStore>) => {
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();
  };

  it("drag cepat: banyak tick -> leading + satu trailing, nilai terakhir yang terkirim", async () => {
    const store = loadStore();
    await enableEq(store);
    const n = native();

    await store.getState().setVirtualizer(100); // leading
    await store.getState().setVirtualizer(200); // trailing
    await store.getState().setVirtualizer(300); // dropped
    await store.getState().setVirtualizer(400); // dropped
    expect(n.setVirtualizer).toHaveBeenCalledTimes(1);
    expect(n.setVirtualizer).toHaveBeenLastCalledWith(100, 7);
    // (bagian 3, logcat #9): store set() IKUT di-throttle — dulu
    // langsung per tick, sekarang mengejar lewat trailing flush.
    expect(store.getState().virtualizerLevel).toBe(100);

    await jest.advanceTimersByTimeAsync(100);
    expect(store.getState().virtualizerLevel).toBe(400);
    expect(n.setVirtualizer).toHaveBeenCalledTimes(2);
    expect(n.setVirtualizer).toHaveBeenLastCalledWith(400, 7);
  });

  it("fire-and-forget: aksi kembali sebelum native resolve (tidak menggantung)", async () => {
    const store = loadStore();
    await enableEq(store);
    const n = native();
    // Native tidak pernah resolve — dulu: tiap tick await ini selamanya.
    n.setVirtualizer.mockImplementation(() => new Promise(() => {}));
    await store.getState().setVirtualizer(500);
    expect(n.setVirtualizer).toHaveBeenCalledWith(500, 7);
    expect(store.getState().virtualizerLevel).toBe(500);
  });

  it("reset membatalkan trailing: nilai drag basi tidak menimpa reset", async () => {
    const store = loadStore();
    await enableEq(store);
    const n = native();

    await store.getState().setVirtualizer(100); // leading
    await store.getState().setVirtualizer(900); // trailing terjadwal
    await store.getState().resetToDefault();
    await jest.advanceTimersByTimeAsync(500);

    // Leading 100 + apply reset 0 — trailing 900 TIDAK PERNAH terkirim.
    expect(n.setVirtualizer).not.toHaveBeenCalledWith(900, 7);
    expect(n.setVirtualizer).toHaveBeenLastCalledWith(0, 7);
    expect(store.getState().virtualizerLevel).toBe(0);
  });

  it("bass + reverb ikut pola yang sama (throttle per setter)", async () => {
    const store = loadStore();
    await enableEq(store);
    const n = native();

    await store.getState().setBassBoost(100);
    await store.getState().setBassBoost(900);
    await store.getState().setReverb(1);
    await store.getState().setReverb(6);
    expect(n.setBassBoost).toHaveBeenCalledTimes(1);
    expect(n.setReverbPreset).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(100);
    expect(n.setBassBoost).toHaveBeenLastCalledWith(900, 7);
    expect(n.setReverbPreset).toHaveBeenLastCalledWith(6, 7);
  });
});

describe("Opsi 3 (log #15) — coalescing in-flight saat drag", () => {
  const native = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/nativeInterface").NativeDSPModule as {
      setFullEqualizer: jest.Mock;
      setVirtualizer: jest.Mock;
      setMasterGain: jest.Mock;
    };

  // Modul di-require SESUDAH loadStore (jest.resetModules) supaya
  // instansinya sama dengan yang dipakai store — import top-level di
  // sini akan menunjuk instansi lama yang sudah di-reset.
  const dragState = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/dragState") as typeof import("@/features/equalizer/api/dragState");
  const diagGate = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/shared/utils/diagGate") as typeof import("@/shared/utils/diagGate");
  const dragDiag = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@/features/equalizer/api/dragDiag") as typeof import("@/features/equalizer/api/dragDiag");

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const enableEq = async (store: ReturnType<typeof loadStore>) => {
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    jest.clearAllMocks();
  };

  it("widener: drag aktif + native pending -> tick berikut tidak kirim, nilai terbaru terkirim saat resolve", async () => {
    const store = loadStore();
    await enableEq(store);
    const n = native();
    let resolveNative!: (v: boolean) => void;
    n.setVirtualizer.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveNative = resolve;
        }),
    );
    dragDiag().resetDragDiagState();
    diagGate().setTempDiagEnabled(true);
    dragState().setDragActive(true);
    try {
      await store.getState().setVirtualizer(100); // leading, in-flight
      expect(n.setVirtualizer).toHaveBeenCalledTimes(1);
      expect(n.setVirtualizer).toHaveBeenLastCalledWith(100, 7);
      expect(dragDiag().getSetterState().inFlight.setVirtualizer).toBe(1);
      await jest.advanceTimersByTimeAsync(100); // jendela habis
      await store.getState().setVirtualizer(200); // ditahan
      await store.getState().setVirtualizer(300); // ditahan, menimpa 200
      expect(n.setVirtualizer).toHaveBeenCalledTimes(1); // tetap 1
      expect(dragDiag().getSetterState().inFlight.setVirtualizer).toBe(1);

      resolveNative(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(n.setVirtualizer).toHaveBeenCalledTimes(2);
      expect(n.setVirtualizer).toHaveBeenLastCalledWith(300, 7);
      // Kiriman kedua (300) kini in-flight sendirian — bukan dua.
      expect(dragDiag().getSetterState().inFlight.setVirtualizer).toBe(1);
      resolveNative(true); // kiriman kedua selesai
      await Promise.resolve();
      await Promise.resolve();
      expect(dragDiag().getSetterState().inFlight.setVirtualizer).toBe(0);
    } finally {
      dragState().setDragActive(false);
      diagGate().setTempDiagEnabled(false);
    }
  });

  it("widener: flush saat release (drag off dulu) -> nilai akhir mendarat sekali, tidak ganda sesudah resolve", async () => {
    const store = loadStore();
    await enableEq(store);
    const n = native();
    let resolveNative!: (v: boolean) => void;
    n.setVirtualizer.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveNative = resolve;
        }),
    );
    dragState().setDragActive(true);
    try {
      await store.getState().setVirtualizer(100); // leading, in-flight
      await jest.advanceTimersByTimeAsync(100);
      await store.getState().setVirtualizer(300); // ditahan
      expect(n.setVirtualizer).toHaveBeenCalledTimes(1);
      // Urutan onFinalize: drag off DULU, baru onDragEnd (flush).
      dragState().setDragActive(false);
      store.getState().flushVirtualizerDrag();
      expect(n.setVirtualizer).toHaveBeenCalledTimes(1); // flush no-op
      resolveNative(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(n.setVirtualizer).toHaveBeenCalledTimes(2);
      expect(n.setVirtualizer).toHaveBeenLastCalledWith(300, 7);
      await jest.advanceTimersByTimeAsync(500);
      expect(n.setVirtualizer).toHaveBeenCalledTimes(2); // tidak ganda
    } finally {
      dragState().setDragActive(false);
    }
  });

  it("widener: di luar drag, dua panggilan dengan native pending tetap terkirim dua-duanya", async () => {
    const store = loadStore();
    await enableEq(store);
    const n = native();
    n.setVirtualizer.mockImplementation(() => new Promise(() => {}));
    dragDiag().resetDragDiagState();
    diagGate().setTempDiagEnabled(true);
    try {
      // Drag TIDAK aktif — gating tidak berlaku (perilaku lama).
      await store.getState().setVirtualizer(100);
      await jest.advanceTimersByTimeAsync(100);
      await store.getState().setVirtualizer(200);
      expect(n.setVirtualizer).toHaveBeenCalledTimes(2);
      expect(dragDiag().getSetterState().inFlight.setVirtualizer).toBe(2);
    } finally {
      diagGate().setTempDiagEnabled(false);
    }
  });

  it("master gain ikut coalescing selama drag: nilai terbaru terkirim saat resolve", async () => {
    const store = loadStore();
    store.getState().setAudioSessionId(7);
    await store.getState().setEQEnabled(true);
    const n = native();
    jest.clearAllMocks();
    let resolveNative!: (v: boolean) => void;
    n.setMasterGain.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveNative = resolve;
        }),
    );
    dragState().setDragActive(true);
    try {
      await store.getState().setMasterGain(1.0); // leading, in-flight
      expect(n.setMasterGain).toHaveBeenCalledTimes(1);
      expect(n.setMasterGain).toHaveBeenLastCalledWith(1.0);
      await jest.advanceTimersByTimeAsync(100);
      await store.getState().setMasterGain(1.5); // ditahan
      await store.getState().setMasterGain(2.0); // ditahan, menimpa 1.5
      expect(n.setMasterGain).toHaveBeenCalledTimes(1);
      resolveNative(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(n.setMasterGain).toHaveBeenCalledTimes(2);
      expect(n.setMasterGain).toHaveBeenLastCalledWith(2.0);
    } finally {
      dragState().setDragActive(false);
    }
  });

  it("band gain ikut coalescing selama drag: snapshot terbaru terkirim saat resolve", async () => {
    const store = loadStore();
    await enableEq(store);
    const n = native();
    jest.clearAllMocks();
    let resolveNative!: (v: boolean) => void;
    n.setFullEqualizer.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveNative = resolve;
        }),
    );
    dragState().setDragActive(true);
    try {
      store.getState().setBandGain(0, 5); // leading, in-flight
      expect(n.setFullEqualizer).toHaveBeenCalledTimes(1);
      expect(n.setFullEqualizer).toHaveBeenLastCalledWith(
        [5, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        7,
      );
      await jest.advanceTimersByTimeAsync(100);
      store.getState().setBandGain(0, 8); // ditahan
      store.getState().setBandGain(0, 9); // ditahan, snapshot terbaru
      expect(n.setFullEqualizer).toHaveBeenCalledTimes(1);
      resolveNative(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(n.setFullEqualizer).toHaveBeenCalledTimes(2);
      expect(n.setFullEqualizer).toHaveBeenLastCalledWith(
        [9, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        7,
      );
    } finally {
      dragState().setDragActive(false);
    }
  });
});
