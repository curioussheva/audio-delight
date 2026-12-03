/**
 * src/features/library/services/MetadataEnricher.ts
 * Pristine Audio - Background processor untuk metadata extraction & deep analysis
 */

import { ScanQueue, ENRICHMENT_QUEUE_CHUNK_SIZE } from "./ScanQueue";
import MetadataExtractor from "../api/metadata";
import {
  MediaStore,
  NativeSong,
} from "../native/MediaStoreModule";
import { LibraryScanner } from "../api/scanner";
import { useLibraryStore, type MediaTrack } from "../store/libraryStore";
import { analyzeBitDepth } from "../../audio/api/BitDepthVerifier";
import { readSidecarLrc } from "./lyricsSource";
// L2: jangan hidupkan lagi lirik yang diatur manual user (penanda I3).
import { isLyricsManuallySet } from "../utils/lyricsEdit";
import {
  ENRICHMENT_INTER_BATCH_YIELD_MS,
  ENRICHMENT_INTER_ITEM_YIELD_MS,
  ENRICHMENT_PLAYBACK_POLL_MS,
  waitWhilePlaying,
  yieldToEventLoop,
} from "./enrichmentPacing";
import type { QueueItem, EnrichmentLevel } from "../types/scan";
import { buildNativeSongMap } from "./nativeSongCache";
import { Song } from "@/shared/types/audio";
import { isHiRes, isLosslessCodec } from "@/shared/utils/audioQuality";

export class MetadataEnricher {
  private static isRunning = false;
  private static abortController: AbortController | null = null;
  private static processedCount = 0;

  // LIB-25: tidak ada lagi buffer commit per-lagu — worker mengumpul
  // hasil satu chunk lalu commit SEKALI (updateMetadataBatch +
  // markTracksEnriched, lihat commitChunk di bawah). Buffer lama
  // (flush per 5) digantikan commit per chunk (±20 lagu).

  // N11: generasi worker-run. `stop()` menaikkan generasi — start yang
  // sedang menunggu kunci (N5) atau pemanasan cache saat stop datang
  // harus batal, bukan jalan diam-diam setelah toggle OFF; sebaliknya
  // start BARU sesudah stop tidak boleh dimatikan oleh `finally` start
  // lama (yang mengeset isRunning=false) — lihat re-assert di bawah.
  private static runGeneration = 0;

  // J2-1: cache uri -> NativeSong, dibangun SEKALI per worker-run / batch
  // dari satu queryAudioFiles. Enrichment lookup di memori, bukan query
  // MediaStore penuh per lagu. null = belum dibangun atau query gagal.
  // Sisa J2-1: lookup yang MISS tidak langsung jatuh ke extract(uri)
  // per lagu — processItem merefresh cache dari SQLite dulu (DB-only,
  // murah; lihat refreshNativeSongCacheFromDb). Hanya lagu yang memang
  // tidak ada di DB yang tetap memakai extract(uri) seperti dulu.
  private static nativeSongCache: Map<string, NativeSong> | null = null;

  // F0 (item 25): hitungan sumber extract per run — cache-hit rate
  // worker. Direset tiap run (worker/batch) dan dilaporkan satu baris
  // di akhir run (logCacheHitRate). Bila miss sistematis (format URI
  // antrean vs DB tidak sama), tiap item membayar query MediaStore
  // penuh — itu temuan tersendiri yang hanya terlihat dari angka ini.
  private static cacheWarmHits = 0;
  private static cacheRefreshHits = 0;
  private static cacheExtractFallbacks = 0;

  private static resetCacheStats(): void {
    this.cacheWarmHits = 0;
    this.cacheRefreshHits = 0;
    this.cacheExtractFallbacks = 0;
  }

  private static logCacheHitRate(): void {
    const total =
      this.cacheWarmHits + this.cacheRefreshHits + this.cacheExtractFallbacks;
    if (total === 0) return;
    console.warn(
      `[MetadataEnricher] cache hit rate: ${this.cacheWarmHits + this.cacheRefreshHits}/${total} ` +
        `(warm ${this.cacheWarmHits}, refresh ${this.cacheRefreshHits}, extract-uri ${this.cacheExtractFallbacks})`,
    );
  }

