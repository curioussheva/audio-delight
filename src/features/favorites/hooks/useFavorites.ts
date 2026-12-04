import { useCallback, useEffect } from "react";
import { shallow } from "zustand/shallow";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import { Song } from "@/shared/types/audio";

/**
 * useFavorites — binding React untuk favorit.
 *
 * U-P1-17: dulu hook ini memelihara state lokal `favoriteIds` dari tabel
 * `favorites` terpisah (via FavoritesService), sementara Song Detail
 * menulis flag memori `libraryStore.toggleFavorite` — dua sumber
 * kebenaran yang tidak pernah sinkron. Sekarang hook ini TIDAK punya
 * state favorit sendiri: ia membaca cermin store yang dibangun dari
 * DB SELURUHNYA (favoriteIdSet + favoriteSongs via
 * syncFavoritesFromDb — bukan subset halaman tracks termuat) dan
 * toggle-nya mendelegasikan ke `libraryStore.toggleFavorite` (yang
 * menulis DB lewat LibraryScanner.toggleFavorite, penulis tunggal).
 * Semua pembaca — tab Songs, Song Detail, detail view, player —
 * melihat nilai yang sama, termasuk favorit di luar halaman pertama.
 */
export const useFavorites = () => {
  // FAV-1: isFavorite = Set.has(id) O(1) — Set `favoriteIdSet` di
  // store adalah cermin DB seluruhnya (syncFavoritesFromDb +
  // toggleFavorite; halaman tracks baru tidak mengecilkan Set).
  // Dulu tiap isFavorite() memindai array favoriteIds O(n).
  const favoriteIdSet = useLibraryStore((state) => state.favoriteIdSet);
  // Per-node render (2026-11-22): dulu hook ini melanggan SELURUH array
  // `tracks` + useMemo di atasnya — update track mana pun (enrichment,
  // rescan, toggle favorit lagu lain) mengganti identitas array dan
  // me-render ulang SEMUA pemakai hook ini (Player, Song Detail,
  // Playlist, tab Library) walau daftar favoritnya tidak berubah.
  // Sekarang selector turunan + `shallow`: array hasil spread Set hanya
  // dianggap berubah bila ISI-nya berubah (perbandingan per elemen) —
  // jadi pemakai hanya bangun bila favoritnya sendiri berubah.
  const favoriteIds = useLibraryStore(
    (state) => [...state.favoriteIdSet],
    shallow,
  );
  const favoriteSongs = useLibraryStore(
    (state) => state.favoriteSongs as unknown as Song[],
    shallow,
  );
  const syncFavoritesFromDb = useLibraryStore(
    (state) => state.syncFavoritesFromDb,
  );
  // Sinkronkan cermin favorit dari DB saat pemakai pertama mount
  // (mis. layar Playlist/Player sebelum tab Library memuat halaman).
  // Query id sinkron + lagu async di store; mount berikutnya murah
  // dan idempoten (Set sama = instans dipertahankan).
  useEffect(() => {
    syncFavoritesFromDb();
  }, [syncFavoritesFromDb]);
  const toggleFavoriteStore = useLibraryStore(
    (state) => state.toggleFavorite,
  );

  const toggleFavorite = useCallback(
    async (songId: string): Promise<boolean> => {
      toggleFavoriteStore(songId);
      // Dari Set DB-wide — lagu di luar halaman tracks tetap benar.
      return useLibraryStore.getState().favoriteIdSet.has(songId);
    },
    [toggleFavoriteStore],
  );

  const isFavorite = useCallback(
    (songId: string) => favoriteIdSet.has(songId),
    [favoriteIdSet],
  );

  return {
    favoriteIds,
    favoriteSongs,
    loading: false,
    toggleFavorite,
    isFavorite,
    // Refresh = baca ulang cermin favorit dari DB (sesudah scan dll).
    refresh: async () => {
      syncFavoritesFromDb(true);
    },
  };
};
