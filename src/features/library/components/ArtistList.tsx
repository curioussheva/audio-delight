import React, { memo, useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
  ActivityIndicator,
} from "react-native";
import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { ChevronLeft, Play, User, ChevronRight } from "lucide-react-native";

import { useTheme } from "@/shared/context/ThemeContext";
import { pickReadable, AA_NORMAL } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import type { Song } from "@/shared/types/audio";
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
import {
  LibraryScanner,
  type LibraryArtistSummary,
  type LibraryGroupFilter,
} from "@/features/library/api/scanner";
import {
  useLibraryDbQuery,
  useLibraryRefreshSource,
} from "@/features/library/hooks/useLibraryDbQuery";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import {
  isFailedArtworkUri,
  markArtworkUriFailed,
} from "@/features/library/utils/failedArtworkUris";
import { ErrorState } from "@/shared/components/ui/ErrorState";

// ── Artist Row ───────────────────────────────────────────────────
// I2-revisi: TIDAK ada fetch online di sini lagi — foto artis hanya dari
// artwork lokal (atau cache yang diterapkan lewat [id].tsx). Tanpa
// artwork, tampil ikon User (fallback) seperti sebelumnya.
const ArtistRow = memo(({ item, onPress, colors }: any) => {
  // Negative cache artwork gagal (pola SongRow): URI rusak tidak
  // dicoba lagi tiap baris masuk viewport saat fling (ExpoImage
  // SVG kosong 296x di log visualizer 2026-12-04).
  const [imgError, setImgError] = useState(false);
  useEffect(() => setImgError(false), [item.artwork]);
  const usableUri =
    item.artwork && !imgError && !isFailedArtworkUri(item.artwork)
      ? item.artwork
      : null;

  return (
    <TouchableOpacity
      onPress={() => onPress({ ...item, resolvedArtwork: usableUri })}
      activeOpacity={0.7}
      style={styles.artistRow}
    >
      <View style={styles.avatarContainer}>
        {usableUri ? (
          <Image
            source={{ uri: usableUri }}
            style={styles.avatarImage}
            contentFit="cover"
            transition={200}
            cachePolicy="memory-disk"
            recyclingKey={usableUri}
            onError={() => {
              markArtworkUriFailed(usableUri);
              setImgError(true);
            }}
          />
        ) : (
          <View
            style={[
              styles.avatarFallback,
              { backgroundColor: colors.background.tertiary },
            ]}
          >
            <User size={28} color={colors.text.disabled} />
          </View>
        )}
      </View>

      <View style={styles.artistInfo}>
        <Text
          style={[styles.artistName, { color: colors.text.primary }]}
          numberOfLines={1}
        >
          {item.name}
        </Text>
        <Text style={[styles.artistMeta, { color: colors.text.tertiary }]}>
          {item.trackCount} lagu • {item.albumCount} album
        </Text>
      </View>

      <ChevronRight size={18} color={colors.background.tertiary} />
    </TouchableOpacity>
  );
});

// Item artis = ringkasan SQL seluruh DB; `resolvedArtwork` diisi
// ArtistRow saat dipilih.
interface ArtistItem extends LibraryArtistSummary {
  resolvedArtwork?: string | null;
}

// Konstanta level modul untuk default favoriteIds — `new Set()` di
// default param membuat identitas Set baru tiap pemanggilan tanpa
// argumen, menggagalkan memo default ArtistList + renderItem.
const EMPTY_FAVORITE_IDS: Set<string> = new Set();

// ── Main ArtistList ──────────────────────────────────────────────────────────
// Grouping/count/detail SQL seluruh DB (pola Folder/Formats), bukan
// selector atas halaman tracks termuat. I2-revisi: tidak ada fetch
// online di tab ini; online hanya di [id].tsx.
interface ArtistListProps {
  searchQuery?: string;
  filterType?: LibraryGroupFilter;
  currentTrackId?: string;
  favoriteIds?: Set<string>;
  onSongPress: (track: Song, queue: Song[]) => void;
  onToggleFavorite?: (songId: string) => void | Promise<boolean>;
}

