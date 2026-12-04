/**
 * Albums/Artists/Genres via SQL GROUP BY seluruh DB — count/detail
 * tidak terpotong halaman 1000 lagu termuat maupun search cap 200,
 * Unknown ternormalisasi konsisten summary↔detail, dan definisi
 * search multi-term + Lossless/Hi-Res sama di semua tab.
 * Query dijalankan ke SQLite asli (node:sqlite) lewat mock db.execute.
 */
jest.mock("@/features/library/api/metadata", () => ({}));
jest.mock("@/features/library/native/MediaStoreModule", () => ({
  MediaStore: { queryAudioFiles: jest.fn() },
}));
jest.mock("@/shared/lib/sqlite", () => ({
  db: { execute: jest.fn() },
}));

import { LibraryScanner } from "@/features/library/api/scanner";
import { db } from "@/shared/lib/sqlite";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DatabaseSync } = require("node:sqlite");

const executeMock = db.execute as jest.Mock;

type Row = {
  id: string;
  uri: string;
  title: string;
  artist: string | null;
  album: string | null;
  albumId: number | null;
  albumArtist: string | null;
  genre: string | null;
  folder: string | null;
  filename: string | null;
  codec: string | null;
  duration: number;
  sampleRate: number;
  bitDepth: number;
  fileSize: number;
  artwork: string | null;
  trackNumber: number;
  discNumber: number;
  compilation: number;
  isEnriched: number;
  isFavorite: number;
  bitrate: number;
};

const COLUMNS = [
  "id", "uri", "title", "artist", "album", "albumId", "albumArtist",
  "genre", "folder", "filename", "codec", "duration", "sampleRate",
  "bitDepth", "fileSize", "artwork", "trackNumber", "discNumber",
  "compilation", "isEnriched", "isFavorite", "bitrate",
] as const;

function seed(rows: Row[]) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    `CREATE TABLE songs (${COLUMNS.map((c) =>
      ["albumId", "duration", "sampleRate", "bitDepth", "fileSize",
       "trackNumber", "discNumber", "compilation", "isEnriched",
       "isFavorite", "bitrate"].includes(c)
        ? `${c} INTEGER`
        : `${c} TEXT`,
    ).join(", ")})`,
  );
  const insert = sqlite.prepare(
    `INSERT INTO songs VALUES (${COLUMNS.map(() => "?").join(", ")})`,
  );
  for (const r of rows) insert.run(...COLUMNS.map((c) => r[c]));
  executeMock.mockImplementation((sql: string, params: any[] = []) => ({
    rows: { _array: sqlite.prepare(sql).all(...params) },
  }));
  return sqlite;
}

function song(partial: Partial<Row> & { id: string }): Row {
  return {
    uri: `content://${partial.id}`,
    title: `Lagu ${partial.id}`,
    artist: "Artis",
    album: "Album",
    albumId: null,
    albumArtist: null,
    genre: "Pop",
    folder: "Music",
    filename: `${partial.id}.mp3`,
    codec: "MP3",
    duration: 180,
    sampleRate: 44100,
    bitDepth: 16,
    fileSize: 1000,
    artwork: null,
    trackNumber: 0,
    discNumber: 0,
    compilation: 0,
    isEnriched: 0,
    isFavorite: 0,
    bitrate: 320,
    ...partial,
  };
}

function filler(count: number): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < count; i++) {
    rows.push(
      song({
        id: `f${i}`,
        title: `Aaa ${String(i).padStart(4, "0")}`,
        artist: "Pengisi",
        album: "Album Pengisi",
        albumId: 1,
        genre: "Pop",
      }),
    );
  }
  return rows;
}

