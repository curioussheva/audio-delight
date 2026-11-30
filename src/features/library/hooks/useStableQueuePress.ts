/**
 * LIST-7: onPress lagu yang stabil via ref — menggantikan pola lama
 * di tiap detail view (Album/Artist/Genre/Folder/FileType):
 * `handleSongPress = useCallback((t) => onSongPress(t, filteredSongs),
 * [onSongPress, filteredSongs])` + renderItem arrow
 * `onPress={() => handleSongPress(item)}`.
 *
 * Masalah pola lama: komparator baris detail mengabaikan onPress
 * (identitasnya baru tiap render induk) — antrean detail bisa basi
 * dengan mekanisme IDENTIK LIST-1 (baris yang sama, id sama, tetap
 * memakai closure lama setelah filter/detail berganti → ketuk lagu
 * memutar dengan antrean LAMA).
 *
 * Perbaikan yang benar adalah ref stabil DI INDUK (pola LIST-1),
 * BUKAN ref di dalam baris — baris yang tidak re-render akan memegang
 * ref basi. Hook ini mengembalikan SATU callback stabil (identitas
 * hanya berubah bila onSongPress berubah) yang membaca antrean
 * TERBARU lewat ref. RenderItem meneruskannya langsung
 * (`onPress={stablePress}`) — tanpa arrow.
 *
 * library.tsx / playlist.tsx TIDAK memakai hook ini: keduanya sudah
 * punya pola ref yang sama (LIST-1, selectedSongsRef /
 * filteredSourceRef) — jangan refactor kode yang sudah benar.
 */
import { useCallback, useRef } from "react";

export function useStableQueuePress<T>(
  onSongPress: (track: T, queue: T[]) => void,
  queue: T[],
): (song: T) => void {
  const queueRef = useRef(queue);
  queueRef.current = queue;
  return useCallback(
    (song: T) => onSongPress(song, queueRef.current),
    [onSongPress],
  );
}
