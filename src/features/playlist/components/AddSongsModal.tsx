// src/features/playlist/components/AddSongsModal.tsx
//
// Modal pilih lagu untuk ditambahkan ke playlist (item CRUD, entry B1).
//
// Pola mengikuti CreatePlaylistModal (Modal RN + overlay + SectionCard
// dari buildDialogStyles). Tiap lagu yang ditekan langsung ditambahkan
// lewat onAdd + toast di pemanggil; modal tetap terbuka sampai tombol
// "Selesai" supaya bisa tambah beberapa lagu sekaligus. Lagu yang sudah
// ada di playlist tampil bertanda centang dan tidak bisa ditekan lagi.
//
// Daftar lagu dibaca dari useLibraryStore (tracks ter-persist di
// AsyncStorage, jadi tersedia walau tab Library belum dibuka sesi ini).
// MediaTrack dipakai sebagai Song di sini: modal hanya membaca
// id/title/artist/album/duration, semua ada di kedua tipe.
import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { Music2 } from "lucide-react-native";

import { useTheme } from "@/shared/context/ThemeContext";
import { useThemedStyles } from "@/shared/hooks/useThemedStyles";
import { buildDialogStyles } from "@/shared/utils/uiStyles";
import { SectionCard } from "@/shared/components/ui/SectionCard";
import { PristineButton } from "@/shared/components/ui/PristineButton";
import { SearchInput } from "@/shared/components/ui/SearchInput";
import { ScreenList } from "@/shared/components/ui/ScreenList";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import { filterSongsByQuery } from "@/features/playlist/utils/filterSongs";
import type { Song } from "@/shared/types/audio";
import { SongRow } from "@/features/library/components/SongRow";
import type { Theme } from "@/shared/constants/themes/types";

interface AddSongsModalProps {
  visible: boolean;
  playlistName: string;
  /** Id lagu yang sudah ada di playlist — tampil centang, tidak bisa ditekan. */
  existingSongIds: string[];
  /** Dipanggil tiap lagu ditekan (sudah termasuk toast di pemanggil). */
  onAdd: (song: Song) => void;
  onClose: () => void;
}

// Per-node render (2026-11-22): memo — pemanggil (playlist.tsx) sudah
// menstabilkan onAdd/onClose, jadi modal tidak ikut render ulang layar.
// (Tanpa memo + callback stabil, tiap render induk membangunkan modal.)
export const AddSongsModal: React.FC<AddSongsModalProps> = memo(({
  visible,
  playlistName,
  existingSongIds,
  onAdd,
  onClose,
}) => {
  const { theme } = useTheme();
  const { colors } = theme;
  const dialogStyles = useThemedStyles(
    useCallback((t: Theme) => buildDialogStyles(t), []),
  );

  const tracks = useLibraryStore((s) => s.tracks) as unknown as Song[];
  const [query, setQuery] = useState("");

  // Reset pencarian setiap kali modal dibuka — query dari pemakaian
  // sebelumnya tidak boleh terbawa (pola yang sama dengan
  // CreatePlaylistModal).
  useEffect(() => {
    if (visible) setQuery("");
  }, [visible]);

  const existingIds = useMemo(
    () => new Set(existingSongIds),
    [existingSongIds],
  );
  const filtered = useMemo(
    () => filterSongsByQuery(tracks, query),
    [tracks, query],
  );

  // LIST-6: baris picker kini SongRow (variant picker) — dulu
  // PickerSongRow TANPA memo; onAdd stabil dari pemanggil (PlaylistTab
  // meneruskan handleAddSong langsung, bukan arrow inline).
  const renderPickerItem = useCallback(
    ({ item }: { item: Song }) => (
      <SongRow
        item={item}
        variant="picker"
        isNowPlaying={false}
        isFavorite={false}
        colors={colors}
        onPress={onAdd}
        added={existingIds.has(item.id)}
      />
    ),
    [onAdd, existingIds, colors],
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={dialogStyles.overlay}>
        <SectionCard
          style={{
            borderRadius: theme.radius.lg,
            gap: theme.spacing.md,
            // Tinggi TERIKAT (bukan hanya maxHeight): dengan maxHeight
            // saja kartu auto-height mengikuti isi, FlashList di dalam
            // mengukur seluruh daftar, lalu barisnya meluber keluar
            // kartu (overflow visible) menimpa screen di belakang —
            // bug screenshot 2026-12-03. height 85% + overflow hidden
            // memaksa list scroll di dalam kartu; Selesai tetap terlihat.
            height: "85%",
            maxHeight: "85%",
            overflow: "hidden",
          }}
        >
          <Text style={dialogStyles.title}>Tambah Lagu</Text>
          <Text style={dialogStyles.message}>Ke "{playlistName}"</Text>

          <SearchInput
            value={query}
            onChangeText={setQuery}
            placeholder="Cari lagu, artis, album..."
          />

          <View style={styles.listWrap}>
            <ScreenList
              data={filtered}
              keyExtractor={(item) => item.id}
              renderItem={renderPickerItem}
              ListEmptyComponent={
                <EmptyState
                  title={
                    tracks.length === 0
                      ? "Belum ada lagu di library."
                      : "Tidak ada lagu yang cocok."
                  }
                  icon={<Music2 size={40} color={colors.text.tertiary} />}
                />
              }
            />
          </View>

          <PristineButton
            label="Selesai"
            variant="secondary"
            fullWidth
            onPress={onClose}
            surface={theme.colors.background.elevated}
          />
        </SectionCard>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  // Daftar mengisi sisa kartu yang tingginya terikat 85% overlay dan
  // men-scroll di dalamnya. minHeight 0 (bukan 320) supaya wrapper
  // boleh menyusut di layar pendek; overflow hidden memotong baris
  // yang sedang di-recycle FlashList agar tidak tembus keluar kartu.
  listWrap: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },
});
