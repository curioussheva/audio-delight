// src/features/library/services/LibraryScanner.ts

import { db } from "@/shared/lib/sqlite";
import { Song } from "@/shared/types/audio";
import {
  INSERT_SONG_SQL,
  buildInsertParams,
  buildUpdateStatement,
  classifyWriteBatch,
} from "@/features/library/api/scanBatchWriter";
import MetadataExtractor from "@/features/library/api/metadata";
import {
  isHiRes,
  LOSSLESS_CODECS_SQL_LIST,
  UNCERTAIN_CODECS_SQL_LIST,
} from "@/shared/utils/audioQuality";
import { NativeSong } from "@/features/library/native/MediaStoreModule";

/**
 * I3 (G2): field yang DITIMPA proses otomatis DAN bisa diedit user di
 * [id].tsx. Hanya field inilah yang dilindungi penanda `edited_fields`
 * — composer/label/publisher tidak ditimpa scan, jadi tidak perlu
 * ditandai; field teknis (durasi, codec, ukuran, ...) tidak pernah
 * diedit user, jadi selalu ter-update.
 *
 * L2: `lyrics` / `lyricsSynced` tidak ditimpa `updateExistingSong`, tapi
 * DITIMPA dua jalur otomatis lain — enrichment backfill `.lrc`
 * (MetadataEnricher) dan lazy-load saat diputar (`loadLyricsForSong`).
 * Keduanya mengecek penanda ini (lihat `isLyricsManuallySet`), jadi
 * lirik yang dihapus / diganti manual user tidak dihidupkan lagi.
 */
const SCAN_OVERWRITABLE_USER_FIELDS: readonly string[] = [
  "title",
  "artist",
  "album",
  "genre",
  "artwork",
  "year",
  "trackNumber",
  "discNumber",
  // L2: lirik (lihat komentar di atas).
  "lyrics",
  "lyricsSynced",
];

/** Parse kolom `edited_fields` (JSON array nama field) — rusak/kosong = tidak ada. */
function parseEditedFields(value: unknown): string[] | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return undefined;
    const fields = parsed.filter((f): f is string => typeof f === "string");
    return fields.length > 0 ? fields : undefined;
  } catch {
    return undefined;
  }
}

export interface ScanProgress {
  current: number;
  total: number;
  phase: "scanning" | "saving" | "complete";
  currentFile?: string;
}

export interface ScanResult {
  added: number;
  updated: number;
  deleted: number;
  total: number;
  errors: string[];
}

/**
 * LIB-25/LIB-39: bangun SATU statement UPDATE metadata — murni, tanpa
 * DB, supaya jalur per-lagu (`updateMetadata`) dan jalur batch
 * (`updateMetadataBatch`) punya SATU sumber. `null` = tidak ada field
 * yang boleh ditulis (payload kosong / semua field dilindungi).
 *
 * LIB-39(b): hormati `editedFields`. Jalur OTOMATIS (enrichment,
 * lazy-load lirik — tanpa `markEdited`) TIDAK BOLEH menimpa field yang
 * pernah diedit user: nilai tag asli dari `extract(uri)` saat cache
 * miss bisa menimpa edit manual. Yang dilewat hanya field di
 * `SCAN_OVERWRITABLE_USER_FIELDS` yang ditandai — field teknis
 * (durasi/codec/rate/...) + penanda enrichment (`isEnriched`,
 * `lastEnrichedAt`, bio/image) selalu ditulis. Jalur USER ([id].tsx,
 * `markEdited: true`) menulis semuanya + menandai (perilaku lama).
 * `editedFields` = penanda yang sudah tersimpan untuk lagu ini
 * (dibaca pemanggil — satu SELECT per lagu di jalur tunggal, satu
 * SELECT IN per chunk di jalur batch); bila tidak diberikan, dianggap
 * tidak ada penanda.
 */
export function buildUpdateMetadataStatement(
  songId: string,
  metadata: Partial<Song>,
  options?: { markEdited?: boolean; editedFields?: string[] },
): { sql: string; params: any[] } | null {
  const fields: string[] = [];
  const params: any[] = [];

  const allowedFields = [
    "title",
    "artist",
    "album",
    "genre",
    "artwork",
    "duration",
    "sampleRate",
    "bitDepth",
    "bitrate",
    "codec",
    "fileSize",
    "year",
    "trackNumber",
    "discNumber",
    "composer",
    "lyricist",
    // L1: lirik lokal — `lyrics` (polos) + `lyrics_synced` (teks LRC).
    // Kolom DB sudah ada; diisi enrichment (.lrc) / lazy-load saat
    // diputar. Pola sama seperti G1 (dulu tidak ada di daftar ini).
    "lyrics",
    "lyricsSynced",
    // I1 (G1): label & publisher ada di form edit [id].tsx dan dikirim
    // handleSaveEdit/handleApplyMetadata, tapi dulu dibuang diam-diam
    // karena tidak ada di daftar ini. Kolom DB-nya sudah ada
    // (sqlite.ts + migrasi v1) dan dbRowToSong sudah memetakannya.
    "label",
    "publisher",
    "isEnriched",
    "artistImageUrl",
    "artistBio",
    "lastEnrichedAt", // <-- tambahkan
  ];

  // Nama kolom DB berbeda dari nama field Song untuk beberapa field
  // (Song pakai camelCase, DB pakai snake_case). Tanpa pemetaan ini,
  // UPDATE gagal dengan "no such column: lastEnrichedAt" — enrichment
  // 0 sukses di ronde 3 emulator.
  const columnByField: Record<string, string> = {
    artistImageUrl: "artist_image_url",
    artistBio: "artist_bio",
    lastEnrichedAt: "last_enriched_at",
    // L1: nama kolom DB berbeda (snake_case).
    lyricsSynced: "lyrics_synced",
  };

  // LIB-39(b): field yang diedit user dilewat jalur otomatis.
  const edited = new Set(options?.editedFields ?? []);
  for (const field of allowedFields) {
    if (metadata[field as keyof Song] === undefined) continue;
    if (
      !options?.markEdited &&
      edited.has(field) &&
      SCAN_OVERWRITABLE_USER_FIELDS.includes(field)
    ) {
      continue;
    }
    const column = columnByField[field] ?? field;
    fields.push(`${column} = ?`);
    params.push(metadata[field as keyof Song]);
  }

  // I3 (G2): tandai field yang diedit user supaya rescan tidak
  // menimpanya (dibaca updateExistingSong). Gabung dengan penanda
  // yang sudah ada — editan bersifat kumulatif.
  if (options?.markEdited) {
    const marked = new Set<string>(options?.editedFields ?? []);
    for (const field of allowedFields) {
      if (
        metadata[field as keyof Song] !== undefined &&
        SCAN_OVERWRITABLE_USER_FIELDS.includes(field)
      ) {
        marked.add(field);
      }
    }
    if (marked.size > 0) {
      fields.push("edited_fields = ?");
      params.push(JSON.stringify([...marked].sort()));
    }
  }

  if (fields.length === 0) return null;

  params.push(songId);
  return {
    sql: `UPDATE songs SET ${fields.join(", ")} WHERE id = ?`,
    params,
  };
}