// memo (audit Library 2026-11-22): komparator default cukup — props
// dari library.tsx stabil (array useMemo + primitif + useCallback +
// Set favorit useMemo), `colors` dari useTheme() internal (objek tema
// statis ALL_THEMES). Tanpa memo, tiap ganti lagu ikut me-render ulang
// daftar + menghitung ulang turunan (`sortedArtists`, `filteredSongs`
// detail — lihat juga P3).
export const ArtistList = memo(function ArtistList({
  searchQuery = "",
  filterType = "all",
  currentTrackId,
  favoriteIds = EMPTY_FAVORITE_IDS,
  onSongPress,
  onToggleFavorite,
}: ArtistListProps) {
  const { theme } = useTheme();
  const { colors } = theme;

  // Teks/ikon di atas tombol primary[500] — dipilih dari luminansi primary
  // (putih 2,24:1 di Noir, hitam 9,37:1), bukan hardcoded "#FFF".
  const onPrimary =
    pickReadable(["#FFFFFF", "#000000"], colors.primary[500], AA_NORMAL) ??
    "#FFFFFF";

  const [selectedArtist, setSelectedArtist] =
    useState<ArtistItem | null>(null);
  const [heroErrorUri, setHeroErrorUri] = useState<string | null>(null);

  // Summary + detail SQL seluruh DB: search/filter ikut query, tanpa
  // cap halaman/search 200; count daftar dan detail dari query yang
  // sama (tidak lagi tertinggal debounce enrichment satu sama lain).
  const refreshSource = useLibraryRefreshSource();
  const {
    data: sortedArtists,
    loading: artistsLoading,
    error: artistsError,
    retry: retryArtists,
  } = useLibraryDbQuery(
    () =>
      LibraryScanner.getLibraryArtists({
        searchQuery,
        filterBy: filterType,
      }),
    [searchQuery, filterType, refreshSource],
    [] as LibraryArtistSummary[],
  );
  const selectedName = selectedArtist?.name;
  const {
    data: filteredSongs,
    loading: detailLoading,
    error: detailError,
    retry: retryDetail,
  } = useLibraryDbQuery(
    selectedName
      ? () =>
          LibraryScanner.getLibraryArtistSongs(selectedName, {
            searchQuery,
            filterBy: filterType,
          })
      : null,
    [selectedName, searchQuery, filterType, refreshSource],
    [] as Song[],
  );

  // ── AlphabetSlider (2026-11-30) ──────────────────────────────────────
  // Artis diurutkan nama ASC dari summary SQL seluruh DB ("Unknown
  // Artist" terakhir), jadi indeks slider mencakup semua artis.
  // Huruf yang memang tidak ada clamp ke huruf terdekat.
  const artistsListRef = useRef<ScrollableListHandle | null>(null);
  const artistsIndex = useMemo(
    () => buildAlphabetIndex(sortedArtists, (a) => a.name ?? ""),
    [sortedArtists],
  );
  const showArtistsSlider = sortedArtists.length > ALPHABET_MIN_ITEMS;

  const handleArtistsLetter = useCallback(
    (letter: string) => {
      const target = resolveLetterTarget(artistsIndex, letter);
      if (target !== null) {
        // LIST-9: helper bersama — FlashList v2 tidak punya
        // onScrollToIndexFailed; gagal → offset perkiraan (baris
        // artis ±75 dp: avatar 50 + padding 24) + retry.
        scrollToIndexWithFallback(artistsListRef.current, target, 75);
      }
    },
    [artistsIndex],
  );

  // LIST-7: onPress stabil via ref (useStableQueuePress) — pola lama
  // `useCallback((t) => onSongPress(t, filteredSongs),
  // [onSongPress, filteredSongs])` + arrow renderItem menutup antrean
  // saat itu; komparator baris detail mengabaikan onPress, jadi antrean
  // detail bisa basi dengan mekanisme IDENTIK LIST-1.
  const handleSongPress = useStableQueuePress(onSongPress, filteredSongs);

  // LIST-5: long-press → Song Detail — dulu useRouter + haptics di
  // dalam ArtistSongRow (per baris); sekarang satu handler stabil dari
  // induk, diteruskan ke SongRow.
  const router = useRouter();
  const handleSongLongPress = useCallback(
    (track: Song) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({ pathname: "/song/[id]", params: { id: track.id } });
    },
    [router],
  );

  // LIST-6/7: baris lagu detail kini SongRow (variant artist) — onPress
  // stabil dari hook + long-press dari induk, diteruskan langsung
  // (tanpa arrow inline) supaya komparator referensi SongRow hidup.
  const renderArtistSongItem = useCallback(
    ({ item }: { item: Song }) => (
      <SongRow
        item={item}
        variant="artist"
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

  // Render main list
  // LIST-9: daftar tile kini ScreenList (flash-list) — pemisah +
  // padding kanan strip diteruskan, perilaku sama.
  const renderArtistRow = useCallback(
    ({ item }: { item: ArtistItem }) => (
      <ArtistRow item={item} onPress={setSelectedArtist} colors={colors} />
    ),
    [colors],
  );

  // Render detail view (jika artis dipilih)
  if (selectedArtist) {
    const heroCandidate =
      selectedArtist.resolvedArtwork || selectedArtist.artwork;
    const heroImage =
      heroCandidate &&
      heroCandidate !== heroErrorUri &&
      !isFailedArtworkUri(heroCandidate)
        ? heroCandidate
        : null;

    return (
      <View
        style={[
          styles.detailContainer,
          { backgroundColor: colors.background.primary },
        ]}
      >
        <View
          style={[
            styles.navBar,
            { paddingTop: Platform.OS === "ios" ? 50 : 20 },
          ]}
        >
          {/* U-P2-09: back berlabel, sama seperti Folder/Format/Genre —
              dulu ikon saja tanpa label. */}
          <TouchableOpacity
            onPress={() => setSelectedArtist(null)}
            style={styles.backBtn}
          >
            <ChevronLeft size={24} color={colors.primary[500]} />
            <Text style={[styles.backLabel, { color: colors.primary[500] }]}>
              Artists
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
            title="Gagal memuat lagu artis"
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
          ListHeaderComponent={
            <View style={styles.headerHero}>
              <View style={styles.avatarLargeContainer}>
                {heroImage ? (
                  <Image
                    source={{ uri: heroImage }}
                    style={styles.avatarLarge}
                    contentFit="cover"
                    transition={300}
                    cachePolicy="memory-disk"
                    onError={() => {
                      markArtworkUriFailed(heroImage);
                      setHeroErrorUri(heroImage);
                    }}
                  />
                ) : (
                  <View
                    style={[
                      styles.avatarLargeFallback,
                      { backgroundColor: colors.background.tertiary },
                    ]}
                  >
                    <User size={60} color={colors.text.disabled} />
                  </View>
                )}
              </View>
              <Text
                style={[styles.headerTitle, { color: colors.text.primary }]}
              >
                {selectedArtist.name}
              </Text>
              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={[
                    styles.playBtn,
                    { backgroundColor: colors.primary[500] },
                  ]}
                  // U-P2-09: guard antrean kosong — tanpa ini filteredSongs
                  // yang sempat kosong memanggil playSong(undefined, []).
                  onPress={() => {
                    if (filteredSongs.length > 0)
                      onSongPress(filteredSongs[0], filteredSongs);
                  }}
                >
                  <Play size={20} color={onPrimary} fill={onPrimary} />
                  <Text style={[styles.playBtnText, { color: onPrimary }]}>
                    PLAY ALL
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          }
          renderItem={renderArtistSongItem}
          extraData={currentTrackId}
          contentContainerStyle={{ paddingBottom: 100 }}
        />
        )}
      </View>
    );
  }

  if (artistsLoading && sortedArtists.length === 0) {
    return (
      <View style={styles.stateCenter}>
        <ActivityIndicator size="large" color={colors.primary[500]} />
        <Text style={[styles.stateText, { color: colors.text.secondary }]}>
          Memuat artis…
        </Text>
      </View>
    );
  }
  if (artistsError && sortedArtists.length === 0) {
    return (
      <ErrorState
        title="Gagal memuat artis"
        message={artistsError}
        actionLabel="Coba lagi"
        onActionPress={retryArtists}
      />
    );
  }
  if (!artistsLoading && sortedArtists.length === 0) {
    return (
      <EmptyState
        title="Tidak ada artis"
        message="Tidak ada lagu yang cocok dengan pencarian atau filter aktif."
        icon={
          <User size={60} color={colors.text.disabled} strokeWidth={1.5} />
        }
      />
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <ScreenList
        listRef={artistsListRef}
        data={sortedArtists}
        keyExtractor={(item) => item.name}
        contentContainerStyle={
          showArtistsSlider
            ? [styles.listContent, { paddingRight: 44 }]
            : styles.listContent
        }
        renderItem={renderArtistRow}
        ItemSeparatorComponent={() => (
          <View
            style={[
              styles.separator,
              { backgroundColor: colors.background.tertiary },
            ]}
          />
        )}
      />
      {/* AlphabetSlider (2026-11-30): paddingRight 44 di atas (= 16
          bawaan + 28 ruang strip) supaya strip tidak menutupi ikon
          chevron di ujung kanan baris. */}
      {showArtistsSlider && (
        <AlphabetSlider
          index={artistsIndex}
          onSelectLetter={handleArtistsLetter}
        />
      )}
    </View>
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
  stateText: { fontSize: 14, fontFamily: FONT_FAMILY.regular },
  listContent: { paddingHorizontal: 16, paddingBottom: 100 },
  artistRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
  },
  avatarContainer: {
    width: 50,
    height: 50,
    borderRadius: BASE_RADIUS.pill,
    overflow: "hidden",
    justifyContent: "center",
    alignItems: "center",
  },
  avatarImage: { width: "100%", height: "100%" },
  avatarFallback: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
  },
  artistInfo: { flex: 1, marginLeft: 16 },
  artistName: { fontSize: 16, fontFamily: FONT_FAMILY.bold },
  artistMeta: { fontSize: 12, fontFamily: FONT_FAMILY.regular, marginTop: 2 },
  separator: { height: 1, marginLeft: 66 },
  detailContainer: { flex: 1 },
  navBar: { paddingHorizontal: 8, zIndex: 10 },
  backBtn: {
    flexDirection: "row",
    alignItems: "center",
    height: 44,
    justifyContent: "flex-start",
    paddingHorizontal: 8,
  },
  backLabel: { fontSize: 16, fontFamily: FONT_FAMILY.semiBold, marginLeft: 4 },
  headerHero: { alignItems: "center", padding: 20 },
  avatarLargeContainer: {
    width: 160,
    height: 160,
    borderRadius: BASE_RADIUS.pill,
    overflow: "hidden",
    marginBottom: 20,
    elevation: 10,
    // Fase 3 Library: bayangan memakai warna hangat Fase 1.
    shadowColor: "#1D130C",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 5,
  },
  avatarLarge: { width: "100%", height: "100%" },
  avatarLargeFallback: {
    width: "100%",
    height: "100%",
    justifyContent: "center",
    alignItems: "center",
  },
  headerTitle: { fontSize: 26, fontFamily: FONT_FAMILY.displayBold, lineHeight: 32, textAlign: "center" },
  actionRow: { marginTop: 25, width: "100%", paddingHorizontal: 20 },
  playBtn: {
    height: 52,
    borderRadius: BASE_RADIUS.pill,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 10,
  },
  // U-P2-04: tanpa `color` — warna teks selalu di-overide inline dengan
  // onPrimary (pickReadable atas primary[500]) di pemakaian style ini.
  playBtnText: { fontFamily: FONT_FAMILY.bold, letterSpacing: 1 },
});
