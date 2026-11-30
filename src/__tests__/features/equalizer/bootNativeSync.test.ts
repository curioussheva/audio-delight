// EQ-10/LY-6/LIB-14 — bootNativeSync: tunggu hydrate lalu initialize
// EQ store; retry sekali bila initialize tidak mengunci (tanpa sesi).
//
// `bootNativeSync` di-require malas (bukan import statis): factory
// jest.mock di-hoist ke atas file, dan import statis akan mengevaluasi
// modul + factory-nya sebelum `const mock*` di bawah terinisialisasi.
const mockWhenHydrated = jest.fn(async (..._args: unknown[]) => {});

jest.mock("@/shared/utils/whenHydrated", () => ({
  __esModule: true,
  whenHydrated: mockWhenHydrated,
}));

const mockEqState = {
  isInitialized: false,
  initialize: jest.fn(async () => {
    mockEqState.isInitialized = true;
  }),
};

jest.mock("@/features/equalizer/store/equalizerStore", () => ({
  __esModule: true,
  useEqualizerStore: { getState: () => mockEqState },
}));

const mockStore = () => ({ getState: () => ({}) });

jest.mock("@/features/library/store/libraryStore", () => ({
  __esModule: true,
  useLibraryStore: mockStore(),
}));
jest.mock("@/features/crossfade/store/crossfadeStore", () => ({
  __esModule: true,
  useCrossfadeStore: mockStore(),
}));
jest.mock("@/features/gapless/store/gaplessStore", () => ({
  __esModule: true,
  useGaplessStore: mockStore(),
}));
jest.mock("@/features/convolver/store/convolverStore", () => ({
  __esModule: true,
  useConvolverStore: mockStore(),
}));
jest.mock("@/features/hrtf/store/hrtfStore", () => ({
  __esModule: true,
  useHrtfStore: mockStore(),
}));
jest.mock("@/features/replaygain/store/replayGainStore", () => ({
  __esModule: true,
  useReplayGainStore: mockStore(),
}));
jest.mock("@/features/headphone/store/headphoneStore", () => ({
  __esModule: true,
  useHeadphoneStore: mockStore(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { bootNativeSync } = require("../../../features/equalizer/api/bootNativeSync") as {
  bootNativeSync: () => Promise<void>;
};

describe("bootNativeSync", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockEqState.isInitialized = false;
    mockEqState.initialize = jest.fn(async () => {
      mockEqState.isInitialized = true;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("menunggu hydrate 8 store lalu initialize sekali (tanpa retry)", async () => {
    await bootNativeSync();

    expect(mockWhenHydrated).toHaveBeenCalledTimes(1);
    const waited = mockWhenHydrated.mock.calls[0][0] as unknown[];
    expect(waited).toHaveLength(8);
    expect(mockEqState.initialize).toHaveBeenCalledTimes(1);
  });

  test("LY-6: initialize tanpa kunci → retry sekali sesudah jeda", async () => {
    // Simulasi sesi belum ada: initialize pertama tidak mengunci.
    mockEqState.initialize = jest.fn(async () => {
      // isInitialized tetap false — percobaan kedua mengunci.
      if (mockEqState.initialize.mock.calls.length > 1) {
        mockEqState.isInitialized = true;
      }
    });

    const done = bootNativeSync();
    // Jeda retry 1 dtk belum jalan — baru 1 panggilan.
    await Promise.resolve();
    expect(mockEqState.initialize).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1000);
    await done;
    expect(mockEqState.initialize).toHaveBeenCalledTimes(2);
  });

  test("gagal hydrate/initialize tidak melempar (boot tetap lanjut)", async () => {
    mockWhenHydrated.mockRejectedValueOnce(new Error("storage rusak"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(bootNativeSync()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("[bootNativeSync]"),
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