  /**
   * N5: satu kunci bersama worker (`startBackgroundWorker`) dan batch
   * manual (`enrichBatch`). Sebelumnya keduanya bisa jalan bersamaan dan
   * berbagi `nativeSongCache` statis (yang selesai duluan men-null-kan
   * cache di tengah jalan pihak lain) serta sama-sama memanggil
   * `store.finishEnrichment`. Kunci ini rantai promise: yang datang kedua
   * MENUNGGU giliran, bukan gagal — baik worker maupun batch pada akhirnya
   * mengerjakan bagiannya, hanya tidak bersamaan.
   *
   * `signal` (batch): bila dibatalkan selagi menunggu giliran, kembalikan
   * null dan lepas slot antrean supaya rantai tidak macet; pemanggil lalu
   * melaporkan semua lagu sebagai skipped, seperti batal di tengah loop.
   */
  private static enrichmentLock: Promise<void> = Promise.resolve();

  private static async acquireEnrichmentLock(
    signal?: AbortSignal,
  ): Promise<(() => void) | null> {
    let release!: () => void;
    const willLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.enrichmentLock;
    this.enrichmentLock = previous.then(() => willLock);
    if (signal?.aborted) {
      release();
      return null;
    }
    if (!signal) {
      await previous;
      return release;
    }
    const aborted = await Promise.race([
      previous.then(() => false),
      new Promise<true>((resolve) => {
        signal.addEventListener("abort", () => resolve(true), {
          once: true,
        });
      }),
    ]);
    if (aborted) {
      // Lepas slot antrean: rantai tetap jalan untuk penunggu berikutnya.
      release();
      return null;
    }
    return release;
  }

  /**
   * J2-1: satu query untuk seluruh run. Gagal -> cache tetap
   * null dan tiap item fallback ke extract(uri); enrichment tetap jalan,
   * hanya tanpa hemat query.
   *
   * B2 (follow-up logcat-4): cache dibangun dari SQLite, bukan dari
   * MediaStore. Scan menulis sampleRate/bitDepth/bitrate dari kolom
   * terindeks MediaStore ke tabel songs — satu SELECT
   * lokal, milidetik. Fallback ke query native HANYA bila DB kosong
   * (scan belum pernah jalan); perilaku lama dipertahankan persis.
   */
  private static async warmNativeSongCache(): Promise<void> {
    // Follow-up logcat: start worker 22 → 38,7 → 27,7 dtk di tiga sesi —
    // catat durasi query supaya logcat berikutnya bisa memisahkan waktu
    // tunggu kunci dari waktu query (lihat log "lock acquired" di bawah).
    const startedAt = Date.now();
    try {
      let songs: NativeSong[] = LibraryScanner.getNativeSongsFromDb();
      let source = "sqlite";
      if (songs.length === 0) {
        songs = await MediaStore.queryAudioFiles();
        source = "mediastore";
      }
      const map = buildNativeSongMap(songs);
      this.nativeSongCache = map;
      // F0 (item 25): warn (bukan log) supaya durasi terlihat di release.
      console.warn(
        `[MetadataEnricher] NativeSong cache warmed: ${map.size} songs (${source}, ${Date.now() - startedAt} ms)`,
      );
    } catch (error) {
      console.warn(
        `[MetadataEnricher] Failed to warm NativeSong cache after ${Date.now() - startedAt} ms, falling back to per-song lookup:`,
        error,
      );
      this.nativeSongCache = null;
    }
  }

  /**
   * J2-1 (sisa): refresh cache dari SQLite saat lookup miss — DB-ONLY,
   * TIDAK PERNAH memanggil MediaStore. Lagu yang diantre SELALU
   * ditulis ke DB dulu oleh scan (saveSongsBatched sebelum queueSongs
   * di semua jalur live), jadi lagu yang ketinggalan warm awal — diantre
   * sesudah warm, atau warm sempat gagal — ada di sini, dan ketemu
   * tanpa satu pun query MediaStore. Gagal baca -> cache tidak diubah
   * (tetap map lama / null) dan pemanggil jatuh ke extract(uri).
   */
  private static refreshNativeSongCacheFromDb(): Map<
    string,
    NativeSong
  > | null {
    // F0 (item 25): durasi refresh — warn hanya bila > 500 ms (refresh
    // terjadi per cache-miss, jadi warn selalu = spam).
    const startedAt = Date.now();
    try {
      const songs = LibraryScanner.getNativeSongsFromDb();
      const map = buildNativeSongMap(songs);
      this.nativeSongCache = map;
      const dt = Date.now() - startedAt;
      if (dt > 500) {
        console.warn(
          `[MetadataEnricher] NativeSong cache refreshed from DB: ${map.size} songs (${dt} ms)`,
        );
      } else {
        console.log(
          `[MetadataEnricher] NativeSong cache refreshed from DB: ${map.size} songs`,
        );
      }
      return map;
    } catch (error) {
      console.warn(
        "[MetadataEnricher] Failed to refresh NativeSong cache from DB, falling back to per-song lookup:",
        error,
      );
      return null;
    }
  }

