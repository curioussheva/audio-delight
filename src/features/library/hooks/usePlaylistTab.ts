/**
 * LIB-55: logika tab playlist LibraryScreen, diekstrak dari
 * `src/app/(drawer)/(tabs)/library.tsx` (~170 baris state + memo +
 * efek + handler — bukan 250; klaim biaya render ulang berlebihan
 * dikoreksi: memo tidak dihitung ulang — ekstraksi ini soal struktur,
 * bukan performa).
 *
 * Pindah verbatim (perilaku tidak berubah): state pilihan/modal,
 * memo turunan (playlistItems/smartItems/selectedFull/selectedSongs/
 * selectedDuration), dua efek smart playlist, efek tutup detail saat
 * pindah tab, dan semua handler CRUD + impor M3U. Hook memanggil
 * `usePlaylists()` + `useToastStore()` sendiri; `favoriteSongs`
 * (dari useFavorites) + `activeTab` (dari store) diterima sebagai
 * param supaya hook tidak menarik dependensi layar yang tidak perlu.
 */
import { useState, useCallback, useEffect, useMemo } from "react";
import { usePlaylists } from "@/features/playlist/hooks/usePlaylists";
import { useImportM3U } from "@/features/playlist/hooks/useImportM3U";
import { useToastStore } from "@/shared/store/toastStore";
import type { PlaylistItem } from "@/features/library/components/PlaylistList";
import type { Song } from "@/shared/types/audio";
import type { LibraryTab } from "@/features/library/types/scan";
import {
  isSmartPlaylistId,
  type SmartPlaylistId,
} from "@/features/playlist/utils/smartPlaylists";

// Playlist virtual (bukan baris DB): "Lagu Disukai" + smart playlist —
// tidak ada tambah/hapus lagu, tidak bisa dihapus. Dipakai semua guard
// CRUD di detail view (tombol +, tong sampah, × per lagu). Dulu
// level modul di library.tsx; dipakai juga renderPlaylistSongItem
// di sana — diekspor dari hook ini.
export const isReadOnlyPlaylistId = (id: string): boolean =>
  id === "favorites" || isSmartPlaylistId(id);

export interface UsePlaylistTabParams {
  /** Lagu favorit (dari useFavorites) — sumber detail "Lagu Disukai". */
  favoriteSongs: Song[];
  /** Tab aktif (dari store) — gerbang efek smart + tutup detail. */
  activeTab: LibraryTab;
}

export interface UsePlaylistTabResult {
  selectedPlaylist: PlaylistItem | null;
  setSelectedPlaylist: (p: PlaylistItem | null) => void;
  showCreateModal: boolean;
  setShowCreateModal: (v: boolean) => void;
  showDeleteDialog: boolean;
  setShowDeleteDialog: (v: boolean) => void;
  showAddModal: boolean;
  setShowAddModal: (v: boolean) => void;
  smartSongs: Song[];
  smartLoading: boolean;
  playlistItems: PlaylistItem[];
  smartItems: PlaylistItem[];
  selectedFull: ReturnType<typeof usePlaylists>["playlists"][number] | undefined;
  selectedSongs: Song[];
  selectedDuration: number;
  handleCreatePlaylist: () => void;
  handleCreatePlaylistSubmit: (name: string) => Promise<void>;
  handleImportM3U: () => void;
  handlePlaylistPress: (playlist: PlaylistItem) => void;
  handleDeletePlaylist: () => void;
  handleConfirmDeletePlaylist: () => Promise<void>;
  handleRemoveSong: (song: Song) => Promise<void>;
  handleAddSong: (song: Song) => Promise<void>;
}