describe("Albums/Artists/Genres — SQL atas seluruh DB >1000", () => {
  beforeEach(() => executeMock.mockClear());

  it("album/artis/genre di ekor alfabetis tampil utuh sebelum pagination Songs", async () => {
    const rows = filler(1100);
    // Kompilasi Various Artists di ekor: 3 artis, satu albumId.
    for (let i = 0; i < 3; i++) {
      rows.push(
        song({
          id: `c${i}`,
          title: `Zzz Kompilasi ${i}`,
          artist: `Artis Kompilasi ${i}`,
          album: "Kompilasi Ekor",
          albumId: 99,
          albumArtist: "Various Artists",
          genre: "Dangdut",
          trackNumber: i + 1,
          artwork: i === 2 ? "file://cover.jpg" : null,
        }),
      );
    }
    seed(rows);

    const albums = await LibraryScanner.getLibraryAlbums();
    const komp = albums.find((a) => a.name === "Kompilasi Ekor");
    expect(komp).toMatchObject({
      key: "id:99",
      count: 3,
      artist: "Various Artists",
      isCompilation: true,
      artwork: "file://cover.jpg",
    });
    const albumDetail = await LibraryScanner.getLibraryAlbumSongs("id:99");
    expect(albumDetail.map((s) => s.id)).toEqual(["c0", "c1", "c2"]);

    const artists = await LibraryScanner.getLibraryArtists();
    expect(
      artists.find((a) => a.name === "Artis Kompilasi 1"),
    ).toMatchObject({ trackCount: 1, albumCount: 1 });
    expect(artists.find((a) => a.name === "Pengisi")?.trackCount).toBe(1100);

    const genres = await LibraryScanner.getLibraryGenres();
    expect(genres.find((g) => g.name === "Dangdut")?.count).toBe(3);
    expect(genres.find((g) => g.name === "Pop")?.count).toBe(1100);
    const genreDetail = await LibraryScanner.getLibraryGenreSongs("Dangdut");
    expect(genreDetail).toHaveLength(3);

    const sqls = executeMock.mock.calls.map((c) => c[0] as string);
    expect(sqls[0]).toContain("GROUP BY");
    for (const sql of sqls) expect(sql).not.toContain("LIMIT");
  });

  it("search grouping tidak terpotong 200 lagu", async () => {
    const rows = filler(1050);
    for (let i = 0; i < 250; i++) {
      rows.push(
        song({
          id: `b${i}`,
          title: `Zzz Besar ${String(i).padStart(3, "0")}`,
          artist: "Artis Besar",
          album: "Album Besar",
          albumId: 7,
          genre: "Besar",
        }),
      );
    }
    seed(rows);

    const genres = await LibraryScanner.getLibraryGenres({
      searchQuery: "besar",
    });
    expect(genres).toEqual([
      expect.objectContaining({ name: "Besar", count: 250 }),
    ]);
    const detail = await LibraryScanner.getLibraryGenreSongs("Besar", {
      searchQuery: "besar",
    });
    expect(detail).toHaveLength(250);

    const albums = await LibraryScanner.getLibraryAlbums({
      searchQuery: "album besar",
    });
    expect(albums[0]).toMatchObject({ name: "Album Besar", count: 250 });

    // Songs search ter-pagination: halaman 1 + 2 = 250, tanpa hilang.
    const page1 = await LibraryScanner.getLibrarySongs({
      searchQuery: "besar",
      limit: 200,
      offset: 0,
    });
    const page2 = await LibraryScanner.getLibrarySongs({
      searchQuery: "besar",
      limit: 200,
      offset: 200,
    });
    expect(page1).toHaveLength(200);
    expect(page2).toHaveLength(50);
    expect(new Set([...page1, ...page2].map((s) => s.id)).size).toBe(250);
  });

  it("Unknown Album/Artist/Genre: kosong/null/spasi satu grup, detail tidak kosong", async () => {
    seed([
      song({ id: "1", artist: "", album: "", genre: "" }),
      song({ id: "2", artist: "   ", album: "  ", genre: " " }),
      song({ id: "3", artist: null, album: null, genre: null }),
      // Literal "Unknown" genre = grup terpisah dari Unknown Genre.
      song({ id: "4", artist: "Seseorang", album: "Sesuatu", genre: "Unknown" }),
      // Spasi tepi dibuang; kapitalisasi tidak dilipat.
      song({ id: "5", artist: "  Spasi  ", album: "  Album Spasi ", genre: "Rock" }),
      song({ id: "6", artist: "Spasi", album: "Album Spasi", genre: "rock" }),
    ]);

    const genres = await LibraryScanner.getLibraryGenres();
    expect(genres.find((g) => g.name === "Unknown Genre")?.count).toBe(3);
    expect(genres.find((g) => g.name === "Unknown")?.count).toBe(1);
    expect(genres.find((g) => g.name === "Rock")?.count).toBe(1);
    expect(genres.find((g) => g.name === "rock")?.count).toBe(1);
    const unknownDetail =
      await LibraryScanner.getLibraryGenreSongs("Unknown Genre");
    expect(unknownDetail.map((s) => s.id).sort()).toEqual(["1", "2", "3"]);
    const literalDetail = await LibraryScanner.getLibraryGenreSongs("Unknown");
    expect(literalDetail.map((s) => s.id)).toEqual(["4"]);

    const artists = await LibraryScanner.getLibraryArtists();
    expect(artists[artists.length - 1]).toMatchObject({
      name: "Unknown Artist",
      trackCount: 3,
    });
    expect(artists.find((a) => a.name === "Spasi")?.trackCount).toBe(2);
    const artistDetail =
      await LibraryScanner.getLibraryArtistSongs("Unknown Artist");
    expect(artistDetail).toHaveLength(3);
    const spasiDetail = await LibraryScanner.getLibraryArtistSongs("Spasi");
    expect(spasiDetail.map((s) => s.id).sort()).toEqual(["5", "6"]);

    const albums = await LibraryScanner.getLibraryAlbums();
    const unknownAlbum = albums.find((a) => a.name === "Unknown Album");
    expect(unknownAlbum?.count).toBe(3);
    const albumDetail = await LibraryScanner.getLibraryAlbumSongs(
      unknownAlbum!.key,
    );
    expect(albumDetail).toHaveLength(3);
    expect(albums.find((a) => a.name === "Album Spasi")?.count).toBe(2);

    // Search label Unknown menemukan grup kosongnya di semua tab.
    const searched = await LibraryScanner.getLibraryGenres({
      searchQuery: "unknown genre",
    });
    expect(searched.find((g) => g.name === "Unknown Genre")?.count).toBe(3);
  });

  it("album senama artis beda tidak tergabung; albumCount artis = identitas album", async () => {
    seed([
      song({ id: "1", artist: "Satu", album: "Sama", albumId: 10 }),
      song({ id: "2", artist: "Satu", album: "Sama", albumId: 11 }),
      song({ id: "3", artist: "Dua", album: "Sama", albumId: null }),
      song({ id: "4", artist: "Dua", album: "Sama", albumId: null }),
    ]);
    const albums = await LibraryScanner.getLibraryAlbums();
    expect(albums.filter((a) => a.name === "Sama")).toHaveLength(3);
    const artists = await LibraryScanner.getLibraryArtists();
    expect(artists.find((a) => a.name === "Satu")?.albumCount).toBe(2);
    expect(artists.find((a) => a.name === "Dua")?.albumCount).toBe(1);
  });

  it("search multi-term + Lossless/Hi-Res satu definisi antar tab", async () => {
    seed([
      // .flac codec kosong, hi-res: lossless di SEMUA tab.
      song({
        id: "1", title: "Jembatan Ancol", artist: "Si Manis",
        album: "Ancol", genre: "Dangdut", filename: "jembatan.flac",
        codec: "", sampleRate: 96000, bitDepth: 24,
      }),
      // .mp3 codec FLAC: format efektif MP3 (lossy), bukan lossless.
      song({
        id: "2", title: "Jembatan Lain", artist: "Si Manis",
        album: "Ancol", genre: "Dangdut", filename: "lain.mp3",
        codec: "FLAC", sampleRate: 96000, bitDepth: 24,
      }),
      // M4A wadah tak pasti: bukan lossless/hi-res.
      song({
        id: "3", title: "Jembatan M4A", artist: "Si Manis",
        album: "Ancol", genre: "Dangdut", filename: "m.m4a",
        codec: "M4A", sampleRate: 96000, bitDepth: 24,
      }),
    ]);

    // Multi-term lintas field: album + filename.
    const byFormat = await LibraryScanner.getLibraryGenres({
      searchQuery: "ancol jembatan.flac",
    });
    expect(byFormat).toEqual([
      expect.objectContaining({ name: "Dangdut", count: 1 }),
    ]);
    // Multi-term judul + genre.
    const songs = await LibraryScanner.getLibrarySongs({
      searchQuery: "jembatan dangdut",
    });
    expect(songs.map((s) => s.id).sort()).toEqual(["1", "2", "3"]);

    for (const filterBy of ["lossless", "hi-res"] as const) {
      const albums = await LibraryScanner.getLibraryAlbums({ filterBy });
      expect(albums).toHaveLength(1);
      expect(albums[0].count).toBe(1);
      const artists = await LibraryScanner.getLibraryArtists({ filterBy });
      expect(artists[0]).toMatchObject({ name: "Si Manis", trackCount: 1 });
      const genres = await LibraryScanner.getLibraryGenres({ filterBy });
      expect(genres[0]).toMatchObject({ name: "Dangdut", count: 1 });
      const folders = await LibraryScanner.getLibraryFolders({ filterBy });
      expect(folders[0].count).toBe(1);
      const formats = await LibraryScanner.getLibraryFormats({ filterBy });
      expect(formats.map((f) => f.codec)).toEqual(["FLAC"]);
      const filtered = await LibraryScanner.getLibrarySongs({ filterBy });
      expect(filtered.map((s) => s.id)).toEqual(["1"]);
      expect(filtered[0].isHiRes).toBe(true);
    }

    const lossy = await LibraryScanner.getLibrarySongs({ filterBy: "lossy" });
    expect(lossy.map((s) => s.id)).toEqual(["2"]);
  });

  it("Favorites + stats seluruh DB, bukan halaman termuat", async () => {
    const rows = filler(1100);
    rows[0] = { ...rows[0], isFavorite: 1 };
    rows.push(
      song({
        id: "fav-ekor",
        title: "Zzz Favorit Ekor",
        artist: "Artis Ekor",
        album: "Album Ekor",
        genre: "Ekor",
        isFavorite: 1,
      }),
      song({ id: "unknown", title: "Zzz Tanpa Nama", artist: "", album: "", genre: "" }),
    );
    seed(rows);

    const favorites = await LibraryScanner.getFavoriteSongs();
    expect(favorites.map((s) => s.id).sort()).toEqual(["f0", "fav-ekor"]);
    expect([...LibraryScanner.getFavoriteIds()].sort()).toEqual([
      "f0",
      "fav-ekor",
    ]);

    const stats = await LibraryScanner.getLibraryStats();
    expect(stats.totalSongs).toBe(1102);
    // Pengisi + Artis Ekor + Unknown Artist.
    expect(stats.artistsCount).toBe(3);
    // Album Pengisi + Album Ekor + Unknown Album.
    expect(stats.albumsCount).toBe(3);
    // Pop + Ekor + Unknown Genre.
    expect(stats.genresCount).toBe(3);
  });

  it("query gagal -> melempar (bukan []), UI membedakan galat dari kosong", async () => {
    executeMock.mockImplementation(() => {
      throw new Error("database disk image is malformed");
    });
    await expect(LibraryScanner.getLibraryAlbums()).rejects.toThrow(
      "database disk image is malformed",
    );
    await expect(LibraryScanner.getLibraryArtists()).rejects.toThrow(
      "database disk image is malformed",
    );
    await expect(LibraryScanner.getLibraryGenres()).rejects.toThrow(
      "database disk image is malformed",
    );
    await expect(
      LibraryScanner.getLibraryGenreSongs("Unknown Genre"),
    ).rejects.toThrow("database disk image is malformed");
    await expect(LibraryScanner.getFavoriteSongs()).rejects.toThrow(
      "database disk image is malformed",
    );
  });
});
