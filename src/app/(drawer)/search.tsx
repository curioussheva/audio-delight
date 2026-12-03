// src/app/search.tsx
import React, { memo, useState, useEffect, useCallback, useRef } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/shared/context/ThemeContext";
import { ScreenList } from "@/shared/components/ui/ScreenList";
import { ScreenLoading } from "@/shared/components/ui/ScreenLoading";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { LibraryScanner } from "@/features/library/api/scanner";
import { formatTime } from "@/shared/utils/time";
import type { Song } from "@/shared/types/audio";
import { safeGoBack } from "@/shared/utils/navigation";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";

export default function SearchScreen() {
  const { theme } = useTheme();
  const { colors, spacing } = theme;
  const router = useRouter();
  const insets = useSafeAreaInsets();

  // Tombol kembali (2026-11-11, perbaikan U-P0-8): layar ini dulu tidak
  // punya affordance kembali sama sekali (headerShown: false global).
  // Kalau dibuka dari drawer tidak ada history untuk back() — jatuh ke
  // Library supaya tombolnya tidak pernah jadi no-op. Sejak 2026-11-12
  // lewat safeGoBack: canGoBack + fallback + debounce 400ms supaya
  // double-tap tidak mengirim GO_BACK kedua ke layar root.
  const handleBack = () => {
    safeGoBack(router);
  };

  // U-P1-16: putar lewat playerStore.playSong — sama seperti Library —
  // bukan setQueue langsung. playSong memberi dedupe tap-cepat,
  // bookkeeping queue/index store, isPlaying store, dan play count.
  // (Koreksi 2026-11-19: `useAudioPlayer` + `loadSong` dihapus 2026-11-18 —
  // tidak ada lagi jalur hook lokal.)
  // Per-node render (2026-11-22): dulu `usePlayerStore()` TANPA selector —
  // SELURUH store dilanggan: tiap tick posisi (~2/dtk) me-render ulang
  // layar Search + daftar hasilnya selama lagu diputar (termasuk saat
  // user sedang mengetik query). Sekarang hanya aksi playSong.
  const playSong = usePlayerStore((state) => state.playSong);

  // LIB-37: pencarian lewat SQL, BUKAN filter klien. Dulu layar ini
  // memakai useLibrary() (halaman pertama 1000 lagu, urut judul) lalu
  // menyaring `songs` di klien — lagu di luar 1000 pertama tidak akan
  // pernah ditemukan. Sekarang query SQL langsung ke
  // LibraryScanner.getLibrarySongs({ searchQuery, searchField, limit:
  // 200 }) — seluruh library bisa dicari, cap 200 hasil saja.
  // Sengaja TIDAK lewat useLibrary: hook itu menulis hasilnya ke
  // store.tracks (dan cache global) — hasil pencarian akan menimpa
  // daftar Library di tab sebelah. Panggilan langsung ke scanner
  // tidak menyentuh store sama sekali.
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [results, setResults] = useState<Song[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  // Dipakai tombol "Coba lagi": menaikkan nonce menjalankan ulang
  // efek pencarian tanpa mengubah query.
  const [searchNonce, setSearchNonce] = useState(0);

  const [filterBy, setFilterBy] = useState<
    "all" | "title" | "artist" | "album"
  >("all");

  // Debounce 250 ms — tiap ketikan tidak memicu query SQL.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!debouncedQuery) {
      setResults([]);
      setSearchError(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    setSearchError(null);
    LibraryScanner.getLibrarySongs({
      searchQuery: debouncedQuery,
      searchField: filterBy,
      limit: 200,
    })
      .then((rows) => {
        if (cancelled) return;
        setResults(rows);
        setSearching(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setSearchError(e?.message ?? "Gagal mencari");
        setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, filterBy, searchNonce]);

  // LIST-10: handler tekan hasil stabil via ref — dulu menutup
  // `results` dan komparator baris mengabaikan onPress, jadi baris yang
  // sama setelah ketikan berikutnya memutar antrean hasil LAMA. Sekarang
  // identitas stabil (hanya berubah bila playSong berubah) dan antrean
  // dibaca terbaru lewat ref; komparator ikut membandingkan onPress.
  const resultsRef = useRef(results);
  resultsRef.current = results;
  const handleResultPress = useCallback(
    (song: Song) => {
      // Antrean = hasil pencarian saat ini; playSong TIDAK me-reorder —
      // antrean dikirim asli + tapIndex sebagai startIndex ke native
      // (B17-P-b, playerStore.ts: rotasi ke index 0 dihapus 2026-11-15).
      playSong(song, resultsRef.current);
    },
    [playSong],
  );

  return (
    <View
      style={[styles.container, { backgroundColor: colors.background.primary }]}
    >
      {/* Search Bar */}
      <View
        style={[
          styles.searchContainer,
          {
            paddingHorizontal: spacing.md,
            paddingBottom: spacing.md,
            paddingTop: insets.top + spacing.md,
          },
        ]}
      >
        {/* Header: tombol kembali + judul */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            marginBottom: spacing.sm,
          }}
        >
          <TouchableOpacity
            onPress={handleBack}
            // U-P2-01: target sentuh 44dp penuh (tombol lingkaran Penpot).
            style={[
              styles.backBtn,
              {
                backgroundColor: colors.background.secondary,
                borderColor: colors.border.light,
              },
            ]}
            accessibilityLabel="Kembali"
            accessibilityRole="button"
          >
            <Ionicons
              name="chevron-back"
              size={24}
              color={colors.text.primary}
            />
          </TouchableOpacity>
          <Text
            style={[
              styles.screenTitle,
              { color: colors.text.primary, marginLeft: spacing.sm },
            ]}
          >
            Cari
          </Text>
        </View>
        <View
          style={[
            styles.searchInput,
            {
              flexDirection: "row",
              alignItems: "center",
              backgroundColor: colors.background.secondary,
              borderRadius: BASE_RADIUS.pill,
              borderWidth: 1,
              borderColor: colors.border.light,
              minHeight: 52,
              paddingHorizontal: spacing.md,
            },
          ]}
        >
          <Ionicons name="search" size={20} color={colors.text.secondary} />
          <TextInput
            style={[
              styles.input,
              {
                flex: 1,
                paddingVertical: spacing.sm,
                marginLeft: spacing.sm,
                color: colors.text.primary,
                fontFamily: FONT_FAMILY.regular,
                fontSize: 16,
              },
            ]}
            placeholder="Cari lagu, artis, album..."
            placeholderTextColor={colors.text.tertiary}
            value={query}
            onChangeText={setQuery}
            autoFocus
          />
          {query ? (
            <TouchableOpacity
              onPress={() => setQuery("")}
              // U-P2-01: ikon 20 tanpa hitSlop lama = 20dp. hitSlop 12 → 44dp.
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Hapus pencarian"
            >
              <Ionicons
                name="close-circle"
                size={20}
                color={colors.text.secondary}
              />
            </TouchableOpacity>
          ) : null}
        </View>

        {/* Filter Chips */}
        <View
          style={[
            styles.filterRow,
            {
              flexDirection: "row",
              marginTop: spacing.sm,
              gap: spacing.xs,
            },
          ]}
        >
          {(["all", "title", "artist", "album"] as const).map((filter) => (
            <TouchableOpacity
              key={filter}
              style={[
                styles.filterChip,
                {
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.xs,
                  borderRadius: BASE_RADIUS.pill,
                  borderWidth: 1,
                  borderColor:
                    filterBy === filter
                      ? colors.accent.primary
                      : colors.border.light,
                  // U-P2-01: chip ±28px lama, di bawah 44dp. minHeight 44
                  // (hitSlop saja tidak cukup: 28 + 2×8 = 44 pas-pasan dan
                  // rapuh terhadap perubahan font) + konten di tengah.
                  minHeight: 44,
                  justifyContent: "center",
                  alignItems: "center",
                  backgroundColor:
                    filterBy === filter
                      ? colors.accent.primary
                      : colors.background.secondary,
                },
              ]}
              onPress={() => setFilterBy(filter)}
              accessibilityRole="button"
              accessibilityLabel={`Filter ${
                filter === "all"
                  ? "semua"
                  : filter === "title"
                    ? "lagu"
                    : filter === "artist"
                      ? "artis"
                      : "album"
              }`}
              accessibilityState={{ selected: filterBy === filter }}
            >
              <Text
                style={{
                  color:
                    filterBy === filter
                      ? colors.accent.onPrimary
                      : colors.text.secondary,
                  fontSize: 14,
                  lineHeight: 20,
                  fontFamily: FONT_FAMILY.semiBold,
                }}
              >
                {filter === "all"
                  ? "Semua"
                  : filter === "title"
                    ? "Lagu"
                    : filter === "artist"
                      ? "Artis"
                      : "Album"}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {/* Results — U-P2-53: daftar hasil lewat pola daftar bersama
          (jalur FlashList: daftar vertikal panjang, bukan bersarang). */}
      <ScreenList
        data={results}
        contentContainerStyle={styles.resultsContent}
        ListHeaderComponent={
          results.length > 0 ? (
            <View style={styles.sectionHeader}>
              <Text
                style={[
                  styles.sectionLabel,
                  { color: colors.text.secondary },
                ]}
              >
                HASIL TERATAS
              </Text>
              <Text
                style={[
                  styles.sectionCount,
                  { color: colors.text.tertiary },
                ]}
              >
                {results.length} hasil
              </Text>
            </View>
          ) : null
        }
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <SearchResultRow
            item={item}
            colors={colors}
            spacing={spacing}
            onPress={handleResultPress}
          />
        )}
        ListEmptyComponent={
          !query ? null : searching ? (
            <View
              style={[
                styles.emptyContainer,
                {
                  padding: spacing.xl,
                  alignItems: "center",
                },
              ]}
            >
              {/* U-P2-53: pola loading bersama. Cabang error di bawah
                  sengaja tidak dimigrasikan (state error + retry). */}
              <ScreenLoading message="Mencari…" />
            </View>
          ) : searchError ? (
            <View
              style={[
                styles.emptyContainer,
                {
                  padding: spacing.xl,
                  alignItems: "center",
                },
              ]}
            >
              <Ionicons
                name="alert-circle-outline"
                size={48}
                color={colors.status.error}
              />
              <Text
                style={[styles.emptyText, { color: colors.text.secondary }]}
              >
                Gagal mencari
              </Text>
              <Text
                style={[styles.emptySub, { color: colors.text.tertiary }]}
              >
                {searchError}
              </Text>
              <TouchableOpacity
                onPress={() => setSearchNonce((n) => n + 1)}
                style={[
                  styles.retryBtn,
                  { borderColor: colors.primary[500] },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Coba lagi mencari"
              >
                <Text
                  style={[styles.retryBtnText, { color: colors.primary[500] }]}
                >
                  Coba lagi
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View
              style={[
                styles.emptyContainer,
                {
                  padding: spacing.xl,
                  alignItems: "center",
                },
              ]}
            >
              {/* U-P2-53: empty state bersama. */}
              <EmptyState
                title="Tidak ada hasil"
                icon={
                  <Ionicons
                    name="search-outline"
                    size={48}
                    color={colors.text.tertiary}
                  />
                }
              />
            </View>
          )
        }
      />
    </View>
  );
}

// ─── SearchResultRow ──────────────────────────────────────────────────────
// Baris hasil pencarian, memo + komparator kustom ala GenreSongRow /
// SongListItem: hanya field tampil + colors/spacing yang dibandingkan,
// plus onPress (LIST-10: identitasnya stabil via ref di induk, jadi
// membandingkannya aman — dulu diabaikan karena arrow baru tiap
// `results` berubah, dan antrean lama tertinggal di baris yang sama).
// Tanpa ini tiap ketikan query me-render ulang SEMUA baris hasil yang
// terlihat, walau datanya tidak berubah.
const SearchResultRow = memo(
  function SearchResultRow({
    item,
    colors,
    spacing,
    onPress,
  }: {
    item: Song;
    colors: any;
    spacing: any;
    onPress: (song: Song) => void;
  }) {
    return (
      <TouchableOpacity
        style={[
          styles.resultItem,
          {
            padding: spacing.md,
            backgroundColor: colors.background.secondary,
            borderColor: colors.border.light,
          },
        ]}
        onPress={() => onPress(item)}
        accessibilityRole="button"
        accessibilityLabel={`${item.title} oleh ${item.artist}`}
      >
        <View style={{ flex: 1 }}>
          <Text
            numberOfLines={1}
            style={[styles.resultTitle, { color: colors.text.primary }]}
          >
            {item.title}
          </Text>
          <Text
            numberOfLines={1}
            style={[styles.resultSub, { color: colors.text.secondary }]}
          >
            {item.artist} • {item.album}
          </Text>
        </View>
        <Text
          style={[styles.resultDuration, { color: colors.text.tertiary }]}
        >
          {formatTime(item.duration)}
        </Text>
      </TouchableOpacity>
    );
  },
  (prev, next) =>
    prev.item.id === next.item.id &&
    prev.item.title === next.item.title &&
    prev.item.artist === next.item.artist &&
    prev.item.album === next.item.album &&
    prev.item.duration === next.item.duration &&
    prev.onPress === next.onPress &&
    prev.colors === next.colors &&
    prev.spacing === next.spacing,
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  searchContainer: {
    // style di-inline
  },
  searchInput: {
    flexDirection: "row",
    alignItems: "center",
  },
  input: {
    flex: 1,
  },
  filterRow: {
    flexDirection: "row",
  },
  filterChip: {
    borderRadius: BASE_RADIUS.pill,
  },
  backBtn: {
    width: 44,
    height: 44,
    borderRadius: BASE_RADIUS.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  screenTitle: {
    fontSize: 24,
    lineHeight: 32,
    fontFamily: FONT_FAMILY.displayBold,
  },
  resultsContent: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 8,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 4,
    paddingBottom: 4,
  },
  sectionLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.semiBold,
    letterSpacing: 1.2,
  },
  sectionCount: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.regular,
  },
  resultItem: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: BASE_RADIUS.lg,
    borderWidth: 1,
    minHeight: 72,
  },
  resultTitle: {
    fontSize: 16,
    lineHeight: 24,
    fontFamily: FONT_FAMILY.semiBold,
  },
  resultSub: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
  },
  resultDuration: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: FONT_FAMILY.regular,
    marginLeft: 12,
  },
  emptyContainer: {
    alignItems: "center",
  },
  emptyText: {
    fontSize: 16,
    lineHeight: 24,
    fontFamily: FONT_FAMILY.semiBold,
    marginTop: 12,
  },
  emptySub: {
    fontSize: 13,
    textAlign: "center",
    marginTop: 8,
  },
  retryBtn: {
    borderWidth: 1,
    borderRadius: BASE_RADIUS.pill,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginTop: 16,
  },
  retryBtnText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: FONT_FAMILY.semiBold,
  },
});