  /**
   * J2-1 (sisa): cache miss -> baca ulang DB sekali (SELECT lokal,
   * milidetik), lookup lagi; hanya bila lagu memang tidak ada di DB,
   * fallback ke extract(uri) = satu query MediaStore penuh, seperti
   * dulu. Item antrean lama {id, uri} tanpa payload tetap jalan lewat
   * fallback ini — tidak ada perubahan format antrean.
   */
  private static async extractWithCacheRefresh(
    uri: string,
  ): Promise<{
    metadata: Partial<Song> | null;
    source: "refresh" | "extract";
  }> {
    const refreshed = this.refreshNativeSongCacheFromDb();
    const refetched = refreshed?.get(uri);
    if (refetched) {
      this.cacheRefreshHits++;
      return {
        metadata: MetadataExtractor.extractFromNative(refetched),
        source: "refresh",
      };
    }
    this.cacheExtractFallbacks++;
    return { metadata: await MetadataExtractor.extract(uri), source: "extract" };
  }

  /**
   * LIB-25 — pipeline enrichment v2 (chunked).
   *
   * Dulu per lagu: `shift()` (parse + stringify + tulis JSON SELURUH
   * antrean AsyncStorage) + `tracks.find` O(n) + `updateMetadata`
   * (satu autocommit) + `markAsEnriched` (array `tracks` baru O(n) +
   * `persist` setItem) + `setEnrichmentQueueSize` + jeda 1 dtk →
   * ±1,3 dtk/lagu, ±3,6 jam untuk 10 rb lagu (LIB-9/LIB-25).
   *
   * Sekarang per CHUNK (±20 lagu): `peekChunk` (SELECT … LIMIT 20,
   * tanpa hapus — LIB-20) → proses berurutan → SATU
   * `updateMetadataBatch` (satu transaksi) → SATU `markTracksEnriched`
   * (satu set()) → `removeMany` SESUDAH commit → `retry` yang gagal →
   * `setEnrichmentQueueSize` sekali. Jeda antar item tinggal yield
   * 10 ms (biaya per-item yang dulu butuh 1 dtk jeda — JSON antrean,
   * O(n) store, autocommit — sudah runtuh); jeda saat lagu diputar
   * tetap berlaku (sekali per chunk).
   *
   * Gagal tulis chunk = TIDAK ada yang dihapus dari antrean (chunk
   * dicoba lagi lain kali); gagal proses per lagu = `retry` (naik
   * retryCount, pindah ke akhir) sampai MAX, lalu di-drop.
   */
  static async startBackgroundWorker(
    onProgress?: (
      processed: number,
      remaining: number,
      currentSong?: string,
    ) => void,
    options?: { isPlaying?: () => boolean },
  ): Promise<void> {
    if (this.isRunning) return;

    this.isRunning = true;
    const isPlaying = options?.isPlaying ?? (() => false);
    const store = useLibraryStore.getState();

    // N11: tangkap generasi saat start — stop() yang datang selagi
    // menunggu kunci membatalkan start ini (cek sesudah lock).
    const myGeneration = this.runGeneration;

    // N5: tunggu giliran kunci bersama batch manual. abortController +
    // processedCount dibuat SESUDAH kunci didapat, supaya stop() yang
    // datang selagi menunggu tidak meninggalkan controller basi.
    const lockWaitStartedAt = Date.now();
    const release = await this.acquireEnrichmentLock();
    console.log(
      `[MetadataEnricher] Enrichment lock acquired after ${Date.now() - lockWaitStartedAt} ms`,
    );
    try {
      // N11: stop() datang selagi menunggu kunci → generasi berubah →
      // start ini batal (keluar lewat finally: kunci dilepas, flag
      // dibersihkan). Tanpa cek ini worker jalan walau toggle sudah OFF.
      if (myGeneration !== this.runGeneration) return;
      // N11: tegaskan lagi isRunning — `finally` start LAMA yang
      // selesai selagi start ini menunggu kunci sudah mengesetnya false;
      // tanpa re-assert, loop di bawah langsung keluar dan worker baru
      // mati diam-diam walau toggle ON (tap ON→OFF→ON cepat).
      this.isRunning = true;
      this.abortController = new AbortController();
      this.processedCount = 0;
      // F0 (item 25): hitungan sumber extract mulai dari nol per run.
      this.resetCacheStats();

      // J2-1: satu query MediaStore untuk seluruh worker-run.
      await this.warmNativeSongCache();

      console.log("[MetadataEnricher] Background worker started");

      while (this.isRunning && !this.abortController?.signal.aborted) {
        // LIB-25: ambil chunk TANPA hapus — hapus sesudah commit.
        // F0 (item 25): durasi peek — warn hanya bila > 500 ms.
        const tPeek = Date.now();
        const chunk = await ScanQueue.peekChunk(
          ENRICHMENT_QUEUE_CHUNK_SIZE,
        );
        const dtPeek = Date.now() - tPeek;
        if (dtPeek > 500) {
          console.warn(`[MetadataEnricher] SLOW peekChunk ${dtPeek} ms`);
        }
        if (chunk.length === 0) break;

        // Jeda saat lagu diputar — jangan ganggu playback (sekali per
        // chunk, bukan per lagu). Keluar dari wait bila worker di-stop;
        // cek lagi di bawah supaya chunk tidak diproses setelah stop.
        await waitWhilePlaying(
          isPlaying,
          this.abortController?.signal ?? undefined,
          ENRICHMENT_PLAYBACK_POLL_MS,
        );
        if (!this.isRunning || this.abortController?.signal.aborted) break;

        // LIB-25: indeks id→track SEKALI per chunk — dulu
        // `store.tracks.find` O(n) per lagu di processItem.
        const trackById = new Map(
          useLibraryStore.getState().tracks.map((t) => [t.id, t]),
        );
        const ok: Array<{
          trackId: string;
          metadata: Partial<MediaTrack>;
        }> = [];
        const done: QueueItem[] = [];
        const failed: QueueItem[] = [];
        let lastSongId: string | undefined;
        for (const item of chunk) {
          if (!this.isRunning || this.abortController?.signal.aborted) {
            // Batal di tengah chunk: sisa chunk tetap di antrean
            // (belum dihapus), yang sudah diproses di-commit di bawah.
            break;
          }
          lastSongId = item.songId;
          try {
            const res = await this.processItem(item, trackById);
            // null = selesai tanpa tulisan (tanpa URI / extract kosong)
            // — sama seperti dulu: dihitung processed + keluar antrean.
            if (res) ok.push(res);
            done.push(item);
            this.processedCount++;
          } catch (error) {
            console.warn(
              `[MetadataEnricher] Failed ${item.songId}:`,
              error,
            );
            failed.push(item);
          }
          // Yield singkat antar item supaya thread JS sempat bernapas
          // (pengganti jeda 1 dtk/item — lihat header metode).
          await yieldToEventLoop(ENRICHMENT_INTER_ITEM_YIELD_MS);
        }

        // LIB-25: SATU commit untuk seluruh chunk — dulu tulis DB +
        // set() store per lagu. Gagal commit = ok ikut gagal (retry),
        // bukan hilang: tidak ada yang dihapus dari antrean.
        if (ok.length > 0) {
          try {
            // F0 (item 25): durasi commit chunk — warn hanya bila > 500 ms.
            const tCommit = Date.now();
            await this.commitChunk(ok);
            const dtCommit = Date.now() - tCommit;
            if (dtCommit > 500) {
              console.warn(
                `[MetadataEnricher] SLOW commitChunk ${dtCommit} ms (${ok.length} lagu)`,
              );
            }
            await ScanQueue.removeMany(done.map((d) => d.songId));
          } catch (error) {
            console.warn(
              "[MetadataEnricher] Chunk commit failed, will retry:",
              error,
            );
            // ok ikut gagal (retry) — tulis batch all-or-nothing,
            // jadi tidak ada yang tertulis. `done` yang bukan ok
            // (null-result, tanpa tulisan) tetap keluar antrean.
            const okIds = new Set(ok.map((o) => o.trackId));
            failed.push(...chunk.filter((c) => okIds.has(c.songId)));
            await ScanQueue.removeMany(
              done.filter((d) => !okIds.has(d.songId)).map((d) => d.songId),
            );
          }
        } else if (done.length > 0) {
          await ScanQueue.removeMany(done.map((d) => d.songId));
        }
        for (const item of failed) {
          await ScanQueue.retry(item);
        }

        // LIB-25: angka antrean UI + progres sekali per chunk, bukan
        // per lagu.
        const remaining = await ScanQueue.getSize();
        onProgress?.(this.processedCount, remaining, lastSongId);
        store.setEnrichmentQueueSize(remaining);
        // Jeda antar chunk: commit + render daftar sempat jalan
        // sebelum chunk berikut membebani JS lagi.
        if (remaining > 0) {
          await yieldToEventLoop(ENRICHMENT_INTER_BATCH_YIELD_MS);
        }
      }
    } finally {
      this.nativeSongCache = null;
      this.isRunning = false;
      this.abortController = null;

      // LIB-22: sinkronkan hitungan belum-diperkaya dari DB (bukan
      // cerminan store) — termasuk lagu yang diperkaya di luar store.
      try {
        useLibraryStore
          .getState()
          .setUnenrichedCount(LibraryScanner.getUnenrichedCount());
      } catch {
        // Hitungan gagal = angka lama tetap tampil, bukan gagal run.
      }
      // Memberitahu store bahwa proses enrichment selesai
      store.finishEnrichment({ success: this.processedCount, failed: 0 });
      // F0 (item 25): satu baris hitungan sumber extract per run.
      this.logCacheHitRate();
      console.log("[MetadataEnricher] Background worker finished");
      // N5: selalu lepas kunci, termasuk bila worker di-stop selagi
      // menunggu giliran (loop langsung keluar, kunci tetap dilepas).
      release();
    }
  }

