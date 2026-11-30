// src/services/sqlite.ts
import { open } from "react-native-quick-sqlite";

export const db = open({ name: "pristine_audio.db" });

// LIB-41: WAL + synchronous NORMAL — tulis DB tidak lagi memblokir pembaca
// selama scan/enrichment, dan crash tidak meninggalkan journal korup.
// Prasyarat terpenuhi: backupIO hanya baca/tulis JSON (nol copy .db mentah
// di src), jadi file -wal/-shm pendamping tidak pernah ikut ter-backup.
try {
  db.execute("PRAGMA journal_mode = WAL");
  db.execute("PRAGMA synchronous = NORMAL");
} catch (e) {
  console.warn("[SQLite] PRAGMA WAL gagal, lanjut mode default:", e);
}

const SQLiteService = {
  db,

  initDatabase: () => {
    try {
      db.execute(`
        CREATE TABLE IF NOT EXISTS songs (
          -- Identitas Dasar
          id                  TEXT PRIMARY KEY NOT NULL,
          uri                 TEXT UNIQUE NOT NULL,
          originalUri         TEXT,
          filename            TEXT,
          folder              TEXT,
          
          -- Metadata Musik (ID3 Tags)
          title               TEXT,
          artist              TEXT,
          album               TEXT,
          -- SEL-2: identitas album dari MediaStore. albumId = kunci
          -- pengelompokan kompilasi (satu album, banyak artis, satu
          -- ALBUM_ID); albumArtist = "Various Artists" dkk. (API 30+,
          -- null bila ROM tidak menyediakannya). NULL = lagu lama yang
          -- belum di-backfill (lihat migrasi v8 + backfill di
          -- ScanDiffEngine); 0 = MediaStore sendiri tidak tahu albumnya.
          albumId             INTEGER,
          albumArtist         TEXT,
          genre               TEXT,
          composer            TEXT,
          lyricist            TEXT,
          conductor           TEXT,
          publisher           TEXT,
          label               TEXT,
          language            TEXT,
          mood                TEXT,
          
          -- Teknis Audio
          duration            INTEGER,
          sampleRate          INTEGER,
          bitDepth            INTEGER,
          codec               TEXT,
          bitrate             INTEGER,
          fileSize            INTEGER,
          channels            INTEGER DEFAULT 2,
          
          -- Track Info
          trackNumber         INTEGER DEFAULT 0,
          trackTotal          INTEGER DEFAULT 0,
          discNumber          INTEGER DEFAULT 0,
          discTotal           INTEGER DEFAULT 0,
          year                INTEGER DEFAULT 0,
          tempo               INTEGER DEFAULT 0,
          key_of_song         TEXT,
          
          -- Lirik
          lyrics              TEXT,
          lyrics_synced       TEXT,
          
          -- Artwork & Enrichment
          artwork             TEXT,
          artist_image_url    TEXT,   -- Dari MusicBrainz / Cover Art Archive
          artist_bio          TEXT,   -- Dari Wikipedia via MusicBrainz
          album_artwork       TEXT,
          
          -- ReplayGain (2026-11-20): tag loudness dari file (dB / peak
          -- linear). Dibaca lazy saat lagu diputar, bukan saat scan.
          replaygain_track_gain REAL,
          replaygain_album_gain REAL,
          replaygain_track_peak REAL,
          replaygain_album_peak REAL,

          -- User Data
          playCount           INTEGER DEFAULT 0,
          lastPlayedAt        INTEGER DEFAULT 0,
          isFavorite          INTEGER DEFAULT 0,
          rating              INTEGER DEFAULT 0,
          
          -- Metadata Enrichment
          isEnriched          INTEGER DEFAULT 0,
          last_enriched_at    INTEGER DEFAULT 0,
          lastSeenAt          INTEGER DEFAULT 0,
          -- I3 (G2): penanda field yang pernah diedit user (JSON array
          -- nama field) — rescan tidak boleh menimpa field yang ditandai.
          edited_fields       TEXT,
          
          -- Additional
          compilation         INTEGER DEFAULT 0,
          explicit            INTEGER DEFAULT 0,
          dateAdded           INTEGER DEFAULT 0
        );
      `);

      // ── Tabel `playlists` — SATU-SATUNYA definisi skema untuk tabel ini.
      // PlaylistService (features/playlist/api/service.ts) TIDAK BOLEH lagi
      // membuat tabel ini dengan skema berbeda — dua CREATE TABLE
      // (camelCase vs kolom berbeda) untuk tabel yang sama pernah
      // menyebabkan mismatch (kolom `description`/`updatedAt` tidak
      // ketemu, index dibuat ke kolom yang salah nama). Kolom
      // `description` dan `updatedAt` ditambahkan lewat migration di
      // bawah karena dibutuhkan PlaylistService tapi belum ada di
      // skema awal ini.
      db.execute(`
        CREATE TABLE IF NOT EXISTS playlists (
          id        TEXT PRIMARY KEY NOT NULL,
          name      TEXT NOT NULL,
          type      TEXT DEFAULT 'user',
          artwork   TEXT,
          createdAt INTEGER DEFAULT 0,
          songCount INTEGER DEFAULT 0
        );
      `);

      // ── Tabel `playlist_songs` — kolom snake_case (playlist_id, song_id)
      // adalah bentuk kanonik. PlaylistService WAJIB memakai nama kolom
      // ini persis, jangan diubah ke camelCase di sisi lain.
      db.execute(`
        CREATE TABLE IF NOT EXISTS playlist_songs (
          playlist_id TEXT,
          song_id     TEXT,
          position    INTEGER,
          addedAt     INTEGER DEFAULT 0,
          PRIMARY KEY (playlist_id, song_id),
          FOREIGN KEY(playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
          FOREIGN KEY(song_id)     REFERENCES songs(id)     ON DELETE CASCADE
        );
      `);

      /**
       * artist_cache: Cache hasil enrichment dari MusicBrainz + Wikipedia.
       *
       * Kolom yang DIISI oleh OnlineMetadataService:
       *   artist_name, bio, image_url, last_fetched
       *
       * Kolom yang TIDAK DIISI (reserved untuk integrasi masa depan):
       *   mb_artist_id    → MBID dari MusicBrainz (bisa disimpan untuk re-fetch lebih cepat)
       *   tags            → Genre tags dari MusicBrainz (belum di-fetch)
       *   similar_artists → Tidak tersedia di MusicBrainz secara gratis
       *   popularity      → Tidak tersedia di MusicBrainz
       */
      db.execute(`
        CREATE TABLE IF NOT EXISTS artist_cache (
          artist_name     TEXT PRIMARY KEY,
          mb_artist_id    TEXT,             -- MusicBrainz Artist ID (MBID)
          bio             TEXT,             -- Wikipedia extract
          image_url       TEXT,             -- Cover Art Archive URL
          tags            TEXT,             -- JSON array (untuk masa depan)
          similar_artists TEXT,             -- JSON array (untuk masa depan)
          last_fetched    INTEGER,
          popularity      INTEGER DEFAULT 0
        );
      `);

      db.execute(`
        CREATE TABLE IF NOT EXISTS recent_plays (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          song_id       TEXT,
          played_at     INTEGER,
          play_duration INTEGER,
          source        TEXT,
          FOREIGN KEY(song_id) REFERENCES songs(id) ON DELETE CASCADE
        );
      `);

      // ── Tabel `enrichment_queue` (LIB-25/LIB-11: pipeline enrichment
      // v2) — antrean enrichment di SQLite, bukan satu kunci JSON
      // AsyncStorage. Dulu tiap shift()/add()/getSize() mem-parse +
      // stringify + tulis SELURUH antrean (±0,8–1 MB JSON untuk 10 rb
      // lagu, puluhan ms blokir JS per lagu) dan batas ~2 MB
      // CursorWindow AsyncStorage bisa menghapus antrean diam-diam di
      // ±25 rb lagu. Sekarang: shift = SELECT … LIMIT 1 + DELETE,
      // O(log n) lewat indeks (priority DESC, addedAt ASC); `add`
      // dedupe lewat PRIMARY KEY (INSERT OR IGNORE). Hapus dari
      // antrean SESUDAH sukses (LIB-20): worker mengambil chunk lewat
      // peekChunk (tanpa hapus), baru removeMany sesudah commit tulis.
      db.execute(`
        CREATE TABLE IF NOT EXISTS enrichment_queue (
          songId     TEXT PRIMARY KEY,
          uri        TEXT NOT NULL,
          priority   INTEGER DEFAULT 0,
          level      INTEGER DEFAULT 2,
          addedAt    INTEGER NOT NULL,
          retryCount INTEGER DEFAULT 0
        );
      `);
      // statistik mendengarkan) — akumulasi DETIK YANG BENAR-BENAR
      // DIDENGARKAN per hari kalender lokal ('YYYY-MM-DD').
      //
      // Kenapa tabel baru, bukan kolom recent_plays.play_duration?
      // Sebelum STAT-2 (2026-11-30), play_duration selalu ditulis 0
      // oleh semua pemanggil incrementPlayCount (playSong +
      // syncFromNative mengoper 0) — satu baris recent_plays = satu
      // lagu MULAI diputar, bukan satu lagu selesai didengarkan.
      // Sejak STAT-2, play_duration berisi detik dengar sebenarnya
      // (ambang min(30 dtk, 50% durasi)) — tapi baris LAMA tetap 0 dan
      // jam historis tidak bisa direkonstruksi, jadi akumulasi jam
      // tetap lewat tabel ini. Mengisi play_duration dari posisi
      // akan tetap salah (posisi saat ganti trek ≠ durasi didengar
      // kalau user seek). Jadi jam didengarkan diakumulasi terpisah
      // dari delta posisi (lihat StatsService.notePlaybackPosition) —
      // satu baris per hari, bukan per lagu, supaya tulisannya murah
      // (satu UPDATE per ~30 detik pemutaran).
      db.execute(`
        CREATE TABLE IF NOT EXISTS daily_listening (
          day     TEXT PRIMARY KEY,
          seconds INTEGER DEFAULT 0
        );
      `);

      const indexes = [
        `CREATE INDEX IF NOT EXISTS idx_songs_folder       ON songs(folder);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_artist       ON songs(artist);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_album        ON songs(album);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_uri          ON songs(uri);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_enriched     ON songs(isEnriched);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_favorite     ON songs(isFavorite);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_rating       ON songs(rating);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_lastPlayed   ON songs(lastPlayedAt);`,
        // LIB-41: sort/search paling sering — title (NOCASE, dipakai
        // ORDER BY title COLLATE NOCASE), dateAdded, playCount.
        `CREATE INDEX IF NOT EXISTS idx_songs_title        ON songs(title COLLATE NOCASE);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_dateAdded    ON songs(dateAdded);`,
        `CREATE INDEX IF NOT EXISTS idx_songs_playCount    ON songs(playCount);`,
        `CREATE INDEX IF NOT EXISTS idx_recent_plays_date  ON recent_plays(played_at);`,
        // LIB-25/LIB-11: antrean enrichment — ambil chunk teratas
        // (priority DESC, addedAt ASC) tanpa scan penuh.
        `CREATE INDEX IF NOT EXISTS idx_enrichment_queue_order ON enrichment_queue(priority DESC, addedAt ASC);`,
        `CREATE INDEX IF NOT EXISTS idx_artist_cache_name  ON artist_cache(artist_name);`,
        `CREATE INDEX IF NOT EXISTS idx_artist_cache_mbid  ON artist_cache(mb_artist_id);`,
        `CREATE INDEX IF NOT EXISTS idx_playlist_songs_playlist_id ON playlist_songs(playlist_id);`,
        `CREATE INDEX IF NOT EXISTS idx_playlist_songs_song_id     ON playlist_songs(song_id);`,
      ];

      indexes.forEach((sql) => db.execute(sql));

      console.log("✅ [SQLite] Pristine Database Initialized");
    } catch (error) {
      console.error("❌ [SQLite] Critical Init Error:", error);
    }
  },
};

