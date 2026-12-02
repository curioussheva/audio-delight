// src/__tests__/features/convolver/builtinIrPresetsStore.test.ts
//
// Store convolver — selectBuiltinPreset (2026-12-02): preset IR bawaan
// ditulis dari base64 bundel ke documentDirectory/convolver/presets/
// (sekali saja) lalu dimuat lewat jalur native yang sama dengan loadIr.
// Native + FileSystem di-mock di sini — yang diuji hanya logika store-nya.

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
  },
}));

const mockSetConvolverEnabled = jest.fn(
  async (_enabled: boolean, _sessionId: number) => true,
);
const mockLoadConvolverIr = jest.fn(async (_path: string) => 0);
const mockClearConvolverIr = jest.fn(async () => true);
const mockGetConvolverIrInfo = jest.fn(async () => ({
  loaded: true,
  active: true,
  sampleRateHz: 48000,
  taps: 2400,
  durationMs: 50,
}));
const mockCreateAudioSession = jest.fn(async () => ({
  sessionId: 7,
  isNew: false,
}));

jest.mock("@/specs/NativeDSPModule", () => ({
  __esModule: true,
  default: {
    createAudioSession: mockCreateAudioSession,
    setConvolverEnabled: mockSetConvolverEnabled,
    loadConvolverIr: mockLoadConvolverIr,
    clearConvolverIr: mockClearConvolverIr,
    getConvolverIrInfo: mockGetConvolverIrInfo,
  },
  ConvolverIrStatus: {
    Ok: 0,
    FileError: 1,
    FormatError: 2,
    TooLong: 3,
    Silent: 4,
    RateError: 5,
    TooHot: 6,
  },
}));

jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));

const existingPaths = new Set<string>();
const mockCopyAsync = jest.fn(async () => {});
const mockDeleteAsync = jest.fn(async () => {});
const mockMakeDirectoryAsync = jest.fn(async () => {});
const mockWriteAsStringAsync = jest.fn(
  async (_uri: string, _contents: string, _options?: object) => {},
);
const mockGetInfoAsync = jest.fn(async (path: string) => ({
  exists: existingPaths.has(path),
}));

jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///doc/",
  cacheDirectory: "file:///cache/",
  getInfoAsync: mockGetInfoAsync,
  makeDirectoryAsync: mockMakeDirectoryAsync,
  copyAsync: mockCopyAsync,
  deleteAsync: mockDeleteAsync,
  writeAsStringAsync: mockWriteAsStringAsync,
  EncodingType: { Base64: "base64" },
}));

// Muat ulang modul store per test supaya state persist selalu segar.
const loadStore = () => {
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const store = require("@/features/convolver/store/convolverStore")
    .useConvolverStore as typeof import("@/features/convolver/store/convolverStore").useConvolverStore;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("@/features/equalizer/api/dspSession").setDspSessionId(7);
  return store;
};