  /**
   * Menghentikan paksa worker
   */
  static stop(): void {
    // N11: naikkan generasi — start yang sedang menunggu kunci /
    // pemanasan cache ikut batal (cek generasi sesudah lock).
    this.runGeneration++;
    this.abortController?.abort();
    this.isRunning = false;
  }

  /**
   * LIB-25: commit SATU chunk hasil enrichment — SATU transaksi DB
   * (`updateMetadataBatch`) lalu SATU set() store
   * (`markTracksEnriched`). Urutan ini penting: store hanya
   * mencerminkan yang sudah commit di DB. Melempar bila tulis DB
   * gagal — pemanggil memperlakukan seluruh chunk sebagai gagal
   * (retry), bukan menghapusnya dari antrean.
   */
  private static async commitChunk(
    results: Array<{ trackId: string; metadata: Partial<MediaTrack> }>,
  ): Promise<void> {
    if (results.length === 0) return;
    const now = Date.now();
    await LibraryScanner.updateMetadataBatch(
      results.map(({ trackId, metadata }) => ({
        songId: trackId,
        metadata: {
          ...metadata,
          isEnriched: true,
          lastEnrichedAt: now,
        },
      })),
    );
    useLibraryStore.getState().markTracksEnriched(
      results.map(({ trackId, metadata }) => ({
        trackId,
        metadata: {
          ...metadata,
          isEnriched: true,
          last_enriched_at: now,
        },
      })),
    );
  }