SQLiteService.initDatabase();

// ─── Migrations ───────────────────────────────────────────────────────────────
// Setiap migration dijalankan dengan silent ignore jika kolom sudah ada.
// Tambahkan migration baru di BAWAH, jangan pernah ubah yang sudah ada.

const runMigrations = () => {
  const migrations = [
    // v1: Extended metadata
    `ALTER TABLE songs ADD COLUMN composer TEXT;`,
    `ALTER TABLE songs ADD COLUMN lyricist TEXT;`,
    `ALTER TABLE songs ADD COLUMN conductor TEXT;`,
    `ALTER TABLE songs ADD COLUMN publisher TEXT;`,
    `ALTER TABLE songs ADD COLUMN label TEXT;`,
    `ALTER TABLE songs ADD COLUMN language TEXT;`,
    `ALTER TABLE songs ADD COLUMN mood TEXT;`,
    `ALTER TABLE songs ADD COLUMN tempo INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN key_of_song TEXT;`,
    `ALTER TABLE songs ADD COLUMN lyrics TEXT;`,
    `ALTER TABLE songs ADD COLUMN lyrics_synced TEXT;`,
    `ALTER TABLE songs ADD COLUMN rating INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN lastPlayedAt INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN channels INTEGER DEFAULT 2;`,
    `ALTER TABLE songs ADD COLUMN trackTotal INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN discTotal INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN compilation INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN explicit INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN album_artwork TEXT;`,

    // v2: Enrichment (MusicBrainz)
    `ALTER TABLE songs ADD COLUMN artist_image_url TEXT;`,
    `ALTER TABLE songs ADD COLUMN artist_bio TEXT;`,
    `ALTER TABLE songs ADD COLUMN last_enriched_at INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN isEnriched INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN lastSeenAt INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN year INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN trackNumber INTEGER DEFAULT 0;`,
    `ALTER TABLE songs ADD COLUMN discNumber INTEGER DEFAULT 0;`,

    // v3: Playlist enhancements
    `ALTER TABLE playlists ADD COLUMN artwork TEXT;`,
    `ALTER TABLE playlists ADD COLUMN createdAt INTEGER DEFAULT 0;`,
    `ALTER TABLE playlists ADD COLUMN songCount INTEGER DEFAULT 0;`,
    `ALTER TABLE playlist_songs ADD COLUMN addedAt INTEGER DEFAULT 0;`,

    // v4: artist_cache — tambah MBID (migrasi dari skema Last.fm lama)
    `ALTER TABLE artist_cache ADD COLUMN mb_artist_id TEXT;`,

    // v5: playlists — kolom yang dibutuhkan PlaylistService
    // (features/playlist/api/service.ts). Ditambahkan di sini, bukan
    // dibuat ulang lewat CREATE TABLE terpisah, supaya skema
    // `playlists` tetap satu sumber kebenaran.
    `ALTER TABLE playlists ADD COLUMN description TEXT;`,
    `ALTER TABLE playlists ADD COLUMN updatedAt INTEGER DEFAULT 0;`,

    // v6: I3 (G2) — penanda field yang pernah diedit user di [id].tsx.
    `ALTER TABLE songs ADD COLUMN edited_fields TEXT;`,

    // v7: ReplayGain (2026-11-20) — tag loudness dari file, dibaca lazy
    // saat lagu diputar (bukan saat scan); rescan tidak menyentuhnya
    // (updateExistingSong hanya menulis kolom yang didaftar).
    `ALTER TABLE songs ADD COLUMN replaygain_track_gain REAL;`,
    `ALTER TABLE songs ADD COLUMN replaygain_album_gain REAL;`,
    `ALTER TABLE songs ADD COLUMN replaygain_track_peak REAL;`,
    `ALTER TABLE songs ADD COLUMN replaygain_album_peak REAL;`,

    // v8: SEL-2 — identitas album (kompilasi). DB lama: kolom tidak ada
    // → ALTER menambahkan dengan NULL (= belum di-backfill; backfill
    // jalan di scan berikutnya via ScanDiffEngine, bukan di sini —
    // migrasi tidak bisa query MediaStore). DB baru: kolom sudah ada
    // di CREATE TABLE di atas → ALTER gagal diam-diam (silent ignore),
    // itu normal. Tanpa DEFAULT: NULL membedakan "belum diisi" dari
    // 0 ("MediaStore tidak tahu albumnya").
    `ALTER TABLE songs ADD COLUMN albumId INTEGER;`,
    `ALTER TABLE songs ADD COLUMN albumArtist TEXT;`,
  ];

  for (const sql of migrations) {
    try {
      db.execute(sql);
    } catch {
      // Silent: kolom sudah ada — normal pada re-init
    }
  }

  console.log("✅ [SQLite] Migrations complete");
};

