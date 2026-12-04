/**
 * src/features/library/store/selectors.ts
 * Selector stats Library Store — fallback header sebelum query
 * stats seluruh DB (LibraryScanner.getLibraryStats) selesai.
 */

import { MediaTrack } from "./libraryStore";
import { isHiRes, isLosslessCodec } from "@/shared/utils/audioQuality";
import { getAlbumKey } from "@/features/library/utils/albumGrouping";
import { getSongFormat } from "@/features/library/services/songFileFilter";

// ─── KONSTANTA GLOBAL ───────────────────────────────────────────────────────

// (Dulu ada daftar LOSSLESS_CODECS lokal di sini — hanya 6 codec.
//  U-P1-01: daftar codec lossless tinggal di audioQuality.ts saja.)

/**
 * Helper untuk menangani metadata yang kosong atau null
 */
// Normalisasi yang sama dengan SQL grouping (scanner.ts): spasi tepi
// dibuang, kosong/spasi menjadi label Unknown; kapitalisasi tidak
// dilipat ("Rock" dan "rock" tetap grup berbeda).
const fallback = (val: string | undefined | null, defaultVal: string) =>
  val && val.trim() !== "" ? val.trim() : defaultVal;

// Grouping Albums/Artists/Genres/Folders/Formats TIDAK lagi selector
// atas halaman tracks termuat — summary SQL seluruh DB di
// LibraryScanner (getLibraryAlbums/Artists/Genres/Folders/Formats).
// Selector subset lama dihapus supaya tidak ada jalur relapse.

// ─── STATS SELECTOR (OPTIMIZED ONE-PASS) ───────────────────────────────────

export const selectLibraryStats = (tracks: MediaTrack[]) => {
  const stats = {
    totalTracks: tracks.length,
    totalDuration: 0,
    totalSize: 0,
    losslessCount: 0,
    hiResCount: 0,
    enrichedCount: 0,
    artistsSet: new Set<string>(),
    albumsSet: new Set<string>(),
    genresSet: new Set<string>(),
  };

  for (const t of tracks) {
    stats.totalDuration += t.duration || 0;
    stats.totalSize += t.fileSize || 0;

    // Kualitas dari format efektif (ekstensi dulu, codec fallback) —
    // definisi yang sama dengan filter tab Library.
    const format = getSongFormat(t.filename, t.codec);
    if (isHiRes({ codec: format ?? undefined, sampleRate: t.sampleRate, bitDepth: t.bitDepth }))
      stats.hiResCount++;
    if (t.isEnriched) stats.enrichedCount++;
    if (format && isLosslessCodec(format)) stats.losslessCount++;

    stats.artistsSet.add(fallback(t.artist, "Unknown Artist"));
    stats.albumsSet.add(getAlbumKey(t));
    stats.genresSet.add(fallback(t.genre, "Unknown Genre"));
  }

  return {
    totalTracks: stats.totalTracks,
    totalDuration: stats.totalDuration,
    totalSize: stats.totalSize,
    losslessCount: stats.losslessCount,
    hiResCount: stats.hiResCount,
    enrichedCount: stats.enrichedCount,
    unenrichedCount: stats.totalTracks - stats.enrichedCount,
    artistsCount: stats.artistsSet.size,
    albumsCount: stats.albumsSet.size,
    genresCount: stats.genresSet.size,
  };
};
