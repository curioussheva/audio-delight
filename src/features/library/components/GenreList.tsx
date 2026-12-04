// src/features/library/components/GenreList.tsx
import React, { memo, useState, useMemo, useCallback } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
  ActivityIndicator,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import { useTheme } from "@/shared/context/ThemeContext";
import { pickReadable, AA_NORMAL } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import type { Song } from "@/shared/types/audio";
import { SongRow } from "@/features/library/components/SongRow";
import { useStableQueuePress } from "@/features/library/hooks/useStableQueuePress";
import { ScreenList } from "@/shared/components/ui/ScreenList";
import { formatTime } from "@/shared/utils/time";
import {
  LibraryScanner,
  type LibraryGenreSummary,
  type LibraryGroupFilter,
} from "@/features/library/api/scanner";
import {
  useLibraryDbQuery,
  useLibraryRefreshSource,
} from "@/features/library/hooks/useLibraryDbQuery";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { ErrorState } from "@/shared/components/ui/ErrorState";

// ── Types ──────────────────────────────────────────────────────────────────────
// Item genre = ringkasan SQL seluruh DB (nama ternormalisasi:
// kosong/spasi = "Unknown Genre", literal "Unknown" grup terpisah).
type GenreItem = LibraryGenreSummary;

interface GenreListProps {
  searchQuery?: string;
  filterType?: LibraryGroupFilter;
  currentTrackId?: string;
  favoriteIds?: Set<string>;
  onSongPress: (track: Song, queue: Song[]) => void;
  onToggleFavorite?: (id: string) => void;
}

// Konstanta level modul untuk default favoriteIds — `new Set()` di
// default param membuat identitas Set baru tiap pemanggilan tanpa
// argumen, menggagalkan memo default GenreList + renderItem.
const EMPTY_FAVORITE_IDS: Set<string> = new Set();

// ── Color helper ──────────────────────────────────────────────────────────────
// U-P2-04: palet genre diukur kontrasnya (rumus contrastRatio repo) —
// ikon 22px di atas tinted-bg (warna + alpha 0x20) harus ≥3,0 (ambang
// grafis) di KEDUA tema brand. Palet 500 lama gagal di Porcelain
// (#eab308 1,64:1, #22c55e 1,89:1, #06b6d4 2,00:1, dst.); shade yang
// dipakai di bawah ini terukur 2,98–4,80 di Porcelain dan 2,98–3,76
// di Noir (teal #0f766e 2,98 di Noir — dalam pembulatan 3,0).
const GENRE_COLORS = [
  { bg: "#6366f120", icon: "#6366f1" },
  { bg: "#8b5cf620", icon: "#8b5cf6" },
  { bg: "#db277720", icon: "#db2777" },
  { bg: "#e11d4820", icon: "#e11d48" },
  { bg: "#c2410c20", icon: "#c2410c" },
  { bg: "#a1620720", icon: "#a16207" },
  { bg: "#15803d20", icon: "#15803d" },
  { bg: "#0f766e20", icon: "#0f766e" },
  { bg: "#2563eb20", icon: "#2563eb" },
  { bg: "#0e749020", icon: "#0e7490" },
];

const genreColor = (name: string) => {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return GENRE_COLORS[Math.abs(hash) % GENRE_COLORS.length];
};

// ── GenreRow ──────────────────────────────────────────────────────────────────
const GenreRow = memo(
  ({
    item,
    onPress,
    colors,
    spacing,
  }: {
    item: GenreItem;
    onPress: (item: GenreItem) => void;
    colors: any;
    spacing: any;
  }) => {
    const color = useMemo(() => genreColor(item.name), [item.name]);

    const handlePress = useCallback(() => {
      if (Platform.OS !== "web")
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      onPress(item);
    }, [item, onPress]);

    return (
      <TouchableOpacity
        onPress={handlePress}
        activeOpacity={0.6}
        style={[styles.row, { paddingHorizontal: spacing.md }]}
      >
        <View style={[styles.iconBox, { backgroundColor: color.bg }]}>
          <Ionicons name="musical-notes" size={22} color={color.icon} />
        </View>
        <View style={styles.info}>
          <Text
            style={[styles.name, { color: colors.text.primary }]}
            numberOfLines={1}
          >
            {item.name}
          </Text>
          <Text style={[styles.meta, { color: colors.text.secondary }]}>
            {item.count} lagu
          </Text>
        </View>
        <Ionicons
          name="chevron-forward"
          size={16}
          color={colors.text.disabled}
        />
      </TouchableOpacity>
    );
  },
  (prev, next) =>
    prev.item.name === next.item.name &&
    prev.item.count === next.item.count &&
    prev.colors === next.colors,
);