export function usePlaylistTab({
  favoriteSongs,
  activeTab,
}: UsePlaylistTabParams): UsePlaylistTabResult {
  const {
    playlists,
    smartPlaylists,
    loadSmartPlaylist,
    refreshSmartPlaylists,
    createPlaylist,
    deletePlaylist,
    addToPlaylist,
    removeFromPlaylist,
    importM3UPaths,
  } = usePlaylists();
  const showToast = useToastStore((s) => s.showToast);

  const [selectedPlaylist, setSelectedPlaylist] =
    useState<PlaylistItem | null>(null);
  // B2 (ronde 9): dialog nama playlist lintas-platform — dulu
  // Alert.prompt (iOS-only, no-op di Android).
  const [showCreateModal, setShowCreateModal] = useState(false);
  // Fase 3 Library: hapus playlist lewat ConfirmDialog (satu-satunya
  // mekanisme konfirmasi), bukan Alert.alert.
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  // Item CRUD playlist di detail view: modal tambah lagu (pola B1 yang
  // sama dengan layar drawer Playlist).
  const [showAddModal, setShowAddModal] = useState(false);
  // Smart playlist: lagunya dibaca dari SQLite saat baris ditekan
  // (bukan dari daftar playlist manual) — lihat efek di bawah.
  const [smartSongs, setSmartSongs] = useState<Song[]>([]);
  const [smartLoading, setSmartLoading] = useState(false);

  // F: PlaylistList mengharapkan `count`, Playlist pakai `songCount`.
  const playlistItems: PlaylistItem[] = useMemo(
    () =>
      playlists.map((p) => ({
        id: p.id,
        name: p.name,
        count: p.songCount,
      })),
    [playlists],
  );

  // Smart playlist (virtual) untuk seksi "Playlist Otomatis".
  const smartItems: PlaylistItem[] = useMemo(
    () =>
      smartPlaylists.map((p) => ({
        id: p.id,
        name: p.name,
        count: p.count,
        isSmart: true,
      })),
    [smartPlaylists],
  );

  // F: playlist lengkap (dengan `songs`) untuk detail view; "favorites"
  // bukan playlist DB — lagunya dari favoriteSongs.
  const selectedFull = useMemo(
    () =>
      selectedPlaylist && selectedPlaylist.id !== "favorites"
        ? playlists.find((p) => p.id === selectedPlaylist.id)
        : undefined,
    [playlists, selectedPlaylist],
  );
  const selectedSongs: Song[] = useMemo(
    () =>
      selectedPlaylist?.id === "favorites"
        ? favoriteSongs
        : isSmartPlaylistId(selectedPlaylist?.id)
          ? smartSongs
          : (selectedFull?.songs ?? []),
    [selectedPlaylist, favoriteSongs, selectedFull, smartSongs],
  );
  // Durasi detail: playlist manual dari selectedFull; smart playlist
  // dihitung dari lagunya (selectedFull undefined untuk virtual).
  const selectedDuration = useMemo(
    () =>
      selectedPlaylist?.id === "favorites"
        ? favoriteSongs.reduce((sum, s) => sum + (s.duration || 0), 0)
        : selectedPlaylist && isSmartPlaylistId(selectedPlaylist.id)
          ? smartSongs.reduce((sum, s) => sum + (s.duration || 0), 0)
          : (selectedFull?.duration ?? 0),
    [selectedPlaylist, selectedFull, smartSongs, favoriteSongs],
  );

  // Smart playlist: baca ulang hitungan saat tab playlist dibuka —
  // playCount berubah saat lagu diputar tanpa bump refreshKey, jadi
  // masuk tab = momen yang tepat untuk membaca angka terbaru dari DB.
  // (Isi detail selalu segar: dibaca saat baris ditekan, efek bawah.)
  useEffect(() => {
    if (activeTab !== "playlist") return;
    void refreshSmartPlaylists();
  }, [activeTab, refreshSmartPlaylists]);

  // Smart playlist: isi dibaca dari SQLite saat baris ditekan.
  // Cancel guard supaya tap cepat berurutan tidak menimpa hasil tap
  // terakhir dengan hasil tap sebelumnya yang datang belakangan.
  useEffect(() => {
    if (!selectedPlaylist || !isSmartPlaylistId(selectedPlaylist.id)) {
      setSmartSongs([]);
      setSmartLoading(false);
      return;
    }
    let cancelled = false;
    setSmartLoading(true);
    void loadSmartPlaylist(selectedPlaylist.id as SmartPlaylistId)
      .then((pl) => {
        if (!cancelled) setSmartSongs(pl.songs);
      })
      .catch((err) => {
        console.error("[Library] Gagal memuat smart playlist:", err);
        if (!cancelled) setSmartSongs([]);
      })
      .finally(() => {
        if (!cancelled) setSmartLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPlaylist, loadSmartPlaylist]);

  // F: tutup detail playlist saat pindah tab. (Dulu satu efek dengan
  // tutup search di library.tsx — search tetap di sana, tutup detail
  // pindah ke hook ini supaya state-nya tidak bocor keluar.)
  useEffect(() => {
    setSelectedPlaylist(null);
  }, [activeTab]);

  // B2 (ronde 9): tap "Buat Playlist Baru" → buka modal; submit nama →
  // createPlaylist → tutup modal. Alert.prompt dihapus — iOS-only,
  // di Android no-op tanpa warning.
  const handleCreatePlaylist = useCallback(() => {
    setShowCreateModal(true);
  }, []);

  const handleCreatePlaylistSubmit = useCallback(
    async (name: string) => {
      // FASE 4: "Playlist dibuat" kini punya rumah — toast sukses.
      // Gagal buat (mis. nama duplikat di service) tetap di modal
      // supaya user bisa perbaiki namanya, bukan ditutup diam-diam.
      try {
        await createPlaylist({ name, songIds: [] });
        setShowCreateModal(false);
        showToast(`Playlist "${name}" dibuat.`, "success");
      } catch (error) {
        console.error("[Library] Gagal membuat playlist:", error);
        showToast("Gagal membuat playlist. Coba lagi.", "error");
      }
    },
    [createPlaylist, showToast],
  );

  // LIB-57: impor M3U/M3U8 tinggal di hook useImportM3U (satu
  // implementasi untuk layar ini + layar Playlist).
  const handleImportM3U = useImportM3U(importM3UPaths);

  const handlePlaylistPress = useCallback((playlist: PlaylistItem) => {
    setSelectedPlaylist(playlist);
  }, []);

  const handleDeletePlaylist = useCallback(() => {
    if (!selectedPlaylist || isReadOnlyPlaylistId(selectedPlaylist.id))
      return;
    setShowDeleteDialog(true);
  }, [selectedPlaylist]);

  const handleConfirmDeletePlaylist = useCallback(async () => {
    if (!selectedPlaylist) return;
    // FASE 4: hapus tetap lewat ConfirmDialog (destruktif tidak boleh
    // toast saja) — toast ini hanya umpan balik SESUDAH konfirmasi.
    // N7: deletePlaylist kini melempar bila tulis DB gagal — jangan tutup
    // detail + jangan toast "dihapus" saat playlist sebenarnya masih ada.
    const name = selectedPlaylist.name;
    try {
      await deletePlaylist(selectedPlaylist.id);
    } catch (error) {
      console.error("[Library] Gagal menghapus playlist:", error);
      showToast("Gagal menghapus playlist. Coba lagi.", "error");
      return;
    }
    setSelectedPlaylist(null);
    setShowDeleteDialog(false);
    showToast(`Playlist "${name}" dihapus.`, "info");
  }, [selectedPlaylist, deletePlaylist, showToast]);

  // Item CRUD playlist di detail view (pola yang sama dengan layar drawer
  // Playlist): hapus lagu dari playlist — LANGSUNG + toast, tanpa dialog
  // konfirmasi. Lagunya tetap ada di Library, jadi ini bukan destruktif
  // permanen (aturan Fase 2: dialog hanya untuk destruktif). "Lagu
  // Disukai" bukan playlist DB — tidak ada hapus item di sana (onRemove
  // tidak diteruskan, lihat renderPlaylistSongItem).
  const handleRemoveSong = useCallback(
    async (song: Song) => {
      if (!selectedPlaylist || isReadOnlyPlaylistId(selectedPlaylist.id))
        return;
      // N7: removeFromPlaylist kini melempar bila tulis DB gagal.
      try {
        await removeFromPlaylist(selectedPlaylist.id, song.id);
      } catch (error) {
        console.error("[Library] Gagal menghapus lagu dari playlist:", error);
        showToast("Gagal menghapus lagu dari playlist.", "error");
        return;
      }
      showToast(`"${song.title}" dihapus dari playlist.`, "info");
    },
    [selectedPlaylist, removeFromPlaylist, showToast],
  );

  // Item CRUD playlist di detail view (entry B1): tiap lagu yang ditekan
  // di modal langsung ditambahkan + toast; modal tetap terbuka sampai
  // "Selesai" supaya bisa tambah beberapa lagu sekaligus. Hook me-reload
  // daftar setelah tulis, jadi barisnya langsung berubah jadi centang.
  const handleAddSong = useCallback(
    async (song: Song) => {
      if (!selectedPlaylist || isReadOnlyPlaylistId(selectedPlaylist.id))
        return;
      // N7: addToPlaylist kini melempar bila tulis DB gagal.
      try {
        await addToPlaylist(selectedPlaylist.id, [song]);
      } catch (error) {
        console.error("[Library] Gagal menambah lagu ke playlist:", error);
        showToast("Gagal menambah lagu ke playlist.", "error");
        return;
      }
      showToast(`"${song.title}" ditambahkan ke playlist.`, "success");
    },
    [selectedPlaylist, addToPlaylist, showToast],
  );

  return {
    selectedPlaylist,
    setSelectedPlaylist,
    showCreateModal,
    setShowCreateModal,
    showDeleteDialog,
    setShowDeleteDialog,
    showAddModal,
    setShowAddModal,
    smartSongs,
    smartLoading,
    playlistItems,
    smartItems,
    selectedFull,
    selectedSongs,
    selectedDuration,
    handleCreatePlaylist,
    handleCreatePlaylistSubmit,
    handleImportM3U,
    handlePlaylistPress,
    handleDeletePlaylist,
    handleConfirmDeletePlaylist,
    handleRemoveSong,
    handleAddSong,
  };
}
