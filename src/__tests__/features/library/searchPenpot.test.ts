// Pin pemetaan visual Penpot Search (2026-12-03): header Cari Playfair,
// SearchBar pill 52, chip Semua/Lagu/Artis/Album, section HASIL TERATAS,
// baris hasil panel secondary radius lg. Pencarian lokal SQL existing
// dipertahankan; tidak ada pencarian online.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("search visual Penpot", () => {
  const screen = read("../../../app/(drawer)/search.tsx");

  test("header + SearchBar pill + chip filter lokal", () => {
    expect(screen).toContain("fontFamily: FONT_FAMILY.displayBold");
    expect(screen).toContain("minHeight: 52");
    expect(screen).toContain("borderRadius: BASE_RADIUS.pill");
    expect(screen).toContain('"Semua"');
    expect(screen).toContain('"Lagu"');
    expect(screen).toContain('"Artis"');
    expect(screen).toContain('"Album"');
    expect(screen).toContain("colors.accent.primary");
    expect(screen).toContain("colors.accent.onPrimary");
  });

  test("hasil: section HASIL TERATAS + panel secondary radius lg", () => {
    expect(screen).toContain("HASIL TERATAS");
    expect(screen).toContain("backgroundColor: colors.background.secondary");
    expect(screen).toContain("borderColor: colors.border.light");
    expect(screen).toContain("borderRadius: BASE_RADIUS.lg");
  });

  test("fungsi pencarian lokal existing tidak hilang", () => {
    expect(screen).toContain("LibraryScanner.getLibrarySongs");
    expect(screen).toContain("searchField: filterBy");
    expect(screen).toContain("limit: 200");
    expect(screen).toContain("Coba lagi");
    expect(screen).toContain("Tidak ada hasil");
    expect(screen).not.toContain("fetch(");
  });
});
