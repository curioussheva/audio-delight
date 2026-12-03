// src/__tests__/features/library/scanBatchWriter.test.ts
//
// Tes murni untuk builder batch insert/update library — tanpa DB, tanpa
// runtime. Menjaga agar builder tetap cerminan `insertNewSong` /
// `updateExistingSong` (satu sumber) dan agar klasifikasi insert-vs-update
// (by id — PRIMARY KEY) tidak bergeser.
import {
  INSERT_SONG_SQL,
  buildInsertParams,
  buildUpdateStatement,
  classifyWriteBatch,
  deriveCompilation,
} from "@/features/library/api/scanBatchWriter";

const song = (over: Record<string, any> = {}) => ({
  id: "42",
  uri: "content://media/external/audio/media/42",
  filename: "lagu.mp3",
  title: "Judul",
  artist: "Artis",
  album: "Album",
  genre: "Pop",
  folder: "Music",
  artwork: "content://artwork/42",
  duration: 180,
  codec: "MP3",
  sampleRate: 44100,
  bitDepth: 16,
  bitrate: 320,
  fileSize: 123456,
  dateAdded: 1700000000000,
  ...over,
});

describe("buildInsertParams — cermin insertNewSong", () => {
  it("29 param, urutan kolom sama dengan SQL", () => {
    const params = buildInsertParams(song());
    expect(params).not.toBeNull();
    expect(params!.length).toBe(29);
    // Jumlah placeholder di SQL harus sama dengan jumlah param.
    expect(INSERT_SONG_SQL.split("?").length - 1).toBe(29);
    expect(INSERT_SONG_SQL).toContain("INSERT INTO songs");
    // Spot-check posisi kunci.
    expect(params![0]).toBe("42"); // id
    expect(params![1]).toBe("Judul"); // title
    expect(params![10]).toBe("content://media/external/audio/media/42"); // uri
    expect(params![11]).toBe("content://media/external/audio/media/42"); // originalUri fallback = uri
    expect(params![12]).toBe("content://artwork/42"); // artwork
    expect(params![13]).toBe(180); // duration
    expect(params![23]).toBe(0); // isEnriched
    expect(params![24]).toBe(0); // isFavorite
    expect(params![25]).toBe(0); // playCount
    expect(params![26]).toBe(0); // rating
    expect(params![27]).toBe(1700000000000); // dateAdded
    expect(typeof params![28]).toBe("number"); // lastSeenAt
  });

  it("SEL-2: albumId / albumArtist / compilation ikut tertulis", () => {
    const params = buildInsertParams(
      song({ albumId: 55, albumArtist: "Various Artists", artist: "Artis A" }),
    );
    expect(params![4]).toBe(55); // albumId
    expect(params![5]).toBe("Various Artists"); // albumArtist
    expect(params![6]).toBe(1); // compilation: album artist != artis lagu
  });

  it("SEL-2: album biasa (album artist = artis) bukan kompilasi", () => {
    const params = buildInsertParams(
      song({ albumId: 55, albumArtist: "Artis", artist: "Artis" }),
    );
    expect(params![4]).toBe(55);
    expect(params![5]).toBe("Artis");
    expect(params![6]).toBe(0);
  });

  it("SEL-2: tanpa albumId/albumArtist -> NULL (bukan 0) supaya bisa di-backfill", () => {
    const params = buildInsertParams(song());
    expect(params![4]).toBeNull();
    expect(params![5]).toBeNull();
    expect(params![6]).toBe(0); // tanpa album artist = bukan kompilasi
  });

  it("default saat field kosong — sama seperti insertNewSong", () => {
    const params = buildInsertParams({ id: "7" });
    expect(params).not.toBeNull();
    expect(params![1]).toBe("Unknown Title");
    expect(params![2]).toBe("Unknown Artist");
    expect(params![3]).toBe("Unknown Album");
    expect(params![7]).toBe("Unknown Genre");
    expect(params![8]).toBe("Music");
    expect(params![9]).toBe("Unknown File");
    expect(params![10]).toBe("content://media/external/audio/media/7");
    expect(params![12]).toBeNull(); // artwork
    expect(params![16]).toBe("UNKNOWN"); // codec
    expect(params![19]).toBe(2); // channels
  });

  it("artworkUri dipakai bila artwork kosong", () => {
    const params = buildInsertParams({
      id: "7",
      artworkUri: "content://artwork/7",
    } as any);
    expect(params![12]).toBe("content://artwork/7");
  });

  it("teknis 0 (belum diketahui) tidak menimpa nilai lama", () => {
    const stmt = buildUpdateStatement(
      song({ sampleRate: 0, bitDepth: 0, bitrate: 0 }),
      undefined,
    );
    const [sql] = stmt!;
    expect(sql).toContain(
      "sampleRate = COALESCE(NULLIF(?, 0), sampleRate)",
    );
    expect(sql).toContain("bitDepth = COALESCE(NULLIF(?, 0), bitDepth)");
    expect(sql).toContain("bitrate = COALESCE(NULLIF(?, 0), bitrate)");
  });

  it("null bila tanpa id", () => {
    expect(buildInsertParams({ title: "x" } as any)).toBeNull();
    expect(buildInsertParams({} as any)).toBeNull();
  });
});

describe("deriveCompilation — heuristik album artist vs artis lagu", () => {
  it("album artist 'Various Artists' + artis berbeda -> 1", () => {
    expect(
      deriveCompilation({
        artist: "Artis A",
        albumArtist: "Various Artists",
      } as any),
    ).toBe(1);
  });

  it("album artist sama dengan artis -> 0", () => {
    expect(
      deriveCompilation({ artist: "Artis", albumArtist: "Artis" } as any),
    ).toBe(0);
  });

  it("tanpa album artist -> 0 (konservatif, bukan bukti album biasa)", () => {
    expect(deriveCompilation({ artist: "Artis" } as any)).toBe(0);
    expect(
      deriveCompilation({ artist: "Artis", albumArtist: null } as any),
    ).toBe(0);
  });

  it("compilation yang sudah 1 dipertahankan", () => {
    expect(
      deriveCompilation({
        artist: "Artis",
        albumArtist: "Artis",
        compilation: 1,
      } as any),
    ).toBe(1);
  });
});

