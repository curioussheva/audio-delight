import MediaStoreModule from "../../../specs/NativeMediaStoreModule";
import { filterSongFiles } from "../services/songFileFilter";


export interface NativeSong {
  id: string;
  uri: string;
  filename: string;
  title: string;
  artist: string;
  album: string;
  albumId: number;
  // SEL-2: dari MediaStore ALBUM_ARTIST (API 30+). null/undefined =
  // perangkat/ROM tidak menyediakannya — bukan bukti album biasa.
  albumArtist?: string | null;
  artwork: string;
  artworkUri: string;
  folder: string;
  genre: string;
  codec: string;
  mimeType: string;
  duration: number;
  dateAdded: number;
  fileSize: number;
  year: number;
  trackNumber: number;
  discNumber: number;
  // ✅ TAMBAH: Technical specs dari native
  bitrate: number;
  sampleRate: number;
  bitDepth: number;
  isEnriched: boolean;
  isFavorite: boolean;
  playCount: number;
}

export interface MediaStoreError {
  code: string;
  message: string;
}

export const MediaStore = {
  /**
   * Query semua audio files dari MediaStore Android
   * Mengembalikan array NativeSong dengan metadata lengkap
   *
   * PENTING: kegagalan query DILEMPAR, bukan dikembalikan sebagai array
   * kosong. Array kosong berarti "device tidak punya file audio" - dan
   * pemanggil (ScanDiffEngine) menyimpulkan bahwa semua lagu di database
   * sudah terhapus. Satu izin yang dicabut atau MediaStore yang sibuk akan
   * menghapus seluruh library pengguna. Pemanggil yang ingin menoleransi
   * kegagalan harus menangkapnya sendiri, secara sadar.
   */
  queryAudioFiles: async (): Promise<NativeSong[]> => {
    try {
      const result = (await MediaStoreModule.queryAudioFiles()) as NativeSong[];
      // Penjaga kedua (APK lama / ROM longgar): file non-lagu seperti
      // .irs tidak boleh masuk library walau native meloloskannya.
      const { songs, filteredCount } = filterSongFiles(result);
      if (filteredCount > 0) {
        console.warn(
          `[MediaStore] ${filteredCount} file non-lagu tersaring dari scan`,
        );
      }
      return songs;
    } catch (error: any) {
      console.error("[MediaStore] Query failed:", error?.message || error);
      throw error;
    }
  },

  /**
   * Get album art URI by album ID
   */
  getAlbumArtUri: async (albumId: string): Promise<string | null> => {
    try {
      const uri = await MediaStoreModule.getAlbumArtUri(albumId);
      return uri;
    } catch (error) {
      console.error("[MediaStore] Get album art failed:", error);
      return null;
    }
  },

  /**
   * Get single song info by URI
   */
  getSongInfo: async (uri: string): Promise<NativeSong | null> => {
    try {
      const songs = await MediaStore.queryAudioFiles();
      return songs.find((song) => song.uri === uri) ?? null;
    } catch (error) {
      console.error("[MediaStore] Get song info failed:", error);
      return null;
    }
  },
};

export default MediaStore;
