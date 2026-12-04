/**
 * ScanDiffEngine.ts - Fixed Syntax Version
 */

import { LibraryScanner } from "@/features/library/api/scanner";
import {
  MediaStore,
  NativeSong,
} from "@/features/library/native/MediaStoreModule";
import { useLibraryStore } from "../store/libraryStore";
import { isHiRes } from "@/shared/utils/audioQuality";
import { ScanQueue } from "./ScanQueue";
import {
  getAppVersion,
  isFullDiffDue,
} from "./fullDiffSchedule";

/**
 * LIB-20 (bagian dari LIB-25): lagu yang dihapus dari DB tidak boleh
 * tertinggal di antrean enrichment — worker akan memproses URI mati.
 * Best-effort: gagal bersihkan antrean tidak boleh menggagalkan diff
 * (lagu sudah terhapus dari DB; antrean dibersihkan lagi di diff
 * berikutnya bila masih ada).
 */
async function removeDeletedFromQueue(uris: string[]): Promise<void> {
  if (uris.length === 0) return;
  try {
    const deletedIds = new Set<string>();
    // URI MediaStore = content://media/.../audio/media/<id> — id lagu
    // adalah segmen terakhir. URI non-MediaStore tidak bisa dipetakan
    // ke songId: lewati (antrean untuknya dikuras worker seperti biasa
    // — processItem tanpa URI keluar sendiri).
    for (const uri of uris) {
      const id = uri.split("/").pop();
      if (id) deletedIds.add(id);
    }
    if (deletedIds.size > 0) {
      await ScanQueue.removeMany([...deletedIds]);
    }
  } catch (error) {
    console.warn(
      "[ScanDiffEngine] Gagal membersihkan antrean enrichment:",
      error,
    );
  }
}

/* =============================================
   TYPE DEFINITIONS
   ============================================= */

export type DiffResult = {
  newCount: number;
  deletedCount: number;
  updatedCount: number;
  totalAfter: number;
  totalScanned: number;
  newSongs: NativeSong[];
  updatedSongs: NativeSong[];
  deletedUris: string[];
};

export type QuickDiffResult = {
  newCount: number;
  deletedCount: number;
  updatedCount: number;
  totalScanned: number;
  newSongs: NativeSong[];
  updatedSongs: NativeSong[];
  deletedUris: string[];
};

/* =============================================
   PRIVATE HELPERS
   ============================================= */

async function getNativeSongs(): Promise<NativeSong[]> {
  const startedAt = Date.now();
  const songs = await MediaStore.queryAudioFiles();
  const filtered = songs.filter((song): song is NativeSong =>
    Boolean(song && song.id),
  );
  // Instrumentasi tahap scan: query native kini kolom MediaStore saja
  // (tanpa retriever per lagu) — angka ini buktinya di log berikut.
  console.warn(
    `[ScanDiffEngine] nativeQuery ${Date.now() - startedAt} ms (${filtered.length} lagu)`,
  );
  return filtered;
}

/**
 * J2-4: error pembatalan — dilempar saat sinyal abort terdeteksi di
 * antara tahap diff / per N lagu di loop tulis. Transaction yang sedang
 * berjalan di-rollback oleh catch di pemanggil, lalu error ini diteruskan
 * (bukan ditelan jadi hasil kosong) supaya pemanggil tahu scan berhenti
 * karena cancel, bukan karena selesai.
 */
