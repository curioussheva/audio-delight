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
// Daftar lagu dibaca dari DB (search multi-term + pagination SQL),
// bukan halaman tracks termuat — lagu di luar 1000 pertama bisa
// dicari/ditambahkan. Halaman 100 lagu, halaman berikut dimuat saat
// mendekati ujung daftar.
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, StyleSheet, Text, View } from "react-native";
import { Music2 } from "lucide-react-native";

import { useTheme } from "@/shared/context/ThemeContext";
import { useThemedStyles } from "@/shared/hooks/useThemedStyles";
import { buildDialogStyles } from "@/shared/utils/uiStyles";
import { SectionCard } from "@/shared/components/ui/SectionCard";
import { PristineButton } from "@/shared/components/ui/PristineButton";
import { SearchInput } from "@/shared/components/ui/SearchInput";
import { ScreenList } from "@/shared/components/ui/ScreenList";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { LibraryScanner } from "@/features/library/api/scanner";
import { ErrorState } from "@/shared/components/ui/ErrorState";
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

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [songs, setSongs] = useState<Song[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const loadingRef = useRef(false);
  const debouncedQueryRef = useRef(debouncedQuery);
  debouncedQueryRef.current = debouncedQuery;
  const PAGE_SIZE = 100;

  // Reset pencarian setiap kali modal dibuka — query dari pemakaian
  // sebelumnya tidak boleh terbawa (pola yang sama dengan
  // CreatePlaylistModal).
  useEffect(() => {
    if (visible) {
      setQuery("");
      setDebouncedQuery("");
    }
  }, [visible]);

  // Debounce 250 ms — tiap ketikan tidak memicu query SQL.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  // Halaman pertama dari DB setiap modal dibuka / query berubah.
  // Search multi-term definisi yang sama dengan tab Library
  // (getLibrarySongs searchField "all").
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    loadingRef.current = true;
    setLoading(true);
    LibraryScanner.getLibrarySongs({
      searchQuery: debouncedQuery,
      searchField: "all",
      limit: PAGE_SIZE,
      offset: 0,
    })
      .then((rows) => {
        if (cancelled) return;
        setSongs(rows);
        setHasMore(rows.length === PAGE_SIZE);
        setError(null);
        setLoading(false);
        loadingRef.current = false;
      })
      .catch((e: any) => {
        if (cancelled) return;
        setError(e?.message ?? "Gagal memuat lagu");
        setLoading(false);
        loadingRef.current = false;
      });
    return () => {
      cancelled = true;
      loadingRef.current = false;
    };
  }, [visible, debouncedQuery, retryTick]);

  const loadMore = useCallback(() => {
    if (!visible || !hasMore || loadingRef.current) return;
    const queryAtStart = debouncedQuery;
    loadingRef.current = true;
    setLoading(true);
    LibraryScanner.getLibrarySongs({
      searchQuery: queryAtStart,
      searchField: "all",
      limit: PAGE_SIZE,
      offset: songs.length,
    })
      .then((rows) => {
        if (debouncedQueryRef.current !== queryAtStart) return;
        setSongs((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...rows.filter((x) => !seen.has(x.id))];
        });
        setHasMore(rows.length === PAGE_SIZE);
        setError(null);
      })
      .catch((e: any) => {
        setError(e?.message ?? "Gagal memuat lagu");
      })
      .finally(() => {
        setLoading(false);
        loadingRef.current = false;
      });
  }, [visible, hasMore, debouncedQuery, songs.length]);

  const existingIds = useMemo(
    () => new Set(existingSongIds),
    [existingSongIds],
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
            {loading && songs.length === 0 ? (
              <View style={styles.stateCenter}>
                <ActivityIndicator size="large" color={colors.primary[500]} />
                <Text style={{ color: colors.text.secondary }}>
                  Memuat lagu…
                </Text>
              </View>
            ) : error && songs.length === 0 ? (
              <ErrorState
                title="Gagal memuat lagu"
                message={error}
                actionLabel="Coba lagi"
                onActionPress={() => setRetryTick((v) => v + 1)}
              />
            ) : (
              <ScreenList
                data={songs}
                keyExtractor={(item) => item.id}
                renderItem={renderPickerItem}
                onEndReached={loadMore}
                onEndReachedThreshold={0.5}
                ListEmptyComponent={
                  <EmptyState
                    title={
                      debouncedQuery
                        ? "Tidak ada lagu yang cocok."
                        : "Belum ada lagu di library."
                    }
                    icon={<Music2 size={40} color={colors.text.tertiary} />}
                  />
                }
              />
            )}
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
  stateCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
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
