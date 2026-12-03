import React, {
  memo,
  useState,
  useMemo,
  useCallback,
  useRef,
  useEffect,
} from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
  ActivityIndicator,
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
  LibraryScanner,
  type LibraryFolderFilter,
  type LibraryFolderSummary,
} from "@/features/library/api/scanner";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { ErrorState } from "@/shared/components/ui/ErrorState";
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
  searchQuery = "",
  filterType = "all",
  currentTrackId,
  favoriteIds = EMPTY_FAVORITE_IDS,
  onSongPress,
  onToggleFavorite,
}: {
  searchQuery?: string;
  filterType?: LibraryFolderFilter;
  currentTrackId?: string;
  favoriteIds?: Set<string>;
  onSongPress: (track: any, queue: any[]) => void;
  onToggleFavorite: (id: string) => void;
}) {
  const { theme } = useTheme();
  const { colors } = theme;

  // Teks/ikon di atas tombol primary[500] — dipilih dari luminansi primary
  // (putih 2,24:1 di Noir, hitam 9,37:1), bukan hardcoded "#fff".
  const onPrimary =
    pickReadable(["#FFFFFF", "#000000"], colors.primary[500], AA_NORMAL) ??
    "#FFFFFF";

  const [selectedFolder, setSelectedFolder] =
    useState<LibraryFolderSummary | null>(null);
  const [folders, setFolders] = useState<LibraryFolderSummary[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(true);
  const [foldersError, setFoldersError] = useState<string | null>(null);
  const [detailSongs, setDetailSongs] = useState<any[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  // Sinyal perubahan DB: identitas tracks berubah saat scan/enrichment
  // menulis ulang store. Selama enrichment, query ditunda 2 dtk (pola
  // grouping lama) supaya tick progres tidak memicu GROUP BY berulang;
  // sesudah enrichment berhenti, nilai terakhir langsung dipakai.
  const tracks = useLibraryStore((s) => s.tracks);
  const isEnriching = useLibraryStore((s) => s.isEnriching);
  const [refreshSource, setRefreshSource] = useState(tracks);
  useEffect(() => {
    if (!isEnriching) {
      setRefreshSource(tracks);
      return;
    }
    const t = setTimeout(() => setRefreshSource(tracks), 2000);
    return () => clearTimeout(t);
  }, [tracks, isEnriching]);

  // Daftar folder via SQL GROUP BY atas seluruh DB. Guard cancelled:
  // hasil query lama (ganti search/filter cepat) tidak menimpa yang baru.
  useEffect(() => {
    let cancelled = false;
    setFoldersLoading(true);
    LibraryScanner.getLibraryFolders({
      searchQuery,
      filterBy: filterType,
    })
      .then((rows) => {
        if (cancelled) return;
        setFolders(rows);
        setFoldersError(null);
        setFoldersLoading(false);
      })
      .catch((e: any) => {
        if (cancelled) return;
        setFoldersError(e?.message ?? "Gagal memuat folder");
        setFoldersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [searchQuery, filterType, refreshSource, retryTick]);

  // Detail folder via query per folder (tanpa LIMIT pagination).
  const selectedPath = selectedFolder?.path;
  useEffect(() => {
    if (!selectedPath) {
      setDetailSongs([]);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    LibraryScanner.getLibraryFolderSongs(selectedPath, {
      searchQuery,
      filterBy: filterType,
    })
      .then((rows) => {
        if (cancelled) return;
        setDetailSongs(rows);
        setDetailError(null);
        setDetailLoading(false);
      })
      .catch((e: any) => {
        if (cancelled) return;
        setDetailError(e?.message ?? "Gagal memuat lagu folder");
        setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPath, searchQuery, filterType, refreshSource, retryTick]);

  const filteredSongs = detailSongs;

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
  // Folder diurutkan nama ASC (localeCompare di getLibraryFolders),
  // jadi slider alfabetis valid atas seluruh folder DB.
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
    if (foldersLoading && folders.length === 0) {
      return (
        <View style={styles.stateCenter}>
          <ActivityIndicator size="large" color={colors.primary[500]} />
          <Text style={[styles.stateText, { color: colors.text.secondary }]}>
            Memuat folder…
          </Text>
        </View>
      );
    }
    if (foldersError && folders.length === 0) {
      return (
        <ErrorState
          title="Gagal memuat folder"
          message={foldersError}
          actionLabel="Coba lagi"
          onActionPress={() => setRetryTick((v) => v + 1)}
        />
      );
    }
    if (!foldersLoading && folders.length === 0) {
      return (
        <EmptyState
          title="Tidak ada folder"
          message="Tidak ada lagu yang cocok dengan pencarian atau filter aktif."
          icon={
            <Folder
              size={60}
              color={colors.text.disabled}
              strokeWidth={1.5}
            />
          }
        />
      );
    }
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
          disabled={detailLoading || filteredSongs.length === 0}
          style={[
            styles.playAllBtn,
            {
              backgroundColor: colors.primary[500],
              opacity: detailLoading || filteredSongs.length === 0 ? 0.5 : 1,
            },
          ]}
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

      {detailLoading && filteredSongs.length === 0 ? (
        <View style={styles.stateCenter}>
          <ActivityIndicator size="large" color={colors.primary[500]} />
          <Text style={[styles.stateText, { color: colors.text.secondary }]}>
            Memuat lagu…
          </Text>
        </View>
      ) : detailError && filteredSongs.length === 0 ? (
        <ErrorState
          title="Gagal memuat lagu folder"
          message={detailError}
          actionLabel="Coba lagi"
          onActionPress={() => setRetryTick((v) => v + 1)}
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
          renderItem={renderFolderSongItem}
          extraData={currentTrackId}
          contentContainerStyle={{ paddingBottom: 150 }}
        />
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  stateCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  stateText: { fontSize: 14, fontFamily: FONT_FAMILY.regular },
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