export class LibraryScanner {
  /**
   * FULL SCAN dari MediaStore Android
   */
  static async fullScan(
    onProgress?: (progress: ScanProgress) => void,
  ): Promise<ScanResult> {
    console.log("[LibraryScanner] Starting full scan...");

    const errors: string[] = [];
    let added = 0;
    let updated = 0;

    try {
      onProgress?.({ current: 0, total: 0, phase: "scanning" });

      const songs = await MetadataExtractor.extractAll((current, total) => {
        onProgress?.({
          current,
          total,
          phase: "scanning",
          currentFile: `Scanning ( {current}/ ){total}`,
        });
      });

      if (!songs?.length) {
        console.warn("[LibraryScanner] No songs found");
        return { added: 0, updated: 0, deleted: 0, total: 0, errors };
      }

      const existingUris = this.getExistingUris();
      const currentUris = new Set<string>();

      onProgress?.({ current: 0, total: songs.length, phase: "saving" });

      for (let i = 0; i < songs.length; i++) {
        const song = songs[i];
        if (!song?.uri) {
          errors.push(`Skipped song without URI at index ${i}`);
          continue;
        }

        currentUris.add(song.uri);
        const isExisting = existingUris.has(song.uri);

        try {
          // Pastikan artwork selalu diproses dengan benar
          const processedSong = this.normalizeArtwork(song);

          if (isExisting) {
            await this.updateExistingSong(processedSong);
            updated++;
          } else {
            await this.insertNewSong(processedSong);
            added++;
          }
        } catch (error: any) {
          errors.push(
            `Failed to save ${song.filename || "unknown"}: ${error.message}`,
          );
        }

        onProgress?.({
          current: i + 1,
          total: songs.length,
          phase: "saving",
          currentFile: `Saving ( {i + 1}/ ){songs.length}`,
        });
      }

      const deleted = await this.markDeletedFiles(currentUris);

      console.log(
        `[LibraryScanner] Scan complete → +${added} added, ${updated} updated, ${deleted} deleted`,
      );
      return { added, updated, deleted, total: songs.length, errors };
    } catch (error: any) {
      console.error("[LibraryScanner] Full scan failed:", error);
      errors.push(error.message);
      return { added, updated, deleted: 0, total: 0, errors };
    }
  }

  /**
   * Normalisasi Artwork - Ini bagian paling penting
   */
  private static normalizeArtwork(
    song: Partial<Song> | NativeSong,
  ): Partial<Song> | NativeSong {
    const artworkSources = [
      (song as any).artwork, // dari MetadataExtractor
      (song as any).artworkUri,
      (song as any).albumArt,
      (song as any).embeddedArtwork,
      (song as any).thumbnail, // fallback
    ].filter(Boolean);

    const finalArtwork = artworkSources[0] || null;

    return {
      ...song,
      artwork: finalArtwork,
    };
  }

  /**
   * INSERT new song (initial scan)
   *
   * SQL + param dibangun `scanBatchWriter.buildInsertParams` (satu sumber
   * dengan jalur batch) — jangan kembalikan duplikasi inline di sini.
   */
  private static async insertNewSong(
    song: Partial<Song> | NativeSong,
  ): Promise<void> {
    const id = song.id?.toString();
    if (!id) {
      console.warn("[LibraryScanner] Cannot insert song without ID");
      return;
    }

    const params = buildInsertParams(song);
    if (!params) return;

    try {
      db.execute(INSERT_SONG_SQL, params);
      console.log(`[DB] Inserted new song: ${id}`);
    } catch (error) {
      console.error(`[LibraryScanner] Insert failed for ${id}:`, error);
      throw error;
    }
  }

