// src/features/library/components/AlbumGrid.tsx
import React, { memo, useState, useMemo, useCallback, useEffect, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Dimensions,
  Platform,
  ActivityIndicator,
} from "react-native";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import { ChevronLeft, Play, Shuffle, Disc3 } from "lucide-react-native";

import { useTheme } from "@/shared/context/ThemeContext";
import { pickReadable, AA_NORMAL } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import type { Song } from "@/shared/types/audio";
import { formatTime } from "@/shared/utils/time";
import { AlphabetSlider } from "@/features/library/components/AlphabetSlider";
import { scrollToIndexWithFallback } from "@/features/library/utils/scrollToIndexFallback";
import { SongRow } from "@/features/library/components/SongRow";
import { useStableQueuePress } from "@/features/library/hooks/useStableQueuePress";
import {
  ScreenList,
  type ScrollableListHandle,
} from "@/shared/components/ui/ScreenList";
import {
  ALPHABET_MIN_ITEMS,
  buildAlphabetIndex,
  resolveLetterTarget,
} from "@/features/library/utils/alphabetIndex";
// SEL-2: kunci album (albumId/albumArtist) dari albumGrouping —
// kompilasi Various Artists satu tile. Grouping/count/detail kini
// SQL seluruh DB (LibraryScanner.getLibraryAlbums), bukan dari
// halaman tracks termuat; tipe Album tetap bentuk ringkasannya.
import type { Album } from "@/features/library/utils/albumGrouping";
import {
  LibraryScanner,
  type LibraryGroupFilter,
} from "@/features/library/api/scanner";
import {
  useLibraryDbQuery,
  useLibraryRefreshSource,
} from "@/features/library/hooks/useLibraryDbQuery";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { ErrorState } from "@/shared/components/ui/ErrorState";
// Log #29, item 4: AlbumGrid satu-satunya pemakai cover yang belum
// memakai negative cache URI artwork gagal (SongRow, Player,
// FloatingPlayer sudah) — URI mati yang sudah terbukti di daftar lagu
// dicoba lagi tiap tab Albums dibuka. Pola sama dengan ketiganya.
import {
  isFailedArtworkUri,
  markArtworkUriFailed,
} from "@/features/library/utils/failedArtworkUris";

const { width: SCREEN_WIDTH } = Dimensions.get("window");
const COLS = 2;
const H_PAD = 20;
const TILE_GAP = 16;
const TILE_SIZE = (SCREEN_WIDTH - H_PAD * 2 - TILE_GAP) / COLS;

// ─── Types ────────────────────────────────────────────────────────────────────

interface AlbumGridProps {
  searchQuery?: string;
  filterType?: LibraryGroupFilter;
  currentTrackId?: string;
  favoriteIds?: Set<string>;
  onSongPress: (track: Song, queue: Song[]) => void;
  onToggleFavorite?: (songId: string) => Promise<boolean> | void;
}

// Konstanta level modul untuk default favoriteIds (identitas stabil).
const EMPTY_FAVORITE_IDS: Set<string> = new Set();

// ─── Helpers ──────────────────────────────────────────────────────────────────

