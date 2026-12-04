// src/__tests__/features/player/playSongToken.test.ts
//
// PS-1: token request playSong (latest-wins) menggantikan 3 lapis dedupe
// lama (Set in-flight + timer backstop 20 dtk + re-tap <1 dtk). Yang
// dibuktikan di sini:
//   1. tap lagu B saat playSong lagu A masih in-flight di setQueue → A
//      mengembalikan `true` TANPA menimpa state; hanya B yang mendarat
//      (setQueue 2×, play 1× — milik B).
//   2. play() A gagal sesudah B dimulai → error A tidak menimpa
//      playError/state milik B; A mengembalikan `true` (disalip).
//   3. tap ulang lagu yang sama sesudah gagal → retry langsung jalan
//      (tidak ada catatan dedupe 1 dtk yang memblokir).
//   4. tap ganda lagu yang sedang diputar → early return `true`, tidak
//      ada setQueue ulang (perilaku dedupe lama yang dipertahankan).
//
// PS-2 langkah 1: cek `currentSong.id` sebelum seek restore 500 ms
// (dua situs — playSong + setIsPlaying):
//   5. playSong resume (posisi > 0) + lagu tetap → seek posisi restore
//      jalan.
//   6. playSong resume + lagu ganti lewat jalur TANPA playSong
//      (setState langsung, mewakili Next/prev via skipToIndex) →
//      seek posisi lama TIDAK jalan (token PS-1 tidak kedaluwarsa di
//      jalur ini, jadi cek id-lah yang menahan).
//   7. setIsPlaying(true) re-sync + lagu tetap → resume seek jalan.
//   8. setIsPlaying(true) re-sync + lagu ganti dalam 500 ms →
//      resume seek TIDAK jalan.
//
// Harness mengikuti visualizerArm.test.ts (resetModules per test supaya
// token module-level selalu segar).

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
  },
}));

const mockAudioEngine = { getSessionId: jest.fn(() => 123) };

jest.mock("@/features/player/api/engine", () => ({
  audioEngine: mockAudioEngine,
}));

jest.mock("@/features/library/api/scanner", () => ({
  LibraryScanner: { getSongById: jest.fn(async () => null) },
}));

jest.mock("@/features/library/services/lyricsSource", () => ({
  songLyricsToLines: jest.fn(() => []),
  loadLyricsForSong: jest.fn(async () => []),
}));

jest.mock("@/shared/lib/sqlite", () => ({ SongQueries: {}, db: {} }));

const mockPlayback = {
  setQueue: jest.fn(async () => {}),
  play: jest.fn(async () => {}),
  getQueueSize: jest.fn(() => 1),
  jumpTo: jest.fn(async () => {}),
  updateMetadata: jest.fn(),
  updatePlaybackState: jest.fn(),
  updateShuffleMode: jest.fn(),
  updateRepeatMode: jest.fn(),
  seek: jest.fn(async () => {}),
};

jest.mock("@/specs/NativePlaybackService", () => ({
  __esModule: true,
  default: mockPlayback,
}));

const mockNative = {};

jest.mock("@/features/equalizer/api/nativeInterface", () => ({
  __esModule: true,
  default: mockNative,
  NativeDSPModule: mockNative,
}));

jest.mock("@/features/replaygain/apply", () => ({
  applyReplayGainForSong: jest.fn(async () => {}),
}));

const mockVisualizerService = { start: jest.fn(async () => true) };

jest.mock("@/features/visualizer/services/VisualizerService", () => ({
  visualizerService: mockVisualizerService,
}));

jest.mock("@/shared/utils/queueNavigation", () => ({
  findSongByUri: jest.fn(() => null),
  isPlayingFromStatus: jest.fn(() => false),
  shouldCorrectDuration: jest.fn(() => false),
  shouldRestartInsteadOfPrevious: jest.fn(() => false),
  uriMatches: jest.fn(() => false),
  validateQueueIndex: jest.fn(() => 0),
}));

jest.mock("@/shared/utils/audioQuality", () => ({
  isHiRes: () => false,
}));

// Muat ulang modul store per test supaya state module-level (token
// playSong) selalu segar.
const loadStore = () => {
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("@/features/player/store/playerStore")
    .usePlayerStore as typeof import("@/features/player/store/playerStore").usePlayerStore;
};