  /**
   * UPDATE existing song - PRESERVE user data
   *
   * I3 (G2): komentar di atas dulu menyesatkan — yang dipertahankan
   * hanya isFavorite/playCount/dll, BUKAN field yang diedit user.
   * Sekarang field yang ditandai di `edited_fields` (diisi updateMetadata
   * saat dipanggil dari [id].tsx) DILEWATI; field lain + lastSeenAt tetap
   * ter-update dari scan seperti sebelumnya.
   */
  private static async updateExistingSong(
    song: Partial<Song> | NativeSong,
  ): Promise<void> {
    const id = song.id?.toString();
    if (!id) return;

    // Statement dibangun `scanBatchWriter.buildUpdateStatement` (satu
    // sumber dengan jalur batch) — jangan kembalikan duplikasi inline.
    const stmt = buildUpdateStatement(
      song,
      this.getSongById(id)?.editedFields,
    );
    if (!stmt) return;
    const [sql, params] = stmt;

    db.execute(sql, params);
  }

  /**
   * Simpan banyak lagu dalam SATU panggilan `db.executeBatch` — jalur
   * tulis batch untuk quickDiff / runMediaStoreDiff.
   *
   * Menggantikan loop `saveToDatabase` per lagu (yang per lagu membayar
   * satu SELECT by id + satu `db.execute` INSERT/UPDATE lewat JSI).
   * Satu batch = SATU transaksi native (all-or-nothing, sama seperti
   * transaksi luar `BEGIN/COMMIT` yang digantikan) — lihat header
   * `scanBatchWriter.ts` soal kenapa batch TIDAK di-chunk dan TIDAK
   * dipanggil di dalam transaksi luar.
   *
   * Perilaku yang dipertahankan: keputusan insert-vs-update by id
   * (cerminan `saveToDatabase`), penghormatan `editedFields`, lagu
   * tanpa id dilewati, gagal batch = tidak ada yang tertulis (native
   * me-rollback) dan error diteruskan — sama seperti transaksi luar
   * sebelumnya. Progres dilaporkan di awal (0) dan akhir (total) saja:
   * satu batch tidak punya titik tengah untuk dilaporkan.
   */
  static async saveSongsBatched(
    songs: Array<Partial<Song> | NativeSong>,
    opts?: {
      onProgress?: (written: number, total: number) => void;
      abortCheck?: () => void;
    },
  ): Promise<{ inserted: number; updated: number; skipped: number }> {
    const total = songs.length;
    if (total === 0) return { inserted: 0, updated: 0, skipped: 0 };

    opts?.abortCheck?.();

    // 1. Klasifikasi by id — SATU query, cerminan saveToDatabase.
    const existingIds = this.getExistingIds();

    // 2. editedFields untuk lagu yang di-update — SATU query IN
    // (di-chunk 500 supaya tidak menabrak batas variabel SQLite).
    // Gagal query di sini DILEMPAR: melanjutkan tanpa editedFields
    // akan menimpa field yang diedit user.
    const updateIds = [
      ...new Set(
        songs
          .map((s) => s.id?.toString())
          .filter((id): id is string => Boolean(id) && existingIds.has(id)),
      ),
    ];
    const editedById = new Map<string, string[] | undefined>();
    for (let i = 0; i < updateIds.length; i += 500) {
      const chunk = updateIds.slice(i, i + 500);
      const placeholders = chunk.map(() => "?").join(",");
      const result = db.execute(
        `SELECT id, editedFields FROM songs WHERE id IN (${placeholders})`,
        chunk,
      );
      for (const row of result.rows?._array ?? []) {
        editedById.set(row.id, parseEditedFields(row.editedFields));
      }
    }

    // 3. Klasifikasi murni (tanpa DB).
    const { inserts, updates, skipped } = classifyWriteBatch(
      songs,
      existingIds,
      editedById,
    );

    // 4. SATU batch = SATU transaksi native. Jangan panggil executeBatch
    // dengan commands kosong — native mengembalikan error.
    const commands: Array<[string, any[] | any[][]]> = [];
    if (inserts.length > 0) commands.push([INSERT_SONG_SQL, inserts]);
    for (const [sql, params] of updates) commands.push([sql, params]);
    if (commands.length === 0) {
      return { inserted: 0, updated: 0, skipped };
    }

    opts?.abortCheck?.();
    opts?.onProgress?.(0, total);
    const result = db.executeBatch(commands);
    opts?.onProgress?.(total, total);

    console.log(
      `[LibraryScanner] Batch saved: +${inserts.length} inserted, ` +
        `${updates.length} updated, ${skipped} skipped ` +
        `(rowsAffected=${result.rowsAffected ?? "?"})`,
    );
    return { inserted: inserts.length, updated: updates.length, skipped };
  }

  /**
   * Save single song - PUBLIC API
   */
  static async saveToDatabase(song: Partial<Song> | NativeSong): Promise<void> {
    const id = song.id?.toString();
    if (!id) {
      console.warn("[LibraryScanner] Cannot save song without ID");
      return;
    }

    const existing = this.getSongById(id);
    if (existing) {
      await this.updateExistingSong(song);
    } else {
      await this.insertNewSong(song);
    }
  }

