/**
 * LIB-55: tab playlist LibraryScreen — detail view + daftar playlist +
 * ketiga modal (buat / hapus / tambah lagu). Diekstrak dari
 * `src/app/(drawer)/(tabs)/library.tsx` (renderContent cabang detail
 * + case "playlist" + modal di return utama).
 *
 * Pindah verbatim: FlashList detail tetap mentah di sini (migrasinya
 * ke ScreenList dilakukan di item 16, LIST-6/7/8/9 — bukan di sini).
 * Ketiga modal merender RN `<Modal>` (portal) sehingga aman dipindah
 * dari return utama layar ke dalam komponen ini. Style detail
 * (detailHeader/backBtn/detailTitleWrap/detailTitle/detailSubtitle/
 * center) disalin dari createStyles library.tsx — `s.center` asli
 * tetap di sana (dipakai cabang loading/galat layar).
 */
import React from "react";
import { View, Text, StyleSheet, TouchableOpacity } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { ChevronLeft, Music2, Plus, Trash2 } from "lucide-react-native";
import { useTheme } from "@/shared/context/ThemeContext";
import { FONT_FAMILY } from "@/shared/constants/themes/base";
import { ScreenLoading } from "@/shared/components/ui/ScreenLoading";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { ConfirmDialog } from "@/shared/components/ui/ConfirmDialog";
import { PlaylistList } from "@/features/library/components/PlaylistList";
import { CreatePlaylistModal } from "@/features/playlist/components/CreatePlaylistModal";
import { AddSongsModal } from "@/features/playlist/components/AddSongsModal";
import { formatTime } from "@/shared/utils/time";
import { noteFlingStart, noteFlingEnd } from "@/features/library/api/flingDiag";
import type { Song } from "@/shared/types/audio";
import { isSmartPlaylistId } from "@/features/playlist/utils/smartPlaylists";
import {
  isReadOnlyPlaylistId,
  type UsePlaylistTabResult,
} from "@/features/library/hooks/usePlaylistTab";

const songKeyExtractor = (item: Song) => item.id;

export interface PlaylistTabProps {
  /** Hasil `usePlaylistTab` (state + memo + handler). */
  tab: UsePlaylistTabResult;
  /** Jumlah favorit (dari useFavorites) — diteruskan ke PlaylistList. */
  favoriteCount: number;
  /** renderItem baris lagu detail (dari layar — pakai SongListItem + onPress stabil LIST-1). */
  renderSongItem: (props: { item: Song }) => React.ReactElement;
  /** contentContainerStyle daftar (padding bawah floating player). */
  listContentStyle: { paddingBottom: number; paddingHorizontal: number };
  /** Lagu yang sedang diputar — extraData FlashList detail. */
  currentSongId: string | null | undefined;
  /** drawDistance FlashList (LIBRARY_DRAW_DISTANCE_DP dari layar). */
  drawDistance: number;
}

