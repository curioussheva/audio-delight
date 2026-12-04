import React, { memo, useState, useMemo, useCallback, useEffect } from "react";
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
  Binary,
  ChevronRight,
  ChevronLeft,
  Play,
  Activity,
} from "lucide-react-native";
import { useTheme } from "@/shared/context/ThemeContext";
import { pickReadable, AA_NORMAL } from "@/shared/utils/contrast";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import { isLosslessCodec } from "@/shared/utils/audioQuality";
import { SongRow } from "@/features/library/components/SongRow";
import { useStableQueuePress } from "@/features/library/hooks/useStableQueuePress";
import { ScreenList } from "@/shared/components/ui/ScreenList";
import {
  LibraryScanner,
  type LibraryFolderFilter,
  type LibraryFormatSummary,
} from "@/features/library/api/scanner";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { ErrorState } from "@/shared/components/ui/ErrorState";
// Konstanta level modul untuk default favoriteIds — `new Set()` di
// default param membuat identitas Set baru tiap pemanggilan tanpa
// argumen, menggagalkan memo default FileTypeList + renderItem.
const EMPTY_FAVORITE_IDS: Set<string> = new Set();

// ── Codec Metadata (Pristine Mapping) ─────────────────────────────────────────
// CODEC_CONFIG hanya menyimpan presentasi per codec (warna + label).
// Apakah codec itu lossless TIDAK disimpan di sini — dihitung dari
// isLosslessCodec (U-P1-01), supaya tidak ada definisi kedua yang bisa
// melenceng. Per codec saja tidak cukup untuk menentukan HI-RES
// (butuh rate/depth per track) — jadi baris format memakai "Lossless",
// dan HI-RES per track ditentukan QualityBadge di baris lagu.
const CODEC_CONFIG: Record<string, { color: string; label: string }> = {
  FLAC: { color: "#3b82f6", label: "FLAC" },
  WAV: { color: "#8b5cf6", label: "WAV" },
  DSD: { color: "#f59e0b", label: "DSD" },
  DSF: { color: "#f59e0b", label: "DSF" },
  ALAC: { color: "#14b8a6", label: "ALAC" },
  // U-P2-04: abu #94a3b8 gagal kontras di Porcelain (2,35:1) — slate
  // #64748b terukur 3,96:1 di atas tinted-bg Porcelain dan 3,52:1 di Noir.
  MP3: { color: "#64748b", label: "MP3" },
  AAC: { color: "#64748b", label: "AAC" },
  M4A: { color: "#64748b", label: "M4A" },
  OGG: { color: "#64748b", label: "OGG" },
  OPUS: { color: "#64748b", label: "OPUS" },
  AIFF: { color: "#14b8a6", label: "AIFF" },
  DFF: { color: "#f59e0b", label: "DFF" },
  WMA: { color: "#64748b", label: "WMA" },
  APE: { color: "#14b8a6", label: "APE" },
  MKA: { color: "#64748b", label: "MKA" },
};

const getMeta = (codec: string) => {
  const key = codec?.toUpperCase().replace(/\./g, "") || "???";
  const config = CODEC_CONFIG[key] ?? { color: "#64748b", label: key };
  return { ...config, isLossless: isLosslessCodec(key) };
};

// ── FileTypeRow (Main List) ───────────────────────────────────────────────────
const FileTypeRow = memo(({ item, onPress, colors }: any) => {
  const meta = useMemo(() => getMeta(item.codec), [item.codec]);

  const handlePress = useCallback(() => {
    if (Platform.OS !== "web")
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onPress(item);
  }, [item, onPress]);

  return (
    <TouchableOpacity
      onPress={handlePress}
      activeOpacity={0.7}
      style={styles.formatRow}
    >
      <View
        style={[
          styles.codecBadge,
          {
            backgroundColor: `${meta.color}15`,
            borderColor: `${meta.color}40`,
          },
        ]}
      >
        <Text style={[styles.codecLabel, { color: meta.color }]}>
          {meta.label}
        </Text>
        {meta.isLossless && (
          <Activity size={10} color={meta.color} strokeWidth={3} />
        )}
      </View>

      <View style={styles.formatInfo}>
        <Text style={[styles.formatTitle, { color: colors.text.primary }]}>
          {meta.label} Audio {meta.isLossless ? "• Lossless" : ""}
        </Text>
        <Text style={[styles.formatMeta, { color: colors.text.tertiary }]}>
          {item.count} Tracks Collected
        </Text>
      </View>

      <ChevronRight size={18} color={colors.text.disabled} />
    </TouchableOpacity>
  );
});