describe("buildUpdateStatement — cermin updateExistingSong", () => {
  it("UPDATE ... WHERE id = ?, lastSeenAt selalu ikut", () => {
    const stmt = buildUpdateStatement(song(), undefined);
    expect(stmt).not.toBeNull();
    const [sql, params] = stmt!;
    expect(sql).toMatch(/^UPDATE songs SET /);
    expect(sql).toContain("lastSeenAt = ?");
    expect(sql).toContain("WHERE id = ?");
    expect(params[params.length - 1]).toBe("42");
    expect(typeof params[params.length - 2]).toBe("number"); // lastSeenAt
  });

  it("SEL-2: UPDATE menulis albumId / albumArtist / compilation", () => {
    const stmt = buildUpdateStatement(
      song({ albumId: 55, albumArtist: "Various Artists", artist: "Artis A" }),
      undefined,
    );
    const [sql, params] = stmt!;
    expect(sql).toContain("albumId = ?");
    expect(sql).toContain("albumArtist = ?");
    expect(sql).toContain("compilation = ?");
    // Nilai mengikuti urutan SET: albumId 55, albumArtist, compilation 1.
    const albumIdAt = sql.indexOf("albumId = ?");
    expect(params.length).toBeGreaterThan(0);
    expect(sql.indexOf("albumArtist = ?")).toBeGreaterThan(albumIdAt);
  });

  it("field yang ditandai edited tidak ditimpa", () => {
    const stmt = buildUpdateStatement(song(), ["title", "artist"]);
    const [sql] = stmt!;
    expect(sql).not.toContain("title = ?");
    expect(sql).not.toContain("artist = ?");
    expect(sql).toContain("album = ?");
    expect(sql).toContain("lastSeenAt = ?");
  });

  it("semua field edited → hanya lastSeenAt yang ditulis", () => {
    const all = [
      "title", "artist", "album", "albumId", "albumArtist", "compilation",
      "genre", "folder", "filename", "uri",
      "originalUri", "artwork", "duration", "sampleRate", "bitDepth",
      "codec", "bitrate", "fileSize", "channels", "year", "trackNumber",
      "discNumber",
    ];
    const stmt = buildUpdateStatement(song(), all);
    const [sql, params] = stmt!;
    expect(sql).toBe("UPDATE songs SET lastSeenAt = ? WHERE id = ?");
    expect(params.length).toBe(2);
  });

  it("teknis 0 (belum diketahui) tidak menimpa nilai lama", () => {
    const stmt = buildUpdateStatement(
      song({ sampleRate: 0, bitDepth: 0, bitrate: 0 }),
      undefined,
    );
    const [sql] = stmt!;
    expect(sql).toContain(
      "sampleRate = COALESCE(NULLIF(?, 0), sampleRate)",
    );
    expect(sql).toContain("bitDepth = COALESCE(NULLIF(?, 0), bitDepth)");
    expect(sql).toContain("bitrate = COALESCE(NULLIF(?, 0), bitrate)");
  });

  it("null bila tanpa id", () => {
    expect(buildUpdateStatement({} as any, undefined)).toBeNull();
  });
});

describe("classifyWriteBatch — pisah INSERT vs UPDATE by id", () => {
  it("skenario kunci: 289 lagu baru → satu tuple INSERT, 289 baris param", () => {
    const songs = Array.from({ length: 289 }, (_, i) =>
      song({ id: String(1000 + i) }),
    );
    const batch = classifyWriteBatch(songs, new Set(), new Map());
    expect(batch.inserts.length).toBe(289);
    expect(batch.updates.length).toBe(0);
    expect(batch.skipped).toBe(0);
    // Satu tuple [INSERT_SONG_SQL, inserts] cukup untuk seluruh fase.
    expect(Array.isArray(batch.inserts[0])).toBe(true);
    expect(batch.inserts[0]!.length).toBe(29);
  });

  it("campuran baru + lama: insert dan update terpisah", () => {
    const songs = [
      song({ id: "1" }),
      song({ id: "2", title: "Baru" }),
      song({ id: "3" }),
    ];
    const batch = classifyWriteBatch(
      songs,
      new Set(["1", "3"]),
      new Map([["1", ["title"]]]),
    );
    expect(batch.inserts.length).toBe(1); // id 2
    expect(batch.inserts[0]![0]).toBe("2");
    expect(batch.updates.length).toBe(2); // id 1, 3
    expect(batch.updates[0]![0]).not.toContain("title = ?"); // id 1 edited
    expect(batch.updates[1]![0]).toContain("title = ?"); // id 3 tidak edited
    expect(batch.skipped).toBe(0);
  });

  it("lagu tanpa id dilewati, bukan menggagalkan batch", () => {
    const batch = classifyWriteBatch(
      [song({ id: "1" }), { title: "tanpa id" } as any, song({ id: "2" })],
      new Set(),
      new Map(),
    );
    expect(batch.inserts.length).toBe(2);
    expect(batch.skipped).toBe(1);
  });

  it("kosong → batch kosong (pemanggil tidak boleh panggil executeBatch)", () => {
    const batch = classifyWriteBatch([], new Set(), new Map());
    expect(batch.inserts).toEqual([]);
    expect(batch.updates).toEqual([]);
    expect(batch.skipped).toBe(0);
  });
});
