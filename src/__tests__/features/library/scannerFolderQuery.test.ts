/**
 * Tab Folder via SQL GROUP BY — count/detail tidak terpotong halaman
 * 1000 lagu termuat. Query dijalankan ke SQLite asli (node:sqlite)
 * lewat mock db.execute, bukan sekadar pin string SQL.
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
  folder: string | null;
  filename: string | null;
  albumArtist: string | null;
  codec: string;
  duration: number;
  sampleRate: number;
  bitDepth: number;
  artwork: string | null;
};

function seed(rows: Row[]) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    `CREATE TABLE songs (
       id TEXT, uri TEXT, title TEXT, artist TEXT, album TEXT,
       genre TEXT, folder TEXT, filename TEXT, albumArtist TEXT,
       codec TEXT, duration INTEGER,
       sampleRate INTEGER, bitDepth INTEGER, artwork TEXT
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
      r.artwork,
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
    artwork: null,
    ...partial,
  };
}

describe("getLibraryFolders / getLibraryFolderSongs — SQL atas seluruh DB", () => {
  beforeEach(() => executeMock.mockClear());

  it("count folder utuh walau DB >1000 lagu dan judul folder tersebar alfabetis", async () => {
    const rows: Row[] = [];
    // 1039 lagu pengisi judul awal alfabetis (mengisi halaman 1000 pertama).
    for (let i = 0; i < 1039; i++) {
      rows.push(song({ id: `f${i}`, title: `Aaa ${i}`, folder: "Lain" }));
    }
    // Folder target: 24 lagu, judul ekor alfabetis (di luar halaman pertama).
    for (let i = 0; i < 24; i++) {
      rows.push(
        song({ id: `t${i}`, title: `Zzz ${String(i).padStart(2, "0")}`, folder: "SDCardMusic" }),
      );
    }
    seed(rows);

    const folders = await LibraryScanner.getLibraryFolders();
    expect(folders.find((f) => f.path === "SDCardMusic")?.count).toBe(24);
    expect(folders.find((f) => f.path === "Lain")?.count).toBe(1039);

    const detail = await LibraryScanner.getLibraryFolderSongs("SDCardMusic");
    expect(detail).toHaveLength(24);
    expect(detail[0].title).toBe("Zzz 00");
    expect(detail[23].title).toBe("Zzz 23");

    const sqls = executeMock.mock.calls.map((c) => c[0] as string);
    expect(sqls[0]).toContain("GROUP BY");
    expect(sqls[0]).toContain("COUNT(*)");
    for (const sql of sqls) expect(sql).not.toContain("LIMIT");
  });

  it("regresi 14/18: folder 18 file tampil 18 sesudah scan fresh >1000 lagu", async () => {
    const rows: Row[] = [];
    for (let i = 0; i < 1897; i++) {
      rows.push(song({ id: `f${i}`, title: `Aaa ${i}`, folder: "Lain" }));
    }
    for (let i = 0; i < 18; i++) {
      rows.push(
        song({
          id: `t${i}`,
          title: `Zzz ${String(i).padStart(2, "0")}`,
          folder: "Album18",
          // Lagu pendek / durasi tak diketahui tetap baris DB sah dan
          // tidak boleh disaring query folder.
          duration: i < 4 ? 0 : 180,
        }),
      );
    }
    seed(rows);

    const folders = await LibraryScanner.getLibraryFolders();
    expect(folders.find((f) => f.path === "Album18")?.count).toBe(18);
    const detail = await LibraryScanner.getLibraryFolderSongs("Album18");
    expect(detail).toHaveLength(18);
  });

  it("folder kosong/null dikelompokkan sebagai Music (identitas existing)", async () => {
    seed([
      song({ id: "1", folder: "" }),
      song({ id: "2", folder: null }),
      song({ id: "3", folder: "Music" }),
    ]);
    const folders = await LibraryScanner.getLibraryFolders();
    expect(folders).toEqual([
      expect.objectContaining({ path: "Music", name: "Music", count: 3 }),
    ]);
    const detail = await LibraryScanner.getLibraryFolderSongs("Music");
    expect(detail).toHaveLength(3);
  });

  it("search multi-term: semua term cocok, boleh lintas title/artist/album/folder/codec/genre", async () => {
    seed([
      song({ id: "1", title: "Jembatan Ancol", artist: "Si Manis", folder: "Dangdut" }),
      song({ id: "2", title: "Jembatan Lain", artist: "Orang", folder: "Dangdut" }),
      song({ id: "3", title: "Lain", artist: "Si Manis", folder: "Rock", genre: "Jembatan" }),
    ]);
    // "jembatan" cocok via title/genre, "manis" via artist -> 1 dan 3.
    const folders = await LibraryScanner.getLibraryFolders({
      searchQuery: "jembatan manis",
    });
    expect(folders.map((f) => [f.path, f.count])).toEqual([
      ["Dangdut", 1],
      ["Rock", 1],
    ]);
    const detail = await LibraryScanner.getLibraryFolderSongs("Dangdut", {
      searchQuery: "jembatan manis",
    });
    expect(detail.map((s) => s.id)).toEqual(["1"]);
  });

  it("search meng-escape wildcard LIKE (% dan _ literal)", async () => {
    seed([
      song({ id: "1", title: "100% Cinta", folder: "A" }),
      song({ id: "2", title: "1000 Cinta", folder: "A" }),
      song({ id: "3", title: "a_b", folder: "B" }),
      song({ id: "4", title: "acb", folder: "B" }),
    ]);
    const pct = await LibraryScanner.getLibraryFolderSongs("A", {
      searchQuery: "100%",
    });
    expect(pct.map((s) => s.id)).toEqual(["1"]);
    const under = await LibraryScanner.getLibraryFolderSongs("B", {
      searchQuery: "a_b",
    });
    expect(under.map((s) => s.id)).toEqual(["3"]);
  });

  it("filter lossless/hi-res dari format efektif (ekstensi dulu, codec fallback)", async () => {
    seed([
      // .flac codec kosong tetap lossless (definisi sama semua tab).
      song({ id: "1", folder: "F", filename: "a.flac", codec: "", sampleRate: 44100, bitDepth: 16 }),
      song({ id: "2", folder: "F", filename: "b.flac", codec: "FLAC", sampleRate: 96000, bitDepth: 24 }),
      song({ id: "3", folder: "F", filename: "c.mp3", codec: "MP3", sampleRate: 96000, bitDepth: 24 }),
      song({ id: "4", folder: "F", filename: "d.m4a", codec: "M4A", sampleRate: 96000, bitDepth: 24 }),
    ]);
    const lossless = await LibraryScanner.getLibraryFolders({
      filterBy: "lossless",
    });
    expect(lossless[0].count).toBe(2);
    const hiRes = await LibraryScanner.getLibraryFolderSongs("F", {
      filterBy: "hi-res",
    });
    expect(hiRes.map((s) => s.id)).toEqual(["2"]);
  });

  it("query gagal -> melempar (bukan []), UI membedakan galat dari kosong", async () => {
    executeMock.mockImplementation(() => {
      throw new Error("database disk image is malformed");
    });
    await expect(LibraryScanner.getLibraryFolders()).rejects.toThrow(
      "database disk image is malformed",
    );
    await expect(
      LibraryScanner.getLibraryFolderSongs("Music"),
    ).rejects.toThrow("database disk image is malformed");
  });
});
