/**
 * LIST-9: lompat huruf untuk FlashList v2 — pengganti
 * `onScrollToIndexFailed` yang TIDAK ADA di FlashList v2.
 * Pola yang sama dengan `scrollSongsToIndex` lama di library.tsx:
 * scrollToIndex mengembalikan promise — gagal (indeks belum terukur)
 * → lompat ke offset perkiraan (panjang item × indeks, untuk grid ×
 * nomor baris) lalu coba sekali lagi sesudah layout. `estimateItemLength`
 * hanya dipakai jalur gagal; retry mengoreksi bila perkiraan meleset.
 *
 * Modul murni (tanpa react-native) supaya bisa diuji jest langsung —
 * AlphabetSlider.tsx sendiri menarik RN dan tidak bisa diimpor test.
 * `scrollToIndex` di sini bertipe struktural: FlashList (via
 * ScreenList) mengembalikan promise, FlatList mengembalikan void
 * (gagalnya ditangani onScrollToIndexFailed, bukan jalur ini).
 */
export interface ScrollableListLike {
  scrollToIndex: (params: {
    index: number;
    animated?: boolean;
    viewPosition?: number;
  }) => Promise<void> | void;
  scrollToOffset: (params: { offset: number; animated?: boolean }) => void;
}

export function scrollToIndexWithFallback(
  list: ScrollableListLike | null | undefined,
  index: number,
  estimateItemLength: number,
  numColumns = 1,
): void {
  if (!list) return;
  const attempt = list.scrollToIndex({
    index,
    animated: true,
    viewPosition: 0,
  });
  // FlashList v2: promise — tangkap gagalnya. FlatList: void (tidak
  // ada yang ditangkap; gagalnya lewat onScrollToIndexFailed).
  if (attempt && typeof (attempt as Promise<void>).catch === "function") {
    (attempt as Promise<void>).catch(() => {
      const row = numColumns > 1 ? Math.floor(index / numColumns) : index;
      list.scrollToOffset({
        offset: row * estimateItemLength,
        animated: false,
      });
      setTimeout(() => {
        const retry = list.scrollToIndex({
          index,
          animated: false,
          viewPosition: 0,
        });
        if (retry && typeof (retry as Promise<void>).catch === "function") {
          (retry as Promise<void>).catch(() => {});
        }
      }, 100);
    });
  }
}
