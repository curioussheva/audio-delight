/**
 * MetadataExtractor.ts - Versi Final dengan Artwork Handling yang Lebih Baik
 */

import {
  MediaStore,
  NativeSong,
} from "@/features/library/native/MediaStoreModule";
import { Song } from "@/shared/types/audio";
import { isHiRes } from "@/shared/utils/audioQuality";

class MetadataExtractor {
  /**
   * Extract metadata satu lagu
   */
  async extract(uri: string): Promise<Partial<Song> | null> {
    try {
      if (!uri) return null;

      const nativeSong = await this.findSongByUri(uri);
      if (!nativeSong) return null;

      return this.convertNativeToSong(nativeSong);
    } catch (error) {
      console.error(`[MetadataExtractor] Extract failed for ${uri}:`, error);
      return null;
    }
  }

  /**
   * Extract metadata dari satu NativeSong yang SUDAH ada di memori.
   * J2-1: dipakai enrichment batch/worker supaya N lagu = 1 query
   * MediaStore (cache dibangun sekali per run), bukan N query penuh.
   */
  extractFromNative(native: NativeSong): Partial<Song> | null {
    try {
      if (!native?.uri) return null;
      return this.convertNativeToSong(native);
    } catch (error) {
      console.error("[MetadataExtractor] Extract from native failed:", error);
      return null;
    }
  }

  /**
   * Extract semua lagu (Full Scan)
   */
  async extractAll(
    onProgress?: (current: number, total: number) => void,
  ): Promise<Partial<Song>[]> {
    try {
      console.log("[MetadataExtractor] Starting batch extractAll...");

      const nativeSongs = await MediaStore.queryAudioFiles();
      const total = nativeSongs.length;
      const results: Partial<Song>[] = [];

      for (let i = 0; i < total; i++) {
        const native = nativeSongs[i];
        if (!native?.uri) continue;

        const song = this.convertNativeToSong(native);
        if (song.uri) {
          results.push(song);
        }

        onProgress?.(i + 1, total);
      }

      console.log(
        `[MetadataExtractor] Successfully extracted ${results.length} songs from ${total} files`,
      );
      return results;
    } catch (error) {
      console.error("[MetadataExtractor] Batch extractAll failed:", error);
      return [];
    }
  }

  /**
   * Konversi utama dengan fokus pada Artwork
   */
  private convertNativeToSong(native: NativeSong): Partial<Song> {
    const safeUri =
      native.uri || `content://media/external/audio/media/${native.id}`;

    // === Artwork Priority (Ini yang paling penting) ===
    const artwork = this.extractBestArtwork(native);

    // Codec dipakai dua kali: field codec + penentu isHiRes (U-P1-01).
    const codec =
      native.codec || this.extractCodecFromFilename(native.filename || "");

    return {
      id: native.id?.toString() || this.uriToId(safeUri),
      uri: safeUri,
      filename: native.filename || "",

      title:
        native.title?.trim() ||
        this.parseTitleFromFilename(native.filename || ""),
      artist: native.artist?.trim() || "Unknown Artist",
      album: native.album?.trim() || "Unknown Album",
      genre: native.genre?.trim() || "Unknown",

      folder: native.folder?.trim() || this.extractFolder(safeUri),

      // Artwork yang sudah di-normalisasi
      artwork: artwork || undefined,

      duration: Math.floor(native.duration || 0),
      codec,
      sampleRate: native.sampleRate || 0,
      bitDepth: native.bitDepth || 0,
      bitrate: native.bitrate || 0,
      fileSize: native.fileSize || 0,
      year: native.year || 0,
      trackNumber: native.trackNumber || 0,
      discNumber: native.discNumber || 0,

      isEnriched: false,
      dateAdded: native.dateAdded || Date.now(),
      isHiRes: isHiRes({
        codec,
        sampleRate: native.sampleRate,
        bitDepth: native.bitDepth,
      }),
    };
  }

  /**
   * Extract Best Artwork - Logic yang lebih kuat
   */
  private extractBestArtwork(native: NativeSong): string | null {
    // Priority 1: Field artworkUri asli
    if (native.artworkUri?.trim()) return native.artworkUri;

    // Priority 2: Field albumArt/thumbnail
    if ((native as any).albumArt?.trim()) return (native as any).albumArt;

    // Priority 3: ✅ GENERATE URI dari Album ID (Standard Android)
    if ((native as any).albumId) {
      return `content://media/external/audio/albums/${(native as any).albumId}/albumart`;
    }

    return null;
  }

  // === Utility Methods ===

  private parseTitleFromFilename(filename: string): string {
    if (!filename) return "Unknown Title";
    return (
      filename
        .replace(/\.[^/.]+$/, "")
        .replace(/\s*\([^)]*\)\s*$/, "")
        .replace(/\s*\[[^\]]*\]\s*$/, "")
        .trim() || "Unknown Title"
    );
  }

  private extractCodecFromFilename(filename: string): string {
    const ext = filename.split(".").pop()?.toUpperCase() || "";
    const codecMap: Record<string, string> = {
      MP3: "MP3",
      FLAC: "FLAC",
      WAV: "WAV",
      // LIB-51: M4A BUKAN "AAC" — wadah bisa ALAC atau AAC; samakan
      // dengan Kotlin (MediaStoreModule.kt:174: "M4A", "MP4" -> "M4A").
      // "M4A" kelasnya tak pasti (codecQualityClass di audioQuality.ts).
      M4A: "M4A",
      AAC: "AAC",
      OGG: "OGG",
      OPUS: "OPUS",
      DSF: "DSD",
      ALAC: "ALAC",
      APE: "APE",
    };
    return codecMap[ext] || ext || "UNKNOWN";
  }

  private extractFolder(uri: string): string {
    try {
      const parts = uri.split(/[/\\]/);
      for (let i = parts.length - 2; i >= 0; i--) {
        if (parts[i] && !parts[i].includes(".")) return parts[i];
      }
      return "Music";
    } catch {
      return "Music";
    }
  }

  private uriToId(uri: string): string {
    let hash = 5381;
    for (let i = 0; i < uri.length; i++) {
      hash = (hash * 33) ^ uri.charCodeAt(i);
    }
    return (hash >>> 0).toString(36);
  }

  private async findSongByUri(uri: string): Promise<NativeSong | null> {
    try {
      const allSongs = await MediaStore.queryAudioFiles();
      return allSongs.find((song) => song.uri === uri) || null;
    } catch {
      return null;
    }
  }
}

export default new MetadataExtractor();
