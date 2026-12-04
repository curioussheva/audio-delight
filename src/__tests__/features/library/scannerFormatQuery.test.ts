/**
 * Tab Formats via SQL GROUP BY — count/detail tidak terpotong halaman
 * 1000 lagu termuat, dan format diturunkan dari ekstensi filename
 * (codec kosong/salah fallback tetap terkelompok; .irs tidak tampil).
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
  artist: string;
  album: string;
  genre: string;
  folder: string;
  filename: string | null;
  albumArtist: string | null;
  codec: string | null;
  duration: number;
  sampleRate: number;
  bitDepth: number;
  fileSize: number;
};

function seed(rows: Row[]) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    `CREATE TABLE songs (
       id TEXT, uri TEXT, title TEXT, artist TEXT, album TEXT,
       genre TEXT, folder TEXT, filename TEXT, albumArtist TEXT,
       codec TEXT,
       duration INTEGER, sampleRate INTEGER, bitDepth INTEGER,
       fileSize INTEGER
     )`,
  );
  const insert = sqlite.prepare(
    `INSERT INTO songs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const r of rows) {
    insert.run(
      r.id,
      r.uri,
      r.title,
      r.artist,
      r.album,
      r.genre,
      r.folder,
      r.filename,
      r.albumArtist,
      r.codec,
      r.duration,
      r.sampleRate,
      r.bitDepth,
      r.fileSize,
    );
  }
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
    genre: "Pop",
    folder: "Music",
    filename: `${partial.id}.mp3`,
    albumArtist: null,
    codec: "MP3",
    duration: 180,
    sampleRate: 44100,
    bitDepth: 16,
    fileSize: 1000,
    ...partial,
  };
}

describe("getLibraryFormats / getLibraryFormatSongs — SQL atas seluruh DB", () => {
  beforeEach(() => executeMock.mockClear());

  it("semua format tampil walau DB >1000 dan MP3 di ekor alfabetis", async () => {
    const rows: Row[] = [];
    // Halaman 1000 pertama (judul awal) didominasi WAV/FLAC seperti
    // gejala device; format lain judulnya di ekor.
    for (let i = 0; i < 1100; i++) {
      rows.push(
        song({
          id: `w${i}`,
          title: `Aaa ${i}`,
          filename: `w${i}.wav`,
          codec: "WAV",
        }),
      );
    }
    const formats: Array<[string, string, string | null]> = [
      ["mp3", "mp3", null],
      ["m4a", "m4a", ""],
      ["aac", "aac", "MP3"],
      ["ogg", "ogg", null],
      ["opus", "opus", null],
      ["flac", "flac", "FLAC"],
      ["alac", "alac", null],
      ["aiff", "aiff", "MP3"],
      ["dsd", "dsd", null],
      ["dsf", "dsf", "DSD"],
      ["dff", "dff", null],
      ["wma", "wma", "MP3"],
      ["ape", "ape", "MP3"],
      ["mka", "mka", "MP3"],
    ];
    for (const [id, ext, codec] of formats) {
      rows.push(
        song({
          id,
          title: `Zzz ${id}`,
          filename: `${id}.${ext}`,
          codec,
        }),
      );
    }
    // .irs codec WAV tidak boleh muncul sebagai WAV.
    rows.push(
      song({ id: "ir", title: "Zzz ir", filename: "room.irs", codec: "WAV" }),
    );
    seed(rows);

    const result = await LibraryScanner.getLibraryFormats();
    const byCodec = new Map(result.map((f) => [f.codec, f.count]));
    expect(byCodec.get("WAV")).toBe(1100);
    for (const label of [
      "MP3",
      "M4A",
      "AAC",
      "OGG",
      "OPUS",
      "FLAC",
      "ALAC",
      "AIFF",
      "DSD",
      "DSF",
      "DFF",
      "WMA",
      "APE",
      "MKA",
    ]) {
      expect(byCodec.get(label)).toBe(1);
    }
    expect(result).toHaveLength(15);

    const mp3 = await LibraryScanner.getLibraryFormatSongs("MP3");
    expect(mp3.map((s) => s.id)).toEqual(["mp3"]);

    const sqls = executeMock.mock.calls.map((c) => c[0] as string);
    expect(sqls[0]).toContain("GROUP BY");
    for (const sql of sqls) expect(sql).not.toContain("LIMIT");
  });

  it("filename hilang jatuh ke codec; filename .irs tetap tersaring", async () => {
    seed([
      song({ id: "1", filename: null, codec: " mp3 " }),
      song({ id: "2", filename: "tanpa-ekstensi", codec: "AAC" }),
      song({ id: "3", filename: "room.irs", codec: "WAV" }),
      song({ id: "4", filename: null, codec: null }),
    ]);
    const result = await LibraryScanner.getLibraryFormats();
    expect(result.map((f) => [f.codec, f.count])).toEqual([
      ["AAC", 1],
      ["MP3", 1],
    ]);
  });

  it("search + filter lossless/hi-res memakai format turunan ekstensi", async () => {
    seed([
      song({
        id: "1",
        title: "Jembatan Ancol",
        filename: "a.aiff",
        codec: null,
        sampleRate: 96000,
        bitDepth: 24,
      }),
      song({
        id: "2",
        title: "Jembatan Lain",
        filename: "b.mp3",
        codec: null,
        sampleRate: 96000,
        bitDepth: 24,
      }),
      song({
        id: "3",
        title: "Lain",
        filename: "c.flac",
        codec: "FLAC",
        sampleRate: 44100,
        bitDepth: 16,
      }),
    ]);

    const searched = await LibraryScanner.getLibraryFormats({
      searchQuery: "jembatan mp3",
    });
    expect(searched.map((f) => f.codec)).toEqual(["MP3"]);

    const lossless = await LibraryScanner.getLibraryFormats({
      filterBy: "lossless",
    });
    expect(lossless.map((f) => f.codec).sort()).toEqual(["AIFF", "FLAC"]);

    const hiRes = await LibraryScanner.getLibraryFormatSongs("AIFF", {
      filterBy: "hi-res",
    });
    expect(hiRes.map((s) => s.id)).toEqual(["1"]);
  });

  it("query gagal -> melempar (bukan [])", async () => {
    executeMock.mockImplementation(() => {
      throw new Error("database disk image is malformed");
    });
    await expect(LibraryScanner.getLibraryFormats()).rejects.toThrow(
      "database disk image is malformed",
    );
    await expect(LibraryScanner.getLibraryFormatSongs("MP3")).rejects.toThrow(
      "database disk image is malformed",
    );
  });
});