export class ScanAbortedError extends Error {
  constructor() {
    super("Scan cancelled");
    this.name = "ScanAbortedError";
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ScanAbortedError();
}

function _emptyQuickResult(): QuickDiffResult {
  return {
    newCount: 0,
    deletedCount: 0,
    updatedCount: 0,
    totalScanned: 0,
    newSongs: [],
    updatedSongs: [],
    deletedUris: [],
  };
}

/**
 * Penjaga sebelum menghapus. Menghapus lagu adalah operasi merusak: playlist,
 * favorit, dan riwayat ikut hilang karena merujuk ke lagu yang dihapus.
 *
 * Aturannya: kalau diff ingin menghapus sejumlah besar library sekaligus
 * sementara yang terdeteksi di device sangat sedikit, itu jauh lebih mungkin
 * query MediaStore yang tidak lengkap/gagal daripada pengguna benar-benar
 * menghapus musiknya. Tahan penghapusan, laporkan, jangan tebak.
 *
 * Diekspor untuk pengujian.
 */
export const SAFE_DELETE_RATIO = 0.5;
export const SAFE_DELETE_MIN_COUNT = 5;

export function isDeletionPlausible(
  existingCount: number,
  deletedCount: number,
  currentCount: number,
): boolean {
  // Hapus sedikit lagu: selalu wajar.
  if (deletedCount < SAFE_DELETE_MIN_COUNT) return true;
  // Device melaporkan ada lagu, dan yang dihapus minoritas: wajar.
  if (currentCount > 0 && deletedCount / existingCount <= SAFE_DELETE_RATIO) {
    return true;
  }
  // Device melaporkan NOL lagu padahal database punya banyak: mencurigakan.
  // 5+ lagu hilang sekaligus tanpa satu pun tersisa hampir selalu berarti
  // query gagal, bukan pengguna menghapus semuanya.
  return false;
}

/**
 * Hitung diff murni antara isi database dan hasil MediaStore.
 * Tidak menyentuh database maupun file - hanya menghitung.
 * Diekspor untuk pengujian.
 */
/**
 * Pisahkan daftar hapus: baris non-lagu (.irs dll. yang terlanjur masuk
 * DB) SELALU dibersihkan — pengaman hapus massal tidak boleh menahannya
 * (jumlahnya bisa >50% library). Lagu sah yang hilang tetap melewati
 * isDeletionPlausible. Diekspor untuk pengujian.
 */
export function partitionDeletedUris(
  deletedUris: string[],
  nonSongUris: Set<string>,
): { nonSongDeleted: string[]; songDeleted: string[] } {
  const nonSongDeleted: string[] = [];
  const songDeleted: string[] = [];
  for (const uri of deletedUris) {
    (nonSongUris.has(uri) ? nonSongDeleted : songDeleted).push(uri);
  }
  return { nonSongDeleted, songDeleted };
}

export function computeDiff(
  nativeSongs: NativeSong[],
  existingUris: Set<string>,
  getSongFileSize: (uri: string) => number | undefined,
): { newSongs: NativeSong[]; updatedSongs: NativeSong[]; deletedUris: string[] } {
  const currentUris = new Set(
    nativeSongs.map((s) => s.uri).filter(Boolean) as string[],
  );

  const newSongs: NativeSong[] = [];
  const updatedSongs: NativeSong[] = [];

  for (const song of nativeSongs) {
    if (!song.uri) continue;
    if (!existingUris.has(song.uri)) {
      newSongs.push(song);
    } else {
      const existingSize = getSongFileSize(song.uri);
      if (existingSize !== undefined && existingSize !== song.fileSize) {
        updatedSongs.push(song);
      }
    }
  }

  return {
    newSongs,
    updatedSongs,
    deletedUris: [...existingUris].filter((uri) => !currentUris.has(uri)),
  };
}

/**
 * LIB-30: nama volume MediaStore dari sebuah URI lagu.
 * `content://media/external/audio/media/<id>` → "external" (penyimpanan
 * utama); `content://media/ABCD-1234/audio/media/<id>` → "ABCD-1234"
 * (kartu SD lepas-pasang). URI di luar skema MediaStore (mis. SAF
 * `content://com.android.externalstorage.documents/...`, path mentah)
 * → null (tidak bisa dikelompokkan ke volume).
 * Diekspor untuk pengujian.
 */
export function getMediaVolume(uri: string): string | null {
  const m = /^content:\/\/media\/([^/]+)\//.exec(uri);
  return m ? m[1] : null;
}

export type MissingVolumeInfo = {
  /** Nama volume (lihat getMediaVolume) atau "lainnya" bila tak terurai. */
  volume: string;
  /** Lagu hilang dari volume ini. */
  missingCount: number;
  /** Volume ini masih muncul di hasil scan saat ini. */
  presentInScan: boolean;
};

export type MissingSongsPreview = {
  /** Lagu di DB yang tidak ditemukan di hasil scan. */
  missingCount: number;
  missingUris: string[];
  totalInDb: number;
  totalScanned: number;
  /** Per-volume (hanya volume yang punya lagu hilang). */
  volumes: MissingVolumeInfo[];
  /** Volume yang lagu hilangnya >0 tapi SAMA SEKALI tidak muncul di
   * hasil scan — kandidat "volume tak tersedia" (mis. kartu SD dilepas).
   * Bukan bukti mutlak (query native hanya mencakup volume external),
   * jadi UI menampilkannya sebagai peringatan, bukan vonis. */
  unavailableVolumes: string[];
  /** Hasil scan kosong sementara DB punya lagu — kemungkinan izin media
   * dicabut / MediaStore bermasalah. Pembersihan manual DITOLAK di
   * keadaan ini (sejalan dengan isDeletionPlausible): terlalu berisiko. */
  scanEmpty: boolean;
};

/**
 * LIB-30: bangun pratinjau lagu hilang dari data yang sudah ada — murni,
 * tanpa I/O. `existingUris` = URI di DB, `nativeSongs` = hasil scan
 * MediaStore saat ini. Diekspor untuk pengujian.
 */
export function buildMissingPreview(
  existingUris: Set<string>,
  nativeSongs: NativeSong[],
): MissingSongsPreview {
  const { deletedUris } = computeDiff(
    nativeSongs,
    existingUris,
    () => undefined,
  );
  const presentVolumes = new Set<string>();
  for (const s of nativeSongs) {
    if (!s.uri) continue;
    const v = getMediaVolume(s.uri);
    if (v) presentVolumes.add(v);
  }
  const byVolume = new Map<string, number>();
  for (const uri of deletedUris) {
    const v = getMediaVolume(uri) ?? "lainnya";
    byVolume.set(v, (byVolume.get(v) ?? 0) + 1);
  }
  const volumes: MissingVolumeInfo[] = [...byVolume.entries()]
    .map(([volume, missingCount]) => ({
      volume,
      missingCount,
      // "lainnya" (URI tak terurai) tidak bisa dinyatakan tak tersedia —
      // anggap hadir supaya tidak memicu peringatan palsu.
      presentInScan: volume === "lainnya" ? true : presentVolumes.has(volume),
    }))
    .sort((a, b) => b.missingCount - a.missingCount);
  return {
    missingCount: deletedUris.length,
    missingUris: deletedUris,
    totalInDb: existingUris.size,
    totalScanned: nativeSongs.length,
    volumes,
    unavailableVolumes: volumes
      .filter((v) => !v.presentInScan)
      .map((v) => v.volume),
    scanEmpty: nativeSongs.length === 0 && existingUris.size > 0,
  };
}

function _extractFolder(uri: string): string {
  try {
    const parts = uri.split(/[/\\]/);
    for (let i = parts.length - 2; i >= 0; i--) {
      if (parts[i] && !parts[i].includes(".")) return parts[i];
    }
    return "Music";
  } catch {
    return "Music";
  }
}

function _getCodecFromFilename(filename: string): string {
  const ext = filename.split(".").pop()?.toUpperCase() ?? "UNKNOWN";
  const codecMap: Record<string, string> = {
    MP3: "MP3",
    FLAC: "FLAC",
    WAV: "WAV",
    // LIB-51: M4A BUKAN "AAC" — wadah bisa ALAC atau AAC; samakan
    // dengan Kotlin (MediaStoreModule.kt:174: "M4A", "MP4" -> "M4A").
    // "M4A" kelasnya tak pasti (codecQualityClass di audioQuality.ts).
    M4A: "M4A",
    AAC: "AAC",
    OGG: "OGG",
    OPUS: "OPUS",
    DSF: "DSD",
    DFF: "DSD",
    ALAC: "ALAC",
    APE: "APE",
  };
  return codecMap[ext] || ext;
}

/* =============================================
   CORE PROCESSING FUNCTIONS
   ============================================= */

/**
 * Bangun data dasar lagu dari NativeSong — TANPA menulis DB.
 *
 * Dipakai jalur batch: data dikumpulkan dulu, ditulis sekaligus oleh
 * `LibraryScanner.saveSongsBatched`. `null` = tanpa id (dilewati,
 * sama seperti early return `saveBasicSongInfo` dulu).
 */
function buildBasicSongInfo(song: NativeSong): Record<string, any> | null {
  if (!song?.id) return null;
  const finalUri =
    song.uri || `content://media/external/audio/media/${song.id}`;
  // Codec dipakai dua kali: field codec + penentu isHiRes (U-P1-01).
  const codec = song.codec || _getCodecFromFilename(song.filename || "");
  const isHiResFlag = isHiRes({
    codec,
    sampleRate: song.sampleRate,
    bitDepth: song.bitDepth,
  });

  // ✅ SOLUSI: Bangun URI artwork secara mandiri jika native.artworkUri kosong
  const artworkUri =
    song.artworkUri ||
    (song.albumId
      ? `content://media/external/audio/albums/${song.albumId}/albumart`
      : null);

  return {
    id: song.id,
    uri: finalUri,
    filename: song.filename || "",
    title: song.title || song.filename || "Unknown Title",
    artist: song.artist || "Unknown Artist",
    album: song.album || "Unknown Album",
    // SEL-2: identitas album diteruskan ke penulis batch (dulu hilang
    // di sini — NativeSong.albumId tidak pernah dikirim Kotlin, dan
    // albumArtist tidak pernah ada). compilation diturunkan penulis
    // batch dari albumArtist vs artist (lihat deriveCompilation).
    albumId: song.albumId || 0,
    albumArtist: song.albumArtist || undefined,
    genre: song.genre || "Unknown Genre",
    folder: song.folder || _extractFolder(finalUri),
    artwork: artworkUri, // ✅ TAMBAHKAN INI
    duration: Math.floor(song.duration || 0),
    codec,
    sampleRate: song.sampleRate || 0,
    bitDepth: song.bitDepth || 0,
    isHiRes: isHiResFlag,
    isEnriched: false,
    dateAdded: song.dateAdded || Date.now(),
  };
}

/** Kumpulkan data dasar untuk banyak lagu (lewati yang tanpa id). */
function buildBasicSongInfos(songs: NativeSong[]): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const song of songs) {
    const basic = buildBasicSongInfo(song);
    if (basic) out.push(basic);
  }
  return out;
}

