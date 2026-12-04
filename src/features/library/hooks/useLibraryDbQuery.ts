// src/features/library/hooks/useLibraryDbQuery.ts
//
// Pola query tab grouping Library (Albums/Artists/Genres/Folders/
// Formats): summary + detail dibaca dari SQLite seluruh DB, bukan
// dari halaman tracks termuat. Hook ini menyatukan dua hal yang dulu
// diduplikasi FolderList/FileTypeList:
//
// 1. useLibraryRefreshSource — sinyal perubahan DB: identitas tracks
//    berubah saat scan/enrichment menulis store. Selama enrichment,
//    sinyal ditunda 2 dtk supaya tick progres tidak memicu GROUP BY
//    berulang; sesudah enrichment berhenti, nilai terakhir langsung
//    dipakai (flush).
// 2. useLibraryDbQuery — jalankan loader async dengan guard cancelled
//    (hasil query lama tidak menimpa yang baru saat search/filter
//    berubah cepat), pertahankan data lama selama loading/gagal
//    (daftar tidak berkedip kosong), dan retry manual.
import { useCallback, useEffect, useState } from "react";
import { useLibraryStore } from "@/features/library/store/libraryStore";

export function useLibraryRefreshSource() {
  const tracks = useLibraryStore((s) => s.tracks);
  const isEnriching = useLibraryStore((s) => s.isEnriching);
  const [refreshSource, setRefreshSource] = useState(tracks);
  useEffect(() => {
    if (!isEnriching) {
      setRefreshSource(tracks);
      return;
    }
    const t = setTimeout(() => setRefreshSource(tracks), 2000);
    return () => clearTimeout(t);
  }, [tracks, isEnriching]);
  return refreshSource;
}

export interface LibraryDbQueryResult<T> {
  data: T;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * loader null = tidak ada yang dimuat (mis. detail belum dipilih):
 * data kembali ke initial, loading false, error null.
 * deps menentukan kapan loader dijalankan ulang (search/filter/
 * refreshSource/pilihan detail) — loader dibaca dari render terakhir
 * yang deps-nya berubah.
 */
export function useLibraryDbQuery<T>(
  loader: (() => Promise<T>) | null,
  deps: unknown[],
  initial: T,
): LibraryDbQueryResult<T> {
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(loader !== null);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const retry = useCallback(() => setRetryTick((v) => v + 1), []);

  useEffect(() => {
    if (!loader) {
      setData(initial);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    loader()
      .then((rows) => {
        if (cancelled) return;
        setData(rows);
        setError(null);
        setLoading(false);
      })
      .catch((e: any) => {
        if (cancelled) return;
        // Data lama dipertahankan; UI membedakan galat dari kosong
        // lewat error + data kosong.
        setError(e?.message ?? "Gagal memuat data library");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, retryTick]);

  return { data, loading, error, retry };
}
