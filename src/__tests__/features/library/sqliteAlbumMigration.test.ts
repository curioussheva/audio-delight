// src/__tests__/features/library/sqliteAlbumMigration.test.ts
//
// SEL-2: migrasi skema v8 — DB LAMA (tanpa kolom albumId/albumArtist)
// harus mendapat kedua kolom lewat ALTER (tanpa merusak data), dan DB
// BARU harus punya keduanya di CREATE TABLE. Diuji lewat mock
// react-native-quick-sqlite: semua SQL yang dijalankan saat import
// sqlite.ts direkam, lalu diperiksa — tanpa DB sungguhan (jest di sini
// node + ts-jest, tanpa native).
const executeMock = jest.fn(
  (_sql: string, _params?: unknown[]) => ({ rows: { _array: [] } }),
);

jest.mock("react-native-quick-sqlite", () => ({
  open: jest.fn(() => ({ execute: executeMock })),
}));

import "@/shared/lib/sqlite";

const executedSql = (): string[] =>
  executeMock.mock.calls.map((c) => String(c[0]));

describe("SEL-2 — migrasi skema v8 (albumId / albumArtist)", () => {
  it("CREATE TABLE songs sudah berisi albumId + albumArtist (fresh install)", () => {
    const create = executedSql().find((s) =>
      s.includes("CREATE TABLE IF NOT EXISTS songs"),
    );
    expect(create).toBeDefined();
    expect(create).toContain("albumId");
    expect(create).toContain("albumArtist");
  });

  it("migrasi ALTER untuk DB lama ada — sesudah migrasi v7, di bawah (jangan ubah yang sudah ada)", () => {
    const sqls = executedSql();
    const alterId = sqls.findIndex((s) =>
      s.includes("ALTER TABLE songs ADD COLUMN albumId"),
    );
    const alterArtist = sqls.findIndex((s) =>
      s.includes("ALTER TABLE songs ADD COLUMN albumArtist"),
    );
    expect(alterId).toBeGreaterThan(-1);
    expect(alterArtist).toBeGreaterThan(-1);
    // v8 = paling bawah: sesudah v7 (ReplayGain).
    const alterRg = sqls.findIndex((s) =>
      s.includes("replaygain_track_gain"),
    );
    expect(alterId).toBeGreaterThan(alterRg);
    expect(alterArtist).toBeGreaterThan(alterRg);
  });

  it("ALTER albumId tanpa DEFAULT — baris lama NULL (bukan 0), supaya backfill bisa membedakan 'belum diisi'", () => {
    const sqls = executedSql();
    const alter = sqls.find((s) =>
      s.includes("ALTER TABLE songs ADD COLUMN albumId"),
    )!;
    expect(alter).not.toContain("DEFAULT");
  });
});
