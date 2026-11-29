import { useCallback } from "react";
import * as DocumentPicker from "expo-document-picker";
import { parseM3U } from "@/features/library/api/m3u";
import { useToastStore } from "@/shared/store/toastStore";
import type { Playlist } from "@/features/playlist/types";

/**
 * LIB-57: satu hook impor M3U/M3U8 — handler handleImportM3U di
 * library.tsx dan playlist.tsx dulu nyaris identik kata-per-kata
 * (picker → parseM3U → importM3UPaths → toast). importM3UPaths
 * diterima sebagai parameter supaya hook tidak mengikat ke
 * usePlaylists (kedua layar sudah memanggilnya) dan showToast
 * dibaca dari useToastStore internal.
 */
export function useImportM3U(
  importM3UPaths: (name: string, paths: string[]) => Promise<Playlist>,
): () => Promise<void> {
  const showToast = useToastStore((s) => s.showToast);

  return useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["audio/x-mpegurl", "application/x-mpegurl", "text/plain"],
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) {
        return;
      }

      const file = result.assets[0];
      const parsedData = await parseM3U(file.uri);

      // PENTING: jangan pakai parsedData.name untuk nama playlist.
      // Dengan copyToCacheDirectory: true, DocumentPicker meng-copy
      // file terpilih ke cache app dengan nama file yang di-generate
      // ulang (biasanya UUID) — parseM3U() menebak nama dari path
      // hasil copy itu, bukan nama asli. Nama asli file tersimpan di
      // file.name (metadata dari picker), pakai itu.
      const originalName =
        file.name?.replace(/\.(m3u|m3u8)$/i, "") ||
        parsedData?.name ||
        "Imported Playlist";

      if (parsedData && parsedData.paths.length > 0) {
        // Simpan playlist baru dari hasil parse M3U/M3U8 — tiap path
        // lagu di-resolve ke songId di database lewat importM3UPaths.
        const newPlaylist = await importM3UPaths(
          originalName,
          parsedData.paths,
        );

        const matchedCount = newPlaylist.songIds.length;
        const skippedCount = parsedData.paths.length - matchedCount;

        // Umpan balik sukses lewat toast global, bukan Alert.alert.
        showToast(
          skippedCount > 0
            ? `Playlist "${originalName}" ditambahkan (${matchedCount} track cocok, ${skippedCount} track dilewati karena tidak ditemukan di library).`
            : `Playlist "${originalName}" berhasil ditambahkan (${matchedCount} track).`,
          "success",
        );
      } else {
        showToast("File M3U/M3U8 kosong atau format tidak valid.", "error");
      }
    } catch (error) {
      console.error("[M3U Import Error]:", error);
      showToast("Gagal membaca file M3U/M3U8.", "error");
    }
  }, [importM3UPaths, showToast]);
}
