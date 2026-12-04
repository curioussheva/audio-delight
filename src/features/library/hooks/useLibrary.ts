// src/features/library/hooks/useLibrary.ts

import { useState, useEffect, useCallback, useRef } from "react";
import { LibraryScanner } from "@/features/library/api/scanner";
import { syncPaginationAfterExternalLoad } from "@/features/library/hooks/libraryPagination";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import { Song } from "@/shared/types/audio";

interface UseLibraryOptions {
  autoLoad?: boolean;
  searchQuery?: string;
  filterBy?: "all" | "lossless" | "lossy" | "hi-res";
  sortBy?:
    | "title-asc"
    | "title-desc"
    | "artist-asc"
    | "date-added"
    | "play-count";
  limit?: number;
  offset?: number;
}

interface UseLibraryReturn {
  songs: Song[];
  loading: boolean;
  error: string | null;
  // LIB-50: reload boleh membawa limit eksplisit — refresh harus
  // mempertahankan jumlah halaman termuat (bukan memotong ke 1000).
  // Kembalikan boolean: false bila muat gagal (bukan throw).
  reload: (limitOverride?: number) => Promise<boolean>;
  loadMore: () => Promise<void>;
  hasMore: boolean;
  total: number;
  refresh: () => Promise<void>;
  getSongById: (id: string) => Song | undefined;
  getSongByUri: (uri: string) => Song | undefined;
}

// Global cache untuk mencegah multiple loading
let globalLoadingPromise: Promise<boolean> | null = null;
let globalSongsCache: Song[] | null = null;
// N31: cache dulu tidak membedakan query — pemanggil kedua yang memuat
// dengan filter lain dalam 5 detik menerima hasil filter pertama.
// Kunci cache = query yang menghasilkannya; hit hanya bila cocok.
let globalSongsCacheKey: string | null = null;
let lastLoadTime = 0;
const CACHE_DURATION = 5000; // 5 detik cache

const buildSongsCacheKey = (
  searchQuery: string,
  filterBy: string,
  sortBy: string,
  limit: number,
): string => JSON.stringify({ q: searchQuery, f: filterBy, s: sortBy, l: limit });

