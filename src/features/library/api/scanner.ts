// src/features/library/services/LibraryScanner.ts

import { db } from "@/shared/lib/sqlite";
import { Song } from "@/shared/types/audio";
import {
  INSERT_SONG_SQL,
  classifyWriteBatch,
} from "@/features/library/api/scanBatchWriter";
import {
  isHiRes,
  isLosslessCodec,
  LOSSLESS_CODECS_SQL_LIST,
  UNCERTAIN_CODECS_SQL_LIST,
} from "@/shared/utils/audioQuality";
import { NativeSong } from "@/features/library/native/MediaStoreModule";
import {
  getSongFormat,
  isSongFilename,
} from "../services/songFileFilter";
import type { Album } from "@/features/library/utils/albumGrouping";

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
    // Teknis 0/null = belum diketahui (scan tanpa retriever per
    // lagu) — jalur otomatis tidak menimpa nilai lama yang sudah
    // diketahui dengan "tidak tahu". Edit manual user tetap menulis
    // apa yang dikirim.
    if (
      !options?.markEdited &&
      (field === "sampleRate" || field === "bitDepth" || field === "bitrate") &&
      !(Number(metadata[field as keyof Song]) > 0)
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

export type LibraryGroupFilter = "all" | "lossless" | "hi-res";
/** Nama lama dipertahankan untuk pemanggil Folder/Formats. */
export type LibraryFolderFilter = LibraryGroupFilter;

export interface LibraryGroupQuery {
  searchQuery?: string;
  filterBy?: LibraryGroupFilter;
}
/** Nama lama dipertahankan untuk pemanggil Folder/Formats. */
export type LibraryFolderQuery = LibraryGroupQuery;

export interface LibraryFolderSummary {
  path: string;
  name: string;
  count: number;
  duration: number;
  artwork?: string;
}

export interface LibraryFormatSummary {
  codec: string;
  count: number;
  duration: number;
  size: number;
  isLossless: boolean;
}

/** Ringkasan album seluruh DB — bentuk sama dengan Album (albumGrouping). */
export type LibraryAlbumSummary = Album;

export interface LibraryArtistSummary {
  id: string;
  name: string;
  trackCount: number;
  albumCount: number;
  artwork?: string;
  duration: number;
}

export interface LibraryGenreSummary {
  name: string;
  count: number;
  duration: number;
}

// ── Normalisasi identitas grup (SATU definisi untuk summary + detail) ──
// Kosong/null/hanya-spasi (termasuk tab/newline) menjadi label Unknown;
// spasi tepi dibuang. Kapitalisasi SENGAJA tidak dilipat: "Rock" dan
// "rock" tetap grup berbeda — melipat kapitalisasi bisa menggabung
// nama yang memang berbeda makna/stilisasi, dan keputusan produk itu
// belum diambil. Summary dan detail memakai ekspresi yang sama persis,
// jadi count daftar selalu sama dengan isi detail (bug Unknown Genre
// lama: label daftar "Unknown Genre", detail mencari "Unknown").
const sqlTrim = (column: string): string =>
  `TRIM(COALESCE(${column}, ''), char(9) || char(10) || char(13) || ' ')`;

const normalizedNameSql = (column: string, fallback: string): string =>
  `CASE WHEN ${sqlTrim(column)} = '' THEN '${fallback}' ELSE ${sqlTrim(column)} END`;

const ARTIST_NAME_SQL = normalizedNameSql("artist", "Unknown Artist");
const ALBUM_NAME_SQL = normalizedNameSql("album", "Unknown Album");
const GENRE_NAME_SQL = normalizedNameSql("genre", "Unknown Genre");
const ALBUM_ARTIST_SQL = sqlTrim("albumArtist");
// Pemilik album untuk kunci nama: albumArtist -> artist -> Unknown
// (cermin getAlbumKey di albumGrouping.ts).
const ALBUM_OWNER_SQL =
  `CASE WHEN ${ALBUM_ARTIST_SQL} != '' THEN ${ALBUM_ARTIST_SQL} ` +
  `ELSE ${ARTIST_NAME_SQL} END`;
// Kunci album: albumId bila ada, kalau tidak nama+owner (cermin
// getAlbumKey — kompilasi Various Artists tidak pecah per artis).
const ALBUM_KEY_SQL =
  `CASE WHEN COALESCE(albumId, 0) != 0 THEN 'id:' || albumId ` +
  `ELSE 'name:' || ${ALBUM_NAME_SQL} || '__' || ${ALBUM_OWNER_SQL} END`;

// Identitas folder existing: basename tersimpan di kolom folder;
// kosong/null/spasi dikelompokkan sebagai "Music".
const FOLDER_PATH_SQL = normalizedNameSql("folder", "Music");

function escapeLikeTerm(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function splitSearchTerms(searchQuery?: string): string[] {
  return (searchQuery ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Format efektif satu lagu diturunkan dari ekstensi filename (cermin
 * getSongFormat di songFileFilter.ts), bukan codec saja: codec bisa
 * kosong sebelum enrichment atau fallback native yang salah. Filename
 * berekstensi non-lagu (.irs dll) menghasilkan NULL; filename
 * hilang/tanpa ekstensi baru memakai codec yang dikenal.
 *
 * Ini SATU definisi kualitas untuk semua tab Library: Lossless =
 * format efektif masuk daftar lossless; Hi-Res = lossless DAN
 * (rate > 48 kHz ATAU depth > 16). Dulu Folder/Songs memakai codec
 * mentah sedangkan Formats memakai ekstensi, jadi file .flac dengan
 * codec kosong tampil di Formats FLAC + filter Lossless di sana,
 * tetapi hilang dari filter Lossless tab lain.
 */
const SONG_FORMAT_SQL = `CASE
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.mp3' THEN 'MP3'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.flac' THEN 'FLAC'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.wav' THEN 'WAV'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.m4a' THEN 'M4A'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.mp4' THEN 'M4A'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.aac' THEN 'AAC'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.ogg' THEN 'OGG'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.opus' THEN 'OPUS'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.alac' THEN 'ALAC'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.aiff' THEN 'AIFF'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.aif' THEN 'AIFF'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.dsd' THEN 'DSD'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.dsf' THEN 'DSF'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.dff' THEN 'DFF'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.wma' THEN 'WMA'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.ape' THEN 'APE'
  WHEN LOWER(COALESCE(filename, '')) LIKE '%.mka' THEN 'MKA'
  WHEN COALESCE(filename, '') LIKE '%.%' THEN NULL
  WHEN UPPER(TRIM(COALESCE(codec, ''))) = 'MP4' THEN 'M4A'
  WHEN UPPER(TRIM(COALESCE(codec, ''))) = 'AIF' THEN 'AIFF'
  WHEN UPPER(TRIM(COALESCE(codec, ''))) IN (
    'MP3', 'FLAC', 'WAV', 'M4A', 'AAC', 'OGG', 'OPUS', 'ALAC',
    'AIFF', 'DSD', 'DSF', 'DFF', 'WMA', 'APE', 'MKA', 'WAVPACK', 'TTA'
  ) THEN UPPER(TRIM(codec))
  ELSE NULL
END`;

/** Kondisi SQL lossless format efektif — dipakai juga smart playlist. */
export const LOSSLESS_FORMAT_SQL = `(${SONG_FORMAT_SQL}) IN (${LOSSLESS_CODECS_SQL_LIST})`;

/** Kondisi kualitas bersama; null = tanpa filter kualitas. */
function qualityCondition(
  filterBy?: LibraryGroupFilter | "lossy",
): string | null {
  if (filterBy === "lossless") return LOSSLESS_FORMAT_SQL;
  if (filterBy === "hi-res") {
    return `(${LOSSLESS_FORMAT_SQL} AND (sampleRate > 48000 OR bitDepth > 16))`;
  }
  if (filterBy === "lossy") {
    // LIB-51: lossy bukan komplemen mentah lossless — wadah tak pasti
    // (M4A/MP4) bukan lossy; format tak dikenal (NULL) juga bukan.
    return (
      `((${SONG_FORMAT_SQL}) IS NOT NULL ` +
      `AND (${SONG_FORMAT_SQL}) NOT IN (${LOSSLESS_CODECS_SQL_LIST}) ` +
      `AND (${SONG_FORMAT_SQL}) NOT IN (${UNCERTAIN_CODECS_SQL_LIST}))`
    );
  }
  return null;
}

/**
 * Kondisi WHERE bersama SEMUA tab Library (Songs search, Albums,
 * Artists, Genres, Folders, Formats) — satu definisi search + filter.
 *
 * Search multi-term: query dipecah per spasi, SEMUA term harus cocok,
 * satu term boleh cocok di title / artist ternormalisasi / album
 * ternormalisasi / albumArtist / folder / codec / genre
 * ternormalisasi / filename / format efektif. Nama ternormalisasi
 * membuat "unknown artist" / "unknown album" / "unknown genre"
 * menemukan grup kosongnya. Batas jujur: LIKE SQLite hanya
 * case-insensitive untuk ASCII, sedangkan includes() JS Unicode —
 * term non-ASCII yang beda kapitalisasi bisa berbeda hasil.
 */
function buildLibraryWhere(
  options: {
    searchQuery?: string;
    filterBy?: LibraryGroupFilter | "lossy";
  },
  opts?: { requireFormat?: boolean },
): { sql: string; params: any[] } {
  const conditions = ["uri IS NOT NULL AND uri != ''"];
  const params: any[] = [];

  if (opts?.requireFormat) {
    conditions.push(`(${SONG_FORMAT_SQL}) IS NOT NULL`);
  }

  const searchFields = [
    "title",
    ARTIST_NAME_SQL,
    ALBUM_NAME_SQL,
    ALBUM_ARTIST_SQL,
    FOLDER_PATH_SQL,
    "codec",
    GENRE_NAME_SQL,
    "filename",
    `(${SONG_FORMAT_SQL})`,
  ];
  for (const term of splitSearchTerms(options.searchQuery)) {
    const pattern = `%${escapeLikeTerm(term)}%`;
    conditions.push(
      `(${searchFields.map((f) => `${f} LIKE ? ESCAPE '\\'`).join(" OR ")})`,
    );
    for (let i = 0; i < searchFields.length; i++) params.push(pattern);
  }

  const quality = qualityCondition(options.filterBy);
  if (quality) conditions.push(quality);

  return { sql: conditions.join(" AND "), params };
}

export class LibraryScanner {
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
        `SELECT id, edited_fields AS editedFields FROM songs WHERE id IN (${placeholders})`,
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

      // Satu definisi search/filter dengan tab grouping
      // (buildLibraryWhere): searchField "all" = multi-term lintas
      // title/artist/album/albumArtist/folder/codec/genre/filename/
      // format; chip Search (title/artist/album) = multi-term AND di
      // kolom itu saja (artist/album ternormalisasi, jadi "unknown
      // artist" menemukan grup kosong). Kualitas = format efektif.
      let where: { sql: string; params: any[] };
      if (searchField === "all") {
        where = buildLibraryWhere({ searchQuery, filterBy });
      } else {
        const column =
          searchField === "artist"
            ? ARTIST_NAME_SQL
            : searchField === "album"
              ? ALBUM_NAME_SQL
              : "title";
        const conditions = ["uri IS NOT NULL AND uri != ''"];
        const params: any[] = [];
        for (const term of splitSearchTerms(searchQuery)) {
          conditions.push(`${column} LIKE ? ESCAPE '\\'`);
          params.push(`%${escapeLikeTerm(term)}%`);
        }
        const quality = qualityCondition(filterBy);
        if (quality) conditions.push(quality);
        where = { sql: conditions.join(" AND "), params };
      }

      let query = `SELECT * FROM songs WHERE ${where.sql}`;
      const params: any[] = [...where.params];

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
   * Daftar folder dari SELURUH DB (GROUP BY), bukan dari halaman
   * 1000 lagu termuat — count folder tidak lagi menyusut karena
   * pagination tab Songs. Galat dilempar (bukan []) supaya UI bisa
   * membedakan gagal dari kosong dan mempertahankan daftar lama.
   */
  static async getLibraryFolders(
    options: LibraryFolderQuery = {},
  ): Promise<LibraryFolderSummary[]> {
    const where = buildLibraryWhere(options);
    try {
      const result = db.execute(
        `SELECT ${FOLDER_PATH_SQL} AS path,
                COUNT(*) AS count,
                COALESCE(SUM(duration), 0) AS duration,
                MAX(NULLIF(artwork, '')) AS artwork
           FROM songs
          WHERE ${where.sql}
          GROUP BY ${FOLDER_PATH_SQL}`,
        where.params,
      );
      const rows = result.rows?._array ?? [];
      return rows
        .map((row: any) => {
          const path = String(row.path || "Music");
          const parts = path.split(/[/\\]/);
          return {
            path,
            name: parts[parts.length - 1] || "Music",
            count: Number(row.count || 0),
            duration: Number(row.duration || 0),
            artwork: row.artwork || undefined,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (error: any) {
      console.error("[LibraryScanner] Folder query error:", error.message);
      throw error;
    }
  }

  /**
   * Semua lagu satu folder dari DB (tanpa LIMIT), urutan sama dengan
   * daftar lagu Library: judul NOCASE, id sebagai penentu seri.
   * Hasilnya juga antrean Play Folder.
   */
  static async getLibraryFolderSongs(
    folderPath: string,
    options: LibraryFolderQuery = {},
  ): Promise<Song[]> {
    const where = buildLibraryWhere(options);
    try {
      const result = db.execute(
        `SELECT * FROM songs
          WHERE ${where.sql} AND ${FOLDER_PATH_SQL} = ?
          ORDER BY title COLLATE NOCASE ASC, id ASC`,
        [...where.params, folderPath],
      );
      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => this.dbRowToSong(row));
    } catch (error: any) {
      console.error(
        "[LibraryScanner] Folder songs query error:",
        error.message,
      );
      throw error;
    }
  }

  /**
   * Daftar format dari SELURUH DB (GROUP BY format turunan ekstensi),
   * bukan halaman 1000 lagu termuat — MP3/format lain tidak hilang
   * hanya karena judulnya di luar halaman pertama atau codec-nya
   * belum ter-enrich. Galat dilempar (bukan []).
   */
  static async getLibraryFormats(
    options: LibraryFolderQuery = {},
  ): Promise<LibraryFormatSummary[]> {
    const where = buildLibraryWhere(options, { requireFormat: true });
    try {
      const result = db.execute(
        `SELECT ${SONG_FORMAT_SQL} AS codec,
                COUNT(*) AS count,
                COALESCE(SUM(duration), 0) AS duration,
                COALESCE(SUM(fileSize), 0) AS size
           FROM songs
          WHERE ${where.sql}
          GROUP BY ${SONG_FORMAT_SQL}
          ORDER BY count DESC, codec ASC`,
        where.params,
      );
      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => {
        const codec = String(row.codec || "").toUpperCase();
        return {
          codec,
          count: Number(row.count || 0),
          duration: Number(row.duration || 0),
          size: Number(row.size || 0),
          isLossless: isLosslessCodec(codec),
        };
      });
    } catch (error: any) {
      console.error("[LibraryScanner] Format query error:", error.message);
      throw error;
    }
  }

  /** Semua lagu satu format dari DB (tanpa LIMIT pagination). */
  static async getLibraryFormatSongs(
    format: string,
    options: LibraryFolderQuery = {},
  ): Promise<Song[]> {
    const where = buildLibraryWhere(options, { requireFormat: true });
    try {
      const result = db.execute(
        `SELECT * FROM songs
          WHERE ${where.sql} AND (${SONG_FORMAT_SQL}) = ?
          ORDER BY title COLLATE NOCASE ASC, id ASC`,
        [...where.params, format.toUpperCase()],
      );
      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => this.dbRowToSong(row));
    } catch (error: any) {
      console.error(
        "[LibraryScanner] Format songs query error:",
        error.message,
      );
      throw error;
    }
  }

  /**
   * Daftar album dari SELURUH DB (GROUP BY kunci album), bukan
   * halaman 1000 lagu termuat / hasil search cap 200 — count tile,
   * label kompilasi, dan cover tidak menyusut karena pagination
   * Songs. Search/filter ikut query yang sama (buildLibraryWhere),
   * tanpa cap jumlah lagu. Galat dilempar (bukan []).
   */
  static async getLibraryAlbums(
    options: LibraryGroupQuery = {},
  ): Promise<LibraryAlbumSummary[]> {
    const where = buildLibraryWhere(options);
    try {
      const result = db.execute(
        `SELECT ${ALBUM_KEY_SQL} AS albumKey,
                COALESCE(MAX(CASE WHEN ${ALBUM_NAME_SQL} != 'Unknown Album'
                                  THEN ${ALBUM_NAME_SQL} END),
                         'Unknown Album') AS name,
                MAX(NULLIF(${ALBUM_ARTIST_SQL}, '')) AS albumArtist,
                MIN(${ARTIST_NAME_SQL}) AS singleArtist,
                COUNT(DISTINCT ${ARTIST_NAME_SQL}) AS artistCount,
                MAX(COALESCE(compilation, 0)) AS compilation,
                COUNT(*) AS count,
                COALESCE(SUM(duration), 0) AS duration,
                COALESCE(
                  MAX(CASE WHEN COALESCE(isEnriched, 0) != 0
                           THEN NULLIF(artwork, '') END),
                  MAX(NULLIF(artwork, ''))
                ) AS artwork
           FROM songs
          WHERE ${where.sql}
          GROUP BY ${ALBUM_KEY_SQL}`,
        where.params,
      );
      const rows = result.rows?._array ?? [];
      return rows
        .map((row: any): LibraryAlbumSummary => {
          const albumArtist = row.albumArtist || undefined;
          // Kompilasi = flag ATAU >1 artis (cermin getGroupedAlbums):
          // artis tampil albumArtist / "Various Artists", bukan artis
          // lagu pertama.
          const isCompilation =
            Boolean(row.compilation) || Number(row.artistCount || 0) > 1;
          return {
            key: String(row.albumKey),
            id: String(row.albumKey),
            name: String(row.name || "Unknown Album"),
            artist: isCompilation
              ? albumArtist || "Various Artists"
              : String(row.singleArtist || "Unknown Artist"),
            albumArtist,
            isCompilation,
            artwork: row.artwork || null,
            count: Number(row.count || 0),
            duration: Number(row.duration || 0),
          };
        })
        .sort(
          (a, b) =>
            a.name.localeCompare(b.name) ||
            a.artist.localeCompare(b.artist) ||
            a.key.localeCompare(b.key),
        );
    } catch (error: any) {
      console.error("[LibraryScanner] Album query error:", error.message);
      throw error;
    }
  }

  /** Semua lagu satu album dari DB (tanpa LIMIT), urut disc/track. */
  static async getLibraryAlbumSongs(
    albumKey: string,
    options: LibraryGroupQuery = {},
  ): Promise<Song[]> {
    const where = buildLibraryWhere(options);
    try {
      const result = db.execute(
        `SELECT * FROM songs
          WHERE ${where.sql} AND ${ALBUM_KEY_SQL} = ?
          ORDER BY COALESCE(discNumber, 0) ASC,
                   COALESCE(trackNumber, 0) ASC,
                   title COLLATE NOCASE ASC, id ASC`,
        [...where.params, albumKey],
      );
      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => this.dbRowToSong(row));
    } catch (error: any) {
      console.error(
        "[LibraryScanner] Album songs query error:",
        error.message,
      );
      throw error;
    }
  }

  /**
   * Daftar artis dari SELURUH DB (GROUP BY nama ternormalisasi).
   * albumCount menghitung identitas album (kunci album), bukan nama
   * album — dua album senama dari artis sama tidak lagi terhitung
   * satu. "Unknown Artist" (kosong/spasi) terakhir. Galat dilempar.
   */
  static async getLibraryArtists(
    options: LibraryGroupQuery = {},
  ): Promise<LibraryArtistSummary[]> {
    const where = buildLibraryWhere(options);
    try {
      const result = db.execute(
        `SELECT ${ARTIST_NAME_SQL} AS name,
                COUNT(*) AS trackCount,
                COUNT(DISTINCT ${ALBUM_KEY_SQL}) AS albumCount,
                COALESCE(SUM(duration), 0) AS duration,
                COALESCE(
                  MAX(CASE WHEN COALESCE(isEnriched, 0) != 0
                           THEN NULLIF(artwork, '') END),
                  MAX(NULLIF(artwork, ''))
                ) AS artwork
           FROM songs
          WHERE ${where.sql}
          GROUP BY ${ARTIST_NAME_SQL}`,
        where.params,
      );
      const rows = result.rows?._array ?? [];
      return rows
        .map((row: any): LibraryArtistSummary => {
          const name = String(row.name || "Unknown Artist");
          return {
            id: name,
            name,
            trackCount: Number(row.trackCount || 0),
            albumCount: Number(row.albumCount || 0),
            artwork: row.artwork || undefined,
            duration: Number(row.duration || 0),
          };
        })
        .sort((a, b) => {
          if (a.name === "Unknown Artist") return 1;
          if (b.name === "Unknown Artist") return -1;
          return a.name.localeCompare(b.name);
        });
    } catch (error: any) {
      console.error("[LibraryScanner] Artist query error:", error.message);
      throw error;
    }
  }

  /** Semua lagu satu artis dari DB (tanpa LIMIT), urut album/track. */
  static async getLibraryArtistSongs(
    artistName: string,
    options: LibraryGroupQuery = {},
  ): Promise<Song[]> {
    const where = buildLibraryWhere(options);
    try {
      const result = db.execute(
        `SELECT * FROM songs
          WHERE ${where.sql} AND ${ARTIST_NAME_SQL} = ?
          ORDER BY ${ALBUM_NAME_SQL} COLLATE NOCASE ASC,
                   COALESCE(discNumber, 0) ASC,
                   COALESCE(trackNumber, 0) ASC,
                   title COLLATE NOCASE ASC, id ASC`,
        [...where.params, artistName],
      );
      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => this.dbRowToSong(row));
    } catch (error: any) {
      console.error(
        "[LibraryScanner] Artist songs query error:",
        error.message,
      );
      throw error;
    }
  }

  /**
   * Daftar genre dari SELURUH DB (GROUP BY nama ternormalisasi),
   * urut count menurun (perilaku lama — tanpa alphabet slider).
   * Genre kosong/spasi = "Unknown Genre"; genre literal "Unknown"
   * grup terpisah. Galat dilempar.
   */
  static async getLibraryGenres(
    options: LibraryGroupQuery = {},
  ): Promise<LibraryGenreSummary[]> {
    const where = buildLibraryWhere(options);
    try {
      const result = db.execute(
        `SELECT ${GENRE_NAME_SQL} AS name,
                COUNT(*) AS count,
                COALESCE(SUM(duration), 0) AS duration
           FROM songs
          WHERE ${where.sql}
          GROUP BY ${GENRE_NAME_SQL}
          ORDER BY count DESC, name COLLATE NOCASE ASC, name ASC`,
        where.params,
      );
      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => ({
        name: String(row.name || "Unknown Genre"),
        count: Number(row.count || 0),
        duration: Number(row.duration || 0),
      }));
    } catch (error: any) {
      console.error("[LibraryScanner] Genre query error:", error.message);
      throw error;
    }
  }

  /** Semua lagu satu genre dari DB (tanpa LIMIT). */
  static async getLibraryGenreSongs(
    genreName: string,
    options: LibraryGroupQuery = {},
  ): Promise<Song[]> {
    const where = buildLibraryWhere(options);
    try {
      const result = db.execute(
        `SELECT * FROM songs
          WHERE ${where.sql} AND ${GENRE_NAME_SQL} = ?
          ORDER BY title COLLATE NOCASE ASC, id ASC`,
        [...where.params, genreName],
      );
      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => this.dbRowToSong(row));
    } catch (error: any) {
      console.error(
        "[LibraryScanner] Genre songs query error:",
        error.message,
      );
      throw error;
    }
  }

  /**
   * Semua lagu favorit dari DB (tanpa cap halaman Songs) — count dan
   * detail "Lagu Disukai" tidak lagi hanya favorit yang kebetulan
   * termuat di halaman pertama. Galat dilempar.
   */
  static async getFavoriteSongs(): Promise<Song[]> {
    try {
      const result = db.execute(
        `SELECT * FROM songs
          WHERE uri IS NOT NULL AND uri != '' AND COALESCE(isFavorite, 0) != 0
          ORDER BY title COLLATE NOCASE ASC, id ASC`,
      );
      const rows = result.rows?._array ?? [];
      return rows.map((row: any) => this.dbRowToSong(row));
    } catch (error: any) {
      console.error("[LibraryScanner] Favorite query error:", error.message);
      throw error;
    }
  }

  /**
   * Id semua favorit dari DB — cermin favoriteIdSet store dibangun
   * dari sini, bukan dari halaman tracks termuat. Galat dilempar
   * supaya pemanggil mempertahankan cermin lama.
   */
  static getFavoriteIds(): Set<string> {
    const result = db.execute(
      `SELECT id FROM songs
        WHERE uri IS NOT NULL AND uri != '' AND COALESCE(isFavorite, 0) != 0`,
    );
    const rows = result.rows?._array ?? [];
    return new Set(rows.map((r: any) => String(r.id)).filter(Boolean));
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
      // Seluruh DB (bukan halaman termuat): identitas ternormalisasi
      // sama dengan tab grouping (Unknown terhitung satu grup), dan
      // kualitas dari format efektif sama dengan filter tab.
      const result = db.execute(`
        SELECT
          COUNT(*) as totalSongs,
          COALESCE(SUM(duration), 0) as totalDuration,
          COALESCE(SUM(fileSize), 0) as totalSize,
          SUM(CASE WHEN ${LOSSLESS_FORMAT_SQL} THEN 1 ELSE 0 END) as losslessCount,
          SUM(CASE WHEN ${LOSSLESS_FORMAT_SQL} AND (sampleRate > 48000 OR bitDepth > 16) THEN 1 ELSE 0 END) as hiResCount,
          AVG(bitrate) as avgBitrate,
          COUNT(DISTINCT ${ARTIST_NAME_SQL}) as artistsCount,
          COUNT(DISTINCT ${ALBUM_KEY_SQL}) as albumsCount,
          COUNT(DISTINCT ${GENRE_NAME_SQL}) as genresCount
        FROM songs
        WHERE uri IS NOT NULL AND uri != ''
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
   * URI baris DB yang bukan file lagu (mis. .irs yang terlanjur masuk
   * saat filter scan terlalu longgar). ScanDiffEngine menghapusnya di
   * diff berikutnya; playlist_songs ikut bersih via ON DELETE CASCADE,
   * lagu sah tidak tersentuh.
   */
  static getNonSongUris(): Set<string> {
    try {
      const result = db.execute(
        "SELECT uri, filename FROM songs WHERE uri IS NOT NULL AND uri != ''",
      );
      const uris = new Set<string>();
      for (const r of result.rows?._array ?? []) {
        if (r?.uri && !isSongFilename(r.filename)) uris.add(r.uri);
      }
      return uris;
    } catch (error) {
      console.error("[LibraryScanner] Get non-song URIs failed:", error);
      return new Set();
    }
  }

  /**
   * B2 (follow-up logcat-4): NativeSong dari SQLite, bukan dari MediaStore.
   *
   * Scan menulis sampleRate/bitDepth/bitrate dari kolom terindeks
   * MediaStore ke tabel songs, jadi warm cache enrichment tidak
   * perlu query MediaStore ulang. Satu SELECT lokal,
   * milidetik. Semua baris dimasukkan — termasuk yang field teknisnya 0
   * (retriever gagal saat scan, mis. 12 file yang ditolak MediaProvider):
   * mengeluarkannya justru memicu fallback extract(uri) per lagu, yaitu
   * query penuh MediaStore per lagu — jauh lebih mahal daripada 0.
   */
  static getNativeSongsFromDb(): NativeSong[] {
    try {
      const result = db.execute(
        `SELECT id, uri, filename, title, artist, album, albumId,
                albumArtist, genre, folder,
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
            // SEL-2: dulu hardcode 0 — warm cache enrichment (dan
            // backfill) tidak pernah melihat albumId asli. Kini dari DB.
            albumId: Number(r.albumId) || 0,
            albumArtist: r.albumArtist || undefined,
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
   * SEL-2: id lagu yang kolom albumId-nya masih NULL — yaitu baris yang
   * ditulis sebelum migrasi v8 dan belum pernah di-backfill. Dipakai
   * ScanDiffEngine untuk menarik lagu-lagu itu ke dalam tulis batch
   * scan berikutnya (tanpa menunggu file berubah: computeDiff hanya
   * melihat ukuran file, jadi lagu lama yang tak berubah tidak akan
   * pernah masuk `updatedSongs` dengan sendirinya).
   *
   * Mengembalikan SET KOSONG bila query gagal — backfill dilewati untuk
   * scan itu (bukan digagalkan): lagu lama tetap bisa diputar, dan scan
   * berikutnya mencoba lagi. NULL yang membedakan "belum di-backfill"
   * dari 0 ("MediaStore tidak tahu albumnya"): UPDATE selalu menulis
   * id atau 0, jadi baris yang sudah di-backfill tidak pernah masuk
   * lagi ke sini — backfill berhenti sendiri.
   */
  static getIdsMissingAlbumInfo(): Set<string> {
    try {
      const result = db.execute(
        "SELECT id FROM songs WHERE albumId IS NULL",
      );
      const ids = new Set<string>();
      for (const row of result.rows?._array ?? []) {
        if (row?.id != null) ids.add(String(row.id));
      }
      return ids;
    } catch (error) {
      console.error(
        "[LibraryScanner] Get ids missing album info failed:",
        error,
      );
      return new Set();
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

  // ========== PRIVATE METHODS ==========

  private static uriToId(uri: string): string {
    let hash = 5381;
    for (let i = 0; i < uri.length; i++) {
      hash = (hash * 33) ^ uri.charCodeAt(i);
    }
    return (hash >>> 0).toString(36);
  }

  public static dbRowToSong(row: any): Song {
    // Normalisasi yang sama dengan grouping SQL: spasi tepi dibuang,
    // kosong/spasi menjadi label Unknown (genre kosong = undefined,
    // ditampilkan sebagai Unknown Genre oleh tab Genres).
    const trimmed = (value: unknown): string =>
      typeof value === "string" ? value.trim() : "";
    return {
      // Required fields
      id: String(row.id || ""),
      uri: row.uri || "",
      title: trimmed(row.title) || "Unknown Title",
      artist: trimmed(row.artist) || "Unknown Artist",
      album: trimmed(row.album) || "Unknown Album",
      duration: Number(row.duration || 0),

      // Optional fields
      genre: trimmed(row.genre) || undefined,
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
      // Hi-Res dari format efektif (ekstensi dulu, codec fallback) —
      // definisi yang sama dengan filter Hi-Res semua tab Library.
      isHiRes: isHiRes({
        codec: getSongFormat(row.filename, row.codec) ?? undefined,
        sampleRate: row.sampleRate,
        bitDepth: row.bitDepth,
      }),

      // Additional fields
      // SEL-2: albumId akhirnya terisi (dulu membaca kolom yang tak
      // pernah ada → selalu undefined); albumArtist + compilation baru
      // dipetakan — keduanya dibaca dari kolom v8.
      albumId: Number(row.albumId) || undefined,
      albumArtist: trimmed(row.albumArtist) || undefined,
      compilation: Boolean(row.compilation),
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