/**
 * SEL-2: backfill identitas album untuk lagu LAMA.
 *
 * Baris pra-v8 punya albumId NULL; computeDiff tidak pernah menandai
 * lagu yang filenya tak berubah sebagai `updated`, jadi tanpa ini
 * kolom baru tidak akan pernah terisi. Di tiap diff, ambil id yang
 * masih NULL (satu SELECT murah — lihat
 * `LibraryScanner.getIdsMissingAlbumInfo`) lalu tarik lagu-lagu itu
 * dari hasil scan saat ini ke dalam tulis batch. Sudah ter-backfill =
 * tidak masuk daftar lagi, jadi pekerjaan ini berhenti sendiri.
 *
 * Lagu yang sudah ada di `alreadyQueued` (baru/di-update) tidak
 * digandakan — satu baris ditulis sekali per batch. Galat baca daftar
 * ditelan jadi [] di scanner (bukan dilempar): backfill boleh gagal
 * diam-diam, scan tidak boleh gagal karenanya.
 */
function collectAlbumBackfill(
  nativeSongs: NativeSong[],
  alreadyQueued: Set<string>,
): NativeSong[] {
  const missing = LibraryScanner.getIdsMissingAlbumInfo();
  if (missing.size === 0) return [];
  const byId = new Map<string, NativeSong>();
  for (const song of nativeSongs) {
    if (song?.id != null) byId.set(String(song.id), song);
  }
  const out: NativeSong[] = [];
  for (const id of missing) {
    if (alreadyQueued.has(id)) continue;
    const song = byId.get(id);
    if (song) out.push(song);
  }
  if (out.length > 0) {
    console.log(
      `[ScanDiffEngine] Backfill album info: ${out.length} lagu lama ` +
        `(albumId NULL) ikut ditulis di scan ini.`,
    );
  }
  return out;
}

