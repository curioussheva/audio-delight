// Pembungkus daftar bersama + fallback lompat huruf (LIST-9, item 16).
//
// `scrollToIndexWithFallback` sengaja tinggal di modul murni
// (`utils/scrollToIndexFallback.ts`, tanpa react-native) supaya bisa
// diuji langsung di sini. Wiring ScreenList diuji sebagai properti
// sumber (pola libraryRowMemo.test.ts) karena komponen menarik RN.

import * as fs from "fs";
import * as path from "path";

import {
  scrollToIndexWithFallback,
  type ScrollableListLike,
} from "@/features/library/utils/scrollToIndexFallback";

function readSource(rel: string): string {
  const raw = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
  return raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function makeList(impl: "resolve" | "reject" | "void") {
  const scrollToIndex = jest.fn(() => {
    if (impl === "resolve") return Promise.resolve();
    if (impl === "reject") return Promise.reject(new Error("belum terukur"));
    return undefined;
  });
  const scrollToOffset = jest.fn(() => {});
  const list = { scrollToIndex, scrollToOffset } as unknown as ScrollableListLike;
  return { list, scrollToIndex, scrollToOffset };
}

describe("scrollToIndexWithFallback", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("sukses langsung: tanpa offset, tanpa retry", async () => {
    const { list, scrollToIndex, scrollToOffset } = makeList("resolve");
    scrollToIndexWithFallback(list, 5, 72);
    await Promise.resolve();
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    expect(scrollToIndex).toHaveBeenCalledWith({
      index: 5,
      animated: true,
      viewPosition: 0,
    });
    expect(scrollToOffset).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
  });

  it("gagal: offset perkiraan lalu retry sekali sesudah 100 ms", async () => {
    const { list, scrollToIndex, scrollToOffset } = makeList("reject");
    scrollToIndexWithFallback(list, 5, 72);
    await Promise.resolve();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 360,
      animated: false,
    });
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(100);
    await Promise.resolve();
    expect(scrollToIndex).toHaveBeenCalledTimes(2);
    expect(scrollToIndex).toHaveBeenNthCalledWith(2, {
      index: 5,
      animated: false,
      viewPosition: 0,
    });
  });

  it("grid: offset dihitung per baris (indeks / numColumns)", async () => {
    const { list, scrollToOffset } = makeList("reject");
    scrollToIndexWithFallback(list, 5, 200, 2);
    await Promise.resolve();
    // Baris = floor(5/2) = 2 → offset 2 × 200.
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 400,
      animated: false,
    });
  });

  it("FlatList (void, tanpa promise): gagalnya bukan jalur ini — diam", async () => {
    const { list, scrollToIndex, scrollToOffset } = makeList("void");
    scrollToIndexWithFallback(list, 5, 72);
    await Promise.resolve();
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it("list null: tidak melempar", () => {
    expect(() => scrollToIndexWithFallback(null, 5, 72)).not.toThrow();
    expect(() =>
      scrollToIndexWithFallback(undefined, 5, 72),
    ).not.toThrow();
  });
});

describe("LIST-9 — ScreenList: satu pembungkus daftar", () => {
  const screenList = readSource(
    "../../../shared/components/ui/ScreenList.tsx",
  );

  it("meneruskan prop daftar yang dipakai migrasi", () => {
    expect(screenList).toContain("drawDistance?: number");
    expect(screenList).toContain(
      "refreshControl?: ReactElement<RefreshControlProps>",
    );
    expect(screenList).toContain("onEndReached?: () => void");
    expect(screenList).toContain("onEndReachedThreshold?: number");
    expect(screenList).toContain("onMomentumScrollBegin?");
    expect(screenList).toContain("onMomentumScrollEnd?");
    expect(screenList).toContain("numColumns?: number");
    expect(screenList).toContain(
      "ItemSeparatorComponent?: React.ComponentType | null",
    );
  });

  it("ScrollableListHandle punya scrollToIndex promise (FlashList) + scrollToOffset", () => {
    expect(screenList).toContain("scrollToIndex: (params: {");
    expect(screenList).toContain("}) => Promise<void>;");
    expect(screenList).toContain(
      "scrollToOffset: (params: { offset: number; animated?: boolean }) => void;",
    );
  });

  it("library.tsx songs: ScreenList + drawDistance + refresh + onEndReached + momentum", () => {
    const library = readSource("../../../app/(drawer)/(tabs)/library.tsx");
    expect(library).toContain("<ScreenList");
    expect(library).not.toContain("<FlashList");
    expect(library).toContain("listRef={songsListRef}");
    expect(library).toContain("drawDistance={LIBRARY_DRAW_DISTANCE_DP}");
    expect(library).toContain("refreshControl={songsRefreshControl}");
    // Search aktif: halaman hasil search berikutnya; tanpa search:
    // halaman Songs berikutnya.
    expect(library).toContain("debouncedSearchQuery || filterType !== \"all\"");
    expect(library).toContain("? loadMoreSearch");
    expect(library).toContain("onEndReachedThreshold={0.5}");
    expect(library).toContain("scrollToIndexWithFallback(songsListRef.current");
  });

  it("PlaylistTab detail: ScreenList + drawDistance + momentum", () => {
    const tab = readSource(
      "../../../features/library/components/PlaylistTab.tsx",
    );
    expect(tab).toContain("<ScreenList");
    expect(tab).not.toContain("<FlashList");
    expect(tab).toContain("drawDistance={drawDistance}");
  });

  it("kelima detail view: FlatList mentah diganti ScreenList", () => {
    for (const file of [
      "AlbumGrid",
      "ArtistList",
      "GenreList",
      "FolderList",
      "FileTypeList",
    ]) {
      const src = readSource(
        `../../../features/library/components/${file}.tsx`,
      );
      expect(src).toContain("<ScreenList");
      expect(src).not.toContain("<FlatList");
      expect(src).not.toContain("onScrollToIndexFailed");
    }
  });

  it("AlbumGrid: grid numColumns=2 lewat ScreenList (tanpa columnWrapperStyle)", () => {
    const grid = readSource(
      "../../../features/library/components/AlbumGrid.tsx",
    );
    expect(grid).toContain("numColumns={COLS}");
    expect(grid).not.toContain("columnWrapperStyle");
  });

  it("GenreList: key daftar dipertahankan (instans baru saat pindah list/detail)", () => {
    const src = readSource("../../../features/library/components/GenreList.tsx");
    expect(src).toContain('key="genre-list"');
    expect(src).toContain('key="genre-detail"');
  });

  it("createScrollToIndexFailedHandler tetap diekspor (FlatList lama; kini tanpa pemakai)", () => {
    const slider = readSource(
      "../../../features/library/components/AlphabetSlider.tsx",
    );
    expect(slider).toContain(
      "export function createScrollToIndexFailedHandler(",
    );
  });
});
