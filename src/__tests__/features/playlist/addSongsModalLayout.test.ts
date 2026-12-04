// Pin layout modal Tambah Lagu (bug screenshot 2026-12-03): kartu
// hanya maxHeight tanpa tinggi terikat membuat FlashList mengukur
// seluruh daftar dan barisnya meluber keluar kartu menimpa screen.
// Kartu wajib height terikat + overflow hidden; wrapper list flex
// dengan minHeight 0 + overflow hidden supaya scroll di dalam kartu.
import { readFileSync } from "fs";
import { join } from "path";

const src = readFileSync(
  join(
    __dirname,
    "../../../features/playlist/components/AddSongsModal.tsx",
  ),
  "utf8",
);

describe("AddSongsModal layout terikat layar", () => {
  it("kartu modal height 85% + overflow hidden", () => {
    expect(src).toContain('height: "85%"');
    expect(src).toContain('maxHeight: "85%"');
    expect(src).toContain('overflow: "hidden"');
  });

  it("listWrap flex 1, minHeight 0, overflow hidden", () => {
    const wrap = src.slice(src.indexOf("listWrap:"));
    expect(wrap).toContain("flex: 1");
    expect(wrap).toContain("minHeight: 0");
    expect(wrap).toContain('overflow: "hidden"');
    expect(wrap).not.toContain("minHeight: 320");
  });

  it("daftar dari DB search+pagination, bukan halaman tracks termuat", () => {
    expect(src).toContain("LibraryScanner.getLibrarySongs({");
    expect(src).toContain("onEndReached={loadMore}");
    expect(src).not.toContain("useLibraryStore");
    expect(src).not.toContain("filterSongsByQuery");
  });

  it("search di atas list dan tombol Selesai sesudah list", () => {
    const search = src.indexOf("<SearchInput");
    const list = src.indexOf("<ScreenList");
    const done = src.indexOf('label="Selesai"');
    expect(search).toBeGreaterThan(-1);
    expect(list).toBeGreaterThan(search);
    expect(done).toBeGreaterThan(list);
  });
});