// ── GenreDetailHeader ─────────────────────────────────────────────────────────
const GenreDetailHeader = memo(
  ({
    genre,
    songCount,
    totalDuration,
    color,
    onBack,
    onPlayAll,
    colors,
    spacing,
  }: {
    genre: GenreItem;
    songCount: number;
    totalDuration: number;
    color: { bg: string; icon: string };
    onBack: () => void;
    onPlayAll: () => void;
    colors: any;
    spacing: any;
  }) => {
    // Teks/ikon di atas tombol primary[500] — dipilih dari luminansi primary
    // (putih 2,24:1 di Noir, hitam 9,37:1), bukan hardcoded "#fff".
    const onPrimary =
      pickReadable(["#FFFFFF", "#000000"], colors.primary[500], AA_NORMAL) ??
      "#FFFFFF";

    return (
    <View style={{ backgroundColor: colors.background.secondary }}>
      <TouchableOpacity
        onPress={onBack}
        style={[
          styles.backRow,
          { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
        ]}
      >
        <Ionicons name="chevron-back" size={18} color={colors.primary[500]} />
        <Text style={[styles.backLabel, { color: colors.primary[500] }]}>
          Genres
        </Text>
      </TouchableOpacity>

      <View
        style={[
          styles.detailHeader,
          { paddingHorizontal: spacing.md, paddingBottom: spacing.md },
        ]}
      >
        <View style={[styles.detailIconBox, { backgroundColor: color.bg }]}>
          <Ionicons name="musical-notes" size={44} color={color.icon} />
        </View>
        <View style={styles.detailInfo}>
          <Text
            style={[styles.detailName, { color: colors.text.primary }]}
            numberOfLines={2}
          >
            {genre.name}
          </Text>
          <Text style={[styles.detailMeta, { color: colors.text.disabled }]}>
            {songCount} lagu · {formatTime(totalDuration)}
          </Text>
        </View>
      </View>

      <TouchableOpacity
        onPress={onPlayAll}
        style={[
          styles.playAllBtn,
          {
            backgroundColor: colors.primary[500],
            marginHorizontal: spacing.md,
            marginBottom: spacing.md,
          },
        ]}
      >
        <Ionicons name="play" size={16} color={onPrimary} />
        <Text style={[styles.playAllLabel, { color: onPrimary }]}>
          Putar Semua
        </Text>
      </TouchableOpacity>

      <View
        style={[
          styles.divider,
          { backgroundColor: colors.background.tertiary },
        ]}
      />
    </View>
    );
  },
);

// memo (audit Library 2026-11-22): komparator default cukup — props
// dari library.tsx stabil (array useMemo + primitif + useCallback +
// Set favorit useMemo), `colors` dari useTheme() internal (objek tema
// statis ALL_THEMES). Baris lagu sudah dilindungi komparator referensi
// (SongRow) — memo ini melindungi komponen utamanya saat ganti
// lagu. Tanpa memo, tiap ganti lagu ikut me-render ulang daftar.
export const GenreList = memo(function GenreList({
  searchQuery = "",
  filterType = "all",
  currentTrackId,
  favoriteIds = EMPTY_FAVORITE_IDS,
  onSongPress,
  onToggleFavorite,
}: GenreListProps) {
  const { theme } = useTheme();
  const { colors, spacing } = theme;

  const [selectedGenre, setSelectedGenre] = useState<GenreItem | null>(null);

  // Summary + detail SQL seluruh DB (pola Folder/Formats) dengan
  // ekspresi nama yang sama persis — detail "Unknown Genre" berisi
  // lagu genre kosong/spasi (dulu detail mencari "Unknown" sehingga
  // kosong), dan count daftar sama dengan isi detail.
  const refreshSource = useLibraryRefreshSource();
  const {
    data: genres,
    loading: genresLoading,
    error: genresError,
    retry: retryGenres,
  } = useLibraryDbQuery(
    () =>
      LibraryScanner.getLibraryGenres({
        searchQuery,
        filterBy: filterType,
      }),
    [searchQuery, filterType, refreshSource],
    [] as GenreItem[],
  );
  const selectedName = selectedGenre?.name;
  const {
    data: filteredSongs,
    loading: detailLoading,
    error: detailError,
    retry: retryDetail,
  } = useLibraryDbQuery(
    selectedName
      ? () =>
          LibraryScanner.getLibraryGenreSongs(selectedName, {
            searchQuery,
            filterBy: filterType,
          })
      : null,
    [selectedName, searchQuery, filterType, refreshSource],
    [] as Song[],
  );

  const totalDuration = useMemo(
    () => filteredSongs.reduce((acc, t) => acc + (t.duration || 0), 0),
    [filteredSongs],
  );

  const selectedColor = useMemo(
    () => (selectedGenre ? genreColor(selectedGenre.name) : GENRE_COLORS[0]),
    [selectedGenre],
  );

  const handleGenrePress = useCallback(
    (genre: GenreItem) => setSelectedGenre(genre),
    [],
  );
  const handleBack = useCallback(() => setSelectedGenre(null), []);
  const handlePlayAll = useCallback(() => {
    if (filteredSongs.length > 0) onSongPress(filteredSongs[0], filteredSongs);
  }, [filteredSongs, onSongPress]);
  // LIST-7: onPress stabil via ref (useStableQueuePress) — pola lama
  // `useCallback((t) => onSongPress(t, filteredSongs),
  // [filteredSongs, onSongPress])` + arrow renderItem menutup antrean
  // saat itu; komparator GenreSongRow mengabaikan onPress, jadi antrean
  // detail bisa basi dengan mekanisme IDENTIK LIST-1.
  const handleSongPress = useStableQueuePress(onSongPress, filteredSongs);

  // LIST-5: long-press → Song Detail — dulu useRouter + haptics di
  // dalam GenreSongRow (per baris); sekarang satu handler stabil dari
  // induk, diteruskan ke SongRow.
  const router = useRouter();
  const handleSongLongPress = useCallback(
    (track: Song) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({ pathname: "/song/[id]", params: { id: track.id } });
    },
    [router],
  );

  // LIST-6/7: baris lagu detail kini SongRow (variant genre) — onPress
  // stabil dari hook + long-press dari induk, diteruskan langsung
  // (tanpa arrow inline) supaya komparator referensi SongRow hidup.
  const renderGenreSongItem = useCallback(
    ({ item }: { item: Song }) => (
      <SongRow
        item={item}
        variant="genre"
        isNowPlaying={item.id === currentTrackId}
        isFavorite={favoriteIds.has(item.id)}
        colors={colors}
        onPress={handleSongPress}
        onLongPress={handleSongLongPress}
        onToggleFavorite={onToggleFavorite}
      />
    ),
    [
      currentTrackId,
      favoriteIds,
      colors,
      handleSongPress,
      handleSongLongPress,
      onToggleFavorite,
    ],
  );

  const renderGenreRow = useCallback(
    ({ item }: { item: GenreItem }) => (
      <GenreRow
        item={item}
        onPress={handleGenrePress}
        colors={colors}
        spacing={spacing}
      />
    ),
    [handleGenrePress, colors, spacing],
  );

  // ── Genre list ────────────────────────────────────────────────────────────────
  if (!selectedGenre) {
    if (genresLoading && genres.length === 0) {
      return (
        <View style={styles.stateCenter}>
          <ActivityIndicator size="large" color={colors.primary[500]} />
          <Text style={[styles.stateText, { color: colors.text.secondary }]}>
            Memuat genre…
          </Text>
        </View>
      );
    }
    if (genresError && genres.length === 0) {
      return (
        <ErrorState
          title="Gagal memuat genre"
          message={genresError}
          actionLabel="Coba lagi"
          onActionPress={retryGenres}
        />
      );
    }
    if (!genresLoading && genres.length === 0) {
      return (
        <EmptyState
          title="Tidak ada genre"
          message="Tidak ada lagu yang cocok dengan pencarian atau filter aktif."
          icon={
            <Ionicons
              name="grid-outline"
              size={52}
              color={colors.text.disabled}
            />
          }
        />
      );
    }

    return (
      <ScreenList
        key="genre-list"
        data={genres}
        keyExtractor={(item) => item.name}
        renderItem={renderGenreRow}
        contentContainerStyle={{
          paddingVertical: spacing.xs,
          paddingBottom: 120,
        }}
        showsVerticalScrollIndicator={false}
        ItemSeparatorComponent={() => (
          <View
            style={[
              styles.separator,
              { backgroundColor: colors.background.tertiary, marginLeft: 72 },
            ]}
          />
        )}
      />
    );
  }

  // ── Genre detail ──────────────────────────────────────────────────────────────
  // LIST-9: daftar detail kini ScreenList (flash-list) — prop
  // FlatList-only initialNumToRender/maxToRenderPerBatch/windowSize/
  // removeClippedSubviews dibuang; FlashList v2 mengatur windowing
  // sendiri (tidak ada estimatedItemSize).
  // Header detail (termasuk tombol kembali) tetap tampil selama
  // loading/galat/kosong — user tidak terjebak di detail.
  const detailBackRow = (
    <TouchableOpacity
      onPress={handleBack}
      style={[
        styles.backRow,
        { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
      ]}
    >
      <Ionicons name="chevron-back" size={18} color={colors.primary[500]} />
      <Text style={[styles.backLabel, { color: colors.primary[500] }]}>
        Genres
      </Text>
    </TouchableOpacity>
  );
  if (detailLoading && filteredSongs.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        {detailBackRow}
        <View style={styles.stateCenter}>
        <ActivityIndicator size="large" color={colors.primary[500]} />
          <Text style={[styles.stateText, { color: colors.text.secondary }]}>
            Memuat lagu…
          </Text>
        </View>
      </View>
    );
  }
  if (detailError && filteredSongs.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        {detailBackRow}
        <ErrorState
          title="Gagal memuat lagu genre"
          message={detailError}
          actionLabel="Coba lagi"
          onActionPress={retryDetail}
        />
      </View>
    );
  }
  if (!detailLoading && filteredSongs.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        {detailBackRow}
        <EmptyState
          title="Tidak ada lagu"
          message="Tidak ada lagu yang cocok dengan pencarian atau filter aktif."
        />
      </View>
    );
  }
  return (
    <ScreenList
      key="genre-detail"
      data={filteredSongs}
      keyExtractor={(item) => item.id}
      ListHeaderComponent={
        <GenreDetailHeader
          genre={selectedGenre}
          songCount={filteredSongs.length}
          totalDuration={totalDuration}
          color={selectedColor}
          onBack={handleBack}
          onPlayAll={handlePlayAll}
          colors={colors}
          spacing={spacing}
        />
      }
      renderItem={renderGenreSongItem}
      extraData={currentTrackId}
      contentContainerStyle={{ paddingBottom: 120 }}
      showsVerticalScrollIndicator={false}
    />
  );
});