  /**
   * Get all songs from database
   */
  static async getLibrarySongs(
    options: {
      searchQuery?: string;
      // LIB-37: kolom yang dicari — chip filter di layar Search
      // ("title"/"artist"/"album") harus diterjemahkan ke SQL, bukan
      // disaring di klien di atas hasil 3-kolom (cap 200 bisa
      // mengusir kecocokan kolom yang dipilih). Default "all".
      searchField?: "all" | "title" | "artist" | "album";
      filterBy?: "all" | "lossless" | "lossy" | "hi-res";
      sortBy?:
        | "title-asc"
        | "title-desc"
        | "artist-asc"
        | "date-added"
        | "play-count";
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<Song[]> {
    try {
      const {
        searchQuery = "",
        searchField = "all",
        filterBy = "all",
        sortBy = "title-asc",
        limit = 1000,
        offset = 0,
      } = options;

      let query = "SELECT * FROM songs WHERE uri IS NOT NULL AND uri != ''";
      const conditions: string[] = [];
      const params: any[] = [];

      if (searchQuery) {
        if (searchField === "title") {
          conditions.push("title LIKE ?");
          params.push(`%${searchQuery}%`);
        } else if (searchField === "artist") {
          conditions.push("artist LIKE ?");
          params.push(`%${searchQuery}%`);
        } else if (searchField === "album") {
          conditions.push("album LIKE ?");
          params.push(`%${searchQuery}%`);
        } else {
          conditions.push("(title LIKE ? OR artist LIKE ? OR album LIKE ?)");
          params.push(`%${searchQuery}%`, `%${searchQuery}%`, `%${searchQuery}%`);
        }
      }

      if (filterBy === "lossless") {
        // Daftar codec = LOSSLESS_CODECS_SQL_LIST (U-P1-01): cermin daftar
        // di audioQuality.ts, karena SQLite tidak bisa memanggil helper.
        conditions.push(`codec IN (${LOSSLESS_CODECS_SQL_LIST})`);
      } else if (filterBy === "lossy") {
        // LIB-36: lossy = komplemen lossless, bukan daftar sendiri —
        // codec lain (mis. OPUS) dulu tidak muncul di filter lossy
        // MAUPUN lossless.
        // LIB-51: komplemen itu TIDAK mencakup M4A/MP4 — wadah yang
        // bisa ALAC atau AAC, kelasnya tak pasti (bukan lossy). UPPER
        // supaya codec yang tersimpan huruf kecil tetap ketemu (SQL
        // `IN` case-sensitive; lihat getLosslessSongs di playlist
        // service yang sudah memakai UPPER untuk alasan yang sama).
        conditions.push(
          `codec NOT IN (${LOSSLESS_CODECS_SQL_LIST}) AND UPPER(codec) NOT IN (${UNCERTAIN_CODECS_SQL_LIST})`,
        );
      } else if (filterBy === "hi-res") {
        // HI-RES = lossless DAN (rate > 48 kHz ATAU depth > 16).
        // Dulu tanpa gate codec: AAC 96 kHz ikut terfilter sebagai Hi-Res.
        conditions.push(
          `(codec IN (${LOSSLESS_CODECS_SQL_LIST}) AND (sampleRate > 48000 OR bitDepth > 16))`,
        );
      }

      if (conditions.length > 0) {
        query += " AND " + conditions.join(" AND ");
      }

      switch (sortBy) {
        case "title-asc":
          query += " ORDER BY title COLLATE NOCASE ASC, id ASC";
          break;
        case "title-desc":
          query += " ORDER BY title COLLATE NOCASE DESC, id ASC";
          break;
        case "artist-asc":
          query +=
            " ORDER BY artist COLLATE NOCASE ASC, title COLLATE NOCASE ASC, id ASC";
          break;
        case "date-added":
          query += " ORDER BY dateAdded DESC, id ASC";
          break;
        case "play-count":
          query += " ORDER BY playCount DESC, id ASC";
          break;
        default:
          query += " ORDER BY title COLLATE NOCASE ASC, id ASC";
      }

      query += " LIMIT ? OFFSET ?";
      params.push(limit, offset);

      const result = db.execute(query, params);
      const rows = result.rows?._array ?? [];

      return rows.map((row: any) => this.dbRowToSong(row));
    } catch (error: any) {
      // N3: JANGAN kembalikan [] saat query gagal — [] berarti "library
      // kosong" bagi pemanggil, dan refreshLibrary/[id].tsx/initialScan
      // menimpa tracks dengan [] sampai refresh berikutnya berhasil.
      // Galat dilempar supaya pemanggil bisa membedakan "gagal" dari
      // "kosong" dan membiarkan daftar lama tetap tampil.
      console.error("[LibraryScanner] Query error:", error.message);
      throw error;
    }
  }

  /**
   * Get library statistics
   */
  static async getLibraryStats(): Promise<{
    totalSongs: number;
    totalDuration: number;
    totalSize: number;
    losslessCount: number;
    hiResCount: number;
    avgBitrate: number;
    artistsCount: number;
    albumsCount: number;
    genresCount: number;
  }> {
    try {
      const result = db.execute(`
        SELECT 
          COUNT(*) as totalSongs,
          SUM(duration) as totalDuration,
          SUM(fileSize) as totalSize,
          SUM(CASE WHEN codec IN (${LOSSLESS_CODECS_SQL_LIST}) THEN 1 ELSE 0 END) as losslessCount,
          SUM(CASE WHEN codec IN (${LOSSLESS_CODECS_SQL_LIST}) AND (sampleRate > 48000 OR bitDepth > 16) THEN 1 ELSE 0 END) as hiResCount,
          AVG(bitrate) as avgBitrate,
          COUNT(DISTINCT artist) as artistsCount,
          COUNT(DISTINCT album) as albumsCount,
          COUNT(DISTINCT genre) as genresCount
        FROM songs
      `);

      const row = result.rows?._array?.[0];

      return {
        totalSongs: row?.totalSongs || 0,
        totalDuration: row?.totalDuration || 0,
        totalSize: row?.totalSize || 0,
        losslessCount: row?.losslessCount || 0,
        hiResCount: row?.hiResCount || 0,
        avgBitrate: Math.round(row?.avgBitrate || 0),
        artistsCount: row?.artistsCount || 0,
        albumsCount: row?.albumsCount || 0,
        genresCount: row?.genresCount || 0,
      };
    } catch (error) {
      console.error("[LibraryScanner] Get stats failed:", error);
      return {
        totalSongs: 0,
        totalDuration: 0,
        totalSize: 0,
        losslessCount: 0,
        hiResCount: 0,
        avgBitrate: 0,
        artistsCount: 0,
        albumsCount: 0,
        genresCount: 0,
      };
    }
  }

  /**
   * Get single song by ID
   */
  static getSongById(id: string): Song | null {
    try {
      const result = db.execute(
        "SELECT * FROM songs WHERE id = ? AND uri IS NOT NULL LIMIT 1",
        [id],
      );
      const row = result.rows?._array?.[0];
      return row ? this.dbRowToSong(row) : null;
    } catch (error) {
      console.error("[LibraryScanner] Get song by ID failed:", error);
      return null;
    }
  }

  /**
   * Get single song by URI
   */
  static getSongByUri(uri: string): Song | null {
    try {
      const result = db.execute("SELECT * FROM songs WHERE uri = ? LIMIT 1", [
        uri,
      ]);
      const row = result.rows?._array?.[0];
      return row ? this.dbRowToSong(row) : null;
    } catch (error) {
      console.error("[LibraryScanner] Get song by URI failed:", error);
      return null;
    }
  }

  /**
   * Get all existing song IDs from database.
   *
   * Dipakai klasifikasi batch (insert vs update by id — PRIMARY KEY,
   * cerminan keputusan `saveToDatabase` via `getSongById`). Predikat
   * `uri IS NOT NULL` sama seperti `getSongById` supaya keputusannya
   * identik. SATU query untuk seluruh batch, bukan satu SELECT per lagu.
   *
   * BEDA dari `getExistingUris`: gagal query di sini DILEMPAR, bukan
   * dikembalikan sebagai set kosong — set kosong yang salah akan
   * mengklasifikasi lagu lama sebagai INSERT dan menggagalkan batch
   * dengan konflik PRIMARY KEY yang membingungkan.
   */
  static getExistingIds(): Set<string> {
    const result = db.execute("SELECT id FROM songs WHERE uri IS NOT NULL");
    const rows = result.rows?._array ?? [];
    return new Set(rows.map((r: any) => r.id).filter(Boolean));
  }

  /**
   * Get all existing URIs from database
   */
  static getExistingUris(): Set<string> {
    try {
      const result = db.execute(
        "SELECT uri FROM songs WHERE uri IS NOT NULL AND uri != ''",
      );
      const rows = result.rows?._array ?? [];
      return new Set(rows.map((r: any) => r.uri));
    } catch (error) {
      console.error("[LibraryScanner] Get existing URIs failed:", error);
      return new Set();
    }
  }

  /**
   * B2 (follow-up logcat-4): NativeSong dari SQLite, bukan dari MediaStore.
   *
   * Scan sudah menulis sampleRate/bitDepth/bitrate ke tabel songs
   * (saveBasicSongInfo → saveToDatabase), jadi warm cache enrichment
   * tidak perlu mengulang query MediaStore + MediaMetadataRetriever
   * per-baris (≈89 ms/file × 289 = 25,7 dtk). Satu SELECT lokal,
   * milidetik. Semua baris dimasukkan — termasuk yang field teknisnya 0
   * (retriever gagal saat scan, mis. 12 file yang ditolak MediaProvider):
   * mengeluarkannya justru memicu fallback extract(uri) per lagu, yaitu
   * query penuh MediaStore per lagu — jauh lebih mahal daripada 0.
   */
  static getNativeSongsFromDb(): NativeSong[] {
    try {
      const result = db.execute(
        `SELECT id, uri, filename, title, artist, album, genre, folder,
                artwork, duration, sampleRate, bitDepth, codec, bitrate,
                fileSize, channels, year, trackNumber, discNumber,
                dateAdded, playCount, isEnriched, isFavorite
         FROM songs WHERE uri IS NOT NULL AND uri != ''`,
      );
      const rows = result.rows?._array ?? [];
      return rows
        .filter((r: any) => r?.uri && r?.id)
        .map(
          (r: any): NativeSong => ({
            id: String(r.id),
            uri: r.uri,
            filename: r.filename || "",
            title: r.title || "",
            artist: r.artist || "",
            album: r.album || "",
            albumId: 0,
            artwork: r.artwork || "",
            artworkUri: r.artwork || "",
            folder: r.folder || "",
            genre: r.genre || "",
            codec: r.codec || "",
            mimeType: "",
            duration: Number(r.duration) || 0,
            dateAdded: Number(r.dateAdded) || 0,
            fileSize: Number(r.fileSize) || 0,
            year: Number(r.year) || 0,
            trackNumber: Number(r.trackNumber) || 0,
            discNumber: Number(r.discNumber) || 0,
            bitrate: Number(r.bitrate) || 0,
            sampleRate: Number(r.sampleRate) || 0,
            bitDepth: Number(r.bitDepth) || 0,
            isEnriched: Boolean(r.isEnriched),
            isFavorite: Boolean(r.isFavorite),
            playCount: Number(r.playCount) || 0,
          }),
        );
    } catch (error) {
      console.error(
        "[LibraryScanner] Get native songs from DB failed:",
        error,
      );
      return [];
    }
  }

  /**
   * J2-2: SATU query untuk semua ukuran file (uri -> fileSize), dipakai
   * computeDiff. Dulu callback `(uri) => getSongByUri(uri)?.fileSize`
   * menjalankan satu SELECT * sinkron per lagu yang sudah ada (285 lagu
   * = sampai 285 query per diff, di dua jalur: quickDiff tiap resume +
   * runMediaStoreDiff tiap manual scan). Hanya entri dengan fileSize
   * > 0 yang dimasukkan — selaras dengan dbRowToSong (`Number(...) ||
   * undefined`): lagu yang ukuran filenya tidak tercatat tetap
   * "tidak diketahui" (bukan 0), supaya tidak ditandai berubah.
   */
  static getFileSizeByUri(): Map<string, number> {
    try {
      const result = db.execute("SELECT uri, fileSize FROM songs");
      const rows = result.rows?._array ?? [];
      const map = new Map<string, number>();
      for (const r of rows) {
        const size = Number(r?.fileSize);
        if (r?.uri && Number.isFinite(size) && size > 0) {
          map.set(r.uri, size);
        }
      }
      return map;
    } catch (error) {
      console.error("[LibraryScanner] Get file sizes failed:", error);
      return new Map();
    }
  }

  /**
   * Delete songs by URIs
   */
  static async deleteSongsByUris(uris: string[]): Promise<void> {
    if (uris.length === 0) return;

    const batchSize = 100;
    for (let i = 0; i < uris.length; i += batchSize) {
      const batch = uris.slice(i, i + batchSize);
      const placeholders = batch.map(() => "?").join(", ");
      db.execute(`DELETE FROM songs WHERE uri IN (${placeholders})`, batch);
    }

    console.log(`[LibraryScanner] Deleted ${uris.length} songs`);
  }

  /**
   * Mark files as deleted
   */
  static async markDeletedFiles(currentUris: Set<string>): Promise<number> {
    try {
      const existingUris = this.getExistingUris();
      const deletedUris: string[] = [];

      for (const uri of existingUris) {
        if (!currentUris.has(uri)) {
          deletedUris.push(uri);
        }
      }

      if (deletedUris.length > 0) {
        await this.deleteSongsByUris(deletedUris);
      }

      return deletedUris.length;
    } catch (error) {
      console.error("[LibraryScanner] Mark deleted files failed:", error);
      return 0;
    }
  }

  /**
   * Clear entire library
   */
  static async clearLibrary(): Promise<void> {
    try {
      db.execute("DELETE FROM songs;");
      db.execute("DELETE FROM recent_plays;");
      db.execute("DELETE FROM playlists;");
      db.execute("DELETE FROM playlist_songs;");
      this.setLastScanTimestamp(0);
      console.log("[LibraryScanner] Library cleared completely");
    } catch (error) {
      console.error("[LibraryScanner] Clear library failed:", error);
    }
  }

  /**
   * Update metadata enrichment
   */
  static async updateMetadata(
    songId: string,
    metadata: Partial<Song>,
    // I3 (G2): `markEdited` hanya diisi pemanggil dari [id].tsx (edit
    // manual + terapkan MusicBrainz). Enrichment tidak menandai — field
    // hasil enrichment tetap boleh diperbarui scan berikutnya.
    options?: { markEdited?: boolean },
  ): Promise<void> {
    try {
      // LIB-39(b): baca penanda edit lagu ini supaya jalur otomatis
      // tidak menimpa field yang diedit user (lihat
      // buildUpdateMetadataStatement). Satu SELECT — pemanggil batch
      // memakai updateMetadataBatch (satu SELECT IN per chunk).
      const stmt = buildUpdateMetadataStatement(songId, metadata, {
        markEdited: options?.markEdited,
        editedFields: this.getSongById(songId)?.editedFields,
      });
      if (!stmt) return;
      db.execute(stmt.sql, stmt.params);
    } catch (error) {
      console.error(
        `[LibraryScanner] Failed to update metadata for ${songId}:`,
        error,
      );
      throw error;
    }
  }

  /**
   * LIB-25/LIB-39: tulis metadata BANYAK lagu dalam SATU panggilan
   * `db.executeBatch` = SATU transaksi native (all-or-nothing — lihat
   * `scanBatchWriter.ts` soal kenapa batch tidak di-chunk di dalam
   * transaksi luar). Dipakai worker enrichment per chunk (±20 lagu):
   * dulu satu `db.execute` autocommit per lagu = satu fsync/commit per
   * item. `edited_fields` dibaca SATU query IN untuk seluruh chunk
   * (bukan satu SELECT per lagu). Lagu yang statement-nya kosong
   * (semua field dilindungi editedFields) dihitung `skipped`, bukan
   * gagal. Gagal batch = tidak ada yang tertulis (native me-rollback)
   * dan error diteruskan — pemanggil (worker) TIDAK menghapus chunk
   * dari antrean, jadi chunk dicoba lagi.
   */
  static async updateMetadataBatch(
    updates: Array<{ songId: string; metadata: Partial<Song> }>,
  ): Promise<{ updated: number; skipped: number }> {
    if (updates.length === 0) return { updated: 0, skipped: 0 };
    try {
      // 1. edited_fields untuk semua id — SATU query IN (chunk 500
      // supaya tidak menabrak batas variabel SQLite). Gagal query di
      // sini DILEMPAR: melanjutkan tanpa editedFields akan menimpa
      // field yang diedit user (pola yang sama dengan saveSongsBatched).
      const ids = [
        ...new Set(updates.map((u) => u.songId).filter(Boolean)),
      ];
      const editedById = new Map<string, string[]>();
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const placeholders = chunk.map(() => "?").join(", ");
        const result = db.execute(
          `SELECT id, edited_fields AS editedFields FROM songs WHERE id IN (${placeholders})`,
          chunk,
        );
        for (const row of result.rows?._array ?? []) {
          const parsed = parseEditedFields(row.editedFields);
          if (parsed) editedById.set(row.id, parsed);
        }
      }

      // 2. Bangun statement per lagu (murni — satu sumber dengan jalur
      // tunggal, termasuk guard editedFields).
      const commands: Array<[string, any[]]> = [];
      let skipped = 0;
      for (const { songId, metadata } of updates) {
        const stmt = buildUpdateMetadataStatement(songId, metadata, {
          editedFields: editedById.get(songId),
        });
        if (!stmt) {
          skipped++;
          continue;
        }
        commands.push([stmt.sql, stmt.params]);
      }
      if (commands.length === 0) return { updated: 0, skipped };

      // 3. SATU batch = SATU transaksi native. Jangan panggil
      // executeBatch dengan commands kosong — native mengembalikan
      // error (sudah dijaga di atas).
      db.executeBatch(commands);
      return { updated: commands.length, skipped };
    } catch (error) {
      console.error("[LibraryScanner] Failed to update metadata batch:", error);
      throw error;
    }
  }

  /**
   * LIB-22 (bagian dari LIB-25): hitung lagu belum diperkaya LANGSUNG
   * dari DB — bukan dari cerminan store. Dipakai worker enrichment
   * saat selesai (sinkronisasi angka UI dengan keadaan DB yang
   * sebenarnya, termasuk lagu yang diperkaya di luar store).
   */
  static getUnenrichedCount(): number {
    try {
      const result = db.execute(
        "SELECT COUNT(*) AS n FROM songs WHERE isEnriched = 0",
      );
      return Number(result.rows?._array?.[0]?.n) || 0;
    } catch (error) {
      console.error("[LibraryScanner] Get unenriched count failed:", error);
      return 0;
    }
  }

  /**
   * Update enrichment data
   */
  static updateEnrichment(uri: string, data: any): void {
    const song = this.getSongByUri(uri);
    if (!song) {
      console.warn(`[LibraryScanner] Cannot find song with URI: ${uri}`);
      return;
    }

    const updates: Partial<Song> = { isEnriched: true };

    if (data.genre) updates.genre = data.genre;
    if (data.year) updates.year = data.year;
    if (data.mood) updates.mood = data.mood;
    if (data.tempo) updates.tempo = data.tempo;
    if (data.artistImageUrl) updates.artistImageUrl = data.artistImageUrl;
    if (data.artistBio) updates.artistBio = data.artistBio;
    if (data.artwork) updates.artwork = data.artwork;
    if (data.title) updates.title = data.title;
    if (data.artist) updates.artist = data.artist;
    if (data.album) updates.album = data.album;

    this.updateMetadata(song.id, updates);
  }

  /**
   * Get songs that need enrichment
   */
  static getUnenrichedTracks(limit = 50): Song[] {
    try {
      const result = db.execute(
        `SELECT * FROM songs 
         WHERE isEnriched = 0 
         AND (last_enriched_at IS NULL OR last_enriched_at < ?)
         LIMIT ?`,
        [Date.now() - 7 * 24 * 60 * 60 * 1000, limit],
      );

      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => this.dbRowToSong(row));
    } catch (error) {
      console.error("[LibraryScanner] Get unenriched tracks failed:", error);
      return [];
    }
  }