async function processQuickDiff(
  nativeSongs: NativeSong[],
  signal?: AbortSignal,
): Promise<QuickDiffResult> {
  // J2-4: query bridge tidak bisa dibatalkan — cek pertama begitu query
  // kembali, sebelum diff / tulis apa pun.
  throwIfAborted(signal);

  const existingUris = LibraryScanner.getExistingUris();
  const currentUris = new Set(
    nativeSongs.map((s) => s.uri).filter(Boolean) as string[],
  );

  // J2-2: SATU query ukuran file untuk seluruh diff (bukan satu
  // getSongByUri per lagu yang sudah ada).
  const fileSizeByUri = LibraryScanner.getFileSizeByUri();
  const { newSongs, updatedSongs, deletedUris } = computeDiff(
    nativeSongs,
    existingUris,
    (uri) => fileSizeByUri.get(uri),
  );

  // Baris non-lagu (.irs) selalu dibersihkan; pengaman hanya untuk lagu.
  const nonSongUris = LibraryScanner.getNonSongUris();
  const { nonSongDeleted, songDeleted } = partitionDeletedUris(
    deletedUris,
    nonSongUris,
  );
  const bolehHapus = isDeletionPlausible(
    existingUris.size - nonSongUris.size,
    songDeleted.length,
    currentUris.size,
  );
  if (!bolehHapus) {
    console.warn(
      `[ScanDiffEngine] Tahan penghapusan: ${songDeleted.length} dari ` +
        `${existingUris.size - nonSongUris.size} lagu ingin dihapus, tapi MediaStore hanya ` +
        `melaporkan ${currentUris.size} file. Kemungkinan query tidak lengkap.`,
    );
  }
  const finalDeleted = [
    ...nonSongDeleted,
    ...(bolehHapus ? songDeleted : []),
  ];

  // Tulis lagu baru — SATU panggilan executeBatch (satu transaksi
  // native, all-or-nothing). Dulunya loop saveToDatabase per lagu di
  // dalam BEGIN/COMMIT; executeBatch MEMBUKA transaksinya sendiri
  // (quick-sqlite cpp/sqlbatchexecutor.cpp:59), jadi tidak boleh
  // dipanggil di dalam transaksi luar — lihat scanBatchWriter.ts.
  // Gagal/abort sebelum batch = tidak ada yang tertulis, sama seperti
  // rollback sebelumnya.
  console.warn(
    `[ScanDiffEngine] diff ${newSongs.length} baru, ${updatedSongs.length} update, ` +
      `${finalDeleted.length} hapus (dari ${nativeSongs.length} ter-scan)`,
  );
  const toWrite = [...newSongs, ...updatedSongs];
  // SEL-2: lagu lama yang albumId-nya masih NULL ikut ditulis (backfill)
  // — tanpa menunggu file berubah. Tidak dihitung sebagai `updated`
  // di hasil (updatedCount tetap = perubahan file), tapi ikut batch.
  toWrite.push(
    ...collectAlbumBackfill(
      nativeSongs,
      new Set(toWrite.map((s) => String(s.id))),
    ),
  );
  if (toWrite.length > 0) {
    throwIfAborted(signal);
    const tWrite = Date.now();
    await LibraryScanner.saveSongsBatched(buildBasicSongInfos(toWrite), {
      abortCheck: () => throwIfAborted(signal),
    });
    console.warn(
      `[ScanDiffEngine] batchWrite ${toWrite.length} lagu ${Date.now() - tWrite} ms`,
    );
  }

  // N16: hapus gagal SESUDAH tulis commit — jangan buang hasil diff.
  // Lagu baru sudah masuk DB; bila galat ini dilempar, quickDiff
  // melaporkannya sebagai "0 baru" dan lagu itu tidak pernah diantre
  // enrichment (diff berikutnya tidak lagi melihatnya sebagai baru).
  // Laporkan lagu baru seperti biasa + deletedCount 0; penghapusan
  // dicoba lagi di diff berikutnya (lagu masih di DB, tidak ada di
  // MediaStore).
  let reportedDeletedCount = 0;
  let reportedDeletedUris: string[] = [];
  if (finalDeleted.length > 0) {
    throwIfAborted(signal);
    try {
      await LibraryScanner.deleteSongsByUris(finalDeleted);
      reportedDeletedCount = finalDeleted.length;
      reportedDeletedUris = finalDeleted;
      // LIB-20: lagu terhapus keluar dari antrean enrichment juga.
      await removeDeletedFromQueue(finalDeleted);
    } catch (deleteErr) {
      console.error(
        "[ScanDiffEngine] Quick diff: gagal menghapus lagu lama, ditahan untuk diff berikutnya:",
        deleteErr,
      );
    }
  }

  return {
    newCount: newSongs.length,
    deletedCount: reportedDeletedCount,
    updatedCount: updatedSongs.length,
    totalScanned: nativeSongs.length,
    newSongs,
    updatedSongs,
    deletedUris: reportedDeletedUris,
  };
}

