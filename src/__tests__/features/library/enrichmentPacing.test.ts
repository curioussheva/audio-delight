/**
 * enrichmentPacing — throttle worker enrichment (less aggressive).
 *
 * `waitWhilePlaying` murni (predikat + sinyal disuntik) supaya bisa
 * diuji dengan fake timer. Angka-angkanya didokumentasikan di
 * enrichmentPacing.ts (alasan + dampak), di sini dikunci supaya tidak
 * berubah diam-diam.
 */
import {
  ENRICHMENT_INTER_BATCH_YIELD_MS,
  ENRICHMENT_INTER_ITEM_YIELD_MS,
  ENRICHMENT_PLAYBACK_POLL_MS,
  ENRICHMENT_QUEUE_ADD_CHUNK_SIZE,
  waitWhilePlaying,
  yieldToEventLoop,
} from "../../../features/library/services/enrichmentPacing";

describe("angka throttle (dikunci)", () => {
  // LIB-25: jeda 1 dtk/item DIHAPUS — test lama mengunci perilaku
  // pra-fix (1000 ms × N lagu = ±3,6 jam/10 rb lagu). Pipeline v2
  // (antrean SQLite + commit per chunk) meruntuhkan biaya per-item
  // yang dulu butuh jeda itu; yang tersisa yield 10 ms antar item.
  it("yield antar item 10ms (LIB-25: jeda 1000ms pra-fix dihapus)", () => {
    expect(ENRICHMENT_INTER_ITEM_YIELD_MS).toBe(10);
  });

  it("poll playback 2000ms", () => {
    expect(ENRICHMENT_PLAYBACK_POLL_MS).toBe(2000);
  });

  it("jeda antar batch 50ms + chunk antre 250 baris", () => {
    expect(ENRICHMENT_INTER_BATCH_YIELD_MS).toBe(50);
    expect(ENRICHMENT_QUEUE_ADD_CHUNK_SIZE).toBe(250);
  });
});

describe("waitWhilePlaying", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("tidak putar -> langsung kembali tanpa menunggu", async () => {
    const promise = waitWhilePlaying(() => false);
    await expect(promise).resolves.toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("putar lalu jeda -> menunggu sampai predikat false, lalu kembali", async () => {
    let playing = true;
    const promise = waitWhilePlaying(() => playing);
    // Satu poll (2 dtk) berlalu selagi masih putar: belum kembali.
    await jest.advanceTimersByTimeAsync(ENRICHMENT_PLAYBACK_POLL_MS);
    let settled = false;
    void promise.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    // Lagu dijeda -> poll berikutnya melihat false -> kembali.
    playing = false;
    await jest.advanceTimersByTimeAsync(ENRICHMENT_PLAYBACK_POLL_MS);
    await expect(promise).resolves.toBeUndefined();
  });

  it("abort saat putar -> kembali segera (tidak menunggu jeda)", async () => {
    const controller = new AbortController();
    const promise = waitWhilePlaying(() => true, controller.signal);
    controller.abort();
    await jest.advanceTimersByTimeAsync(ENRICHMENT_PLAYBACK_POLL_MS);
    await expect(promise).resolves.toBeUndefined();
  });

  it("poll kustom < 250ms dijepit ke minimum (tidak busy-loop)", async () => {
    let calls = 0;
    const isPlaying = () => {
      calls += 1;
      return calls < 3;
    };
    const promise = waitWhilePlaying(isPlaying, undefined, 0);
    // Dengan jepit 250ms: 2 poll × 250ms cukup untuk 3 panggilan.
    await jest.advanceTimersByTimeAsync(500);
    await expect(promise).resolves.toBeUndefined();
    expect(calls).toBe(3);
  });
});

describe("yieldToEventLoop", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("menunggu durasi yield lalu kembali", async () => {
    let done = false;
    const promise = yieldToEventLoop(50).then(() => {
      done = true;
    });
    await jest.advanceTimersByTimeAsync(49);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await promise;
    expect(done).toBe(true);
  });

  it("signal sudah abort -> langsung kembali tanpa timer", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      yieldToEventLoop(50, controller.signal),
    ).resolves.toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
  });
});
