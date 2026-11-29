import React, { memo, useState, useMemo, useCallback, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  StyleSheet,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import {
  Folder,
  FolderOpen,
  ChevronRight,
  ChevronLeft,
  Play,
  AudioLines,
  FileAudio,
  Heart,
} from "lucide-react-native";
import { useTheme } from "@/shared/context/ThemeContext";
import { pickReadable, AA_NORMAL } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import { formatTime } from "@/shared/utils/time";
import { DURATION_FONT_FAMILY } from "@/shared/utils/typography";
import QualityBadge from "@/shared/components/ui/QualityBadge";
import {
  AlphabetSlider,
  createScrollToIndexFailedHandler,
} from "@/features/library/components/AlphabetSlider";
import {
  ALPHABET_MIN_ITEMS,
  buildAlphabetIndex,
  resolveLetterTarget,
} from "@/features/library/utils/alphabetIndex";

// ── Path Formatter ──────────────────────────────────────────────────────────
const getReadablePath = (path: string) => {
  try {
    const decoded = decodeURIComponent(path);
    return decoded.replace(/^.*\/tree\/primary:|^\/storage\/emulated\/0\//, "");
  } catch {
    return path;
  }
};

// ── FolderRow (Main List) ─────────────────────────────────────────────────────
const FolderRow = memo(({ item, onPress, colors }: any) => {
  const handlePress = useCallback(() => {
    if (Platform.OS !== "web")
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onPress(item);
  }, [item, onPress]);

  return (
    <TouchableOpacity
      onPress={handlePress}
      activeOpacity={0.7}
      style={styles.folderRow}
    >
      <View
        style={[
          styles.folderIconContainer,
          { backgroundColor: `${colors.primary[500]}10` },
        ]}
      >
        <Folder
          size={24}
          color={colors.primary[500]}
          fill={`${colors.primary[500]}20`}
          strokeWidth={1.5}
        />
      </View>

      <View style={styles.folderInfo}>
        <Text
          style={[styles.folderName, { color: colors.text.primary }]}
          numberOfLines={1}
        >
          {item.name}
        </Text>
        <Text
          style={[styles.folderPath, { color: colors.text.tertiary }]}
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {getReadablePath(item.path)}
        </Text>
      </View>

      <View style={styles.folderRight}>
        <Text style={[styles.countText, { color: colors.text.disabled }]}>
          {item.count} items
        </Text>
        <ChevronRight size={16} color={colors.text.disabled} />
      </View>
    </TouchableOpacity>
  );
});

// ── FolderSongRow (Inside Folder) ─────────────────────────────────────────────
const FolderSongRow = memo(
  ({
    track,
    isNowPlaying,
    isFavorite,
    onPress,
    onToggleFavorite,
    colors,
  }: any) => {
    const router = useRouter();

    // U-P2-09: long-press → Song Detail, pola yang sama dengan
    // ArtistSongRow — dulu hanya ArtistSongRow yang punya jalan ini.
    const handleLongPress = () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({ pathname: "/song/[id]", params: { id: track.id } });
    };

    return (
    <TouchableOpacity
      onPress={onPress}
      onLongPress={handleLongPress}
      activeOpacity={0.7}
      style={[
        styles.songRow,
        isNowPlaying && { backgroundColor: `${colors.primary[500]}10` },
      ]}
    >
      <View style={styles.songLeading}>
        {isNowPlaying ? (
          <AudioLines size={18} color={colors.primary[500]} />
        ) : (
          <FileAudio size={18} color={colors.text.disabled} strokeWidth={1.5} />
        )}
      </View>

      <View style={styles.songMain}>
        <View style={styles.songTitleRow}>
          <Text
            style={[
              styles.songTitle,
              {
                color: isNowPlaying ? colors.primary[500] : colors.text.primary,
              },
            ]}
            numberOfLines={1}
          >
            {track.title || track.filename}
          </Text>
          <QualityBadge
            sampleRate={track.sampleRate}
            bitDepth={track.bitDepth}
            codec={track.codec}
          />
        </View>
        <Text style={[styles.songSub, { color: colors.text.tertiary }]}>
          {track.artist} • {track.codec?.toUpperCase()}{" "}
          {track.bitDepth ? `${track.bitDepth}bit` : ""}
        </Text>
      </View>

      <View style={styles.songTrailing}>
        <TouchableOpacity onPress={onToggleFavorite} style={{ padding: 4 }}>
          <Heart
            size={16}
            color={isFavorite ? colors.status.error : colors.text.disabled}
            fill={isFavorite ? colors.status.error : "transparent"}
          />
        </TouchableOpacity>
        <Text style={[styles.duration, { color: colors.text.disabled }]}>
          {formatTime(track.duration)}
        </Text>
      </View>
    </TouchableOpacity>
    );
  },
  // Komparator kustom ala GenreSongRow/SongListItem: callback diabaikan
  // (dulu onPress + onToggleFavorite keduanya arrow inline di renderItem
  // detail view, membatalkan memo default). Field tampil ikut
  // dibandingkan supaya update metadata/enrichment tetap tampil.
  (prev, next) =>
    prev.track.id === next.track.id &&
    prev.track.title === next.track.title &&
    prev.track.artist === next.track.artist &&
    prev.track.album === next.track.album &&
    prev.track.duration === next.track.duration &&
    prev.track.codec === next.track.codec &&
    prev.isNowPlaying === next.isNowPlaying &&
    prev.isFavorite === next.isFavorite &&
    prev.colors === next.colors,
);

// memo (audit Library 2026-11-22): komparator default cukup — props
// dari library.tsx stabil (array useMemo + primitif + useCallback +
// Set favorit useMemo), `colors` dari useTheme() internal (objek tema
// statis ALL_THEMES). Tanpa memo, tiap ganti lagu ikut me-render ulang
// daftar + turunan di dalamnya.
export const FolderList = memo(function FolderList({
  folders,
  tracks,
  currentTrackId,
  favoriteIds = new Set(),
  onSongPress,
  onToggleFavorite,
}: any) {
  const { theme } = useTheme();
  const { colors } = theme;

  // Teks/ikon di atas tombol primary[500] — dipilih dari luminansi primary
  // (putih 2,24:1 di Noir, hitam 9,37:1), bukan hardcoded "#fff".
  const onPrimary =
    pickReadable(["#FFFFFF", "#000000"], colors.primary[500], AA_NORMAL) ??
    "#FFFFFF";

  const [selectedFolder, setSelectedFolder] = useState<any | null>(null);

  const filteredSongs = useMemo(() => {
    if (!selectedFolder) return [];
    return (tracks ?? []).filter((t) => t.folder === selectedFolder.path);
  }, [tracks, selectedFolder]);

  // Handler stabil per lagu (pola GenreList): identitas hanya berubah
  // bila antrean/detail berubah.
  const handleSongPress = useCallback(
    (track: any) => onSongPress(track, filteredSongs),
    [onSongPress, filteredSongs],
  );

  // ── AlphabetSlider (2026-11-30) ──────────────────────────────────────
  // Folder diurutkan nama ASC (selectFolders — localeCompare), jadi
  // slider alfabetis valid. Tanpa loadMore: folder dihitung dari halaman
  // termuat; huruf yang belum ada di situ langsung clamp ke huruf
  // terdekat (tidak pernah lompat ke folder yang salah).
  const foldersListRef = useRef<FlatList>(null);
  const foldersIndex = useMemo(
    () =>
      buildAlphabetIndex<{ name: string }>(folders ?? [], (f) => f.name ?? ""),
    [folders],
  );
  const showFoldersSlider =
    (folders?.length ?? 0) > ALPHABET_MIN_ITEMS;

  const handleFoldersLetter = useCallback(
    (letter: string) => {
      const target = resolveLetterTarget(foldersIndex, letter);
      if (target !== null) {
        foldersListRef.current?.scrollToIndex({
          index: target,
          animated: true,
          viewPosition: 0,
        });
      }
    },
    [foldersIndex],
  );

  const handleFoldersScrollToIndexFailed = useMemo(
    () => createScrollToIndexFailedHandler(() => foldersListRef.current),
    [],
  );

  if (!selectedFolder) {
    return (
      <View style={{ flex: 1 }}>
        <FlatList
          ref={foldersListRef}
          data={folders}
          keyExtractor={(item) => item.path}
          renderItem={({ item }) => (
            <FolderRow item={item} onPress={setSelectedFolder} colors={colors} />
          )}
          contentContainerStyle={{
            paddingBottom: 120,
            paddingTop: 10,
            paddingRight: showFoldersSlider ? 28 : 0,
          }}
          // AlphabetSlider (2026-11-30): lompat jauh ke indeks yang
          // belum terukur gagal diam-diam tanpa handler ini.
          onScrollToIndexFailed={handleFoldersScrollToIndexFailed}
          ItemSeparatorComponent={() => (
            <View
              style={[
                styles.separator,
                { backgroundColor: colors.background.tertiary },
              ]}
            />
          )}
        />
        {/* AlphabetSlider (2026-11-30): paddingRight 28 supaya strip
            tidak menutupi ujung kanan baris. */}
        {showFoldersSlider && (
          <AlphabetSlider
            index={foldersIndex}
            onSelectLetter={handleFoldersLetter}
          />
        )}
      </View>
    );
  }

  return (
    <View
      style={[styles.container, { backgroundColor: colors.background.primary }]}
    >
      {/* Folder Header */}
      <View
        style={[
          styles.header,
          { backgroundColor: colors.background.secondary },
        ]}
      >
        <View style={styles.navBar}>
          <TouchableOpacity
            onPress={() => setSelectedFolder(null)}
            style={styles.backBtn}
          >
            <ChevronLeft size={24} color={colors.primary[500]} />
            <Text style={[styles.backText, { color: colors.primary[500] }]}>
              Folders
            </Text>
          </TouchableOpacity>
        </View>

        <View style={styles.folderHero}>
          <View
            style={[
              styles.heroIconContainer,
              { backgroundColor: `${colors.primary[500]}15` },
            ]}
          >
            <FolderOpen
              size={40}
              color={colors.primary[500]}
              strokeWidth={1.5}
            />
          </View>
          <View style={styles.heroContent}>
            <Text
              style={[styles.heroTitle, { color: colors.text.primary }]}
              numberOfLines={1}
            >
              {selectedFolder.name}
            </Text>
            <Text
              style={[styles.heroPath, { color: colors.text.tertiary }]}
              numberOfLines={2}
              ellipsizeMode="middle"
            >
              {getReadablePath(selectedFolder.path)}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          style={[styles.playAllBtn, { backgroundColor: colors.primary[500] }]}
          // U-P2-09: guard antrean kosong — tanpa ini filteredSongs yang
          // sempat kosong memanggil playSong(undefined, []).
          onPress={() => {
            if (filteredSongs.length > 0)
              onSongPress(filteredSongs[0], filteredSongs);
          }}
        >
          <Play size={18} color={onPrimary} fill={onPrimary} />
          <Text style={[styles.playAllText, { color: onPrimary }]}>
            Play Folder
          </Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={filteredSongs}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <FolderSongRow
            track={item}
            isNowPlaying={item.id === currentTrackId}
            isFavorite={favoriteIds.has(item.id)}
            onPress={() => handleSongPress(item)}
            onToggleFavorite={() => onToggleFavorite?.(item.id)}
            colors={colors}
          />
        )}
        contentContainerStyle={{ paddingBottom: 150 }}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  folderRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 16,
    paddingHorizontal: 20,
  },
  folderIconContainer: {
    width: 48,
    height: 48,
    borderRadius: BASE_RADIUS.md,
    justifyContent: "center",
    alignItems: "center",
  },
  folderInfo: { flex: 1, marginLeft: 16, marginRight: 8 },
  folderName: { fontSize: 15, fontFamily: FONT_FAMILY.semiBold },
  folderPath: { fontSize: 11, fontFamily: FONT_FAMILY.regular, marginTop: 4, opacity: 0.6 },
  folderRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  countText: { fontSize: 11, fontFamily: FONT_FAMILY.medium },
  separator: { height: 1, marginHorizontal: 20, opacity: 0.3 },

  header: {
    paddingBottom: 20,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  navBar: {
    paddingHorizontal: 12,
    paddingTop: Platform.OS === "ios" ? 50 : 10,
  },
  backBtn: { flexDirection: "row", alignItems: "center", padding: 8 },
  backText: { fontSize: 16, fontFamily: FONT_FAMILY.semiBold, marginLeft: 4 },

  folderHero: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 24,
    marginTop: 10,
    gap: 20,
  },
  heroIconContainer: {
    width: 80,
    height: 80,
    borderRadius: BASE_RADIUS.xl,
    justifyContent: "center",
    alignItems: "center",
  },
  heroContent: { flex: 1 },
  heroTitle: { fontSize: 22, fontFamily: FONT_FAMILY.displayBold, lineHeight: 28 },
  heroPath: { fontSize: 12, fontFamily: FONT_FAMILY.regular, marginTop: 6, lineHeight: 18, opacity: 0.8 },

  playAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 24,
    marginTop: 24,
    height: 48,
    borderRadius: 14,
    gap: 8,
  },
  // U-P2-04: tanpa `color` — warna teks selalu di-overide inline dengan
  // onPrimary (pickReadable atas primary[500]) di pemakaian style ini.
  playAllText: { fontFamily: FONT_FAMILY.bold, fontSize: 15 },

  songRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 20,
  },
  songLeading: { width: 32 },
  songMain: { flex: 1, paddingRight: 10 },
  songTitleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  songTitle: { fontSize: 14, fontFamily: FONT_FAMILY.semiBold, flexShrink: 1 },
  songSub: { fontSize: 11, fontFamily: FONT_FAMILY.regular, marginTop: 2 },
  songTrailing: { alignItems: "flex-end", gap: 4 },
  duration: {
    fontSize: 10,
    opacity: 0.6,
    // U-P2-09: satu font durasi bersama.
    fontFamily: DURATION_FONT_FAMILY,
  },
});