// ── Styles ────────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", height: 64, gap: 14 },
  iconBox: {
    width: 46,
    height: 46,
    borderRadius: BASE_RADIUS.md,
    justifyContent: "center",
    alignItems: "center",
    flexShrink: 0,
  },
  info: { flex: 1 },
  name: { fontSize: 15, fontFamily: FONT_FAMILY.semiBold, marginBottom: 2 },
  meta: { fontSize: 12, fontFamily: FONT_FAMILY.regular },
  separator: { height: StyleSheet.hairlineWidth },
  stateCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  stateText: { fontSize: 14, fontFamily: FONT_FAMILY.regular },
  backRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  backLabel: { fontSize: 14, fontFamily: FONT_FAMILY.semiBold },
  detailHeader: { flexDirection: "row", gap: 16, alignItems: "center" },
  detailIconBox: {
    width: 88,
    height: 88,
    borderRadius: BASE_RADIUS.xl,
    justifyContent: "center",
    alignItems: "center",
    flexShrink: 0,
  },
  detailInfo: { flex: 1, gap: 6 },
  detailName: { fontSize: 20, fontFamily: FONT_FAMILY.displayBold, lineHeight: 28 },
  detailMeta: { fontSize: 13, fontFamily: FONT_FAMILY.regular },
  playAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: BASE_RADIUS.sm,
  },
  // U-P2-04: tanpa `color` — warna teks selalu di-overide inline dengan
  // onPrimary (pickReadable atas primary[500]) di pemakaian style ini.
  playAllLabel: { fontFamily: FONT_FAMILY.bold, fontSize: 14 },
  divider: { height: 1 },
});
