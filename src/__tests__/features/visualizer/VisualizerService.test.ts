/**
 * Unit test VisualizerService — multi-subscriber (2026-11-10).
 *
 * Service ini mengimpor react-native (AppState) dan spec TurboModule, jadi
 * kedua modul itu di-mock DI FILE INI SAJA (jest.mock lokal): AppState
 * palsu + bridge native palsu (startVisualizer resolve true, getFFTData
 * mengembalikan 128 bin 0.5). Mock tidak menyebar ke suite lain, dan
 * config Jest repo (logika murni, tanpa preset RN) tetap berlaku untuk
 * semua test lain.
 *
 * Yang diuji: fan-out ke semua subscriber, unsubscribe satu tidak
 * mematikan yang lain, subscriber terakhir pergi -> polling berhenti,
 * start() sebelum ada subscriber -> auto-start saat subscriber pertama
 * mendaftar, dan subscriber SharedValue ikut menerima data.
 */

jest.mock("react-native", () => ({
  AppState: { addEventListener: mockAppStateAddEventListener },
  Platform: { OS: "android" },
}));

const FFT_DATA = Array.from({ length: 128 }, () => 0.5);

const mockAppStateAddEventListener = jest.fn(
  (_event: string, _handler: (state: string) => void) => ({
    remove: jest.fn(),
  }),
);

const mockStartVisualizer = jest.fn(async () => true);
const mockStopVisualizer = jest.fn(() => {});
const mockGetFFTData = jest.fn(async () => [...FFT_DATA]);

jest.mock("../../../specs/NativeVisualizerBridge", () => ({
  __esModule: true,
  default: {
    startVisualizer: mockStartVisualizer,
    stopVisualizer: mockStopVisualizer,
    getFFTData: mockGetFFTData,
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  },
}));

import { visualizerService } from "../../../features/visualizer/services/VisualizerService";
import { setDragActive } from "../../../features/equalizer/api/dragState";

// VS-1: handler AppState yang didaftarkan konstruktor service (sekali,
// saat import) — dipakai tes "foreground saat suspended". Diambil DI
// SINI, bukan lazily: clearAllMocks di beforeEach menghapus riwayat
// calls, tapi referensi handler-nya tetap valid.
const appStateHandler = mockAppStateAddEventListener.mock.calls[0][1];