  /**
   * Reset enrichment flag
   */
  static resetEnrichment(): void {
    db.execute("UPDATE songs SET isEnriched = 0, last_enriched_at = NULL");
    console.log("[LibraryScanner] Enrichment reset for all songs");
  }

  /**
   * Increment play count
   */
  static incrementPlayCount(songId: string, duration?: number): void {
    try {
      db.execute(
        `UPDATE songs 
         SET playCount = playCount + 1, 
             lastPlayedAt = ?
         WHERE id = ?`,
        [Date.now(), songId],
      );

      if (duration) {
        db.execute(
          `INSERT INTO recent_plays (song_id, played_at, play_duration)
           VALUES (?, ?, ?)`,
          [songId, Date.now(), duration],
        );
      }
    } catch (error) {
      console.error("[LibraryScanner] Increment play count failed:", error);
    }
  }

  /**
   * SATU-SATUNYA penulis kolom songs.isFavorite — semua jalur favorit
   * (libraryStore, FavoritesService) harus lewat setFavorite /
   * toggleFavorite di bawah, yang keduanya memanggil ini. Satu executor
   * UPDATE supaya tidak ada lagi dua sumber kebenaran (U-P1-17).
   * Mengembalikan true bila tulis berhasil. Re-scan TIDAK menimpa kolom
   * ini (updateExistingSong sengaja tidak menyentuh isFavorite), jadi
   * favorit persist.
   */
  private static writeFavorite(songId: string, favorite: boolean): boolean {
    try {
      db.execute("UPDATE songs SET isFavorite = ? WHERE id = ?", [
        favorite ? 1 : 0,
        songId,
      ]);
      return true;
    } catch (error) {
      console.error("[LibraryScanner] Set favorite failed:", error);
      return false;
    }
  }

