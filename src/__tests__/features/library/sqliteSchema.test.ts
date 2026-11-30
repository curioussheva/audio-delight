/**
 * Skema SQLite — regresi error boot 2026-12-01: komentar gaya JS `//`
 * di dalam string SQL CREATE TABLE songs (blok SEL-2) membuat SQLite
 * gagal parse (`near "/": syntax error`) di setiap boot build ≥ d10eee1ae.
 * tsc/jest tidak melihat SQL — string itu hanya string bagi mereka —
 * jadi penjaganya asersi sumber: tidak boleh ada baris `//` di dalam
 * literal template yang berisi CREATE TABLE.
 */
import * as fs from "fs";
import * as path from "path";

const SQLITE_SRC = path.resolve(__dirname, "../../../shared/lib/sqlite.ts");

function createTableLiterals(src: string): string[] {
  // Ambil literal template satu per satu (backtick buka → backtick tutup
  // berikutnya), baru saring yang berisi CREATE TABLE. Regex langsung
  // `([^`]*CREATE TABLE[^`]*)` SALAH: ia bisa mulai dari backtick
  // PENUTUP literal sebelumnya dan menelan komentar JS di antaranya.
  const out: string[] = [];
  const re = /`([^`]*)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m[1].includes("CREATE TABLE")) out.push(m[1]);
  }
  return out;
}

describe("skema SQLite — SQL di dalam template literal", () => {
  it("tidak ada komentar gaya JS `//` di dalam CREATE TABLE", () => {
    const src = fs.readFileSync(SQLITE_SRC, "utf8");
    const literals = createTableLiterals(src);
    expect(literals.length).toBeGreaterThan(0);
    for (const sql of literals) {
      const bad = sql.split("\n").filter((line) => /^\s*\/\//.test(line));
      expect(bad).toEqual([]);
    }
  });

  it("CREATE TABLE songs memuat kolom albumId/albumArtist (SEL-2)", () => {
    const src = fs.readFileSync(SQLITE_SRC, "utf8");
    const songs = createTableLiterals(src).find((s) =>
      s.includes("CREATE TABLE IF NOT EXISTS songs"),
    );
    expect(songs).toBeDefined();
    expect(songs).toContain("albumId");
    expect(songs).toContain("albumArtist");
  });
});
