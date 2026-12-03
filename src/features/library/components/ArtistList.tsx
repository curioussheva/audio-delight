import React, { memo, useState, useMemo, useCallback, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
} from "react-native";
import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { ChevronLeft, Play, User, ChevronRight } from "lucide-react-native";

import { useTheme } from "@/shared/context/ThemeContext";
import { pickReadable, AA_NORMAL } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import type { MediaTrack } from "../store/libraryStore";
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

// ── Artist Row ───────────────────────────────────────────────────
// I2-revisi: TIDAK ada fetch online di sini lagi — foto artis hanya dari
// artwork lokal (atau cache yang diterapkan lewat [id].tsx). Tanpa
// artwork, tampil ikon User (fallback) seperti sebelumnya.
const ArtistRow = memo(({ item, onPress, colors }: any) => {
  const usableUri = item.artwork || null;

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

// LIST-8: item artis bertipe (bukan `any`) — `id`/`duration` hanya
// ada bila prop `artists` dari pemanggil; turunan internal tidak
// punya keduanya. `resolvedArtwork` diisi ArtistRow saat dipilih.
interface ArtistItem {
  id?: string;
  name: string;
  trackCount: number;
  albumCount: number;
  artwork?: string | null;
  duration?: number;
  resolvedArtwork?: string | null;
}

// Konstanta level modul untuk default favoriteIds — `new Set()` di
// default param membuat identitas Set baru tiap pemanggilan tanpa
// argumen, menggagalkan memo default ArtistList + renderItem.
const EMPTY_FAVORITE_IDS: Set<string> = new Set();

// ── Main ArtistList ──────────────────────────────────────────────────────────
// U-P1-18 (bonus): prop `artists` yang dikirim library.tsx dipakai bila
// diberikan (artists = hasil selectArtists, bentuknya sama dengan turunan
// internal), dengan fallback ke turunan dari tracks bila tidak diberikan.
// I2-revisi: prop `enableOnlineArtistImage` + header "Scan Artist
// Metadata" DIHAPUS — tidak ada fetch online di tab ini lagi; online
// hanya di [id].tsx.
interface ArtistListProps {
  tracks: MediaTrack[];
  artists?: ArtistItem[];
  currentTrackId?: string;
  favoriteIds?: Set<string>;
  onSongPress: (track: MediaTrack, queue: MediaTrack[]) => void;
  onToggleFavorite?: (songId: string) => void | Promise<boolean>;
}

// memo (audit Library 2026-11-22): komparator default cukup — props
// dari library.tsx stabil (array useMemo + primitif + useCallback +
// Set favorit useMemo), `colors` dari useTheme() internal (objek tema
// statis ALL_THEMES). Tanpa memo, tiap ganti lagu ikut me-render ulang
// daftar + menghitung ulang turunan (`sortedArtists`, `filteredSongs`
// detail — lihat juga P3).
export const ArtistList = memo(function ArtistList({
  tracks,
  artists,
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

  // LIST-8: `enrichedArtists` salah nama — tidak ada enrichment di sini
  // sejak I2-revisi; ini sekadar daftar terurut nama.
  const sortedArtists = useMemo(() => {
    const unknownLast = (a: { name: string }, b: { name: string }) => {
      if (a.name === "Unknown Artist") return 1;
      if (b.name === "Unknown Artist") return -1;
      return a.name.localeCompare(b.name);
    };

    // U-P1-18 (bonus): pakai `artists` dari pemanggil bila ada — bentuknya
    // sama dengan turunan internal (sudah ada albumCount). Urutan
    // dipertahankan sama (Unknown Artist terakhir).
    if (artists) return [...artists].sort(unknownLast);

    const map = new Map<
      string,
      {
        name: string;
        trackCount: number;
        albums: Set<string>;
        artwork?: string | null;
      }
    >();
    tracks.forEach((track: MediaTrack) => {
      const name = track.artist || "Unknown Artist";
      if (!map.has(name)) {
        map.set(name, {
          name,
          trackCount: 0,
          albums: new Set(),
          artwork: track.artwork,
        });
      }
      const entry = map.get(name);
      entry.trackCount += 1;
      if (track.album) entry.albums.add(track.album);
    });

    return Array.from(map.values())
      .map((a) => ({ ...a, albumCount: a.albums.size }))
      .sort(unknownLast);
  }, [artists, tracks]);

  // ── AlphabetSlider (2026-11-30) ──────────────────────────────────────
  // Artis diurutkan nama ASC (unknownLast — "Unknown Artist" terakhir),
  // jadi slider alfabetis valid. Tanpa loadMore: artis dihitung dari
  // halaman termuat; huruf yang belum ada di situ langsung clamp ke
  // huruf terdekat (tidak pernah lompat ke artis yang salah).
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

  // Detail view: lagu artis terpilih — dulu dihitung INLINE di dalam
  // cabang `if (selectedArtist)` di bawah (filter + sort seluruh
  // `tracks` tiap render, termasuk saat ganti lagu). Sekarang useMemo
  // di level atas (input hanya `tracks` + `selectedArtist`) + handler
  // tekan stabil (LIST-7) + SongRow memo (LIST-6).
  const filteredSongs = useMemo(() => {
    if (!selectedArtist) return [];
    return tracks
      .filter(
        (t: MediaTrack) =>
          (t.artist || "Unknown Artist") === selectedArtist.name,
      )
      .sort((a: any, b: any) =>
        a.album === b.album
          ? (a.trackNumber || 0) - (b.trackNumber || 0)
          : (a.album || "").localeCompare(b.album || ""),
      );
  }, [tracks, selectedArtist]);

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
    (track: MediaTrack) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({ pathname: "/song/[id]", params: { id: track.id } });
    },
    [router],
  );

  // LIST-6/7: baris lagu detail kini SongRow (variant artist) — onPress
  // stabil dari hook + long-press dari induk, diteruskan langsung
  // (tanpa arrow inline) supaya komparator referensi SongRow hidup.
  const renderArtistSongItem = useCallback(
    ({ item }: { item: MediaTrack }) => (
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
    const heroImage = selectedArtist.resolvedArtwork || selectedArtist.artwork;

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
      </View>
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