const shuffleArray = <T,>(arr: T[]): T[] => {
  const result = [...arr];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

// ─── AlbumTile ────────────────────────────────────────────────────────────────

const AlbumTile = memo(
  ({
    item,
    onPress,
    colors,
  }: {
    item: Album;
    onPress: (album: Album) => void;
    colors: any;
  }) => {
    const [imgError, setImgError] = useState(false);
    // LIST-3 (pola yang sama dengan ArtworkThumb): reset saat artwork
    // berubah — mis. enrichment mengganti artwork album — supaya satu
    // kegagalan lama tidak menahan placeholder selamanya. Grid kini
    // FlashList (ScreenList) yang mendaur ulang sel, jadi reset ini
    // juga menahan artwork basi dari sel daur ulang.
    useEffect(() => setImgError(false), [item.artwork]);
    const showImage =
      !!item.artwork && !imgError && !isFailedArtworkUri(item.artwork);

    const handlePress = useCallback(() => {
      if (Platform.OS !== "web")
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      onPress(item);
    }, [item, onPress]);

    return (
      <TouchableOpacity
        onPress={handlePress}
        activeOpacity={0.8}
        style={styles.tile}
      >
        <View
          style={[
            styles.artworkContainer,
            {
              backgroundColor: colors.background.secondary,
              // Fase 3 Library: hairline dari token (dulu putih 0.05).
              borderColor: colors.border.light,
            },
          ]}
        >
          {showImage ? (
            <Image
              source={{ uri: item.artwork! }}
              style={StyleSheet.absoluteFillObject}
              contentFit="cover"
              transition={250}
              cachePolicy="memory-disk"
              onError={() => {
                // Catat URI gagal ke negative cache (pola SongRow)
                // supaya tab/detail lain tidak mencoba lagi.
                markArtworkUriFailed(item.artwork);
                setImgError(true);
              }}
            />
          ) : (
            <Disc3
              size={TILE_SIZE * 0.38}
              color={colors.text.disabled}
              strokeWidth={1.1}
            />
          )}

          <View
            style={[
              styles.countBadge,
              { backgroundColor: colors.background.tertiary },
            ]}
          >
            <Text style={[styles.countText, { color: colors.text.secondary }]}>
              {item.count}
            </Text>
          </View>
        </View>

        <View style={styles.tileMeta}>
          <Text
            style={[styles.tileName, { color: colors.text.primary }]}
            numberOfLines={1}
          >
            {item.name}
          </Text>
          <Text
            style={[styles.tileArtist, { color: colors.text.secondary }]}
            numberOfLines={1}
          >
            {item.artist}
          </Text>
        </View>
      </TouchableOpacity>
    );
  },
);

// ─── AlbumGrid ────────────────────────────────────────────────────────────────

// memo (audit Library 2026-11-22): komparator default cukup — props
// dari library.tsx stabil (array useMemo + primitif + useCallback),
// dan `colors` BUKAN prop melainkan dari useTheme() internal (objek
// tema statis ALL_THEMES, identitas stabil sampai tema berganti).
// Tanpa memo, tiap ganti lagu (induk render ulang karena
// currentSongId) ikut me-render ulang grid + menghitung ulang `albums`.
export const AlbumGrid = memo(function AlbumGrid({
  searchQuery = "",
  filterType = "all",
  currentTrackId,
  favoriteIds = EMPTY_FAVORITE_IDS,
  onSongPress,
  onToggleFavorite,
}: AlbumGridProps) {
  const { theme } = useTheme();
  const { colors } = theme;

  // Teks/ikon di atas tombol primary[500] — dipilih dari luminansi primary
  // (putih 2,24:1 di Noir, hitam 9,37:1), bukan hardcoded "#fff".
  const onPrimary =
    pickReadable(["#FFFFFF", "#000000"], colors.primary[500], AA_NORMAL) ??
    "#FFFFFF";

  const [selectedAlbum, setSelectedAlbum] = useState<Album | null>(null);
  const [heroImgError, setHeroImgError] = useState(false);

  // Summary + detail SQL seluruh DB (pola Folder/Formats): search/
  // filter ikut query, tanpa cap halaman/search 200. Refresh
  // ter-debounce selama enrichment.
  const refreshSource = useLibraryRefreshSource();
  const {
    data: albums,
    loading: albumsLoading,
    error: albumsError,
    retry: retryAlbums,
  } = useLibraryDbQuery(
    () =>
      LibraryScanner.getLibraryAlbums({
        searchQuery,
        filterBy: filterType,
      }),
    [searchQuery, filterType, refreshSource],
    [] as Album[],
  );
  const selectedKey = selectedAlbum?.key;
  const {
    data: filteredSongs,
    loading: detailLoading,
    error: detailError,
    retry: retryDetail,
  } = useLibraryDbQuery(
    selectedKey
      ? () =>
          LibraryScanner.getLibraryAlbumSongs(selectedKey, {
            searchQuery,
            filterBy: filterType,
          })
      : null,
    [selectedKey, searchQuery, filterType, refreshSource],
    [] as Song[],
  );

  // ── AlphabetSlider (2026-11-30) ──────────────────────────────────────
  // Album diurutkan nama ASC dari summary SQL seluruh DB, jadi indeks
  // slider mencakup semua album (bukan halaman termuat). Grid 2
  // kolom: scrollToIndex memakai indeks album; fallback offset
  // dihitung per baris (numColumns=2). Huruf yang memang tidak ada
  // clamp ke huruf terdekat.
  const albumsListRef = useRef<ScrollableListHandle | null>(null);
  const albumsIndex = useMemo(
    () => buildAlphabetIndex(albums, (a) => a.name ?? ""),
    [albums],
  );
  const showAlbumsSlider = albums.length > ALPHABET_MIN_ITEMS;

  const handleAlbumsLetter = useCallback(
    (letter: string) => {
      const target = resolveLetterTarget(albumsIndex, letter);
      if (target !== null) {
        // LIST-9: helper bersama — FlashList v2 tidak punya
        // onScrollToIndexFailed; gagal → offset perkiraan per baris
        // (tinggi baris grid ≈ TILE_SIZE + meta tile + gap) + retry.
        scrollToIndexWithFallback(
          albumsListRef.current,
          target,
          TILE_SIZE + 60,
          COLS,
        );
      }
    },
    [albumsIndex],
  );

  const handleSelectAlbum = useCallback((album: Album) => {
    setHeroImgError(false);
    setSelectedAlbum(album);
  }, []);

  const totalDuration = useMemo(
    () => filteredSongs.reduce((acc, t) => acc + (t.duration || 0), 0),
    [filteredSongs],
  );

  const handlePlayAlbum = useCallback(() => {
    if (filteredSongs.length > 0) onSongPress(filteredSongs[0], filteredSongs);
  }, [onSongPress, filteredSongs]);

  const handleShuffleAlbum = useCallback(() => {
    const shuffled = shuffleArray(filteredSongs);
    if (shuffled.length > 0) onSongPress(shuffled[0], shuffled);
  }, [onSongPress, filteredSongs]);

  // LIST-7: onPress stabil via ref (useStableQueuePress) — pola lama
  // `useCallback((t) => onSongPress(t, filteredSongs),
  // [onSongPress, filteredSongs])` + arrow renderItem menutup antrean
  // saat itu; komparator baris detail mengabaikan onPress, jadi antrean
  // detail bisa basi dengan mekanisme IDENTIK LIST-1.
  const handleSongPress = useStableQueuePress(onSongPress, filteredSongs);

  // LIST-5: long-press → Song Detail — dulu useRouter + haptics di
  // dalam AlbumSongRow (per baris); sekarang satu handler stabil dari
  // induk, diteruskan ke SongRow.
  const router = useRouter();
  const handleSongLongPress = useCallback(
    (track: Song) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push(`/song/${track.id}`);
    },
    [router],
  );

  // ── Grid View ──
  // LIST-9: grid album kini ScreenList (flash-list) — FlashList v2
  // TIDAK punya columnWrapperStyle; gap antar kolom jadi lebar-kolom
  // dikurangi TILE_SIZE (≈8 dp, bukan 16 dp space-between). Tile
  // tetap selebar TILE_SIZE; sisa ruang menumpuk di tepi kanan grid.
  const renderAlbumTile = useCallback(
    ({ item }: { item: Album }) => (
      <AlbumTile item={item} onPress={handleSelectAlbum} colors={colors} />
    ),
    [handleSelectAlbum, colors],
  );

  // LIST-6/7: baris lagu detail kini SongRow (variant album) — onPress
  // stabil dari hook + long-press dari induk, diteruskan langsung
  // (tanpa arrow inline) supaya komparator referensi SongRow hidup.
  const renderAlbumSongItem = useCallback(
    ({ item }: { item: Song }) => (
      <SongRow
        item={item}
        variant="album"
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

  if (!selectedAlbum) {
    if (albumsLoading && albums.length === 0) {
      return (
        <View style={styles.stateCenter}>
          <ActivityIndicator size="large" color={colors.primary[500]} />
          <Text style={[styles.stateText, { color: colors.text.secondary }]}>
            Memuat album…
          </Text>
        </View>
      );
    }
    if (albumsError && albums.length === 0) {
      return (
        <ErrorState
          title="Gagal memuat album"
          message={albumsError}
          actionLabel="Coba lagi"
          onActionPress={retryAlbums}
        />
      );
    }
    if (!albumsLoading && albums.length === 0) {
      return (
        <EmptyState
          title="Tidak ada album"
          message="Tidak ada lagu yang cocok dengan pencarian atau filter aktif."
          icon={
            <Disc3 size={60} color={colors.text.disabled} strokeWidth={1.5} />
          }
        />
      );
    }
    return (
      <View style={{ flex: 1 }}>
        <ScreenList
          listRef={albumsListRef}
          data={albums}
          numColumns={COLS}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[styles.gridContent, { paddingBottom: 120 }]}
          renderItem={renderAlbumTile}
        />
        {/* AlphabetSlider (2026-11-30): grid tidak diberi padding
            kanan — ukuran tile dihitung dari lebar layar (TILE_SIZE
            tetap) dan tidak ada tombol di ujung kanan tile; strip
            menumpang di tepi kanan seperti indeks kontak. */}
        {showAlbumsSlider && (
          <AlphabetSlider
            index={albumsIndex}
            onSelectLetter={handleAlbumsLetter}
          />
        )}
      </View>
    );
  }

  // ── Detail View ──
  const showHeroImage =
    !!selectedAlbum.artwork &&
    !heroImgError &&
    !isFailedArtworkUri(selectedAlbum.artwork);

  return (
    <View
      style={[
        styles.detailContainer,
        { backgroundColor: colors.background.primary },
      ]}
    >
      <View
        style={[styles.navBar, { paddingTop: Platform.OS === "ios" ? 50 : 20 }]}
      >
        {/* U-P2-09: back berlabel, sama seperti Folder/Format/Genre —
            dulu ikon saja tanpa label. */}
        <TouchableOpacity
          onPress={() => setSelectedAlbum(null)}
          style={styles.backBtn}
        >
          <ChevronLeft size={24} color={colors.primary[500]} />
          <Text style={[styles.backLabel, { color: colors.primary[500] }]}>
            Albums
          </Text>
        </TouchableOpacity>
      </View>

      {detailLoading && filteredSongs.length === 0 ? (
        <View style={styles.stateCenter}>
          <ActivityIndicator size="large" color={colors.primary[500]} />
          <Text style={[styles.stateText, { color: colors.text.secondary }]}>
            Memuat lagu…
          </Text>
        </View>
      ) : detailError && filteredSongs.length === 0 ? (
        <ErrorState
          title="Gagal memuat lagu album"
          message={detailError}
          actionLabel="Coba lagi"
          onActionPress={retryDetail}
        />
      ) : !detailLoading && filteredSongs.length === 0 ? (
        <EmptyState
          title="Tidak ada lagu"
          message="Tidak ada lagu yang cocok dengan pencarian atau filter aktif."
        />
      ) : (
      <ScreenList
        data={filteredSongs}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: 150 }}
        ListHeaderComponent={
          <View style={styles.headerHero}>
            {/* Hero artwork */}
            <View
              style={[
                styles.largeArtwork,
                {
                  backgroundColor: colors.background.secondary,
                  shadowColor: "#000",
                },
              ]}
            >
              {showHeroImage ? (
                <Image
                  source={{ uri: selectedAlbum.artwork! }}
                  style={StyleSheet.absoluteFillObject}
                  contentFit="cover"
                  transition={300}
                  onError={() => {
                    markArtworkUriFailed(selectedAlbum.artwork);
                    setHeroImgError(true);
                  }}
                />
              ) : (
                <Disc3 size={80} color={colors.text.disabled} strokeWidth={1} />
              )}
            </View>

            {/* Album info */}
            <View style={styles.headerTextContent}>
              <Text
                style={[styles.headerTitle, { color: colors.text.primary }]}
              >
                {selectedAlbum.name}
              </Text>
              <Text
                style={[styles.headerArtist, { color: colors.primary[500] }]}
              >
                {selectedAlbum.artist}
              </Text>
              <Text
                style={[styles.headerMeta, { color: colors.text.disabled }]}
              >
                {filteredSongs.length} Tracks • {formatTime(totalDuration)}
              </Text>
            </View>

            {/* Action buttons */}
            <View style={styles.actionRow}>
              <TouchableOpacity
                style={[
                  styles.mainBtn,
                  { backgroundColor: colors.primary[500] },
                ]}
                onPress={handlePlayAlbum}
              >
                <Play size={18} color={onPrimary} fill={onPrimary} />
                <Text style={[styles.mainBtnText, { color: onPrimary }]}>
                  Play
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.secondaryBtn,
                  { backgroundColor: colors.background.tertiary },
                ]}
                onPress={handleShuffleAlbum}
              >
                <Shuffle size={18} color={colors.text.primary} />
              </TouchableOpacity>
            </View>
          </View>
        }
        renderItem={renderAlbumSongItem}
        extraData={currentTrackId}
      />
      )}
    </View>
  );
});