describe("convolverStore selectBuiltinPreset", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    existingPaths.clear();
    mockLoadConvolverIr.mockResolvedValue(0);
    mockGetConvolverIrInfo.mockResolvedValue({
      loaded: true,
      active: true,
      sampleRateHz: 48000,
      taps: 2400,
      durationMs: 50,
    });
  });

  it("preset dikenal, file belum ada -> tulis base64 + load native + meta tersimpan", async () => {
    const store = loadStore();

    const result = await store
      .getState()
      .selectBuiltinPreset("builtin-ir-phantom-room-studio");

    expect(result).toEqual({ ok: true });
    expect(mockWriteAsStringAsync).toHaveBeenCalledTimes(1);
    const [dest, base64, opts] = mockWriteAsStringAsync.mock.calls[0];
    expect(dest).toBe(
      "file:///doc/convolver/presets/builtin-ir-phantom-room-studio.wav",
    );
    expect(typeof base64).toBe("string");
    expect(base64.length).toBeGreaterThan(0);
    expect(opts).toEqual({ encoding: "base64" });
    expect(mockLoadConvolverIr).toHaveBeenCalledWith(
      "/doc/convolver/presets/builtin-ir-phantom-room-studio.wav",
    );
    expect(store.getState().ir).toEqual({
      name: "Phantom Room — Studio",
      path: "file:///doc/convolver/presets/builtin-ir-phantom-room-studio.wav",
      sampleRateHz: 48000,
      taps: 2400,
      durationMs: 50,
    });
    expect(store.getState().lastError).toBeNull();
  });

  it("file preset sudah ada -> tulis ulang dilewati, tetap load native", async () => {
    const store = loadStore();
    existingPaths.add(
      "file:///doc/convolver/presets/builtin-ir-phantom-room-studio.wav",
    );

    const result = await store
      .getState()
      .selectBuiltinPreset("builtin-ir-phantom-room-studio");

    expect(result).toEqual({ ok: true });
    expect(mockWriteAsStringAsync).not.toHaveBeenCalled();
    expect(mockLoadConvolverIr).toHaveBeenCalledWith(
      "/doc/convolver/presets/builtin-ir-phantom-room-studio.wav",
    );
  });

  it("id tidak dikenal -> ok=false + error, native tidak dipanggil", async () => {
    const store = loadStore();

    const result = await store
      .getState()
      .selectBuiltinPreset("builtin-ir-tidak-ada");

    expect(result.ok).toBe(false);
    expect(result.error).toBe("Preset IR tidak ditemukan.");
    expect(mockWriteAsStringAsync).not.toHaveBeenCalled();
    expect(mockLoadConvolverIr).not.toHaveBeenCalled();
    expect(store.getState().ir).toBeNull();
  });

  it("load native ditolak (FormatError) -> error Indonesia + file preset dihapus + IR tetap null", async () => {
    const store = loadStore();
    mockLoadConvolverIr.mockResolvedValue(2);

    const result = await store
      .getState()
      .selectBuiltinPreset("builtin-ir-phantom-room-studio");

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      "Bukan file IR yang didukung (WAV .wav/.irs, PCM/float 8/16/24/32-bit, mono/stereo).",
    );
    expect(mockDeleteAsync).toHaveBeenCalledWith(
      "file:///doc/convolver/presets/builtin-ir-phantom-room-studio.wav",
      { idempotent: true },
    );
    expect(store.getState().ir).toBeNull();
    expect(store.getState().lastError).toBe(result.error);
  });

  it("ganti dari file custom ke preset -> file custom lama dihapus", async () => {
    const store = loadStore();
    store.setState({
      ir: {
        name: "Hall Besar.wav",
        path: "file:///doc/convolver/Hall Besar.wav",
        sampleRateHz: 48000,
        taps: 48000,
        durationMs: 1000,
      },
    });

    const result = await store
      .getState()
      .selectBuiltinPreset("builtin-ir-phantom-room-theater");

    expect(result).toEqual({ ok: true });
    expect(mockDeleteAsync).toHaveBeenCalledWith(
      "file:///doc/convolver/Hall Besar.wav",
      { idempotent: true },
    );
    expect(store.getState().ir?.name).toBe("Phantom Room — Theater");
  });

  it("selectBuiltinPreset saat ON (opsi e) -> disable dulu, load, enable lagi, dalam urutan itu", async () => {
    const store = loadStore();
    await store.getState().setConvolverEnabled(true);
    jest.clearAllMocks();

    const result = await store
      .getState()
      .selectBuiltinPreset("builtin-ir-phantom-room-studio");

    expect(result).toEqual({ ok: true });
    const toggleOrders = mockSetConvolverEnabled.mock.invocationCallOrder;
    const loadOrder = mockLoadConvolverIr.mock.invocationCallOrder[0];
    expect(mockSetConvolverEnabled).toHaveBeenNthCalledWith(1, false, 7);
    expect(mockSetConvolverEnabled).toHaveBeenNthCalledWith(2, true, 7);
    expect(toggleOrders[0]).toBeLessThan(loadOrder);
    expect(loadOrder).toBeLessThan(toggleOrders[1]);
    expect(store.getState().isConvolverEnabled).toBe(true);
    expect(store.getState().ir?.name).toBe("Phantom Room — Studio");
  });

  it("selectBuiltinPreset gagal saat ON (opsi e) -> toggle kembali ON + IR tetap null", async () => {
    const store = loadStore();
    await store.getState().setConvolverEnabled(true);
    jest.clearAllMocks();
    mockLoadConvolverIr.mockResolvedValue(2);

    const result = await store
      .getState()
      .selectBuiltinPreset("builtin-ir-phantom-room-studio");

    expect(result.ok).toBe(false);
    expect(mockSetConvolverEnabled).toHaveBeenNthCalledWith(1, false, 7);
    expect(mockSetConvolverEnabled).toHaveBeenNthCalledWith(2, true, 7);
    expect(store.getState().isConvolverEnabled).toBe(true);
    expect(store.getState().ir).toBeNull();
  });

  it("selectBuiltinPreset saat OFF -> tidak ada toggle tambahan", async () => {
    const store = loadStore();

    const result = await store
      .getState()
      .selectBuiltinPreset("builtin-ir-phantom-room-studio");

    expect(result).toEqual({ ok: true });
    expect(mockSetConvolverEnabled).not.toHaveBeenCalled();
    expect(store.getState().isConvolverEnabled).toBe(false);
  });
});
