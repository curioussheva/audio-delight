// Tes AlphabetSlider (2026-11-30) — strip indeks alfabet tab Library.
//
// Jest di repo ini hanya untuk logika murni (tanpa React Native, tanpa
// @testing-library/react-native, testMatch hanya `*.test.ts`), jadi yang
// dites langsung adalah fungsi indeks huruf (murni), dan wiring slider
// diuji sebagai properti sumber (pola libraryNodeRender.test.ts):
// komponen slider + tab mana yang memasangnya + tab mana yang sengaja
// tidak (Genre/Filetype — urutan count DESC, bukan alfabetis).

import * as fs from "fs";
import * as path from "path";

import {
  ALPHABET_LETTERS,
  ALPHABET_MIN_ITEMS,
  buildAlphabetIndex,
  exactLetterTarget,
  letterForKey,
  resolveLetterTarget,
  type AlphabetIndex,
} from "@/features/library/utils/alphabetIndex";

function readSource(rel: string): string {
  const raw = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
  return raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("letterForKey", () => {
  it("huruf pertama, case-insensitive", () => {
    expect(letterForKey("apple")).toBe("A");
    expect(letterForKey("Zebra")).toBe("Z");
    expect(letterForKey("  mango")).toBe("M");
  });

  it("bukan A–Z → '#'", () => {
    expect(letterForKey("123 lagu")).toBe("#");
    expect(letterForKey("!penting")).toBe("#");
    expect(letterForKey("Édith")).toBe("#");
    expect(letterForKey("")).toBe("#");
    expect(letterForKey(null)).toBe("#");
    expect(letterForKey(undefined)).toBe("#");
  });
});

describe("buildAlphabetIndex", () => {
  const titles = [
    "apple",
    "Apricot",
    "banana",
    "Cherry",
    "10cc",
    "zebra",
    "apple pie",
  ];

  it("indeks pertama tiap huruf (case-insensitive)", () => {
    const index = buildAlphabetIndex(titles, (t) => t);
    expect(index.map).toEqual({ A: 0, B: 2, C: 3, "#": 4, Z: 5 });
    expect(index.count).toBe(titles.length);
  });

  it("huruf yang tidak ada tidak punya entri", () => {
    const index = buildAlphabetIndex(titles, (t) => t);
    expect(index.map.D).toBeUndefined();
    expect(index.map.M).toBeUndefined();
  });

  it("daftar kosong → indeks kosong", () => {
    const index = buildAlphabetIndex([], (t: string) => t);
    expect(index.map).toEqual({});
    expect(index.count).toBe(0);
  });
});

describe("resolveLetterTarget", () => {
  const index: AlphabetIndex = {
    map: { A: 0, C: 10, M: 50, Y: 90 },
    count: 100,
  };

  it("huruf yang ada → indeks eksaknya", () => {
    expect(exactLetterTarget(index, "M")).toBe(50);
    expect(resolveLetterTarget(index, "M")).toBe(50);
  });

  it("huruf yang tidak ada → huruf berikut dulu, lalu sebelumnya", () => {
    // B tidak ada: C (berikut) menang atas A (sebelum).
    expect(resolveLetterTarget(index, "B")).toBe(10);
    // Z tidak ada: tidak ada huruf sesudah Z → Y (sebelum).
    expect(resolveLetterTarget(index, "Z")).toBe(90);
    // N tidak ada: M (sebelum, jarak 1) menang atas Y (berikut, jarak 11)? —
    // TIDAK: cari keluar selangkah demi selangkah, berikut dulu: O..X
    // kosong, baru M di jarak 1 ke belakang vs Y di jarak 11 — M menang
    // karena jaraknya lebih dekat (pencarian keluar per jarak).
    expect(resolveLetterTarget(index, "N")).toBe(50);
  });

  it("indeks kosong → null", () => {
    expect(resolveLetterTarget({ map: {}, count: 0 }, "A")).toBeNull();
    expect(exactLetterTarget({ map: {}, count: 0 }, "A")).toBeNull();
  });
});

describe("konstanta strip", () => {
  it("27 entri A–Z + '#', ambang tampil 50", () => {
    expect(ALPHABET_LETTERS).toHaveLength(27);
    expect(ALPHABET_LETTERS[0]).toBe("A");
    expect(ALPHABET_LETTERS[25]).toBe("Z");
    expect(ALPHABET_LETTERS[26]).toBe("#");
    expect(ALPHABET_MIN_ITEMS).toBe(50);
  });
});

describe("AlphabetSlider — properti sumber komponen", () => {
  const slider = readSource(
    "../../../features/library/components/AlphabetSlider.tsx",
  );

  it("strip absolute 24 dp di tepi kanan + highlight huruf aktif", () => {
    expect(slider).toContain('position: "absolute"');
    expect(slider).toContain("width: 24");
    expect(slider).toContain("activeLetter");
  });

  it("gestur PanResponder (nama callback yang benar) + throttle geser", () => {
    expect(slider).toContain("onStartShouldSetPanResponder");
    expect(slider).toContain("onPanResponderGrant");
    expect(slider).toContain("onPanResponderMove");
    expect(slider).toContain("onPanResponderRelease");
    expect(slider).toContain("DRAG_THROTTLE_MS = 90");
  });

  it("helper fallback onScrollToIndexFailed tersedia untuk FlatList", () => {
    expect(slider).toContain(
      "export function createScrollToIndexFailedHandler",
    );
    expect(slider).toContain("scrollToOffset({ offset:");
    expect(slider).toContain("scrollToIndex({");
  });
});

describe("AlphabetSlider — wiring tab Songs (library.tsx)", () => {
  const library = readSource("../../../app/(drawer)/(tabs)/library.tsx");

  it("indeks dari filteredSource (judul) + ambang tampil + ref ScreenList", () => {
    expect(library).toContain(
      'buildAlphabetIndex(filteredSource, (t) => t.title ?? ""',
    );
    expect(library).toContain(
      "activeTab === \"song\" && filteredSource.length > ALPHABET_MIN_ITEMS",
    );
    // LIST-9 (item 16): daftar songs kini ScreenList — ref-nya
    // ScrollableListHandle, bukan FlashListRef.
    expect(library).toContain(
      "const songsListRef = useRef<ScrollableListHandle | null>(null);",
    );
    expect(library).toContain("<AlphabetSlider");
  });

  it("huruf di luar halaman termuat → loadMore + retry (huruf tertunda)", () => {
    expect(library).toContain("setPendingLetter(letter)");
    expect(library).toContain("void loadMore();");
    expect(library).toContain("exactLetterTarget(songsIndex, pendingLetter)");
  });

  it("FlashList v2: tanpa onScrollToIndexFailed — fallback via helper bersama", () => {
    // FlashListProps v2 tidak punya prop itu; lompat gagal ditangani
    // helper scrollToIndexWithFallback (dulu .catch() inline di
    // scrollSongsToIndex — offset perkiraan + retry; kini di
    // utils/scrollToIndexFallback.ts, diuji langsung di listShared).
    expect(library).not.toContain(
      "onScrollToIndexFailed={handleSongsScrollToIndexFailed}",
    );
    expect(library).toContain(
      "scrollToIndexWithFallback(songsListRef.current, targetIndex, 72)",
    );
    expect(library).toContain("paddingRight: showSongsSlider ? 40 : 12");
  });
});

describe("AlphabetSlider — wiring tab Album/Artist/Folder", () => {
  it("AlbumGrid: indeks nama album + grid 2 kolom + handler fallback", () => {
    const src = readSource(
      "../../../features/library/components/AlbumGrid.tsx",
    );
    expect(src).toContain(
      'buildAlphabetIndex(albums, (a) => a.name ?? "")',
    );
    expect(src).toContain("albums.length > ALPHABET_MIN_ITEMS");
    // LIST-9 (item 16): fallback kini helper bersama (grid 2 kolom —
    // offset perkiraan per baris, TILE_SIZE + 60).
    expect(src).toContain("scrollToIndexWithFallback(");
    expect(src).toContain("TILE_SIZE + 60,");
    expect(src).toContain("<AlphabetSlider");
  });

  it("ArtistList: indeks nama artis + ruang strip di kanan baris", () => {
    const src = readSource(
      "../../../features/library/components/ArtistList.tsx",
    );
    // LIST-8 (item 16): `enrichedArtists` (salah nama) jadi `sortedArtists`.
    expect(src).toContain(
      'buildAlphabetIndex(sortedArtists, (a) => a.name ?? "")',
    );
    expect(src).toContain("sortedArtists.length > ALPHABET_MIN_ITEMS");
    expect(src).toContain("paddingRight: 44");
    expect(src).toContain("<AlphabetSlider");
  });

  it("FolderList: indeks nama folder + ruang strip di kanan baris", () => {
    const src = readSource(
      "../../../features/library/components/FolderList.tsx",
    );
    expect(src).toContain("buildAlphabetIndex<{ name: string }>");
    expect(src).toContain("paddingRight: showFoldersSlider ? 28 : 0");
    expect(src).toContain("<AlphabetSlider");
  });
});

describe("AlphabetSlider — tab yang sengaja TIDAK dapat slider", () => {
  it("Genre + Filetype: urutan count DESC (bukan alfabetis) — slider menyesatkan", () => {
    // selectGenres/selectFileTypes mengurutkan jumlah DESC; indeks huruf
    // di atas urutan itu akan melompat ke item yang salah.
    const selectors = readSource(
      "../../../features/library/store/selectors.ts",
    );
    expect(selectors).toContain(".sort((a, b) => b.count - a.count)");
    const genre = readSource(
      "../../../features/library/components/GenreList.tsx",
    );
    expect(genre).not.toContain("AlphabetSlider");
    const filetype = readSource(
      "../../../features/library/components/FileTypeList.tsx",
    );
    expect(filetype).not.toContain("AlphabetSlider");
  });
});