  /**
   * INTI PROSES (lokal saja): Level 1 & 2 (Tags) -> Level 3 (verifikasi
   * fake Hi-Res) -> hasil. Tidak ada fetch online — online (MusicBrainz +
   * foto artis) hanya di [id].tsx, dipicu tap user.
   *
   * LIB-25: HANYA mengekstrak + menganalisis — TIDAK menulis DB/store.
   * Pemanggil (worker/enrichBatch) mengumpul hasil satu chunk lalu
   * commit SEKALI (lihat commitChunk). `null` = selesai tanpa tulisan
   * (tanpa URI / extract kosong) — pemanggil tetap menghitungnya
   * processed + mengeluarkan item dari antrean, seperti dulu.
   * Melempar bila extract/analisis gagal — pemanggil me-retry item.
   *
   * `trackById`: indeks id→track yang dibangun pemanggil SEKALI per
   * chunk/run — dulu `store.tracks.find` O(n) per lagu di sini.
   */
  private static async processItem(
    item: QueueItem,
    trackById?: Map<string, MediaTrack>,
  ): Promise<{
    trackId: string;
    metadata: Partial<MediaTrack>;
  } | null> {
    // Ambil data track awal — dari indeks chunk bila ada, kalau tidak
    // jatuh ke find (pemanggil lama / test yang tidak mengoper indeks).
    const existingTrack =
      trackById?.get(item.songId) ??
      useLibraryStore.getState().tracks?.find((t) => t.id === item.songId);
    const uri = existingTrack?.uri || item.uri;

    if (!uri) {
      console.warn(`[MetadataEnricher] No URI found for ${item.songId}`);
      return null;
    }

    try {
      // === LEVEL 1 & 2: Technical Metadata & Basic Tags ===
      // J2-1: pakai NativeSong dari cache run (1 query per run); lookup
      // MISS merefresh cache dari SQLite dulu (lagu diantre sesudah
      // warm / warm sempat gagal) — extract(uri) = 1 query penuh hanya
      // kalau lagu memang tidak ada di DB.
      // F0 (item 25): waktu tiap langkah — warn hanya bila > 500 ms
      // (jangan spam per item). `cacheSource` ikut di warn extract.
      const tExtract = Date.now();
      const cachedNative = this.nativeSongCache?.get(uri);
      let metadata: Partial<Song> | null;
      let cacheSource: "warm" | "refresh" | "extract";
      if (cachedNative) {
        this.cacheWarmHits++;
        metadata = MetadataExtractor.extractFromNative(cachedNative);
        cacheSource = "warm";
      } else {
        const res = await this.extractWithCacheRefresh(uri);
        metadata = res.metadata;
        cacheSource = res.source;
      }
      const dtExtract = Date.now() - tExtract;
      if (dtExtract > 500) {
        console.warn(
          `[MetadataEnricher] SLOW extract ${dtExtract} ms song=${item.songId} cache=${cacheSource}`,
        );
      }

      if (metadata) {
        // Teknis belum diketahui dari scan (0: kolom MediaStore null /
        // API lama, scan tanpa retriever per lagu) — ambil dulu dari
        // track yang sudah ada bila diketahui, supaya tidak hilang.
        if (!metadata.sampleRate && existingTrack?.sampleRate) {
          metadata.sampleRate = existingTrack.sampleRate;
        }
        if (!metadata.bitDepth && existingTrack?.bitDepth) {
          metadata.bitDepth = existingTrack.bitDepth;
        }
        if (!metadata.bitrate && existingTrack?.bitrate) {
          metadata.bitrate = existingTrack.bitrate;
        }

        // === LEVEL 3: Deep Verification (Pristine Engine) ===
        // Verifikasi jika file mengklaim Hi-Res (standar U-P1-01:
        // lossless DAN melebihi CD), ATAU lagu lossless yang teknisnya
        // belum diketahui — analisis file di sinilah yang mengisi
        // sampleRate/bitDepth tertunda dari scan (per lagu, serial,
        // ter-pacing), bukan retriever untuk semua lagu saat scan.
        const isHighResClaimed = isHiRes(metadata);
        const needsTechnical =
          isLosslessCodec(metadata.codec) &&
          (!metadata.sampleRate || !metadata.bitDepth);

        if (isHighResClaimed || needsTechnical) {
          // Napas sebelum pekerjaan berat (parse metadata + FFT):
          // playback tick / render sempat jalan. Konkurensi tetap
          // serial — satu analisis dalam satu waktu.
          await yieldToEventLoop(ENRICHMENT_INTER_ITEM_YIELD_MS);
          const tAnalysis = Date.now();
          const analysis = await analyzeBitDepth(metadata as Song);
          await yieldToEventLoop(ENRICHMENT_INTER_ITEM_YIELD_MS);
          const dtAnalysis = Date.now() - tAnalysis;
          if (dtAnalysis > 500) {
            console.warn(
              `[MetadataEnricher] SLOW analyzeBitDepth ${dtAnalysis} ms song=${item.songId}`,
            );
          }

          // Isi teknis tertunda dari format terbaca file — hanya
          // bila metadata benar-benar terbaca (analyzer memakai
          // default 44100/16 saat gagal; itu bukan data).
          if (!analysis.metadataFailed) {
            if (!metadata.sampleRate && analysis.sampleRate) {
              metadata.sampleRate = analysis.sampleRate;
            }
            if (!metadata.bitDepth && analysis.bitDepth) {
              metadata.bitDepth = analysis.bitDepth;
            }
            if (!metadata.bitrate && analysis.bitrateKbps) {
              metadata.bitrate = analysis.bitrateKbps;
            }
          }

          // Set ulang flag Hi-Res berdasarkan data verifikasi asli
          // (termasuk teknis yang baru terisi di atas).
          metadata.isHiRes = !analysis.isFake && isHiRes(metadata);

          if (analysis.isFake) {
            console.log(
              `[MetadataEnricher] ⚠️ Fake Hi-Res detected: ${metadata.title} (Actual: ${analysis.realDepth}-bit)`,
            );
          }
        }

        // L1: lirik .lrc berdampingan (synced) — lokal saja, opsional.
        // Dilewati bila store sudah punya lirik synced untuk lagu ini,
        // DAN bila lirik lagu ini diatur manual user (L2: dihapus /
        // diganti lewat menu Lirik — penanda I3 di `editedFields`).
        // Gagal baca (tidak ada file / scoped storage menolak) = lanjut
        // tanpa lirik, bukan error. Embedded USLT belum tersedia (lihat
        // lyricsSource.ts) — kolom `lyrics` tetap kosong dari jalur ini.
        if (!existingTrack?.lyricsSynced && !isLyricsManuallySet(existingTrack ?? {})) {
          await yieldToEventLoop(ENRICHMENT_INTER_ITEM_YIELD_MS);
          const tLrc = Date.now();
          const lrcText = await readSidecarLrc(uri);
          await yieldToEventLoop(ENRICHMENT_INTER_ITEM_YIELD_MS);
          const dtLrc = Date.now() - tLrc;
          if (dtLrc > 500) {
            console.warn(
              `[MetadataEnricher] SLOW readSidecarLrc ${dtLrc} ms song=${item.songId}`,
            );
          }
          if (lrcText) metadata.lyricsSynced = lrcText;
        }

        // LIB-25: JANGAN tulis di sini — kembalikan hasil; pemanggil
        // commit satu chunk (SATU transaksi DB + SATU set() store).
        // Penanda isEnriched/lastEnrichedAt ditambahkan commitChunk
        // (DB: lastEnrichedAt, store: last_enriched_at).
        return { trackId: item.songId, metadata };

        // I2-revisi: TIDAK ada Level 4 online di sini lagi — enrichment
        // hanya lokal (tag + deteksi fake hi-res). Dulu blok ini memanggil
        // OnlineMetadataService.getArtistEnrichment per lagu (badai 503
        // di log 2026-11-18) padahal toggle online OFF. Online hanya di
        // [id].tsx, dipicu tap user.
      }
      return null;
    } catch (error) {
      console.error(
        `[MetadataEnricher] Critical error processing ${item.songId}:`,
        error,
      );
      throw error; // Lempar error agar ditangkap blok catch di worker untuk di-retry
    }
  }