// memo (audit Library 2026-11-22): komparator default cukup — props
// dari library.tsx stabil (array useMemo + primitif + useCallback +
// Set favorit useMemo), `colors` dari useTheme() internal (objek tema
// statis ALL_THEMES). Tanpa memo, tiap ganti lagu ikut me-render ulang
// daftar + turunan di dalamnya.
export const FileTypeList = memo(function FileTypeList({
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

  const [selectedType, setSelectedType] =
    useState<LibraryFormatSummary | null>(null);
  const [fileTypes, setFileTypes] = useState<LibraryFormatSummary[]>([]);
  const [formatsLoading, setFormatsLoading] = useState(true);
  const [formatsError, setFormatsError] = useState<string | null>(null);
  const [detailSongs, setDetailSongs] = useState<any[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  // Sinyal perubahan DB seperti FolderList: identitas tracks berubah
  // saat scan/enrichment menulis store; query ditunda 2 dtk selama
  // enrichment supaya tick progres tidak memicu GROUP BY berulang.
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

  // Daftar format via SQL GROUP BY atas seluruh DB (format turunan
  // ekstensi), bukan selector atas halaman 1000 lagu termuat.
  useEffect(() => {
    let cancelled = false;
    setFormatsLoading(true);
    LibraryScanner.getLibraryFormats({ searchQuery, filterBy: filterType })
      .then((rows) => {
        if (cancelled) return;
        setFileTypes(rows);
        setFormatsError(null);
        setFormatsLoading(false);
      })
      .catch((e: any) => {
        if (cancelled) return;
        setFormatsError(e?.message ?? "Gagal memuat format");
        setFormatsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [searchQuery, filterType, refreshSource, retryTick]);

  const selectedCodec = selectedType?.codec;
  useEffect(() => {
    if (!selectedCodec) {
      setDetailSongs([]);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    LibraryScanner.getLibraryFormatSongs(selectedCodec, {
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
        setDetailError(e?.message ?? "Gagal memuat lagu format");
        setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCodec, searchQuery, filterType, refreshSource, retryTick]);

  const filteredSongs = detailSongs;

  // LIST-7: onPress stabil via ref (useStableQueuePress) — pola lama
  // `useCallback((t) => onSongPress(t, filteredSongs),
  // [onSongPress, filteredSongs])` + arrow renderItem menutup antrean
  // saat itu; komparator baris detail mengabaikan onPress, jadi antrean
  // detail bisa basi dengan mekanisme IDENTIK LIST-1.
  const handleSongPress = useStableQueuePress(onSongPress, filteredSongs);

  // LIST-5: long-press → Song Detail — dulu useRouter + haptics di
  // dalam FileTypeSongRow (per baris); sekarang satu handler stabil
  // dari induk, diteruskan ke SongRow.
  const router = useRouter();
  const handleSongLongPress = useCallback(
    (track: any) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({ pathname: "/song/[id]", params: { id: track.id } });
    },
    [router],
  );

  // LIST-6/7: baris lagu detail kini SongRow (variant filetype) —
  // onPress stabil dari hook + long-press dari induk, diteruskan
  // langsung (tanpa arrow inline) supaya komparator referensi
  // SongRow hidup.
  const renderFileTypeSongItem = useCallback(
    ({ item }: { item: any }) => (
      <SongRow
        item={item}
        variant="filetype"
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

  if (!selectedType) {
    if (formatsLoading && fileTypes.length === 0) {
      return (
        <View style={styles.stateCenter}>
          <ActivityIndicator size="large" color={colors.primary[500]} />
          <Text style={[styles.stateText, { color: colors.text.secondary }]}>
            Memuat format…
          </Text>
        </View>
      );
    }
    if (formatsError && fileTypes.length === 0) {
      return (
        <ErrorState
          title="Gagal memuat format"
          message={formatsError}
          actionLabel="Coba lagi"
          onActionPress={() => setRetryTick((v) => v + 1)}
        />
      );
    }
    if (!formatsLoading && fileTypes.length === 0) {
      return (
        <EmptyState
          title="Tidak ada format"
          message="Tidak ada lagu yang cocok dengan pencarian atau filter aktif."
          icon={
            <Binary size={60} color={colors.text.disabled} strokeWidth={1.5} />
          }
        />
      );
    }
    return (
      <ScreenList
        data={fileTypes}
        keyExtractor={(item: any) => item.codec}
        renderItem={({ item }: { item: any }) => (
          <FileTypeRow item={item} onPress={setSelectedType} colors={colors} />
        )}
        contentContainerStyle={{ paddingBottom: 120, paddingTop: 10 }}
      />
    );
  }

  const meta = getMeta(selectedType.codec);

  return (
    <View
      style={[styles.container, { backgroundColor: colors.background.primary }]}
    >
      <View
        style={[
          styles.header,
          { backgroundColor: colors.background.secondary },
        ]}
      >
        <TouchableOpacity
          onPress={() => setSelectedType(null)}
          style={styles.backBtn}
        >
          <ChevronLeft size={24} color={colors.primary[500]} />
          <Text style={[styles.backText, { color: colors.primary[500] }]}>
            Formats
          </Text>
        </TouchableOpacity>

        <View style={styles.hero}>
          <View
            style={[
              styles.largeBadge,
              {
                backgroundColor: `${meta.color}15`,
                borderColor: `${meta.color}40`,
              },
            ]}
          >
            <Binary size={42} color={meta.color} strokeWidth={1.5} />
          </View>
          <View style={styles.heroContent}>
            <Text style={[styles.heroTitle, { color: colors.text.primary }]}>
              {meta.label} Archive
            </Text>
            <Text style={[styles.heroSub, { color: colors.text.tertiary }]}>
              {filteredSongs.length}{" "}
              {meta.isLossless
                ? "high-fidelity tracks found in this format."
                : "tracks found in this format."}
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
            Play All {meta.label}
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
          title="Gagal memuat lagu format"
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
          renderItem={renderFileTypeSongItem}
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
  formatRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 16,
    paddingHorizontal: 20,
  },
  codecBadge: {
    width: 64,
    height: 48,
    borderRadius: BASE_RADIUS.md,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 2,
  },
  codecLabel: { fontSize: 14, fontFamily: FONT_FAMILY.bold, letterSpacing: 0.5 },
  formatInfo: { flex: 1, marginLeft: 16 },
  formatTitle: { fontSize: 15, fontFamily: FONT_FAMILY.semiBold },
  formatMeta: { fontSize: 11, marginTop: 4, fontFamily: FONT_FAMILY.medium },

  header: {
    paddingBottom: 24,
    borderBottomLeftRadius: 32,
    borderBottomRightRadius: 32,
  },
  backBtn: {
    flexDirection: "row",
    alignItems: "center",
    padding: 16,
    paddingTop: Platform.OS === "ios" ? 50 : 16,
  },
  backText: { fontSize: 16, fontFamily: FONT_FAMILY.semiBold, marginLeft: 4 },
  hero: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 24,
    gap: 20,
  },
  largeBadge: {
    width: 84,
    height: 84,
    borderRadius: 24,
    borderWidth: 1.5,
    justifyContent: "center",
    alignItems: "center",
  },
  heroContent: { flex: 1 },
  heroTitle: { fontSize: 24, fontFamily: FONT_FAMILY.displayBold, lineHeight: 32 },
  heroSub: { fontSize: 12, fontFamily: FONT_FAMILY.regular, marginTop: 6, lineHeight: 18 },
  playAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 24,
    marginTop: 24,
    height: 52,
    borderRadius: BASE_RADIUS.lg,
    gap: 8,
  },
  // U-P2-04: tanpa `color` — warna teks selalu di-overide inline dengan
  // onPrimary (pickReadable atas primary[500]) di pemakaian style ini.
  playAllText: { fontFamily: FONT_FAMILY.bold, fontSize: 15 },
});