  /** Set status favorit. False bila lagu tidak ditemukan / tulis gagal. */
  static setFavorite(songId: string, favorite: boolean): boolean {
    if (!this.getSongById(songId)) return false;
    return this.writeFavorite(songId, favorite);
  }

  /**
   * Toggle favorite status — membalik lewat writeFavorite (penulis tunggal).
   * Mengembalikan status BARU bila tulis berhasil, status lama bila gagal
   * (supaya cermin di store tidak membalik saat DB gagal ditulis).
   */
  static toggleFavorite(songId: string): boolean {
    const song = this.getSongById(songId);
    if (!song) return false;

    const next = !song.isFavorite;
    return this.writeFavorite(songId, next) ? next : song.isFavorite;
  }

  /**
   * Update rating
   */
  static updateRating(songId: string, rating: number): void {
    try {
      db.execute("UPDATE songs SET rating = ? WHERE id = ?", [
        Math.min(5, Math.max(0, rating)),
        songId,
      ]);
    } catch (error) {
      console.error("[LibraryScanner] Update rating failed:", error);
    }
  }

  /**
   * Debug database - find and fix issues
   */
  static async debugDatabase(): Promise<void> {
    try {
      const result = db.execute(
        "SELECT id, title, uri FROM songs WHERE uri IS NULL OR uri = ''",
      );
      const invalidRows = result.rows?._array ?? [];

      if (invalidRows.length > 0) {
        console.warn(
          `[LibraryScanner] Found ${invalidRows.length} songs with missing URI:`,
        );
        invalidRows.forEach((row: any) => {
          console.warn(`  - ID: ${row.id}, Title: ${row.title}`);
        });

        db.execute("DELETE FROM songs WHERE uri IS NULL OR uri = ''");
        console.log(
          `[LibraryScanner] Deleted ${invalidRows.length} invalid songs`,
        );
      }
    } catch (error) {
      console.error("[LibraryScanner] Debug failed:", error);
    }
  }

