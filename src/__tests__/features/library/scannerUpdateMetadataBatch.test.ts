/**
 * LIB-25/LIB-39: tulis metadata enrichment per chunk dalam SATU
 * transaksi (`updateMetadataBatch`) + hormati `editedFields`.
 *
 * Regresi yang dikunci:
 * - enrichment (jalur otomatis, tanpa markEdited) TIDAK menimpa field
 *   yang pernah diedit user — dulu `updateMetadata` menulis semua
 *   field payload tanpa cek, jadi nilai tag asli dari extract(uri)
 *   saat cache miss bisa menimpa edit manual;
 * - jalur user ([id].tsx, markEdited: true) tetap menulis + menandai;
 * - batch = SATU executeBatch (bukan N autocommit), edited_fields
 *   dibaca SATU query IN untuk seluruh chunk.
 */
jest.mock("@/features/library/api/metadata", () => ({}));
jest.mock("@/features/library/native/MediaStoreModule", () => ({
  MediaStore: { queryAudioFiles: jest.fn() },
}));
jest.mock("@/shared/lib/sqlite", () => ({
  db: {
    execute: jest.fn(() => ({ rows: { _array: [] } })),
    executeBatch: jest.fn(() => ({ rowsAffected: 0 })),
  },
}));

import {
  LibraryScanner,
  buildUpdateMetadataStatement,
} from "@/features/library/api/scanner";
import { db } from "@/shared/lib/sqlite";

const executeMock = db.execute as jest.Mock;
const executeBatchMock = db.executeBatch as jest.Mock;

describe("buildUpdateMetadataStatement — guard editedFields (LIB-39)", () => {
  it("jalur otomatis lewati field yang diedit user, tulis field teknis + penanda", () => {
    const stmt = buildUpdateMetadataStatement(
      "7",
      {
        title: "Judul Tag",
        artist: "Artis Tag",
        sampleRate: 96000,
        bitDepth: 24,
        isEnriched: true,
        lastEnrichedAt: 123,
      } as any,
      { editedFields: ["title"] },
    );
    expect(stmt).not.toBeNull();
    expect(stmt!.sql).not.toContain("title = ?");
    expect(stmt!.sql).toContain("artist = ?");
    expect(stmt!.sql).toContain("sampleRate = ?");
    expect(stmt!.sql).toContain("bitDepth = ?");
    expect(stmt!.sql).toContain("isEnriched = ?");
    // lastEnrichedAt dipetakan ke kolom snake_case.
    expect(stmt!.sql).toContain("last_enriched_at = ?");
    expect(stmt!.sql).not.toContain("lastEnrichedAt = ?");
    expect(stmt!.params[stmt!.params.length - 1]).toBe("7");
  });

  it("jalur user (markEdited) menulis field yang diedit + menandai", () => {
    const stmt = buildUpdateMetadataStatement(
      "7",
      { title: "Judul Baru", sampleRate: 44100 } as any,
      { markEdited: true, editedFields: ["artist"] },
    );
    expect(stmt).not.toBeNull();
    expect(stmt!.sql).toContain("title = ?");
    expect(stmt!.sql).toContain("edited_fields = ?");
    const marked = JSON.parse(
      stmt!.params[stmt!.params.findIndex((p) => typeof p === "string" && p.startsWith('["'))] as string,
    );
    expect(marked).toEqual(["artist", "title"]);
  });

  it("semua field dilindungi → null (tidak ada UPDATE kosong)", () => {
    expect(
      buildUpdateMetadataStatement(
        "7",
        { title: "X", artist: "Y" } as any,
        { editedFields: ["title", "artist"] },
      ),
    ).toBeNull();
    expect(
      buildUpdateMetadataStatement("7", {} as any, {}),
    ).toBeNull();
  });
});

describe("updateMetadataBatch — SATU transaksi per chunk (LIB-25)", () => {
  beforeEach(() => {
    executeMock.mockClear();
    executeBatchMock.mockClear();
    // Default: getSongById / SELECT edited_fields → tidak ada baris.
    executeMock.mockImplementation(() => ({ rows: { _array: [] } }));
  });

  it("3 lagu = 1 executeBatch; edited_fields dibaca 1 query IN", async () => {
    const res = await LibraryScanner.updateMetadataBatch([
      { songId: "1", metadata: { title: "A", isEnriched: true } as any },
      { songId: "2", metadata: { title: "B", isEnriched: true } as any },
      { songId: "3", metadata: { title: "C", isEnriched: true } as any },
    ]);
    expect(res).toEqual({ updated: 3, skipped: 0 });
    expect(executeBatchMock).toHaveBeenCalledTimes(1);
    const commands = executeBatchMock.mock.calls[0][0] as Array<
      [string, any[]]
    >;
    expect(commands).toHaveLength(3);
    expect(commands[0][0]).toContain("UPDATE songs SET");
    // Satu SELECT IN untuk edited_fields seluruh chunk.
    const selectIn = executeMock.mock.calls.filter(([sql]: [string]) =>
      sql.includes("SELECT id, edited_fields AS editedFields"),
    );
    expect(selectIn).toHaveLength(1);
  });

  it("lagu yang semua field-nya dilindungi dihitung skipped, bukan gagal", async () => {
    executeMock.mockImplementation((sql: string) => {
      if (sql.includes("SELECT id, edited_fields")) {
        return {
          rows: {
            _array: [{ id: "2", editedFields: JSON.stringify(["title"]) }],
          },
        };
      }
      return { rows: { _array: [] } };
    });
    const res = await LibraryScanner.updateMetadataBatch([
      { songId: "1", metadata: { title: "A", isEnriched: true } as any },
      { songId: "2", metadata: { title: "B" } as any },
    ]);
    expect(res).toEqual({ updated: 1, skipped: 1 });
    const commands = executeBatchMock.mock.calls[0][0] as Array<
      [string, any[]]
    >;
    expect(commands).toHaveLength(1);
    expect(commands[0][1]).toContain("1");
  });

  it("updateMetadata tunggal tetap hormati editedFields (baca via getSongById)", async () => {
    executeMock.mockImplementation((sql: string) => {
      if (sql.includes("SELECT * FROM songs WHERE id = ?")) {
        return {
          rows: {
            _array: [
              {
                id: "9",
                uri: "content://media/external/audio/media/9",
                edited_fields: JSON.stringify(["title"]),
              },
            ],
          },
        };
      }
      return { rows: { _array: [] } };
    });
    await LibraryScanner.updateMetadata("9", {
      title: "Tag",
      artist: "Artis",
    } as any);
    const updateCall = executeMock.mock.calls.find(([sql]: [string]) =>
      sql.startsWith("UPDATE songs SET"),
    );
    expect(updateCall).toBeDefined();
    const [sql] = updateCall as [string, any[]];
    expect(sql).not.toContain("title = ?");
    expect(sql).toContain("artist = ?");
  });
});

describe("getUnenrichedCount — dari DB (LIB-22)", () => {
  it("SELECT COUNT(*) WHERE isEnriched = 0", () => {
    executeMock.mockClear();
    executeMock.mockImplementation(() => ({ rows: { _array: [{ n: 42 }] } }));
    expect(LibraryScanner.getUnenrichedCount()).toBe(42);
    expect(executeMock).toHaveBeenCalledWith(
      "SELECT COUNT(*) AS n FROM songs WHERE isEnriched = 0",
    );
  });

  it("gagal query → 0 (bukan throw)", () => {
    executeMock.mockClear();
    executeMock.mockImplementation(() => {
      throw new Error("db down");
    });
    expect(LibraryScanner.getUnenrichedCount()).toBe(0);
  });
});
