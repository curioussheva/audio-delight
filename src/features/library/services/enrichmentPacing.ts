/**
 * enrichmentPacing.ts — throttle worker enrichment (less aggressive).
 *
 * Angka di sini BUKAN angka ajaib — masing-masing punya alasan dan
 * dampak yang terukur (lihat laporan scan-auto-options-report.md):
 *
 * - INTER_ITEM_YIELD_MS = 10 (LIB-25 — dulu INTER_ITEM_DELAY_MS =
 *   1000): yield singkat antar item worker. Jeda 1 dtk dulu perlu
 *   karena per-item cost sangat besar (parse + stringify JSON SELURUH
 *   antrean AsyncStorage + `tracks.find` O(n) + autocommit DB +
 *   `markAsEnriched` O(n) + `persist` setItem per lagu — log HP
 *   2026-11-18: [JSLag] sampai 4200ms). Pipeline v2 meruntuhkan biaya
 *   itu (antrean SQLite, indeks id→track, SATU transaksi + SATU set()
 *   per chunk ±20), jadi jeda 1 dtk/item hanya memperlambat tanpa
 *   menahan lag: ±1,3 dtk/lagu → ±3,6 jam untuk 10 rb lagu. Yield
 *   10 ms (sama seperti batch manual) cukup memberi thread JS napas
 *   antar item. Jeda saat lagu diputar TETAP (waitWhilePlaying) —
 *   itu gerbang playback, bukan throttle I/O.
 * - PLAYBACK_POLL_MS = 2000: interval pengecekan ulang saat worker
 *   menunggu lagu berhenti diputar. 2 dtk cukup responsif (worker
 *   lanjut ≤2 dtk setelah jeda) tanpa polling ketat.
 *
 * `waitWhilePlaying` sengaja murni (predikat + sinyal disuntik) supaya
 * bisa diuji jest dengan fake timer — worker sendiri (`MetadataEnricher`)
 * tidak bisa diuji di jest repo ini (mengimpor modul native).
 */
export const ENRICHMENT_INTER_ITEM_YIELD_MS = 10;
export const ENRICHMENT_PLAYBACK_POLL_MS = 2000;

/** Jeda minimum antar poll supaya predikat yang salah tidak busy-loop. */
const MIN_POLL_MS = 250;

export async function waitWhilePlaying(
  isPlaying: () => boolean,
  signal?: AbortSignal,
  pollMs: number = ENRICHMENT_PLAYBACK_POLL_MS,
): Promise<void> {
  const interval = Math.max(MIN_POLL_MS, pollMs);
  while (isPlaying()) {
    if (signal?.aborted) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
    if (signal?.aborted) return;
  }
}

/**
 * Jeda antar batch/chunk enrichment (commit per 5 di enrichBatch,
 * chunk worker ±20): napas lebih panjang dari yield per item supaya
 * render/playback tick sempat jalan di antara dua batch tulis.
 * Log 2026-12-03: enrichment manual 1.000 lagu di tengah playback
 * memicu JSLag 542–2.162 ms; konkurensi tetap serial (1 item),
 * jeda ini yang menurunkan tekanan ke thread JS.
 */
export const ENRICHMENT_INTER_BATCH_YIELD_MS = 50;

/** Baris per executeBatch saat mengantre (queueSongs/ScanQueue.add). */
export const ENRICHMENT_QUEUE_ADD_CHUNK_SIZE = 250;

/**
 * Yield ke event loop. `signal` dibatalkan -> kembali segera sesudah
 * timer (pemanggil tetap mengecek signal sendiri sebelum lanjut).
 */
export async function yieldToEventLoop(
  ms: number = ENRICHMENT_INTER_ITEM_YIELD_MS,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}