import type { Song } from "@/shared/types/audio";

const song = (id: string): Song => ({
  id,
  uri: `file:///music/${id}.mp3`,
  title: `Lagu ${id}`,
  artist: "Artis Tes",
  album: "Album Tes",
  duration: 180,
});

const flush = async (n = 3) => {
  for (let i = 0; i < n; i++) {
    await Promise.resolve();
  }
};

describe("PS-1 token request playSong (latest-wins)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockAudioEngine.getSessionId.mockReturnValue(123);
    mockPlayback.play.mockResolvedValue(undefined);
    mockPlayback.setQueue.mockResolvedValue(undefined);
    mockPlayback.getQueueSize.mockReturnValue(1);
    mockPlayback.seek.mockResolvedValue(undefined);
    mockVisualizerService.start.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("tap B saat A in-flight di setQueue → A true tanpa menimpa, hanya B mendarat", async () => {
    const store = loadStore();
    const A = song("a");
    const B = song("b");
    const resolvers: Array<() => void> = [];
    mockPlayback.setQueue.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    );

    const pA = store.getState().playSong(A, [A, B]);
    await flush();
    expect(mockPlayback.setQueue).toHaveBeenCalledTimes(1);
    // B dimulai selagi setQueue A masih menggantung.
    const pB = store.getState().playSong(B, [A, B]);
    await flush();
    expect(mockPlayback.setQueue).toHaveBeenCalledTimes(2);

    // setQueue A selesai duluan — A disalip, berhenti sebelum play().
    resolvers[0]();
    await expect(pA).resolves.toBe(true);
    expect(mockPlayback.play).not.toHaveBeenCalled();
    expect(store.getState().currentSong).toBeNull();

    // setQueue B selesai — B jalan penuh.
    resolvers[1]();
    await expect(pB).resolves.toBe(true);
    expect(mockPlayback.play).toHaveBeenCalledTimes(1);
    expect(store.getState().currentSong?.id).toBe("b");
    expect(store.getState().isPlaying).toBe(true);
    expect(store.getState().playError).toBeNull();
  });

  it("play() A gagal sesudah B dimulai → error A tidak menimpa state B", async () => {
    const store = loadStore();
    const A = song("a");
    const B = song("b");
    let rejectPlayA!: (e: Error) => void;
    mockPlayback.play.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectPlayA = reject;
        }),
    );

    const pA = store.getState().playSong(A, [A, B]);
    await flush();
    expect(mockPlayback.play).toHaveBeenCalledTimes(1);
    const pB = store.getState().playSong(B, [A, B]);
    await expect(pB).resolves.toBe(true);
    expect(store.getState().currentSong?.id).toBe("b");
    expect(store.getState().isPlaying).toBe(true);

    // play() A gagal belakangan — panggilan lama, jangan timpa apa pun.
    rejectPlayA(new Error("decoder gagal"));
    await expect(pA).resolves.toBe(true);
    expect(store.getState().currentSong?.id).toBe("b");
    expect(store.getState().isPlaying).toBe(true);
    expect(store.getState().playError).toBeNull();
  });

  it("tap ulang lagu yang sama sesudah gagal → retry langsung jalan", async () => {
    const store = loadStore();
    const A = song("a");
    mockPlayback.play.mockRejectedValueOnce(new Error("decoder gagal"));
    await expect(
      store.getState().playSong(A, [A]),
    ).resolves.toBe(false);
    expect(store.getState().playError).toBe(
      "Gagal memutar lagu ini. Coba lagu lain.",
    );
    mockPlayback.play.mockResolvedValue(undefined);
    await expect(store.getState().playSong(A, [A])).resolves.toBe(true);
    expect(store.getState().currentSong?.id).toBe("a");
    expect(store.getState().isPlaying).toBe(true);
    expect(store.getState().playError).toBeNull();
  });

  it("tap lagu lain di antrean yang sama -> jumpTo, tanpa setQueue ulang", async () => {
    const store = loadStore();
    const A = song("a");
    const B = song("b");
    const queue = [A, B];
    mockPlayback.getQueueSize.mockReturnValue(2);
    await expect(store.getState().playSong(A, queue)).resolves.toBe(true);
    expect(mockPlayback.setQueue).toHaveBeenCalledTimes(1);
    await expect(store.getState().playSong(B, queue)).resolves.toBe(true);
    // Antrean identik + shuffle mati: cukup jumpTo indeks B.
    expect(mockPlayback.setQueue).toHaveBeenCalledTimes(1);
    expect(mockPlayback.jumpTo).toHaveBeenCalledWith(1);
    expect(store.getState().currentSong?.id).toBe("b");
  });

  it("tap ganda lagu yang sedang diputar → early return, tanpa setQueue ulang", async () => {
    const store = loadStore();
    const A = song("a");
    await expect(store.getState().playSong(A, [A])).resolves.toBe(true);
    expect(mockPlayback.setQueue).toHaveBeenCalledTimes(1);
    await expect(store.getState().playSong(A, [A])).resolves.toBe(true);
    expect(mockPlayback.setQueue).toHaveBeenCalledTimes(1);
    expect(store.getState().currentSong?.id).toBe("a");
    expect(store.getState().isPlaying).toBe(true);
  });
});