  // ========== PRIVATE METHODS ==========

  private static uriToId(uri: string): string {
    let hash = 5381;
    for (let i = 0; i < uri.length; i++) {
      hash = (hash * 33) ^ uri.charCodeAt(i);
    }
    return (hash >>> 0).toString(36);
  }

  public static dbRowToSong(row: any): Song {
    return {
      // Required fields
      id: String(row.id || ""),
      uri: row.uri || "",
      title: row.title || "Unknown Title",
      artist: row.artist || "Unknown Artist",
      album: row.album || "Unknown Album",
      duration: Number(row.duration || 0),

      // Optional fields
      genre: row.genre || undefined,
      folder: row.folder || undefined,
      filename: row.filename || undefined,
      artwork: row.artwork || undefined,
      codec: row.codec || undefined,
      sampleRate: Number(row.sampleRate) || undefined,
      bitDepth: Number(row.bitDepth) || undefined,
      bitrate: Number(row.bitrate) || undefined,
      fileSize: Number(row.fileSize) || undefined,
      channels: Number(row.channels) || 2,
      year: Number(row.year) || undefined,
      trackNumber: Number(row.trackNumber) || undefined,
      discNumber: Number(row.discNumber) || undefined,

      // Boolean fields
      isEnriched: Boolean(row.isEnriched),
      isFavorite: Boolean(row.isFavorite),
      isHiRes: isHiRes(row),

      // Additional fields
      albumId: Number(row.albumId) || undefined,
      label: row.label || undefined,
      publisher: row.publisher || undefined,
      mood: row.mood || undefined,
      tempo: Number(row.tempo) || undefined,
      artistImageUrl: row.artist_image_url || undefined,
      artistBio: row.artist_bio || undefined,

      // ✅ Tambahan untuk PlaylistService
      playCount: Number(row.playCount) || 0,
      rating: Number(row.rating) || 0,
      lastPlayed: Number(row.lastPlayed) || undefined,
      dateModified: Number(row.dateModified) || undefined,
      lastSeenAt: Number(row.lastSeenAt) || Date.now(),
      lastEnrichedAt: Number(row.last_enriched_at) || undefined,
      // I3 (G2): penanda field yang pernah diedit user.
      editedFields: parseEditedFields(row.edited_fields),
      // L1: lirik lokal (kosong = belum ada sumbernya).
      lyrics: row.lyrics || undefined,
      lyricsSynced: row.lyrics_synced || undefined,
      // ReplayGain (2026-11-20): undefined = belum dibaca / tanpa tag.
      replaygainTrackGainDb:
        row.replaygain_track_gain !== null &&
        row.replaygain_track_gain !== undefined
          ? Number(row.replaygain_track_gain)
          : undefined,
      replaygainAlbumGainDb:
        row.replaygain_album_gain !== null &&
        row.replaygain_album_gain !== undefined
          ? Number(row.replaygain_album_gain)
          : undefined,
      replaygainTrackPeak:
        row.replaygain_track_peak !== null &&
        row.replaygain_track_peak !== undefined
          ? Number(row.replaygain_track_peak)
          : undefined,
      replaygainAlbumPeak:
        row.replaygain_album_peak !== null &&
        row.replaygain_album_peak !== undefined
          ? Number(row.replaygain_album_peak)
          : undefined,

      // Timestamp
      dateAdded: Number(row.dateAdded) || Date.now(),
    };
  }

  private static getLastScanTimestamp(): number {
    try {
      const result = db.execute(
        "SELECT value FROM app_metadata WHERE key = 'last_scan'",
      );
      const row = result.rows?._array?.[0];
      return row ? parseInt(row.value, 10) : 0;
    } catch {
      this.initMetadataTable();
      return 0;
    }
  }

  private static setLastScanTimestamp(timestamp: number): void {
    try {
      db.execute(
        `INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('last_scan', ?)`,
        [timestamp.toString()],
      );
    } catch {
      this.initMetadataTable();
      db.execute(
        `INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('last_scan', ?)`,
        [timestamp.toString()],
      );
    }
  }

  private static initMetadataTable(): void {
    try {
      db.execute(`
        CREATE TABLE IF NOT EXISTS app_metadata (
          key TEXT PRIMARY KEY,
          value TEXT
        )
      `);
    } catch (error) {
      console.error("[LibraryScanner] Init metadata table failed:", error);
    }
  }
}

export default LibraryScanner;