export default AlbumGrid;

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  stateCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  stateText: { fontSize: 14, fontFamily: FONT_FAMILY.regular },
  // Grid
  gridContent: { paddingHorizontal: H_PAD, paddingTop: 10 },

  // Tile
  tile: { width: TILE_SIZE },
  artworkContainer: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: BASE_RADIUS.lg,
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
    borderWidth: 1,
  },
  countBadge: {
    position: "absolute",
    bottom: 8,
    right: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: BASE_RADIUS.pill,
  },
  countText: { fontSize: 10, fontFamily: FONT_FAMILY.bold },
  tileMeta: { marginTop: 8, paddingHorizontal: 2 },
  tileName: { fontSize: 15, fontFamily: FONT_FAMILY.semiBold },
  tileArtist: { fontSize: 12, fontFamily: FONT_FAMILY.regular, marginTop: 2, opacity: 0.7 },

  // Detail container
  detailContainer: { flex: 1 },
  navBar: { paddingHorizontal: 16, marginBottom: 10 },
  backBtn: {
    flexDirection: "row",
    alignItems: "center",
    height: 44,
    justifyContent: "flex-start",
  },
  backLabel: { fontSize: 16, fontFamily: FONT_FAMILY.semiBold, marginLeft: 4 },

  // Hero header
  headerHero: {
    alignItems: "center",
    paddingHorizontal: 24,
    marginBottom: 24,
  },
  largeArtwork: {
    width: 180,
    height: 180,
    borderRadius: BASE_RADIUS.xl,
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
    elevation: 10,
    // Fase 3 Library: bayangan memakai warna hangat Fase 1.
    shadowColor: "#1D130C",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.3,
    shadowRadius: 15,
    marginBottom: 20,
  },
  headerTextContent: { alignItems: "center", marginBottom: 20 },
  headerTitle: { fontSize: 22, fontFamily: FONT_FAMILY.displayBold, lineHeight: 28, textAlign: "center" },
  headerArtist: { fontSize: 16, fontFamily: FONT_FAMILY.semiBold, marginTop: 4 },
  headerMeta: {
    fontSize: 12,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 8,
    letterSpacing: 1,
    textTransform: "uppercase",
  },

  // Action buttons
  actionRow: { flexDirection: "row", gap: 12, width: "100%" },
  mainBtn: {
    flex: 1,
    height: 48,
    borderRadius: BASE_RADIUS.md,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
  },
  // U-P2-04: tanpa `color` — warna teks selalu di-overide inline dengan
  // onPrimary (pickReadable atas primary[500]) di pemakaian style ini.
  mainBtnText: { fontFamily: FONT_FAMILY.bold, fontSize: 16 },
  secondaryBtn: {
    width: 48,
    height: 48,
    borderRadius: BASE_RADIUS.md,
    justifyContent: "center",
    alignItems: "center",
  },
});
