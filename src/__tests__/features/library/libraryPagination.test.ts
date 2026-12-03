/**
 * Pagination sesudah initial scan: hook yang mount saat DB kosong
 * mencatat offset=0/hasMore=false; initial scan lalu setTracks 1000
 * langsung ke store. State harus tersinkron supaya 915 lagu sisa
 * (dari 1915) bisa dimuat loadMore tanpa restart/refresh.
 */
import { syncPaginationAfterExternalLoad } from "@/features/library/hooks/libraryPagination";

describe("syncPaginationAfterExternalLoad", () => {
  it("load kosong lalu initial scan memuat 1000 -> offset 1000, hasMore true", () => {
    expect(
      syncPaginationAfterExternalLoad({ offset: 0, hasMore: false }, 1000, 1000),
    ).toEqual({ offset: 1000, hasMore: true });
  });

  it("muatan eksternal di bawah satu halaman -> seluruh library termuat", () => {
    expect(
      syncPaginationAfterExternalLoad({ offset: 0, hasMore: false }, 18, 1000),
    ).toEqual({ offset: 18, hasMore: false });
  });

  it("store tidak lebih banyak dari offset hook -> tidak berubah", () => {
    expect(
      syncPaginationAfterExternalLoad(
        { offset: 1000, hasMore: true },
        1000,
        1000,
      ),
    ).toBeNull();
    expect(
      syncPaginationAfterExternalLoad({ offset: 1915, hasMore: false }, 1000, 1000),
    ).toBeNull();
  });
});