describe("PS-2 langkah 1: cek currentSong.id sebelum restore seek", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockAudioEngine.getSessionId.mockReturnValue(123);
    mockPlayback.play.mockResolvedValue(undefined);
    mockPlayback.setQueue.mockResolvedValue(undefined);
    mockPlayback.getQueueSize.mockReturnValue(1);
    mockPlayback.seek.mockResolvedValue(undefined);
    mockVisualizerService.start.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // State "habis restart": lagu A ter-restore dengan posisi 120 dtk,
  // belum diputar — playSong(A) harus resume dari 120.
  const restoreStateA = (store: ReturnType<typeof loadStore>) => {
    store.setState({
      currentSong: song("a"),
      queue: [song("a")],
      position: 120,
      isPlaying: false,
    });
  };

  it("playSong resume + lagu tetap → seek posisi restore jalan", async () => {
    const store = loadStore();
    restoreStateA(store);
    await expect(
      store.getState().playSong(song("a"), [song("a")]),
    ).resolves.toBe(true);
    expect(store.getState().position).toBe(120);
    await jest.advanceTimersByTimeAsync(500);
    expect(mockPlayback.seek).toHaveBeenCalledTimes(1);
    expect(mockPlayback.seek).toHaveBeenCalledWith(120_000);
  });

  it("playSong resume + lagu ganti tanpa playSong → seek posisi lama TIDAK jalan", async () => {
    const store = loadStore();
    restoreStateA(store);
    await expect(
      store.getState().playSong(song("a"), [song("a")]),
    ).resolves.toBe(true);
    // Ganti lagu lewat jalur tanpa playSong (mis. Next/prev via
    // skipToIndex): token PS-1 tidak kedaluwarsa — cek id yang menahan.
    store.setState({ currentSong: song("b") });
    await jest.advanceTimersByTimeAsync(500);
    expect(mockPlayback.seek).not.toHaveBeenCalled();
  });

  it("setIsPlaying re-sync + lagu tetap → resume seek jalan", async () => {
    const store = loadStore();
    const A = song("a");
    store.setState({
      currentSong: A,
      queue: [A],
      position: 90,
      isPlaying: false,
    });
    mockPlayback.getQueueSize.mockReturnValue(0);
    await store.getState().setIsPlaying(true);
    expect(mockPlayback.setQueue).toHaveBeenCalledTimes(1);
    expect(store.getState().isPlaying).toBe(true);
    await jest.advanceTimersByTimeAsync(500);
    expect(mockPlayback.seek).toHaveBeenCalledTimes(1);
    expect(mockPlayback.seek).toHaveBeenCalledWith(90_000);
  });

  it("setIsPlaying re-sync + lagu ganti dalam 500 ms → resume seek TIDAK jalan", async () => {
    const store = loadStore();
    const A = song("a");
    store.setState({
      currentSong: A,
      queue: [A],
      position: 90,
      isPlaying: false,
    });
    mockPlayback.getQueueSize.mockReturnValue(0);
    await store.getState().setIsPlaying(true);
    store.setState({ currentSong: song("b") });
    await jest.advanceTimersByTimeAsync(500);
    expect(mockPlayback.seek).not.toHaveBeenCalled();
  });
});