export function PlaylistTab({
  tab,
  favoriteCount,
  renderSongItem,
  listContentStyle,
  currentSongId,
  drawDistance,
}: PlaylistTabProps) {
  const { theme } = useTheme();
  const { colors } = theme;
  const {
    selectedPlaylist,
    selectedSongs,
    selectedDuration,
    selectedFull,
    smartLoading,
  } = tab;

  return (
    <>
      {selectedPlaylist ? (
        // F: detail playlist — tap row playlist di tab playlist membuka
        // daftar lagunya di dalam tab (pola yang sama dengan layar drawer
        // Playlist); "favorites" menampilkan lagu favorit.
        <View style={{ flex: 1 }}>
          <View style={s.detailHeader}>
            <TouchableOpacity
              onPress={() => tab.setSelectedPlaylist(null)}
              style={s.backBtn}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Kembali ke daftar playlist"
            >
              <ChevronLeft size={28} color={colors.text.primary} />
            </TouchableOpacity>
            <View style={s.detailTitleWrap}>
              <Text
                style={[s.detailTitle, { color: colors.text.primary }]}
                numberOfLines={1}
              >
                {selectedPlaylist.name}
              </Text>
              <Text
                style={[s.detailSubtitle, { color: colors.text.secondary }]}
              >
                {selectedSongs.length} track
                {selectedDuration
                  ? ` • ${formatTime(selectedDuration)}`
                  : ""}
                {selectedPlaylist &&
                isSmartPlaylistId(selectedPlaylist.id)
                  ? " • Otomatis"
                  : ""}
              </Text>
            </View>
            {/* Ronde 9 (fix 3): sembunyikan tombol hapus untuk
                "Lagu Disukai" — pola yang sama dengan layar drawer
                Playlist. Tombol "+" (tambah lagu, entry B1) ikut
                disembunyikan: "Lagu Disukai" bukan playlist DB.
                Smart playlist ikut disembunyikan (virtual, read-only). */}
            {!isReadOnlyPlaylistId(selectedPlaylist.id) && (
              <>
                <TouchableOpacity
                  onPress={() => tab.setShowAddModal(true)}
                  style={s.backBtn}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Tambah lagu ke playlist"
                >
                  <Plus size={22} color={colors.text.primary} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={tab.handleDeletePlaylist}
                  style={s.backBtn}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Hapus playlist"
                >
                  <Trash2 size={20} color={colors.status.error} />
                </TouchableOpacity>
              </>
            )}
          </View>

          {selectedPlaylist &&
          isSmartPlaylistId(selectedPlaylist.id) &&
          smartLoading ? (
            <View style={s.center}>
              <ScreenLoading message="Memuat playlist otomatis..." />
            </View>
          ) : selectedSongs.length === 0 ? (
            <View style={s.center}>
              <EmptyState
                title="Belum ada lagu di playlist ini."
                icon={<Music2 size={40} color={colors.text.tertiary} />}
              />
            </View>
          ) : (
            <FlashList
              data={selectedSongs}
              keyExtractor={songKeyExtractor}
              contentContainerStyle={listContentStyle}
              renderItem={renderSongItem}
              extraData={currentSongId}
              // Fling-blank fix: buffer render tiap sisi viewport
              // (lihat LIBRARY_DRAW_DISTANCE_DP).
              drawDistance={drawDistance}
              // [FLING] diagnostik sementara (drawDistance 100): satu
              // baris per fling (mulai/selesai momentum), bukan per scroll.
              onMomentumScrollBegin={(e) =>
                noteFlingStart("playlist", e.nativeEvent.contentOffset.y)
              }
              onMomentumScrollEnd={(e) =>
                noteFlingEnd("playlist", e.nativeEvent.contentOffset.y)
              }
            />
          )}
        </View>
      ) : (
        <PlaylistList
          playlists={tab.playlistItems}
          smartPlaylists={tab.smartItems}
          // FAV-3: favoriteIds SUDAH diturunkan dari tracks (useFavorites)
          // — panjangnya identik dengan tracks.filter(isFavorite).length,
          // jadi ini murni hemat O(n)→O(1) per render, BUKAN hitungan
          // yang lebih benar: favorit di luar halaman termuat tetap
          // tidak terhitung (itu butuh COUNT dari DB, di luar butir ini).
          favoriteCount={favoriteCount}
          onPlaylistPress={tab.handlePlaylistPress}
          onCreateNew={tab.handleCreatePlaylist}
          onImportM3U={tab.handleImportM3U}
        />
      )}

      {/* B2 (ronde 9): dialog buat playlist lintas-platform. */}
      <CreatePlaylistModal
        visible={tab.showCreateModal}
        onClose={() => tab.setShowCreateModal(false)}
        onSubmit={tab.handleCreatePlaylistSubmit}
      />

      {/* Fase 3 Library: hapus playlist lewat ConfirmDialog. */}
      <ConfirmDialog
        visible={tab.showDeleteDialog}
        title="Hapus Playlist"
        message={
          selectedPlaylist
            ? `Hapus playlist "${selectedPlaylist.name}"?`
            : undefined
        }
        confirmLabel="Hapus"
        onConfirm={tab.handleConfirmDeletePlaylist}
        onCancel={() => tab.setShowDeleteDialog(false)}
      />

      {/* Item CRUD playlist di detail view (entry B1): modal pilih lagu
          dari Library — komponen yang sama dengan layar drawer Playlist. */}
      {selectedPlaylist && (
        <AddSongsModal
          visible={tab.showAddModal}
          playlistName={selectedPlaylist.name}
          existingSongIds={selectedFull?.songIds ?? []}
          onAdd={(song) => void tab.handleAddSong(song)}
          onClose={() => tab.setShowAddModal(false)}
        />
      )}
    </>
  );
}

const s = StyleSheet.create({
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
  },
  // F: header detail playlist (pola yang sama dengan layar drawer
  // Playlist) — tombol kembali + judul + hapus.
  detailHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingTop: 12,
    paddingBottom: 8,
  },
  backBtn: {
    padding: 8,
  },
  detailTitleWrap: {
    flex: 1,
    marginLeft: 4,
  },
  detailTitle: {
    fontSize: 20,
    // FASE 3 (1): judul detail playlist = heading display (Playfair),
    // peran h4 (20/28).
    fontFamily: FONT_FAMILY.displayBold,
    lineHeight: 28,
  },
  detailSubtitle: {
    fontSize: 13,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
  },
});