  /**
   * Enrichment Batch untuk daftar lagu tertentu secara langsung
   * (Digunakan saat manual scan)
   */
  static async enrichBatch(
    songIds: string[],
    onProgress?: (
      current: number,
      total: number,
      songInfo?: { title?: string; artist?: string },
    ) => void,
    // J2-3: sinyal abort dari UnifiedScanService.enrichMetadata — cancel()
    // meng-abort controller ini, loop di bawah berhenti di item berikut.
    signal?: AbortSignal,
  ): Promise<{ success: number; failed: number; skipped: number }> {
    console.log(
      `[MetadataEnricher] enrichBatch started with ${songIds.length} songs`,
    );

    // N5: kunci bersama worker — tunggu giliran. Bila dibatalkan selagi
    // menunggu, laporkan semua lagu sebagai skipped (sama seperti batal
    // di tengah loop) tanpa menyentuh cache/store.
    const lockWaitStartedAt = Date.now();
    const release = await this.acquireEnrichmentLock(signal);
    if (!release) {
      console.log(
        `[MetadataEnricher] Enrichment lock wait aborted after ${Date.now() - lockWaitStartedAt} ms`,
      );
      return { success: 0, failed: 0, skipped: songIds.length };
    }
    console.log(
      `[MetadataEnricher] Enrichment lock acquired after ${Date.now() - lockWaitStartedAt} ms`,
    );
    // F0 (item 25): hitungan sumber extract mulai dari nol per batch.
    this.resetCacheStats();

    try {
      // J2-1: satu query MediaStore untuk seluruh batch.
      await this.warmNativeSongCache();

      let success = 0,
        failed = 0,
        skipped = 0;
      const store = useLibraryStore.getState();
      // LIB-25: indeks id→track SEKALI per batch — dulu
      // `store.tracks.find` O(n) per lagu di loop + di processItem.
      const trackById = new Map(
        store.tracks.map((t) => [t.id, t]),
      );
      // LIB-25: kumpulkan hasil, commit per 5 + di akhir (dulu
      // processItem menulis DB per lagu + flush store per 5).
      let pending: Array<{
        trackId: string;
        metadata: Partial<MediaTrack>;
      }> = [];
      const commitPending = async (): Promise<void> => {
        if (pending.length === 0) return;
        const batch = pending;
        pending = [];
        try {
          await this.commitChunk(batch);
          success += batch.length;
        } catch (error) {
          // Gagal tulis batch = tidak ada yang tertulis (all-or-
          // nothing) — seluruh batch dihitung gagal, bukan sukses.
          console.warn(
            "[MetadataEnricher] Batch commit failed:",
            error,
          );
          failed += batch.length;
        }
      };

      for (let i = 0; i < songIds.length; i++) {
        // J2-3: batalkan batch — sisa lagu yang belum diproses dihitung
        // skipped supaya success + failed + skipped = total.
        if (signal?.aborted) {
          console.log(
            `[MetadataEnricher] enrichBatch cancelled after ${success + failed} of ${songIds.length} songs`,
          );
          skipped += songIds.length - i;
          break;
        }

        const songId = songIds[i];
        const song = trackById.get(songId);

        if (!song?.uri) {
          skipped++;
          continue;
        }

        try {
          const res = await this.processItem(
            {
              songId,
              uri: song.uri,
              priority: 0,
              level: 2 as EnrichmentLevel,
              addedAt: Date.now(),
              retryCount: 0,
            },
            trackById,
          );

          // null = selesai tanpa tulisan (extract kosong) — dihitung
          // sukses seperti dulu (processItem lama tidak melempar),
          // hanya tidak ada yang di-commit.
          if (res) pending.push(res);
          else success++;
          // LIB-25: commit per 5 item (dulu flush store per 5),
          // lalu jeda antar batch supaya batch manual besar tidak
          // menahan playback/render (log 2026-12-03).
          if (pending.length >= 5) {
            await commitPending();
            await yieldToEventLoop(
              ENRICHMENT_INTER_BATCH_YIELD_MS,
              signal,
            );
          }
          onProgress?.(i + 1, songIds.length, {
            title: song.title,
            artist: song.artist,
          });
        } catch (error) {
          failed++;
          console.warn(`[MetadataEnricher] Batch failed ${songId}:`, error);
        }

        // Yield tiap item (bukan tiap 5): pekerjaan berat per lagu
        // (sidecar LRC / analisis bit-depth) tidak menahan JS
        // beruntun; cancel tetap dihormati di awal loop berikut.
        await yieldToEventLoop(ENRICHMENT_INTER_ITEM_YIELD_MS, signal);
      }

      this.nativeSongCache = null;
      // LIB-25: commit sisa SEBELUM finishEnrichment — pemanggil
      // (UnifiedScanService) membaca store.getUnenrichedSongs() sesudah
      // ini, dan angka itu harus sudah mencerminkan batch terakhir.
      // Batal di tengah loop pun commit yang sudah terkumpul (bukan
      // dibuang): lagu yang sudah diproses tetap tersimpan.
      await commitPending();
      // F0 (item 25): satu baris hitungan sumber extract per batch.
      this.logCacheHitRate();
      store.finishEnrichment({ success, failed });
      return { success, failed, skipped };
    } finally {
      release();
    }
  }

  /**
   * Menambahkan lagu-lagu baru ke dalam database antrian persisten
   */
  static async queueSongs(
    songs: Array<{ id: string; uri: string; priority?: number }>,
  ): Promise<number> {
    const items: QueueItem[] = songs.map((s) => ({
      songId: s.id,
      uri: s.uri,
      priority: s.priority || 0,
      level: 2 as EnrichmentLevel,
      addedAt: Date.now(),
      retryCount: 0,
    }));

    const added = await ScanQueue.add(items);

    // Sinkronisasikan angka antrian UI — baca ulang dari SQLite
    // (bukan currentSize + added: worker bisa menguras antrean
    // bersamaan, jadi angka store bisa basi).
    const store = useLibraryStore.getState();
    store.setEnrichmentQueueSize(await ScanQueue.getSize());

    return added;
  }
}