describe("VisualizerService (multi-subscriber)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    visualizerService.destroy();
    // Item 2: flag drag module-level — jangan bocor ke test berikut.
    setDragActive(false);
    jest.useRealTimers();
  });

  const frames = async (ms = 100) => {
    await jest.advanceTimersByTimeAsync(ms);
  };

  // E1 (2026-11-19, lag visualizer): default polling 50 ms (dulu 100).
  // HARUS jadi test pertama di file — subscribe dengan config di test lain
  // mengubah config singleton (merge), jadi default hanya terlihat sebelum
  // ada yang meng-override. Tanpa config, 100 ms = 2 tick (t=50, t=100).
  // ITEM 4 (2026-11-21): data mock konstan 0.5 — tick ke-2 dilewati
  // fan-out-nya (tidak berubah dalam epsilon), jadi yang mengukur
  // interval polling adalah getFFTData (2×), bukan callback (1×).
  test("default polling interval 50 ms (E1)", async () => {
    const received: number[][] = [];
    visualizerService.setDataCallback((d) => received.push(d));

    const ok = await visualizerService.start(123);
    expect(ok).toBe(true);

    await frames(100);

    expect(mockGetFFTData.mock.calls.length).toBe(2);
    expect(received.length).toBe(1);
  });

  // ITEM 4 (2026-11-21): fan-out dilewati bila data tidak berubah,
  // jalan lagi begitu data berubah. Mock mengembalikan 0.5 konstan:
  // smoothed = 0.5 persis sejak tick pertama, jadi hanya tick pertama
  // yang sampai ke callback walau polling tetap jalan tiap 10 ms;
  // begitu mock berubah ke 0.9, fan-out jalan lagi.
  test("fan-out dilewati bila data tidak berubah, jalan lagi bila berubah", async () => {
    const received: number[][] = [];
    visualizerService.setDataCallback((d) => received.push(d), {
      pollingIntervalMs: 10,
    });

    const ok = await visualizerService.start(123);
    expect(ok).toBe(true);

    await frames(100);

    expect(mockGetFFTData.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(received.length).toBe(1);
    expect(received[0][0]).toBe(0.5);

    mockGetFFTData.mockImplementation(async () =>
      Array.from({ length: 128 }, () => 0.9),
    );
    await frames(50);

    expect(received.length).toBeGreaterThan(1);
    expect(received[received.length - 1][0]).toBeGreaterThan(0.5);

    // Kembalikan mock ke data kanonik — mockImplementation tidak
    // di-reset clearAllMocks di beforeEach, jangan bocor ke test berikut.
    mockGetFFTData.mockImplementation(async () => [...FFT_DATA]);
  });

  // Item 2 (2026-11-21): poll melambat saat drag aktif — 50 ms -> 100 ms
  // efektif (lewati tiap tick genap; spektrum tetap jalan 10 Hz, bukan
  // beku), kembali penuh sesudah drag selesai. Interval 10 ms di sini:
  // 100 ms drag = 10 tick -> ~5 poll (bukan ~10); 50 ms sesudah drag ->
  // ~5 poll lagi. Rentang, bukan angka eksak — satu tick bisa bergeser
  // oleh resolusi async getFFTData.
  test("poll melambat saat drag aktif, kembali penuh sesudah drag", async () => {
    visualizerService.setDataCallback(() => {}, {
      pollingIntervalMs: 10,
    });

    const ok = await visualizerService.start(123);
    expect(ok).toBe(true);

    await frames(50);
    const baseline = mockGetFFTData.mock.calls.length;
    expect(baseline).toBeGreaterThanOrEqual(4);

    setDragActive(true);
    await frames(100);
    const duringDrag = mockGetFFTData.mock.calls.length - baseline;
    expect(duringDrag).toBeGreaterThanOrEqual(4);
    expect(duringDrag).toBeLessThanOrEqual(6);

    setDragActive(false);
    await frames(50);
    const afterDrag =
      mockGetFFTData.mock.calls.length - baseline - duringDrag;
    expect(afterDrag).toBeGreaterThanOrEqual(4);
  });

  test("fan-out: dua callback sama-sama menerima data", async () => {
    const receivedA: number[][] = [];
    const receivedB: number[][] = [];
    visualizerService.setDataCallback((d) => receivedA.push(d), {
      pollingIntervalMs: 10,
    });
    visualizerService.setDataCallback((d) => receivedB.push(d), {
      pollingIntervalMs: 10,
    });

    const ok = await visualizerService.start(123);
    expect(ok).toBe(true);

    await frames(100);

    expect(receivedA.length).toBeGreaterThan(0);
    expect(receivedB.length).toBeGreaterThan(0);
    expect(receivedA[0]).toHaveLength(128);
    expect(receivedB[0]).toHaveLength(128);
    expect(visualizerService.getStatus().subscriberCount).toBe(2);
  });

  test("unsubscribe satu callback, yang lain tetap menerima data", async () => {
    // ITEM 4 (2026-11-21): data mock default konstan 0.5 — fan-out
    // tick ke-2 dst. dilewati (tidak berubah), jadi test ini butuh data
    // yang BERUBAH tiap tick (0.5/0.6 bergantian) supaya callback
    // yang tersisa benar-benar menerima data baru sesudah unsubscribe.
    let toggle = false;
    mockGetFFTData.mockImplementation(async () => {
      toggle = !toggle;
      return Array.from({ length: 128 }, () => (toggle ? 0.5 : 0.6));
    });
    const receivedA: number[][] = [];
    const receivedB: number[][] = [];
    const unsubA = visualizerService.setDataCallback(
      (d) => receivedA.push(d),
      { pollingIntervalMs: 10 },
    );
    visualizerService.setDataCallback((d) => receivedB.push(d), {
      pollingIntervalMs: 10,
    });

    await visualizerService.start(123);
    await frames(50);

    expect(receivedA.length).toBeGreaterThan(0);
    expect(receivedB.length).toBeGreaterThan(0);

    const countA = receivedA.length;
    const countB = receivedB.length;
    unsubA();

    expect(visualizerService.getStatus().subscriberCount).toBe(1);
    expect(visualizerService.getStatus().isStarted).toBe(true);

    await frames(50);

    expect(receivedA.length).toBe(countA);
    expect(receivedB.length).toBeGreaterThan(countB);

    // Kembalikan mock ke data kanonik (lihat test ITEM 4 di atas).
    mockGetFFTData.mockImplementation(async () => [...FFT_DATA]);
  });

  test("subscriber terakhir pergi -> polling berhenti", async () => {
    const unsub = visualizerService.setDataCallback(() => {}, {
      pollingIntervalMs: 10,
    });

    await visualizerService.start(123);
    await frames(50);

    const callsAfterStart = mockGetFFTData.mock.calls.length;
    expect(callsAfterStart).toBeGreaterThan(0);

    unsub();

    expect(visualizerService.getStatus().isStarted).toBe(false);
    expect(mockStopVisualizer).toHaveBeenCalled();

    await frames(100);

    expect(mockGetFFTData.mock.calls.length).toBe(callsAfterStart);
  });

  test("start() sebelum ada subscriber -> auto-start saat subscriber pertama mendaftar", async () => {
    const ok = await visualizerService.start(123);
    expect(ok).toBe(false); // belum ada subscriber, sesi di-queue

    const received: number[][] = [];
    visualizerService.setDataCallback((d) => received.push(d), {
      pollingIntervalMs: 10,
    });

    await frames(100);

    expect(received.length).toBeGreaterThan(0);
    expect(visualizerService.getStatus().isStarted).toBe(true);
  });

  test("item 28: subscribe lalu start dalam satu tick -> SATU startVisualizer (guard in-flight)", async () => {
    // Urutan efek komponen (#28): arm playerStore (start tanpa
    // subscriber -> pending), lalu subscribe (maybeStartForSubscribers
    // -> doStart #1) lalu start() langsung (doStart #2) — dua
    // "Started" 1 ms apart. Dengan guard, start() kedua menunggu
    // janji yang sama.
    let resolveStart!: (v: boolean) => void;
    const startPromise = new Promise<boolean>((r) => {
      resolveStart = r;
    });
    mockStartVisualizer.mockImplementationOnce(() => startPromise);

    const queued = await visualizerService.start(777);
    expect(queued).toBe(false); // belum ada subscriber, sesi di-queue

    const sv = { value: [] as number[] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    visualizerService.subscribeSharedValue(sv as any, {
      pollingIntervalMs: 10,
    });
    const p2 = visualizerService.start(777);

    // Native baru dipanggil SEKALI walau dua jalur start bersamaan.
    expect(mockStartVisualizer).toHaveBeenCalledTimes(1);

    resolveStart(true);
    await expect(p2).resolves.toBe(true);
    expect(visualizerService.getStatus().isStarted).toBe(true);
    expect(mockStartVisualizer).toHaveBeenCalledTimes(1);
  });

  test("subscriber SharedValue ikut menerima data", async () => {
    const sv = { value: [] as number[] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    visualizerService.initialize(sv as any, { pollingIntervalMs: 10 });

    await visualizerService.start(123);
    await frames(100);

    expect(sv.value).toHaveLength(128);
    expect(visualizerService.getStatus().subscriberCount).toBe(1);
  });

  // U-P2-27: kanal error — dulu private onError tanpa setter, tidak ada
  // yang pernah membaca kegagalan polling. Sekarang setOnError aditif.
  test("setOnError: kegagalan polling pertama dilaporkan sekali saja", async () => {
    mockGetFFTData.mockImplementation(async () => {
      throw new Error("native gagal");
    });
    const errors: unknown[] = [];
    const errors2: unknown[] = [];
    visualizerService.setOnError((e) => errors.push(e));
    visualizerService.setOnError((e) => errors2.push(e));
    visualizerService.setDataCallback(() => {}, { pollingIntervalMs: 10 });

    await visualizerService.start(123);
    await frames(100); // ~10 kegagalan berturut-turut

    expect(errors).toHaveLength(1);
    expect(errors2).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
  });

  test("setOnError: unsubscribe menghentikan pemberitahuan", async () => {
    mockGetFFTData.mockImplementation(async () => {
      throw new Error("native gagal");
    });
    const errors: unknown[] = [];
    const unsub = visualizerService.setOnError((e) => errors.push(e));
    unsub();
    visualizerService.setDataCallback(() => {}, { pollingIntervalMs: 10 });

    await visualizerService.start(123);
    await frames(100);

    expect(errors).toHaveLength(0);
  });

  // VS-1 (2026-11-30): suspend()/resume() — engine masuk/keluar
  // bit-perfect lewat SERVICE, bukan bridge (V-3: stopVisualizer()
  // bridge di belakang service membuat start(sesiSama) no-op dan
  // polling 20 Hz terus menembak native yang sudah berhenti).
  describe("suspend()/resume() (VS-1)", () => {
    test("suspend() menghentikan polling + native, status isSuspended", async () => {
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      await frames(50);
      expect(mockGetFFTData.mock.calls.length).toBeGreaterThan(0);

      visualizerService.suspend();

      expect(visualizerService.getStatus().isSuspended).toBe(true);
      expect(visualizerService.getStatus().isStarted).toBe(false);
      expect(mockStopVisualizer).toHaveBeenCalledTimes(1);
      const callsAfterSuspend = mockGetFFTData.mock.calls.length;
      await frames(100);
      expect(mockGetFFTData.mock.calls.length).toBe(callsAfterSuspend);
    });

    test("suspend() idempotent: stop native sekali saja", async () => {
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      visualizerService.suspend();
      visualizerService.suspend();
      expect(mockStopVisualizer).toHaveBeenCalledTimes(1);
    });

    test("start() saat suspended tidak me-restart native, tapi mencatat sesi terbaru", async () => {
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      visualizerService.suspend();
      jest.clearAllMocks();

      const ok = await visualizerService.start(456);

      expect(ok).toBe(false);
      expect(mockStartVisualizer).not.toHaveBeenCalled();
      expect(visualizerService.getStatus().sessionId).toBe(456);
    });

    test("resume() menghidupkan lagi sesi yang sama + polling jalan lagi", async () => {
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      await frames(50);
      visualizerService.suspend();
      const callsAfterSuspend = mockGetFFTData.mock.calls.length;

      const ok = await visualizerService.resume();

      expect(ok).toBe(true);
      expect(visualizerService.getStatus().isSuspended).toBe(false);
      expect(visualizerService.getStatus().isStarted).toBe(true);
      expect(mockStartVisualizer).toHaveBeenLastCalledWith(123);
      await frames(50);
      expect(mockGetFFTData.mock.calls.length).toBeGreaterThan(
        callsAfterSuspend,
      );
    });

    test("resume() menghidupkan sesi TERBARU bila ganti lagu saat suspended", async () => {
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      visualizerService.suspend();
      await visualizerService.start(456); // arm lagu baru saat suspended

      await visualizerService.resume();

      expect(mockStartVisualizer).toHaveBeenLastCalledWith(456);
    });

    test("resume() tanpa suspend: no-op (kembalikan isStarted)", async () => {
      expect(await visualizerService.resume()).toBe(false); // belum start
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      const startsBefore = mockStartVisualizer.mock.calls.length;
      expect(await visualizerService.resume()).toBe(true);
      expect(mockStartVisualizer.mock.calls.length).toBe(startsBefore);
    });

    test("foreground AppState saat suspended tidak me-restart (tahanan engine)", async () => {
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      visualizerService.pause(); // pause AppState dulu (isPaused=true)
      visualizerService.suspend();
      jest.clearAllMocks();

      appStateHandler("active"); // kembali foreground, masih bit-perfect

      expect(mockStartVisualizer).not.toHaveBeenCalled();
      expect(visualizerService.getStatus().isSuspended).toBe(true);
      expect(visualizerService.getStatus().isStarted).toBe(false);

      // resume() engine (keluar bit-perfect) menghidupkan lagi.
      expect(await visualizerService.resume()).toBe(true);
      expect(mockStartVisualizer).toHaveBeenCalledWith(123);
    });

    test("setOnSuspendChange diberitahu tiap perubahan + unsubscribe", async () => {
      const seen: boolean[] = [];
      const seen2: boolean[] = [];
      visualizerService.setOnSuspendChange((s) => seen.push(s));
      const unsub2 = visualizerService.setOnSuspendChange((s) =>
        seen2.push(s),
      );
      unsub2();
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);

      visualizerService.suspend();
      expect(seen).toEqual([true]);
      expect(seen2).toEqual([]);

      await visualizerService.resume();
      expect(seen).toEqual([true, false]);
    });

    test("setOnStartedChange diberitahu tiap transisi + unsubscribe", async () => {
      const seen: boolean[] = [];
      const seen2: boolean[] = [];
      visualizerService.setOnStartedChange((s) => seen.push(s));
      const unsub2 = visualizerService.setOnStartedChange((s) =>
        seen2.push(s),
      );
      unsub2();
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      expect(seen).toEqual([true]);
      expect(seen2).toEqual([]);

      visualizerService.pause();
      expect(seen).toEqual([true, false]);

      await visualizerService.resume();
      expect(seen).toEqual([true, false, true]);
    });

    test("stop() mencabut tahanan suspend", async () => {
      visualizerService.setDataCallback(() => {}, {
        pollingIntervalMs: 10,
      });
      await visualizerService.start(123);
      visualizerService.suspend();
      expect(visualizerService.getStatus().isSuspended).toBe(true);

      visualizerService.stop();

      expect(visualizerService.getStatus().isSuspended).toBe(false);
      expect(visualizerService.getStatus().sessionId).toBe(0);
    });
  });
});