runMigrations();

// ─── Utility Queries ──────────────────────────────────────────────────────────

export const SongQueries = {
  // ReplayGain (2026-11-20): simpan tag loudness hasil baca file (lazy
  // saat lagu diputar). Hanya kolom RG yang ditulis — rescan / update lain
  // tidak pernah menyentuhnya.
  updateReplayGain: (
    songId: string,
    tags: {
      trackGainDb?: number;
      albumGainDb?: number;
      trackPeak?: number;
      albumPeak?: number;
    },
  ) => {
    db.execute(
      `UPDATE songs SET
         replaygain_track_gain = ?,
         replaygain_album_gain = ?,
         replaygain_track_peak = ?,
         replaygain_album_peak = ?
       WHERE id = ?`,
      [
        tags.trackGainDb ?? null,
        tags.albumGainDb ?? null,
        tags.trackPeak ?? null,
        tags.albumPeak ?? null,
        songId,
      ],
    );
  },

  incrementPlayCount: (songId: string, duration: number) => {
    db.execute(
      `UPDATE songs SET playCount = playCount + 1, lastPlayedAt = ? WHERE id = ?`,
      [Date.now(), songId],
    );
    db.execute(
      `INSERT INTO recent_plays (song_id, played_at, play_duration) VALUES (?, ?, ?)`,
      [songId, Date.now(), duration],
    );
  },

  getRecentPlays: (limit: number = 50) => {
    return db.execute(
      `SELECT s.*, rp.played_at, rp.play_duration
       FROM recent_plays rp
       JOIN songs s ON rp.song_id = s.id
       ORDER BY rp.played_at DESC
       LIMIT ?`,
      [limit],
    );
  },

  searchSongs: (query: string) => {
    const searchTerm = `%${query}%`;
    return db.execute(
      `SELECT * FROM songs
       WHERE title    LIKE ?
          OR artist   LIKE ?
          OR album    LIKE ?
          OR composer LIKE ?
          OR genre    LIKE ?
       ORDER BY
         CASE
           WHEN title  LIKE ? THEN 1
           WHEN artist LIKE ? THEN 2
           ELSE 3
         END
       LIMIT 100`,
      [
        searchTerm,
        searchTerm,
        searchTerm,
        searchTerm,
        searchTerm,
        searchTerm,
        searchTerm,
      ],
    );
  },

  getTopPlayed: (limit: number = 20) => {
    return db.execute(
      `SELECT * FROM songs
       WHERE playCount > 0
       ORDER BY playCount DESC, lastPlayedAt DESC
       LIMIT ?`,
      [limit],
    );
  },

  getByRating: (minRating: number = 4) => {
    return db.execute(
      `SELECT * FROM songs WHERE rating >= ? ORDER BY rating DESC`,
      [minRating],
    );
  },

  /** Ambil semua lagu yang belum di-enrich (isEnriched = 0) */
  getUnenrichedSongs: (limit: number = 50) => {
    return db.execute(
      `SELECT id, artist FROM songs WHERE isEnriched = 0 LIMIT ?`,
      [limit],
    );
  },
};

export default SQLiteService;
 