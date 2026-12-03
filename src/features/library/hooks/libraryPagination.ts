// Sinkronisasi pagination useLibrary dengan muatan eksternal.
//
// Initial scan menulis halaman pertama (1000 lagu) langsung ke store
// lewat setTracks, tanpa melewati useLibrary. Hook yang sudah mount
// saat DB kosong terlanjur mencatat offset=0 + hasMore=false (hasil
// load kosong), jadi loadMore tidak pernah memuat sisa library dalam
// sesi itu. Fungsi murni ini menghitung state pagination baru dari
// jumlah tracks yang kini ada di store; null = tidak perlu berubah.

export interface LibraryPaginationState {
  offset: number;
  hasMore: boolean;
}

export function syncPaginationAfterExternalLoad(
  state: LibraryPaginationState,
  loadedCount: number,
  pageLimit: number,
): LibraryPaginationState | null {
  // Store tidak memegang lebih banyak dari yang sudah diketahui hook
  // (muatan hook sendiri, enrichment, dsb.) — jangan utak-atik.
  if (loadedCount <= state.offset) return null;
  return {
    offset: loadedCount,
    // Halaman penuh terisi = mungkin masih ada halaman berikut;
    // loadMore berikutnya yang membuktikan (hasil kosong -> false).
    // Di bawah satu halaman = seluruh library sudah termuat.
    hasMore: loadedCount >= pageLimit,
  };
}