export const useLibrary = (
  options: UseLibraryOptions = {},
): UseLibraryReturn => {
  const {
    autoLoad = true,
    searchQuery = "",
    filterBy = "all",
    sortBy = "title-asc",
    limit = 1000,
    offset = 0,
  } = options;

  const [songs, setSongs] = useState<Song[]>(
    globalSongsCache && globalSongsCacheKey === buildSongsCacheKey(searchQuery, filterBy, sortBy, limit)
      ? globalSongsCache
      : [],
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [total, setTotal] = useState(0);
  const [currentOffset, setCurrentOffset] = useState(offset);

  const setTracks = useLibraryStore((s) => s.setTracks);
  const isMountedRef = useRef(true);
  const loadIdRef = useRef(0);

  // Load songs dengan cache dan deduplication.
  // Kembalikan boolean: true bila muat berhasil (atau cache hit /
  // load digantikan load yang lebih baru), false bila query gagal.
  const loadSongs = useCallback(
    async (
      isLoadMore = false,
      newSearchQuery?: string,
      newFilterBy?: string,
      newSortBy?: string,
      // LIB-50: limit eksplisit per panggilan — reload saat refresh
      // boleh meminta lebih dari 1000 supaya halaman termuat tidak
      // terpotong. Default = limit hook (1000).
      newLimit?: number,
    ): Promise<boolean> => {
      const currentLoadId = ++loadIdRef.current;
      const currentSearch = newSearchQuery ?? searchQuery;
      const currentFilter = newFilterBy ?? filterBy;
      const currentSort = newSortBy ?? sortBy;
      const loadOffset = isLoadMore ? currentOffset : 0;
      const effectiveLimit = newLimit ?? limit;
      const cacheKey = buildSongsCacheKey(
        currentSearch,
        currentFilter,
        currentSort,
        effectiveLimit,
      );

      // Cek cache untuk initial load (bukan load more)
      const now = Date.now();
      if (
        !isLoadMore &&
        globalSongsCache &&
        globalSongsCacheKey === cacheKey &&
        now - lastLoadTime < CACHE_DURATION
      ) {
        if (isMountedRef.current) {
          setSongs(globalSongsCache);
          setLoading(false);
        }
        return true;
      }

      // Jika sudah ada promise yang berjalan, tunggu
      if (globalLoadingPromise && !isLoadMore) {
        await globalLoadingPromise;
        if (
          isMountedRef.current &&
          globalSongsCache &&
          globalSongsCacheKey === cacheKey
        ) {
          setSongs(globalSongsCache);
          return true;
        }
        // N31: cache yang selesai itu milik query LAIN (atau kosong) —
        // jangan pakai hasilnya; lanjut muat sendiri di bawah. Dulu
        // cabang ini memakai cache apa pun tanpa membandingkan query.
      }

      if (!isLoadMore) {
        setLoading(true);
      }
      setError(null);

      // N1 (J2-5): bersihkan globalLoadingPromise berdasarkan IDENTITAS
      // promise, bukan loadId. Dulu finally hanya membersihkan bila
      // currentLoadId === loadIdRef.current && isMounted — bila load kedua
      // dimulai saat load pertama masih jalan (atau komponen unmount di
      // tengah load), promise pertama yang sudah resolved tidak pernah
      // dibersihkan: semua loadSongs/reload berikutnya masuk cabang
      // "await globalLoadingPromise; return" dan jadi no-op permanen
      // sampai restart app. Sekarang promise yang selesai menghapus
      // dirinya sendiri; loadId tetap hanya menggerbang setState.
      const myPromise = (async (): Promise<boolean> => {
        try {
          const result = await LibraryScanner.getLibrarySongs({
            searchQuery: currentSearch,
            filterBy: currentFilter as any,
            sortBy: currentSort as any,
            limit: effectiveLimit,
            offset: loadOffset,
          });

          if (currentLoadId !== loadIdRef.current) return true;
          if (!isMountedRef.current) return true;

          if (isLoadMore) {
            // N2: halaman tambahan harus sampai ke STORE — layar Library
            // merender store.tracks, bukan state lokal hook ini, jadi
            // append lokal saja tidak pernah terlihat di UI. Dasar
            // append dibaca dari globalSongsCache (daftar penuh tanpa
            // filter); bila query terfilter, cache bukan daftar ini,
            // jadi hanya state lokal yang ditambah.
            const unfiltered =
              !currentSearch && currentFilter === "all";
            const base = unfiltered ? (globalSongsCache ?? []) : null;
            const appended =
              base !== null ? [...base, ...result] : null;
            setSongs((prev) => {
              const newSongs = [...prev, ...result];
              // Update cache untuk initial load
              if (unfiltered) {
                globalSongsCache = newSongs;
                globalSongsCacheKey = cacheKey;
                lastLoadTime = Date.now();
              }
              return newSongs;
            });
            if (appended !== null) {
              setTracks(appended as any);
            }
          } else {
            setSongs(result);
            // Update global cache
            globalSongsCache = result;
            globalSongsCacheKey = cacheKey;
            lastLoadTime = Date.now();
            // Sync ke store
            if (result.length > 0) {
              setTracks(result as any);
            }
          }

          setHasMore(result.length === effectiveLimit);
          setCurrentOffset(loadOffset + result.length);

          // Cermin favorit seluruh DB (bukan halaman termuat);
          // muat ulang penuh memaksa (scan bisa menghapus favorit),
          // pagination tidak.
          useLibraryStore.getState().syncFavoritesFromDb(!isLoadMore);
          const stats = await LibraryScanner.getLibraryStats();
          setTotal(stats.totalSongs);
          return true;
        } catch (error: any) {
          if (currentLoadId !== loadIdRef.current) return true;
          if (isMountedRef.current) {
            setError(error?.message || "Gagal memuat lagu dari database");
          }
          return false;
        } finally {
          // Identitas promise: hanya promise ini yang boleh menghapus
          // dirinya dari slot global — load yang lebih baru (bila ada)
          // tidak tertimpa, dan unmount tidak lagi meninggalkan slot
          // berisi promise resolved selamanya.
          if (globalLoadingPromise === myPromise) {
            globalLoadingPromise = null;
          }
          if (currentLoadId === loadIdRef.current && isMountedRef.current) {
            if (!isLoadMore) {
              setLoading(false);
            }
          }
        }
      })();
      globalLoadingPromise = myPromise;

      return globalLoadingPromise;
    },
    [searchQuery, filterBy, sortBy, limit, currentOffset, setTracks],
  );

  // Muatan eksternal (initial scan setTracks halaman pertama langsung
  // ke store) tidak melewati hook ini: offset/hasMore bisa tertinggal
  // di state load-kosong (0/false) sehingga sisa library tidak pernah
  // termuat via scroll. Sinkronkan dari jumlah tracks di store.
  const storeTracksLength = useLibraryStore((s) => s.tracks.length);
  useEffect(() => {
    const next = syncPaginationAfterExternalLoad(
      { offset: currentOffset, hasMore },
      storeTracksLength,
      limit,
    );
    if (next) {
      setCurrentOffset(next.offset);
      setHasMore(next.hasMore);
    }
  }, [storeTracksLength, currentOffset, hasMore, limit]);

  const loadMore = useCallback(async () => {
    if (!hasMore || loading || globalLoadingPromise) return;
    await loadSongs(true);
  }, [hasMore, loading, loadSongs]);

  const reload = useCallback(async (limitOverride?: number): Promise<boolean> => {
    // Invalidate cache
    globalSongsCache = null;
    globalSongsCacheKey = null;
    setCurrentOffset(0);
    setHasMore(true);
    return loadSongs(false, undefined, undefined, undefined, limitOverride);
  }, [loadSongs]);

  const refresh = useCallback(async () => {
    await reload();
  }, [reload]);

  const getSongById = useCallback(
    (id: string): Song | undefined => {
      return songs.find((song) => song.id === id);
    },
    [songs],
  );

  const getSongByUri = useCallback(
    (uri: string): Song | undefined => {
      return songs.find((song) => song.uri === uri);
    },
    [songs],
  );

  // Auto-load on mount
  useEffect(() => {
    if (autoLoad && songs.length === 0 && !globalLoadingPromise) {
      loadSongs(false);
    }
  }, []); // Empty deps, run once

  // Reload when filters change
  useEffect(() => {
    if (
      autoLoad &&
      (searchQuery || filterBy !== "all" || sortBy !== "title-asc")
    ) {
      // Reset cache and reload
      globalSongsCache = null;
      globalSongsCacheKey = null;
      setCurrentOffset(0);
      setHasMore(true);
      loadSongs(false);
    }
  }, [searchQuery, filterBy, sortBy]);

  // Cleanup
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  return {
    songs,
    loading,
    error,
    reload,
    loadMore,
    hasMore,
    total,
    refresh,
    getSongById,
    getSongByUri,
  };
};