/* =============================================
   MAIN EXPORTED ENGINE
   ============================================= */

export const ScanDiffEngine = {
  /**
   * `bypassAutoScanGate` — lewati gerbang Auto Discovery
   * (`isAutoScanEnabled`) untuk scan perdana fresh install. Gerbang
   * quickDiff milik Auto Discovery (resume, autoScan, background task);
   * scan perdana TIDAK punya toggle — jalan secara default saat fresh
   * install (keputusan csheva 2026-11-18), gerbangnya sudah diperiksa
   * pemanggil (`shouldRunInitialScan` di useScanManager SEBELUM
   * runInitialScan dipanggil). Opsi ini BUKAN jalan pintas — melainkan
   * pernyataan "gerbang sudah diperiksa pemanggil", supaya satu engine
   * tidak perlu tahu kebijakan scan perdana. Semua pemanggil lain
   * tetap digerbangi Auto Discovery seperti dulu bila opsi ini tidak
   * diisi.
   */
  async quickDiff(
    signal?: AbortSignal,
    options?: { bypassAutoScanGate?: boolean },
  ): Promise<QuickDiffResult> {
    // Gerbang Auto Discovery: resume quickDiff, autoScan, dan pemanggil
    // tanpa bypass hanya jalan bila Auto Discovery ON (default OFF).
    const {
      isAutoScanEnabled,
      lastFullDiffAt,
      lastFullDiffAppVersion,
    } = useLibraryStore.getState();
    if (!isAutoScanEnabled && !options?.bypassAutoScanGate)
      return _emptyQuickResult();

    // LIB-47: full diff berkala. Jalur resume (BUKAN initial-scan
    // bypass) naik tingkat jadi full diff bila jadwal jatuh tempo —
    // belum pernah / > 7 hari / versi app berubah. Tanpa ini library
    // bisa basi diam-diam: quick diff hanya membandingkan URI +
    // ukuran file yang tercatat, dan `getGeneration` native yang
    // bisa mendeteksi perubahan MediaStore belum ada. Penanda jadwal
    // ditulis di dalam runMediaStoreDiff sesudah sukses.
    if (
      !options?.bypassAutoScanGate &&
      isFullDiffDue(lastFullDiffAt, lastFullDiffAppVersion, getAppVersion())
    ) {
      const full = await ScanDiffEngine.runMediaStoreDiff(
        undefined,
        signal,
      );
      // DiffResult = QuickDiffResult + totalAfter — petakan eksplisit
      // supaya pemanggil resume (handleResumeDiffResult) menerima
      // bentuk yang sama seperti jalur quick.
      return {
        newCount: full.newCount,
        deletedCount: full.deletedCount,
        updatedCount: full.updatedCount,
        totalScanned: full.totalScanned,
        newSongs: full.newSongs,
        updatedSongs: full.updatedSongs,
        deletedUris: full.deletedUris,
      };
    }

    try {
      const nativeSongs = await getNativeSongs();
      return await processQuickDiff(nativeSongs, signal);
    } catch (error) {
      // J2-4: pembatalan bukan kegagalan — teruskan supaya pemanggil
      // (dan guard isRunning) tahu scan berhenti karena cancel.
      if (error instanceof ScanAbortedError) throw error;
      // N16: galat non-abort (query MediaStore / tulis DB) DILEMPAR,
      // bukan hasil kosong. Sebelumnya ditelan jadi "0 perubahan":
      // koordinator me-bump refreshKey dan men-start worker atas
      // antrean sisa, seolah tidak ada yang berubah. Kedua pemanggil
      // live sudah menangani lemparan (koordinator: catch → false;
      // initial scan: try/catch useScanManager).
      console.error("[ScanDiffEngine] Quick diff failed:", error);
      throw error;
    }
  },

  async runMediaStoreDiff(
    onProgress?: (c: number, t: number) => void,
    signal?: AbortSignal,
  ): Promise<DiffResult> {
    try {
      const nativeSongs = await getNativeSongs();
      // J2-4: query bridge tidak bisa dibatalkan — cek pertama begitu
      // query kembali, sebelum diff / tulis / hapus apa pun.
      throwIfAborted(signal);
      const existingUris = LibraryScanner.getExistingUris();

      // J2-2: SATU query ukuran file untuk seluruh diff (bukan satu
      // getSongByUri per lagu yang sudah ada).
      const fileSizeByUri = LibraryScanner.getFileSizeByUri();
      const { newSongs, updatedSongs, deletedUris } = computeDiff(
        nativeSongs,
        existingUris,
        (uri) => fileSizeByUri.get(uri),
      );

      const currentCount = new Set(
        nativeSongs.map((s) => s.uri).filter(Boolean) as string[],
      ).size;

      // Pengaman yang sama seperti quickDiff - jalur ini juga menghapus,
      // dan sebelumnya tanpa penjagaan apa pun.
      const nonSongUris = LibraryScanner.getNonSongUris();
      const { nonSongDeleted, songDeleted } = partitionDeletedUris(
        deletedUris,
        nonSongUris,
      );
      const bolehHapus = isDeletionPlausible(
        existingUris.size - nonSongUris.size,
        songDeleted.length,
        currentCount,
      );
      if (!bolehHapus) {
        console.warn(
          `[ScanDiffEngine] Tahan penghapusan (full diff): ${songDeleted.length} ` +
            `dari ${existingUris.size - nonSongUris.size} lagu, MediaStore melaporkan ${currentCount}.`,
        );
      }
      const finalDeleted = [
        ...nonSongDeleted,
        ...(bolehHapus ? songDeleted : []),
      ];

      const allChanges = [...newSongs, ...updatedSongs];
      // SEL-2: backfill lagu lama (albumId NULL) — sama seperti jalur
      // quickDiff di atas; tidak dihitung sebagai `updated`.
      allChanges.push(
        ...collectAlbumBackfill(
          nativeSongs,
          new Set(allChanges.map((s) => String(s.id))),
        ),
      );

      // Tulis batch — SATU panggilan executeBatch (satu transaksi
      // native, all-or-nothing). Dulunya loop saveToDatabase per lagu
      // di dalam BEGIN/COMMIT (1196 commit → 1 commit); kini 289
      // panggilan JSI + SELECT per lagu → 1 panggilan batch + 2 query
      // klasifikasi. Progres dilaporkan batch di awal/akhir (lihat
      // saveSongsBatched) — throttle per-20 tidak lagi relevan.
      throwIfAborted(signal);
      await LibraryScanner.saveSongsBatched(
        buildBasicSongInfos(allChanges),
        {
          onProgress,
          abortCheck: () => throwIfAborted(signal),
        },
      );

      // N6: hapus SESUDAH tulis commit — seperti processQuickDiff.
      // Sebelumnya deleteSongsByUris jalan SEBELUM transaction tulis,
      // jadi cancel di tengah diff meninggalkan penghapusan yang sudah
      // commit sementara tulisannya di-rollback (diff setengah jalan
      // yang tidak bisa dibatalkan). Kini cancel sebelum titik ini hanya
      // membatalkan tulis; penghapusan tidak pernah jalan mendahului
      // tulisan yang belum pasti.
      // N16 (saudara di jalur manual): hapus gagal SESUDAH tulis commit
      // dulu dilempar ke manualScan -> toast "Rescan gagal" padahal lagu
      // baru sudah masuk DB, dan lagu itu tidak diantre enrichment
      // (diff berikutnya tidak lagi melihatnya sebagai baru). Sama
      // seperti processQuickDiff: laporkan lagu baru seperti biasa +
      // deletedCount 0; penghapusan dicoba lagi di diff berikutnya.
      let reportedDeleted: string[] = [];
      if (finalDeleted.length > 0) {
        throwIfAborted(signal);
        try {
          await LibraryScanner.deleteSongsByUris(finalDeleted);
          reportedDeleted = finalDeleted;
          // LIB-20: lagu terhapus keluar dari antrean enrichment juga.
          await removeDeletedFromQueue(finalDeleted);
        } catch (deleteErr) {
          console.error(
            "[ScanDiffEngine] Full diff: gagal menghapus lagu lama, ditahan untuk diff berikutnya:",
            deleteErr,
          );
        }
      }

      // LIB-47: full diff SUKSES → stempel jadwal (satu choke point
      // untuk jalur manual + jalur naik-tingkat dari quickDiff).
      // Gagal / abort TIDAK menandai — jadwal tetap jatuh tempo dan
      // full diff dicoba lagi di resume berikutnya.
      useLibraryStore.getState().setFullDiffCompleted(getAppVersion());

      return {
        newCount: newSongs.length,
        deletedCount: reportedDeleted.length,
        updatedCount: updatedSongs.length,
        totalAfter: currentCount,
        totalScanned: nativeSongs.length,
        newSongs,
        updatedSongs,
        deletedUris: reportedDeleted,
      };
    } catch (error) {
      if (error instanceof ScanAbortedError) {
        console.log("[ScanDiffEngine] Full diff cancelled, rolled back");
        throw error;
      }
      console.error("[ScanDiffEngine] Full diff failed:", error);
      throw error;
    }
  },

  /**
   * LIB-30: pratinjau lagu hilang TANPA menulis apa pun — dipakai aksi
   * manual "Bersihkan N lagu hilang" (Settings → Library). Sengaja
   * TIDAK digerbangi Auto Discovery: ini aksi manual user, bukan scan
   * otomatis. Galat query MediaStore DILEMPAR (bukan pratinjau kosong)
   * supaya UI tidak menampilkan "0 lagu hilang" palsu.
   */
  async previewMissingSongs(): Promise<MissingSongsPreview> {
    const nativeSongs = await getNativeSongs();
    const existingUris = LibraryScanner.getExistingUris();
    return buildMissingPreview(existingUris, nativeSongs);
  },

  /**
   * LIB-30: hapus lagu hilang yang sudah dikonfirmasi user. Hanya URI
   * yang MASIH ada di DB saat pemanggilan yang dihapus (perlindungan
   * terhadap pratinjau basi / tap ganda). Mengembalikan jumlah yang
   * benar-benar dihapus. Pemanggil WAJIB menampilkan konfirmasi dulu
   * (jumlah + peringatan volume tak tersedia) — metode ini sendiri
   * tidak bertanya.
   */
  async purgeMissingSongs(uris: string[]): Promise<number> {
    if (uris.length === 0) return 0;
    const stillInDb = LibraryScanner.getExistingUris();
    const toDelete = uris.filter((u) => stillInDb.has(u));
    if (toDelete.length === 0) return 0;
    await LibraryScanner.deleteSongsByUris(toDelete);
    // LIB-20: lagu terhapus keluar dari antrean enrichment juga.
    await removeDeletedFromQueue(toDelete);
    return toDelete.length;
  },
};
  