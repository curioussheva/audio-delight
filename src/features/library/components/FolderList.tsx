import React, { memo, useState, useMemo, useCallback, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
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
} from "lucide-react-native";
import { useTheme } from "@/shared/context/ThemeContext";
import { pickReadable, AA_NORMAL } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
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

// Konstanta level modul untuk default favoriteIds — `new Set()` di
// default param membuat identitas Set baru tiap pemanggilan tanpa
// argumen, menggagalkan memo default FolderList + renderItem.
const EMPTY_FAVORITE_IDS: Set<string> = new Set();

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

// memo (audit Library 2026-11-22): komparator default cukup — props
// dari library.tsx stabil (array useMemo + primitif + useCallback +
// Set favorit useMemo), `colors` dari useTheme() internal (objek tema
// statis ALL_THEMES). Tanpa memo, tiap ganti lagu ikut me-render ulang
// daftar + turunan di dalamnya.
export const FolderList = memo(function FolderList({
  folders,
  tracks,
  currentTrackId,
  favoriteIds = EMPTY_FAVORITE_IDS,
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

  // LIST-7: onPress stabil via ref (useStableQueuePress) — pola lama
  // `useCallback((t) => onSongPress(t, filteredSongs),
  // [onSongPress, filteredSongs])` + arrow renderItem menutup antrean
  // saat itu; komparator baris detail mengabaikan onPress, jadi antrean
  // detail bisa basi dengan mekanisme IDENTIK LIST-1.
  const handleSongPress = useStableQueuePress(onSongPress, filteredSongs);

  // LIST-5: long-press → Song Detail — dulu useRouter + haptics di
  // dalam FolderSongRow (per baris); sekarang satu handler stabil dari
  // induk, diteruskan ke SongRow.
  const router = useRouter();
  const handleSongLongPress = useCallback(
    (track: any) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({ pathname: "/song/[id]", params: { id: track.id } });
    },
    [router],
  );

  // LIST-6/7: baris lagu detail kini SongRow (variant folder) — onPress
  // stabil dari hook + long-press dari induk, diteruskan langsung
  // (tanpa arrow inline) supaya komparator referensi SongRow hidup.
  const renderFolderSongItem = useCallback(
    ({ item }: { item: any }) => (
      <SongRow
        item={item}
        variant="folder"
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

  // ── AlphabetSlider (2026-11-30) ──────────────────────────────────────
  // Folder diurutkan nama ASC (selectFolders — localeCompare), jadi
  // slider alfabetis valid. Tanpa loadMore: folder dihitung dari halaman
  // termuat; huruf yang belum ada di situ langsung clamp ke huruf
  // terdekat (tidak pernah lompat ke folder yang salah).
  const foldersListRef = useRef<ScrollableListHandle | null>(null);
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
        // LIST-9: helper bersama — FlashList v2 tidak punya
        // onScrollToIndexFailed; gagal → offset perkiraan (baris
        // folder ±80 dp: ikon 48 + padding 32) + retry.
        scrollToIndexWithFallback(foldersListRef.current, target, 80);
      }
    },
    [foldersIndex],
  );

  if (!selectedFolder) {
    return (
      <View style={{ flex: 1 }}>
        <ScreenList
          listRef={foldersListRef}
          data={folders}
          keyExtractor={(item: any) => item.path}
          renderItem={({ item }: { item: any }) => (
            <FolderRow item={item} onPress={setSelectedFolder} colors={colors} />
          )}
          contentContainerStyle={{
            paddingBottom: 120,
            paddingTop: 10,
            paddingRight: showFoldersSlider ? 28 : 0,
          }}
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

      <ScreenList
        data={filteredSongs}
        keyExtractor={(item) => item.id}
        renderItem={renderFolderSongItem}
        extraData={currentTrackId}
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
});
