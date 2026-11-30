/**
 * initialScan.ts — S1 + fix S2-enqueue.
 *
 * Efek initial scan di useScanManager dulunya memanggil
 * `ScanDiffEngine.quickDiff` lalu langsung `setTracks` — hasil diff
 * tidak pernah diteruskan ke rantai pasca-diff, jadi 287 lagu fresh
 * install tidak pernah masuk `ScanQueue`: worker menguras antrean
 * kosong dan "finished" dengan 0 diproses, sementara `unenrichedCount`
 * tetap 287 (lihat S2-worker-investigation.md).
 *
 * Fungsi ini menjalankan satu rantai lengkap yang sama dengan resume
 * quickDiff: quickDiff → setInitialScanCompleted → setTracks →
 * handleResumeDiffResult (queueSongs bila ada lagu baru + jalankan
 * worker enrichment). Dipisah dari efek supaya rantai ini bisa diuji
 * tanpa me-render hook — repo ini tidak punya testing-library dan
 * jest hanya menjalankan `.test.ts`.
 */
import { ScanDiffEngine } from "./ScanDiffEngine";
import { LibraryScanner } from "../api/scanner";
import { MetadataEnricher } from "./MetadataEnricher";
import { handleResumeDiffResult } from "./resumeEnrichment";
import { getAppVersion } from "./fullDiffSchedule";

/**
 * Potongan store yang dipakai initial scan. Metode (bukan properti
 * fungsi) supaya bivarian — store penuh (`setTracks: MediaTrack[]`)
 * tetap bisa dipakai di sini.
 */
export interface InitialScanStore {
  startAutoScan(): void;
  setInitialScanCompleted(): void;
  // LIB-47: initial scan merekonsiliasi seluruh library — sama
  // seperti full diff sukses, jadi stempel jadwal ikut ditulis.
  setFullDiffCompleted(appVersion: string): void;
  setTracks(tracks: unknown[]): void;
}

export async function runInitialScan(store: InitialScanStore): Promise<void> {
  store.startAutoScan();
  // F0 (item 25): instrumentasi per-langkah — console.warn supaya lolos
  // V-7 di release. Satu sesi release fokus scan adalah satu-satunya
  // cara memisahkan getLibrarySongs vs setTracks vs queueSongs.
  const tQuickDiff = Date.now();
  const diffResult = await ScanDiffEngine.quickDiff(undefined, {
    bypassAutoScanGate: true,
  });
  console.warn(`[initialScan] quickDiff ${Date.now() - tQuickDiff} ms`);
  // quickDiff menulis DB saja — cerminkan ke store supaya daftar
  // di UI langsung terisi tanpa menunggu foreground refresh.
  // N3: getLibrarySongs kini melempar saat query gagal (bukan [] lagi).
  // Galat sesaat di sini tidak boleh mengosongkan daftar (jangan
  // setTracks) dan tidak boleh menggagalkan rantai pasca-diff — lewati
  // setTracks, lagu baru tetap diantre + worker tetap jalan di bawah.
  let freshSongs: { id: string; uri: string; isEnriched?: boolean }[] = [];
  try {
    // LIB-50: limit eksplisit (default 1000) — didokumentasikan, bukan
    // diubah: scan perdana memang memuat halaman 1; halaman berikut
    // dimuat loadMore / refresh berikutnya (yang kini mempertahankan
    // jumlah halaman termuat).
    const tGet = Date.now();
    freshSongs = await LibraryScanner.getLibrarySongs({ limit: 1000 });
    console.warn(
      `[initialScan] getLibrarySongs ${freshSongs.length} lagu ${Date.now() - tGet} ms`,
    );
    const tSet = Date.now();
    store.setTracks(freshSongs);
    console.warn(`[initialScan] setTracks ${Date.now() - tSet} ms`);
  } catch (error) {
    console.warn("[initialScan] getLibrarySongs gagal, daftar lama dipertahankan:", error);
  }
  // F2: napas sesudah setTracks — event loop + sampler + render sempat
  // jalan sebelum antrean (rantai ini dulu tanpa satu pun yield).
  await new Promise((r) => setTimeout(r, 0));
  // F1: antre dari DB HANYA lagu yang TIDAK tercakup diff — dulu
  // unenriched-dari-DB (1000) + new-dari-diff (1063) diantre dua-duanya
  // (log #27/#25: "Added 1000" lalu "Added 63"). Jalur N32 tetap hidup
  // sebagai fallback: lagu yang sudah ada di DB tapi bukan "baru" di
  // diff ini (retry sesudah mati di tengah enqueue) tetap diantre dari
  // sini; lagu yang sama dari diff + daftar segar tidak lagi ganda.
  // Gagal antre di sini menggagalkan runInitialScan — flag di bawah
  // tidak ditandai, jadi scan perdana diulang lain kali.
  const diffIds = new Set((diffResult.newSongs ?? []).map((s) => s.id));
  const unenrichedNotInDiff = freshSongs.filter(
    (s) => !s?.isEnriched && !diffIds.has(s.id),
  );
  if (unenrichedNotInDiff.length > 0) {
    const tQueue1 = Date.now();
    await MetadataEnricher.queueSongs(
      unenrichedNotInDiff.map((s) => ({ id: s.id, uri: s.uri })),
    );
    console.warn(
      `[initialScan] queueSongs#1 (DB fallback) ${unenrichedNotInDiff.length} lagu ${Date.now() - tQueue1} ms`,
    );
  }
  // F2: napas sebelum rantai pasca-diff.
  await new Promise((r) => setTimeout(r, 0));
  // S2-enqueue fix: teruskan hasil diff ke rantai pasca-diff yang
  // sama dengan resume quickDiff — antre lagu baru + jalankan worker.
  // Tanpa ini, lagu hasil quickscan awal tidak pernah masuk antrean
  // dan enrichment tidak pernah jalan dari fresh install.
  const tDiffChain = Date.now();
  await handleResumeDiffResult(diffResult);
  console.warn(
    `[initialScan] handleResumeDiffResult ${Date.now() - tDiffChain} ms`,
  );
  // N32: tandai scan perdana selesai HANYA sesudah antrean enrichment
  // dibuat. Dulu setInitialScanCompleted() jalan sebelum getLibrarySongs
  // + handleResumeDiffResult — bila proses mati / rantai gagal di antara
  // keduanya, flag sudah persist true, scan perdana tidak pernah diulang,
  // dan lagu di DB tidak pernah masuk ScanQueue.
  const tFinalize = Date.now();
  store.setInitialScanCompleted();
  // LIB-47: scan perdana = rekonsiliasi penuh — stempel jadwal full
  // diff supaya resume pertama tidak langsung naik tingkat ke full
  // diff yang redundan.
  store.setFullDiffCompleted(getAppVersion());
  console.warn(
    `[initialScan] finalize ${Date.now() - tFinalize} ms — rantai selesai`,
  );
  // F0: marker +6 dtk — menangkap stall KEDUA yang muncul ~6 dtk
  // sesudah antrean selesai (#27 5.214 ms / #25 5.066 ms). Bila warn
  // ini terlambat dari jadwalnya, event loop sedang tertahan.
  // Di test tidak di-arm (timer 6 dtk hanya menembak di tengah run).
  if (process.env.NODE_ENV !== "test") {
    setTimeout(() => {
      console.warn(
        "[initialScan] +6 dtk sesudah rantai selesai (cek stall kedua)",
      );
    }, 6000);
  }
}
