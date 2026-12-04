import React, {
  useState,
  useCallback,
  useRef,
  useEffect,
  useMemo,
  memo,
} from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Platform,
  Keyboard,
  RefreshControl,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";

// Icons
import {
  ArrowLeft,
  Search,
  ScanText,
  SearchX,
  Filter,
  Sparkles,
  TrendingUp,
} from "lucide-react-native";

// Context & Stores
import { useTheme } from "@/shared/context/ThemeContext";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { useLibrary } from "@/features/library/hooks/useLibrary";
// [FLING] diagnostik sementara (drawDistance 100) — lihat flingDiag.ts.
import { noteFlingStart, noteFlingEnd } from "@/features/library/api/flingDiag";
import { useFavorites } from "@/features/favorites/hooks/useFavorites";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import type { MediaTrack } from "@/features/library/store/libraryStore";
import { selectLibraryStats } from "@/features/library/store/selectors";

// Scan System
import {
  useScanManager,
  useScanFlags,
  useEnrichmentCounts,
} from "@/features/library/hooks/useScanManager";
import { ScanAlreadyRunningError } from "@/features/library/services/UnifiedScanService";
import { createRefreshCoalescer } from "@/features/library/services/refreshCoalescer";
import {
  isLibraryScanRunning,
  shouldRefreshLibraryOnBump,
} from "@/features/library/services/refreshPolicy";
import { useRefreshStore } from "@/shared/store/refreshStore";
import { EnrichMetadataModal } from "@/features/library/components/EnrichMetadataModal";

// Components
import { DrawerMenuButton } from "@/shared/components/ui/DrawerMenuButton";
import { ScreenLoading } from "@/shared/components/ui/ScreenLoading";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { ErrorState } from "@/shared/components/ui/ErrorState";
import { SearchInput } from "@/shared/components/ui/SearchInput";
import { useToastStore } from "@/shared/store/toastStore";
import { FONT_FAMILY, BASE_RADIUS } from "@/shared/constants/themes/base";
import { parseHex } from "@/shared/utils/contrast";
import { SongRow } from "@/features/library/components/SongRow";
import { ScreenList } from "@/shared/components/ui/ScreenList";
import type { ScrollableListHandle } from "@/shared/components/ui/ScreenList";
import { EmptyLibrary } from "@/features/library/components/EmptyLibrary";
import { LibraryScanner } from "@/features/library/api/scanner";
import { LibraryTabBar } from "@/features/library/components/LibraryTabBar";
import { AlbumGrid } from "@/features/library/components/AlbumGrid";
import { ArtistList } from "@/features/library/components/ArtistList";
import { GenreList } from "@/features/library/components/GenreList";
import { FolderList } from "@/features/library/components/FolderList";
import { FileTypeList } from "@/features/library/components/FileTypeList";
import { AlphabetSlider } from "@/features/library/components/AlphabetSlider";
import { scrollToIndexWithFallback } from "@/features/library/utils/scrollToIndexFallback";
import {
  ALPHABET_MIN_ITEMS,
  buildAlphabetIndex,
  exactLetterTarget,
  resolveLetterTarget,
} from "@/features/library/utils/alphabetIndex";
import { PlaylistTab } from "@/features/library/components/PlaylistTab";
import {
  usePlaylistTab,
  isReadOnlyPlaylistId,
} from "@/features/library/hooks/usePlaylistTab";
import { isHiRes, isLosslessCodec } from "@/shared/utils/audioQuality";
import { getSongFormat } from "@/features/library/services/songFileFilter";
import type { Song } from "@/shared/types/audio";
import {
  FLOATING_PLAYER_CLEARANCE,
} from "@/features/player/layout";

// Fase 4: satu pekerjaan refresh yang sedang jalan tidak diduplikasi —
// pemicu kedua (bump kedua, atau pull saat subscriber jalan) mendapat
// promise yang sama. Instans level modul: selamat dari remount tab
// (pola yang sama dengan globalLoadingPromise di useLibrary).
const libraryRefreshCoalescer = createRefreshCoalescer();

// Fase 3 Library: helper yang sama seperti Player (disc ON/OFF) —
// parseHex mengembalikan null untuk hex yang tidak terbaca → fallback
// ke warna asli, bukan hitam buta.
const hexToRGBA = (hex: string, opacity: number): string => {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${opacity})`;
};

// Lazyload-fix (butir 2): keyExtractor stabil level modul — dulu inline di
// JSX tiap FlashList, jadi identitasnya baru tiap render layar dan FlashList
// (PureComponent) melihat prop baru.
const songKeyExtractor = (item: Song) => item.id;

// ── FlashList drawDistance (fling-blank fix 2026-11-20) ────────────────────
// @shopify/flash-list v2 (2.0.2) TIDAK PUNYA estimatedItemSize — prop itu
// hanya ada di v1; di v2 tiap baris diukur otomatis saat mount, dan
// overrideItemLayout hanya mengubah span kolom, bukan ukuran. Satu-satunya
// tuas overscan adalah drawDistance: buffer (dp) di TIAP sisi viewport
// (total buffer = 2× drawDistance); default vendor 250.
//
// ANGKA TERVERIFIKASI (bukan tebakan):
// - Baris SongRow ±77dp — dari styles: konten tertinggi ±53dp
//   (artwork 48 + marginTop 2, atau 3 baris teks ±19+15+13 + gap 3×2)
//   + paddingVertical 20 + marginVertical 4.
// - Viewport daftar ±560dp — layar POCO M6 360×800dp dikurangi header,
//   tab bar, dan floating player.
// - Jendela render total = (viewport + 2×drawDistance) / 77.
//
// RIWAYAT: 500 → total (560+1000)/77 ≈ 20 baris (fling cepat masih bisa
// "ompong"); 2026-11-20 14:54 user minta 50/100 baris — untuk offline
// player, daftar 1000++ lagu itu wajar, dan 15–20 baris terasa sangat
// kurang. Dipilih 50: drawDistance = (50×77 − 560)/2 = 1645 → 1650,
// total (560+3300)/77 ≈ 50 baris. 2026-11-20 15:24 user minta naik ke 100
// baris + periksa perbedaan kinerjanya nanti: drawDistance =
// (100×77 − 560)/2 = 3570, total (560+7140)/77 ≈ 100 baris. Perbandingan
// kinerja (50 vs 100) terjadi di device, sesudah ronde ini — catat saat
// tes: kehalusan fling, baris kosong, berat saat fling + playback, dan
// freeze (lihat laporan library-draw-distance-100-report.md).
//
// TRADE-OFF (baca sebelum menaikkan lagi): tiap baris ekstra = artwork +
// teks yang harus di-mount thread JS; app ini sudah melawan stall thread
// JS (freeze: fling + playback; 2 lag terbesar logcat-6 dari drag slider;
// logcat-7 kembali ≥10 dtk di tengah badai fling). 100 baris = 100
// SongRow + fetch artwork sekaligus di thread JS — ini eksperimen,
// bukan nilai aman. Kalau HP terasa lebih berat atau freeze memburuk,
// tersangka pertama adalah nilai ini — TANGGA FALLBACK: 1650 (≈50 baris)
// → 500 (≈20 baris) → 350.
const LIBRARY_DRAW_DISTANCE_DP = 3570;

// ── useDebouncedValue (SEL-1) ────────────────────────────────────────────────
// Menahan recompute mahal saat enrichment berjalan: nilai terbaru hanya
// diteruskan setelah `delayMs` tanpa perubahan; saat `active` false
// (enrichment selesai) nilai langsung di-flush tanpa tunggu. Dipakai
// stats header + memo grouping (bukan daftar lagu utama — itu harus
// tetap live).
function useDebouncedValue<T>(value: T, delayMs: number, active: boolean): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (!active) {
      setDebounced(value);
      return;
    }
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs, active]);
  return debounced;
}

// ── LibraryHeader (per-node render, 2026-11-22 — pola opsi 2 EQ) ───────────
// Dulu `renderHeader()` adalah fungsi polos DI DALAM LibraryScreen: tiap
// render layar (termasuk tiap tick progres scan) membangun ulang header.
// Sekarang komponen `memo` sendiri yang melanggan potongannya sendiri:
// - `tracks` → hitungan "N tracks • N artists" (selectLibraryStats,
//   ter-debounce 2 dtk selama enrichment — SEL-1);
// - flag scan (via useScanFlags) → tombol scan AUTO/SCAN, filter
//   dimatikan saat scan jalan.
// Hitungan pending + badge Enhance TIDAK lagi di sini: bar header 360 dp
// memuat utility group Search/Filter/Statistik/Scan — pill enrichment
// (ikon + angka) mendorong Filter + Scan keluar layar (2026-11-30).
// Keduanya pindah ke EnrichmentStatsRow, baris stats di bawah header.
// Prop dari layar hanya state lokal pencarian/filter (berubah saat user
// mengetik/mengganti filter — saat itulah header memang harus bangun) +
// handler yang stabil (useCallback). JSX dipindah verbatim dari
// renderHeader lama; perilaku identik.
interface LibraryHeaderProps {
  showSearch: boolean;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  onToggleSearch: () => void;
  filterType: "all" | "lossless" | "hi-res";
  setFilterType: React.Dispatch<
    React.SetStateAction<"all" | "lossless" | "hi-res">
  >;
  onManualRescan: () => void;
  onCancelScan: () => void;
}

const LibraryHeader = memo(function LibraryHeader({
  showSearch,
  searchQuery,
  setSearchQuery,
  onToggleSearch,
  filterType,
  setFilterType,
  onManualRescan,
  onCancelScan,
}: LibraryHeaderProps) {
  const { theme } = useTheme();
  const { colors } = theme;
  const router = useRouter();
  const s = useMemo(() => createStyles(colors), [colors]);

  const tracks = useLibraryStore((st) => st.tracks);
  const isEnriching = useLibraryStore((st) => st.isEnriching);
  // SEL-1: sinyal refresh ter-debounce 2 dtk selama enrichment —
  // tiap updateTrack tidak memicu query stats berulang; flush
  // langsung saat enrichment selesai.
  const debouncedTracks = useDebouncedValue(tracks, 2000, isEnriching);
  // Header stats dari SELURUH DB (getLibraryStats), bukan halaman
  // tracks termuat — "1000 tracks" pada library 1915 lagu adalah
  // bug subset lama. Fallback halaman termuat hanya sebelum query
  // pertama selesai / bila query gagal (stats nol tidak menimpa).
  const fallbackStats = useMemo(
    () => selectLibraryStats(debouncedTracks),
    [debouncedTracks],
  );
  const [dbStats, setDbStats] = useState<{
    totalTracks: number;
    artistsCount: number;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    LibraryScanner.getLibraryStats()
      .then((row) => {
        if (cancelled) return;
        if (row.totalSongs === 0 && debouncedTracks.length > 0) return;
        setDbStats({
          totalTracks: row.totalSongs,
          artistsCount: row.artistsCount,
        });
      })
      .catch(() => {
        // Fallback halaman termuat tetap tampil.
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedTracks]);
  const stats = dbStats ?? fallbackStats;
  const { isManualScanning, isAutoScanning } = useScanFlags();
  const isScanning = isManualScanning || isAutoScanning;
  const { totalTracks = 0, artistsCount = 0 } = stats || {};

  if (showSearch) {
    return (
      <View style={s.searchRow}>
        <TouchableOpacity
          onPress={onToggleSearch}
          hitSlop={12}
          style={s.headerIconBtn}
          accessibilityRole="button"
          accessibilityLabel="Tutup pencarian"
        >
          <ArrowLeft size={24} color={colors.text.primary} />
        </TouchableOpacity>
        {/* Fase 3 Library: bar pencarian bersama (SearchInput) —
            ikon search + tombol hapus sudah di dalamnya. */}
        <View style={{ flex: 1 }}>
          <SearchInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search Artist, Album, Format..."
            autoFocus
          />
        </View>
      </View>
    );
  }

  return (
    <>
      {/* U-P2-49: tombol drawer sekarang komponen bersama
          DrawerMenuButton — perilaku sama (Menu 26, buka drawer), hanya
          target sentuh + label aksesibilitas yang diseragamkan. */}
      <DrawerMenuButton />

      <View style={s.headerCenter}>
        <Text
          style={[s.headerTitle, { color: colors.text.primary }]}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          LIBRARY
        </Text>
        <Text
          style={[s.headerStats, { color: colors.text.secondary }]}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          {totalTracks} tracks • {artistsCount} artists
        </Text>
      </View>

      <View style={s.headerActions}>
        <TouchableOpacity
          onPress={onToggleSearch}
          hitSlop={6}
          style={s.headerIconBtn}
          accessibilityRole="button"
          accessibilityLabel="Cari"
        >
          <Search size={22} color={colors.text.primary} strokeWidth={2} />
        </TouchableOpacity>

        {/* Fase 3 Library: tombol filter memakai mekanisme ON/OFF
            yang sama dengan shuffle/repeat Player (d0ddf23d) — ON =
            disc tint primary 15% + stroke 2.5, OFF = polos. Dulu
            bedanya hanya warna ikon. */}
        <TouchableOpacity
          onPress={() =>
            setFilterType((f) =>
              f === "all" ? "lossless" : f === "lossless" ? "hi-res" : "all",
            )
          }
          hitSlop={6}
          style={[
            s.headerIconBtn,
            filterType !== "all" && {
              backgroundColor: hexToRGBA(colors.primary[500], 0.15),
              borderRadius: 22,
            },
          ]}
          accessibilityRole="button"
          accessibilityLabel="Filter lagu"
          accessibilityState={{ selected: filterType !== "all" }}
          disabled={isScanning}
        >
          <Filter
            size={20}
            color={
              filterType !== "all"
                ? colors.primary[500]
                : colors.text.secondary
            }
            strokeWidth={filterType !== "all" ? 2.5 : 2}
          />
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => router.push("/(drawer)/stats")}
          hitSlop={6}
          style={s.headerIconBtn}
          accessibilityRole="button"
          accessibilityLabel="Statistik Mendengarkan"
        >
          <TrendingUp size={20} color={colors.text.secondary} strokeWidth={2} />
        </TouchableOpacity>

        <TouchableOpacity
          onPress={isScanning ? onCancelScan : onManualRescan}
          hitSlop={6}
          style={[
            s.headerIconBtn,
            s.scanButton,
            isScanning && s.scanButtonActive,
          ]}
          accessibilityRole="button"
          accessibilityLabel={
            isScanning ? "Batalkan pemindaian" : "Pindai ulang library"
          }
        >
          <View style={s.scanningIndicator}>
              {/* 2026-11-23: ikon tombol AUTO/SCAN STATIS selama scan —
                  dulu ActivityIndicator (spinner ke-3 saat scan awal,
                  bareng bar "Discovering files…" + chip "Scanning
                  library…"). Target maks 2 animasi: yang beranimasi
                  tinggal bar + chip. Tombol tetap berfungsi: tap =
                  batalkan scan (onCancelScan). */}
              <ScanText
                size={16}
                color={isScanning ? colors.primary[500] : colors.text.primary}
                strokeWidth={2}
              />
              <Text
                style={[
                  s.scanningText,
                  !isScanning && { color: colors.text.primary },
                ]}
              >
                {isAutoScanning ? "AUTO" : "SCAN"}
              </Text>
          </View>
        </TouchableOpacity>
      </View>
    </>
  );
});

// ── EnrichmentStatsRow (2026-11-30 — header 3 tombol) ────────────────────
// Baris stats enrichment DI BAWAH header: pill Enhance (ikon Sparkles +
// angka, perilaku + label aksesibilitas SAMA dengan badge lama) + teks
// "lagu belum diperkaya". Komponen `memo` sendiri yang melanggan
// hitungannya sendiri (useEnrichmentCounts — hanya hitungan, tanpa objek
// progres) — pola yang sama dengan LibraryHeader: tick
// `enrichmentProgress` tidak membangunkan baris ini, dan baris ini tidak
// membangunkan layar. Tampil hanya bila kondisi lama yang sama:
// bukan saat scan + ada yang belum diperkaya.
interface EnrichmentStatsRowProps {
  onEnhanceMetadata: () => void;
}

const EnrichmentStatsRow = memo(function EnrichmentStatsRow({
  onEnhanceMetadata,
}: EnrichmentStatsRowProps) {
  const { theme } = useTheme();
  const { colors } = theme;
  const s = useMemo(() => createStyles(colors), [colors]);

  const { isManualScanning, isAutoScanning } = useScanFlags();
  const { unenrichedCount, hasPendingEnrichment } = useEnrichmentCounts();
  const isScanning = isManualScanning || isAutoScanning;

  if (isScanning || !hasPendingEnrichment || unenrichedCount <= 0) {
    return null;
  }

  return (
    <View style={s.enrichRow}>
      <TouchableOpacity
        onPress={onEnhanceMetadata}
        hitSlop={12}
        style={s.headerIconBtn}
        accessibilityRole="button"
        accessibilityLabel="Enhance metadata"
      >
        <View style={s.enhanceBadge}>
          <Sparkles size={18} color={colors.status.success} />
          <Text style={s.enhanceBadgeText}>{unenrichedCount}</Text>
        </View>
      </TouchableOpacity>
      <Text style={[s.enrichRowText, { color: colors.status.warning }]}>
        lagu belum diperkaya
      </Text>
    </View>
  );
});

export default function LibraryScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { colors } = theme;
  const router = useRouter();

  // ── Store States (per-node render, 2026-11-22 — pola opsi 2 EQ) ────────
  // Dulu: `const { activeTab, setActiveTab, tracks, setTracks } =
  // useLibraryStore()` TANPA selector — satu langganan ke seluruh store —
  // plus `useScanManager()` yang juga melanggan store utuh. Tiap tick
  // progres scan/enrichment (tiap `set()` store) mengeksekusi ulang
  // fungsi layar ~1500 baris + membangun ulang semua JSX (termasuk
  // FlashList) hanya untuk memperbarui satu angka.
  //
  // Sekarang layar hanya melanggan potongan yang mengubah STRUKTUR-nya:
  // tab aktif, daftar lagu, dan flag boolean scan (berubah hanya saat
  // scan mulai/selesai — bukan tiap tick). Angka progres TIDAK ada di
  // sini: bar/pill progres dilanggan LibraryTabBar sendiri, hitungan
  // header dilanggan LibraryHeader sendiri, pill + hitungan pending
  // dilanggan EnrichmentStatsRow sendiri, chip status dilanggan
  // ScanStatusBar sendiri. Tick progres tidak lagi menyentuh layar ini.
  const activeTab = useLibraryStore((s) => s.activeTab);
  const setActiveTab = useLibraryStore((s) => s.setActiveTab);
  const tracks = useLibraryStore((s) => s.tracks);
  // LIB-50: refreshLibrary tidak lagi setTracks langsung — reload()
  // hook yang menulis store (satu baca, limit eksplisit).

  // Hanya flag + aksi (useScanManager tidak lagi mengembalikan objek
  // progres — lihat useScanManager.ts). `isEnriching` tidak dipakai
  // layar ini lagi (dulu hanya diteruskan ke LibraryTabBar).
  const { isAutoScanning, isManualScanning, manualRescan, cancelScan } =
    useScanManager();

  // ── UI States ──────────────────────────────────────────────────────────────
  const [searchQuery, setSearchQuery] = useState("");
  // LIB-52: pencarian tab Songs lewat SQL (bukan filter klien di
  // atas halaman termuat): debounce 250 ms + query getLibrarySongs
  // halaman 200 + pagination ke state lokal, terpisah dari
  // store.tracks. Tab grouping query summary SQL sendiri.
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [sqlSearchResults, setSqlSearchResults] = useState<
    MediaTrack[] | null
  >(null);
  const [sqlSearching, setSqlSearching] = useState(false);
  const [sqlSearchHasMore, setSqlSearchHasMore] = useState(false);
  // Kunci query hasil SQL terakhir — hasil filter/search lama tidak
  // tampil sesudah query berubah (filter klien sementara yang tampil).
  const [sqlSearchKey, setSqlSearchKey] = useState<string | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // U-P1-30: state pengendali EnrichMetadataModal (dulu tidak ada — tombol
  // Enhance + render modal sama-sama dikomentari).
  const [showEnrichModal, setShowEnrichModal] = useState(false);
  const [filterType, setFilterType] = useState<"all" | "lossless" | "hi-res">(
    "all",
  );

  // (Fase 3 Library: ref input pencarian dihapus — fokus ditangani
  // SearchInput lewat autoFocus saat baris pencarian tampil.)
  // FASE 4: penjaga refresh foreground (cooldown + durasi background
  // J3-1) SUDAH PINDAH ke useForegroundRefreshCoordinator di root —
  // listener AppState ganda di sini dihapus; efek ini hanya berlangganan
  // refreshKey (lihat efek subscriber di bawah).
  const BOTTOM_COMPENSATION = Platform.OS === "ios" ? insets.bottom + 20 : 30;

  // Lazyload-fix (butir 2): dulu `const { playSong, currentSong } = usePlayerStore()`
  // berlangganan SELURUH store — tick posisi 500ms (`__positionWatcher` di
  // playerStore, set({ position }) tiap tick) me-render ulang layar ~2×/dtk
  // selama lagu diputar, tepat saat fling-scroll. Sekarang hanya id lagu yang
  // diputar (primitif — stabil selama posisi/durasi berubah) + aksi playSong
  // (stabil, aksi zustand). Layar tetap me-render ulang saat lagu berganti.
  const playSong = usePlayerStore((s) => s.playSong);
  const currentSongId = usePlayerStore((s) => s.currentSong?.id);
  const showToast = useToastStore((s) => s.showToast);

  // 🔥 FIX: list harus punya ruang untuk FloatingPlayer + tab bar.
  // Sebelumnya padding bawah cuma 30 (Android), tapi FloatingPlayer sendiri
  // sudah 72 + margin, jadi item terakhir tertutupi.
  const FLOATING_BOTTOM =
    BOTTOM_COMPENSATION + FLOATING_PLAYER_CLEARANCE * (currentSongId ? 1 : 0);

  // Styles with colors
  const s = useMemo(() => createStyles(colors), [colors]);

  // ── Library Hooks ──────────────────────────────────────────────────────────
  // U-P1-39: error dari useLibrary dibaca langsung — dulu dibuang, jadi
  // gagal muat hanya masuk console.
  // U-P2-03: dulu lewat useOptimizedLibrary, tapi nilai yang dipakai dari
  // hook itu hanya loading/error/reload + favorit — processedSongs-nya
  // (return `songs`) tidak pernah dipakai, dan filterBy yang dikirim
  // ("all"/"lossless"/"hi-res") tidak cocok dengan nilai yang dipahami
  // hook itu ("favorites"/"format-flac"/"sample-rate-hi-res"/...).
  // Panggil useLibrary + useFavorites langsung supaya tidak ada komputasi
  // filter/sort yang hasilnya dibuang.
  const { loading, error: libraryError, reload, loadMore, hasMore } =
    useLibrary();
  const { isFavorite, toggleFavorite, favoriteIds, favoriteSongs } =
    useFavorites();

  // ── Playlist (tab playlist) ──────────────────────────────────────────────
  // LIB-55: state + memo + efek + handler playlist tinggal di
  // usePlaylistTab (hook) + PlaylistTab (komponen).
  const playlistTab = usePlaylistTab({ favoriteSongs, activeTab });
  // tracks.isFavorite) — dulu dibuat ulang dari array favoriteIds
  // tiap daftar berubah.
  const favoriteIdSet = useLibraryStore((s) => s.favoriteIdSet);

  // ── Library Stats ──────────────────────────────────────────────────────────
  // Hitungan header ("N tracks • N artists") DULU dihitung di sini dari
  // `tracks` — pindah ke LibraryHeader (komponen memo di bawah), yang
  // melanggan `tracks` sendiri. Layar tidak lagi membangun ulang stats
  // tiap render.

  // ── CORE LOGIC: Reactive Filtering ─────────────────────────────────────────
  const filteredSource = useMemo(() => {
    // LIB-52: saat mencari dan hasil SQL sudah ada, pakai hasil SQL
    // (seluruh library, ter-pagination) — bukan filter klien di atas
    // halaman termuat. Selama debounce/query berjalan, pakai filter
    // klien sementara supaya daftar tidak berkedip kosong.
    const sqlKey = `${debouncedSearchQuery}|${filterType}`;
    if (
      ((searchQuery.trim() && debouncedSearchQuery) ||
        filterType !== "all") &&
      sqlSearchResults !== null &&
      sqlSearchKey === sqlKey
    ) {
      return sqlSearchResults;
    }

    let source = tracks ?? [];

    // Filter klien sementara (selama debounce/query SQL): definisi
    // yang sama dengan SQL — multi-term lintas title/artist/album/
    // albumArtist/folder/codec/genre/filename/format, nama kosong
    // terbaca sebagai label Unknown-nya.
    if (searchQuery.trim()) {
      const terms = searchQuery.toLowerCase().split(/\s+/).filter(Boolean);
      source = source.filter((t) => {
        const fields = [
          t.title,
          t.artist?.trim() || "Unknown Artist",
          t.album?.trim() || "Unknown Album",
          t.albumArtist,
          t.folder?.trim() || "Music",
          t.codec,
          t.genre?.trim() || "Unknown Genre",
          t.filename,
          getSongFormat(t.filename, t.codec) ?? undefined,
        ].map((f) => (f ?? "").toLowerCase());
        return terms.every((term) =>
          fields.some((f) => f.includes(term)),
        );
      });
    }

    // Kualitas dari format efektif (ekstensi dulu, codec fallback) —
    // definisi yang sama dengan SQL semua tab. File .flac dengan
    // codec kosong masuk Lossless; M4A tidak diklaim lossless.
    if (filterType === "lossless") {
      source = source.filter((t) =>
        isLosslessCodec(getSongFormat(t.filename, t.codec)),
      );
    } else if (filterType === "hi-res") {
      source = source.filter((t) =>
        isHiRes({
          codec: getSongFormat(t.filename, t.codec) ?? undefined,
          sampleRate: t.sampleRate,
          bitDepth: t.bitDepth,
        }),
      );
    }

    return source;
  }, [
    tracks,
    searchQuery,
    filterType,
    debouncedSearchQuery,
    sqlSearchResults,
    sqlSearchKey,
  ]);

  // LIB-52: debounce 250 ms — tiap ketikan tidak memicu query SQL.
  useEffect(() => {
    const t = setTimeout(
      () => setDebouncedSearchQuery(searchQuery.trim()),
      250,
    );
    return () => clearTimeout(t);
  }, [searchQuery]);

  // LIB-52: search/filter SQL tab Songs atas SELURUH library,
  // halaman 200 lagu + pagination (onEndReached memuat halaman
  // berikut) — hasil search/filter tidak terpotong diam-diam di 200
  // maupun subset halaman termuat. Tab grouping tidak memakai hasil
  // ini: query summary SQL mereka menerima search/filter langsung
  // tanpa cap lagu.
  useEffect(() => {
    if (
      (!debouncedSearchQuery && filterType === "all") ||
      activeTab !== "song"
    ) {
      setSqlSearchResults(null);
      setSqlSearchKey(null);
      setSqlSearchHasMore(false);
      setSqlSearching(false);
      return;
    }
    let cancelled = false;
    setSqlSearching(true);
    LibraryScanner.getLibrarySongs({
      searchQuery: debouncedSearchQuery,
      searchField: "all",
      filterBy:
        filterType === "lossless"
          ? "lossless"
          : filterType === "hi-res"
            ? "hi-res"
            : "all",
      limit: 200,
    })
      .then((rows) => {
        if (cancelled) return;
        setSqlSearchResults(rows as unknown as MediaTrack[]);
        setSqlSearchKey(`${debouncedSearchQuery}|${filterType}`);
        setSqlSearchHasMore(rows.length === 200);
        setSqlSearching(false);
      })
      .catch((e) => {
        if (cancelled) return;
        // Gagal query = jatuh kembali ke filter klien (perilaku lama),
        // bukan daftar kosong.
        console.error("[Library] Pencarian SQL gagal:", e);
        setSqlSearchResults(null);
        setSqlSearchKey(null);
        setSqlSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedSearchQuery, filterType, activeTab]);

  // Halaman berikut hasil search Songs (offset = hasil termuat).
  // Guard race: halaman query lama tidak menempel ke hasil query baru.
  const sqlQueryKeyRef = useRef(`${debouncedSearchQuery}|${filterType}`);
  sqlQueryKeyRef.current = `${debouncedSearchQuery}|${filterType}`;
  const loadMoreSearch = useCallback(() => {
    if (
      (!debouncedSearchQuery && filterType === "all") ||
      !sqlSearchHasMore ||
      sqlSearching ||
      sqlSearchResults === null
    ) {
      return;
    }
    const queryAtStart = debouncedSearchQuery;
    const keyAtStart = `${debouncedSearchQuery}|${filterType}`;
    setSqlSearching(true);
    LibraryScanner.getLibrarySongs({
      searchQuery: queryAtStart,
      searchField: "all",
      filterBy:
        filterType === "lossless"
          ? "lossless"
          : filterType === "hi-res"
            ? "hi-res"
            : "all",
      limit: 200,
      offset: sqlSearchResults.length,
    })
      .then((rows) => {
        if (sqlQueryKeyRef.current !== keyAtStart) return;
        setSqlSearchResults((prev) => {
          if (prev === null) return prev;
          const seen = new Set(prev.map((t) => t.id));
          return [
            ...prev,
            ...(rows as unknown as MediaTrack[]).filter(
              (t) => !seen.has(t.id),
            ),
          ];
        });
        setSqlSearchHasMore(rows.length === 200);
        setSqlSearching(false);
      })
      .catch((e) => {
        console.error("[Library] Pencarian SQL gagal:", e);
        setSqlSearchHasMore(false);
        setSqlSearching(false);
      });
  }, [
    debouncedSearchQuery,
    sqlSearchHasMore,
    sqlSearching,
    sqlSearchResults,
    filterType,
  ]);

  // Tab grouping (Albums/Artists/Genres/Folders/Formats) membaca
  // summary SQL seluruh DB sendiri-sendiri — layar hanya meneruskan
  // search ter-debounce + filter (pola Folder/Formats).

  // ── CORE LOGIC: Reactive Filtering + URI Safety ───────────────────────────
  // U-P2-03: dulu ada memo `validSongs` yang mem-filter filteredSource
  // tapi kedua cabangnya `return true` — no-op. Lagu tanpa URI tetap
  // ditampilkan (keputusan lama), jadi filter-nya dihapus dan pemakai
  // memakai filteredSource langsung.

  // ── Lifecycle & Sync ───────────────────────────────────────────────────────
  // U-P2-06: kembalikan boolean supaya pemanggil tahu refresh berhasil
  // atau gagal — LibraryTabBar menembak haptic sukses hanya bila true.
  // FASE 4: dibungkus coalescer — pemanggil kedua saat refresh jalan
  // mendapat promise yang sama (bukan pekerjaan ganda).
  // N25: spinner milik PEMANGGIL, bukan pekerjaan coalescer — dulu
  // setRefreshing(true) ada di DALAM task, jadi pull-to-refresh yang
  // "nebeng" refresh subscriber (refreshKey) mendapat promise yang sama
  // tanpa pernah menjalankan task-nya dan spinner tidak tampil. Sekarang
  // tiap pemanggil dengan showRefreshIndicator menyalakan spinnernya
  // sendiri selama menunggu promise itu (penunggu yang sama-sama
  // menunggu pekerjaan yang sama selesai di saat yang sama, jadi tidak
  // ada spinner yang mati prematur).
  const refreshLibrary = useCallback(
    async (showRefreshIndicator = false): Promise<boolean> => {
      if (showRefreshIndicator) setRefreshing(true);
      try {
        return await libraryRefreshCoalescer.run(async () => {
          // LIB-50: JANGAN baca dua kali (getLibrarySongs + reload) dan
          // JANGAN potong tracks ke halaman 1. Satu baca lewat reload()
          // dengan limit eksplisit = jumlah halaman termuat (min. 1000):
          // store tetap memegang semua halaman yang sudah dimuat
          // loadMore, dan cache/offset hook ikut tersinkron. Galat query
          // ditangkap loadSongs (reload kembalikan false) — catch di
          // bawah hanya jaring pengaman; tanpa setTracks, daftar lama
          // tetap tampil (N3).
          const loadedCount = useLibraryStore.getState().tracks.length;
          return reload(Math.max(1000, loadedCount));
        });
      } catch (err) {
        console.error("Refresh Error:", err);
        return false;
      } finally {
        if (showRefreshIndicator) setRefreshing(false);
      }
    },
    [reload],
  );

  // FASE 4 — refreshKey global: SATU jalur refresh terkoordinasi.
  // Dulu: listener AppState di sini (debounce 500ms) + quickDiff di
  // useScanManager (debounce 800ms) jalan sendiri-sendiri — refresh
  // Library bisa baca DB SEBELUM diff ditulis (UI ketinggalan satu
  // resume), dan bisa baca DI TENGAH scan (daftar sebagian/kosong).
  // Sekarang koordinator foreground (ter-mount di root) menjalankan
  // diff DULU lalu bump; efek ini hanya menjalankan refreshLibrary.
  // Refresh ini tetap dibutuhkan walau diff sudah jalan: quickDiff
  // TIDAK PERNAH setTracks (return kosong saat auto-scan mati, default
  // OFF) — tanpa refresh ini UI tidak menampilkan lagu baru/hilang.
  // - dilewat bila alasan bump bukan untuk daftar lagu (mis.
  //   "playlist-change" — lagu tidak berubah);
  // - dilewat bila scan sedang jalan — bump penutup scan yang akan
  //   me-refresh (baca DB saat tulis diff berjalan = daftar sebagian).
  // Ref dipakai supaya efek hanya bergantung pada refreshKey: identitas
  // refreshLibrary berubah saat reload berubah (offset useLibrary),
  // dan efek tidak boleh jalan ulang hanya karena itu.
  const refreshLibraryRef = useRef(refreshLibrary);
  refreshLibraryRef.current = refreshLibrary;
  const refreshKey = useRefreshStore((s) => s.refreshKey);
  useEffect(() => {
    if (refreshKey === 0) return;
    const { lastReason } = useRefreshStore.getState();
    if (!shouldRefreshLibraryOnBump(lastReason)) return;
    if (isLibraryScanRunning(useLibraryStore.getState())) {
      console.log("[Library] Refresh dilewat: scan sedang berjalan");
      return;
    }
    void refreshLibraryRef.current(false);
  }, [refreshKey]);

  // Close search when tab changes
  useEffect(() => {
    if (showSearch) {
      setShowSearch(false);
      setSearchQuery("");
    }
    // LIB-55: tutup detail playlist saat pindah tab tinggal di
    // usePlaylistTab (efek atas activeTab).
  }, [activeTab]);

  // ── Handlers ───────────────────────────────────────────────────────────────
  // useCallback (bukan fungsi polos): diteruskan ke LibraryHeader +
  // EmptyLibrary yang di-memo — identitas stabil supaya memo tidak
  // batal tiap render layar. Guard baca flag dari closure (boolean,
  // berubah jarang); progres diteruskan ke store lewat getState().
  const handleManualRescan = useCallback(async () => {
    if (isManualScanning || isAutoScanning) return;

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    try {
      await manualRescan((progress) => {
        useLibraryStore.getState().updateManualScanProgress(progress);
      });

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (error) {
      // N27: rescan kedua yang dimulai hampir bersamaan dengan rescan
      // dari Settings (atau tap ganda) — bukan kegagalan dan jangan diam
      // saja (dulu hanya console.error + haptic). Rescan pertama tetap
      // jalan; beri tahu user lewat toast info.
      if (error instanceof ScanAlreadyRunningError) {
        showToast("Rescan sedang berjalan.", "info");
      } else {
        console.error("Manual scan failed:", error);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }
    } finally {
      // FASE 4: jangan refresh langsung — bump, biar subscriber yang
      // refresh lewat SATU jalur (dengan guard scan + dedup). Bump juga
      // saat scan GAGAL: DB bisa tertulis sebagian, UI harus menampilkan
      // keadaan sebenarnya, bukan daftar lama. finishManualScan sudah
      // jalan di finally UnifiedScanService.manualScan, jadi guard scan
      // di subscriber tidak akan melewatkan bump ini.
      useRefreshStore.getState().bumpRefreshKey("manual-scan", "library");
    }
  }, [isManualScanning, isAutoScanning, manualRescan, showToast]);

  // Guard baca hitungan lewat getState() (bukan langganan): layar tidak
  // boleh bangun tiap unenrichedCount berubah — pill-nya hidup di
  // EnrichmentStatsRow, yang melanggan hitungan itu sendiri.
  const handleEnhanceMetadata = useCallback(() => {
    if (useLibraryStore.getState().unenrichedCount === 0) return;
    setShowEnrichModal(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  // ── Playlist handlers (F) ────────────────────────────────────────────────
  // Pola yang sama dengan layar drawer Playlist


  // useCallback: diteruskan ke LibraryHeader (memo) — identitas hanya
  // berubah saat showSearch berubah (saat itulah header memang harus
  // ganti mode pencarian/tidak).
  const toggleSearch = useCallback(() => {
    if (showSearch) {
      setSearchQuery("");
      setShowSearch(false);
      Keyboard.dismiss();
    } else {
      // Fase 3 Library: fokus ditangani SearchInput (autoFocus saat
      // baris pencarian tampil), bukan ref + setTimeout.
      setShowSearch(true);
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, [showSearch]);

  const onRefresh = useCallback(() => {
    return refreshLibrary(true);
  }, [refreshLibrary]);

  // ── AlphabetSlider — tab Songs (2026-11-30) ──────────────────────────
  // Daftar Songs selalu urut judul ASC (useLibrary default sortBy =
  // "title-asc"; layar ini tidak punya pengalih sort), jadi slider
  // alfabetis selalu valid di tab ini — tidak perlu gerbang sort.
  // Indeks dihitung dari filteredSource (daftar TAMPIL: ikut filter
  // Lossless/Hi-Res + hasil pencarian SQL, keduanya tetap urut judul).
  const songsListRef = useRef<ScrollableListHandle | null>(null);
  const songsIndex = useMemo(
    () => buildAlphabetIndex(filteredSource, (t) => t.title ?? ""),
    [filteredSource],
  );
  const showSongsSlider =
    activeTab === "song" && filteredSource.length > ALPHABET_MIN_ITEMS;
  const [pendingLetter, setPendingLetter] = useState<string | null>(null);

  const scrollSongsToIndex = useCallback((targetIndex: number) => {
    // LIST-9: helper bersama (dulu inline di sini) — FlashList v2
    // TIDAK punya onScrollToIndexFailed; gagal → offset perkiraan
    // (baris lagu ±72 dp: artwork 48 + padding 20 + margin 4) + retry.
    scrollToIndexWithFallback(songsListRef.current, targetIndex, 72);
  }, []);

  const handleSongsLetter = useCallback(
    (letter: string) => {
      // Ketuk baru membatalkan huruf tertunda sebelumnya (jangan sampai
      // retry ekor menarik daftar sesudah user memilih huruf lain).
      setPendingLetter(null);
      const exact = exactLetterTarget(songsIndex, letter);
      if (exact !== null) {
        scrollSongsToIndex(exact);
        return;
      }
      // Huruf belum ada di halaman termuat — mungkin di ekor. Muat
      // halaman berikut (search/filter SQL atau Songs biasa), lalu
      // coba lagi.
      const sqlMode = Boolean(debouncedSearchQuery) || filterType !== "all";
      if (sqlMode ? sqlSearchHasMore : hasMore) {
        setPendingLetter(letter);
        if (sqlMode) loadMoreSearch();
        else void loadMore();
        return;
      }
      // Sudah termuat semua dan huruf memang tidak ada → clamp ke huruf
      // terdekat (tidak pernah lompat ke lagu yang salah).
      const nearest = resolveLetterTarget(songsIndex, letter);
      if (nearest !== null) scrollSongsToIndex(nearest);
    },
    [
      songsIndex,
      hasMore,
      loadMore,
      scrollSongsToIndex,
      debouncedSearchQuery,
      filterType,
      sqlSearchHasMore,
      loadMoreSearch,
    ],
  );

  // Retry huruf tertunda sesudah loadMore menambah daftar.
  useEffect(() => {
    if (!pendingLetter) return;
    const exact = exactLetterTarget(songsIndex, pendingLetter);
    if (exact !== null) {
      setPendingLetter(null);
      scrollSongsToIndex(exact);
      return;
    }
    const sqlMode = Boolean(debouncedSearchQuery) || filterType !== "all";
    if (sqlMode ? sqlSearchHasMore : hasMore) {
      if (sqlMode) loadMoreSearch();
      else void loadMore();
      return;
    }
    const nearest = resolveLetterTarget(songsIndex, pendingLetter);
    setPendingLetter(null);
    if (nearest !== null) scrollSongsToIndex(nearest);
  }, [
    songsIndex,
    pendingLetter,
    hasMore,
    loadMore,
    scrollSongsToIndex,
    debouncedSearchQuery,
    filterType,
    sqlSearchHasMore,
    loadMoreSearch,
  ]);

  // ── Render Helpers ─────────────────────────────────────────────────────────
  // Header DULU fungsi polos di sini (renderHeader) — pindah ke
  // LibraryHeader (memo, di atas) yang melanggan potongannya sendiri.

  const renderContent = () => {
    // F: detail playlist — tap row playlist di tab playlist membuka
    // daftar lagunya di dalam tab (pola yang sama dengan layar drawer
    // Playlist); "favorites" menampilkan lagu favorit. Dicek paling
    // dulu supaya detail tetap tampil walau ada teks pencarian.
    if (playlistTab.selectedPlaylist) {
      return (
      <PlaylistTab
        tab={playlistTab}
        favoriteCount={favoriteIds.length}
        renderSongItem={renderPlaylistSongItem}
        listContentStyle={listContentStyle}
        currentSongId={currentSongId}
        drawDistance={LIBRARY_DRAW_DISTANCE_DP}
      />
      );
    }

    // Loading/galat/empty halaman Songs hanya menggerbang tab Songs:
    // tab grouping + playlist membaca DB sendiri dan tetap tampil
    // walau halaman tracks kosong/gagal.
    if (activeTab === "song" && loading && tracks.length === 0) {
      return (
        <View style={s.center}>
          {/* U-P2-53: pola loading bersama. */}
          <ScreenLoading message="Loading library..." />
        </View>
      );
    }

    // U-P1-39: gagal muat tampil jujur + bisa coba lagi — dulu hanya
    // console.error dan layar jatuh ke EmptyLibrary seolah tidak ada lagu.
    if (activeTab === "song" && libraryError && tracks.length === 0) {
      return (
        <View style={s.center}>
          {/* Fase 3 Library: keadaan galat bersama (ErrorState),
              bukan cabang inline dengan tombol retry sendiri. */}
          <ErrorState
            title="Gagal memuat library"
            message={libraryError}
            actionLabel="Coba lagi"
            onActionPress={onRefresh}
          />
        </View>
      );
    }

    // "No results" hanya tab Songs — tab grouping punya empty state
    // sendiri dari query SQL mereka (dulu Formats terhalang guard ini
    // walau query Formats sendiri menemukan hasil via filename/format).
    // Jangan berkedip selama query SQL masih berjalan.
    if (
      activeTab === "song" &&
      filteredSource.length === 0 &&
      searchQuery.length > 0 &&
      !sqlSearching
    ) {
      return (
        <View style={s.emptySearch}>
          {/* U-P2-53: empty state bersama. State error (di atas) dan
              EmptyLibrary (di bawah) sengaja tidak dimigrasikan — lihat
              EmptyState.tsx. */}
          <EmptyState
            title="No results found"
            message="Try different keywords or check your spelling"
            icon={
              <SearchX
                size={60}
                color={colors.text.disabled}
                strokeWidth={1.5}
              />
            }
          />
        </View>
      );
    }

    if (activeTab === "song" && tracks.length === 0) {
      return (
        // Batas 2 animasi notif: EmptyLibrary hanya terima flag scan —
        // statusnya statis ("Memindai library…"); angka progres hidup
        // di bar LibraryTabBar.
        <EmptyLibrary
          colors={colors}
          onScan={handleManualRescan}
          isScanning={isManualScanning || isAutoScanning}
        />
      );
    }
 
    switch (activeTab) {
      case "song":
        return (
          <ScreenList
            listRef={songsListRef}
            data={filteredSource}
            keyExtractor={songKeyExtractor}
            contentContainerStyle={songsListContentStyle}
            renderItem={renderSongItem}
            extraData={currentSongId}
            // Fling-blank fix: buffer render tiap sisi viewport
            // (lihat LIBRARY_DRAW_DISTANCE_DP).
            drawDistance={LIBRARY_DRAW_DISTANCE_DP}
            // U-P1-39: pull-to-refresh — RefreshControl diimpor tapi dulu
            // tidak pernah dipakai.
            refreshControl={songsRefreshControl}
            // N2: library terpotong diam-diam di 1000 lagu — `loadMore`
            // dulu tidak pernah dipanggil siapa pun. Tab Songs kini
            // memuat halaman berikut saat mendekati ujung daftar.
            // Tab grouping membaca SQL seluruh DB sendiri, tidak
            // bergantung pagination ini. Saat search aktif,
            // onEndReached memuat halaman hasil search berikutnya.
            // Guard di loadMore (hasMore / loading / promise in-flight)
            // menahan pemanggilan ganda; habisnya halaman ditandai
            // hasMore=false saat satu halaman kembali < limit.
            onEndReached={
              debouncedSearchQuery || filterType !== "all"
                ? loadMoreSearch
                : loadMore
            }
            onEndReachedThreshold={0.5}
            // [FLING] diagnostik sementara (drawDistance 100): satu
            // baris per fling (mulai/selesai momentum), bukan per scroll.
            onMomentumScrollBegin={(e) =>
              noteFlingStart("songs", e.nativeEvent.contentOffset.y)
            }
            onMomentumScrollEnd={(e) =>
              noteFlingEnd("songs", e.nativeEvent.contentOffset.y)
            }
          />
        );
      case "album":
        return (
          <AlbumGrid
            searchQuery={debouncedSearchQuery}
            filterType={filterType}
            currentTrackId={currentSongId}
            favoriteIds={favoriteIdSet}
            onSongPress={handleSongPress}
            onToggleFavorite={toggleFavorite}
          />
        );
      case "artist":
        return (
          <ArtistList
            searchQuery={debouncedSearchQuery}
            filterType={filterType}
            currentTrackId={currentSongId}
            favoriteIds={favoriteIdSet}
            onSongPress={handleSongPress}
            onToggleFavorite={toggleFavorite}
          />
        );
      case "genre":
        return (
          <GenreList
            searchQuery={debouncedSearchQuery}
            filterType={filterType}
            currentTrackId={currentSongId}
            favoriteIds={favoriteIdSet}
            onSongPress={handleSongPress}
            onToggleFavorite={toggleFavorite}
          />
        );
      case "folder":
        return (
          <FolderList
            searchQuery={debouncedSearchQuery}
            filterType={filterType}
            currentTrackId={currentSongId}
            favoriteIds={favoriteIdSet}
            onSongPress={handleSongPress} // Pakai bridge
            onToggleFavorite={toggleFavorite}
          />
        );
      case "filetype":
        return (
          <FileTypeList
            searchQuery={debouncedSearchQuery}
            filterType={filterType}
            currentTrackId={currentSongId}
            favoriteIds={favoriteIdSet}
            onSongPress={handleSongPress} // Pakai bridge
            onToggleFavorite={toggleFavorite}
          />
        );
      case "playlist":
        return (
      <PlaylistTab
        tab={playlistTab}
        favoriteCount={favoriteIds.length}
        renderSongItem={renderPlaylistSongItem}
        listContentStyle={listContentStyle}
        currentSongId={currentSongId}
        drawDistance={LIBRARY_DRAW_DISTANCE_DP}
      />
        );
      default:
        return null;
    }
  };


  // ── BRIDGE: Convert MediaTrack to Song for Player ──────────────────────────
  const handleSongPress = useCallback((track: any, queue: any[]) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    // Kita lakukan casting ke 'any' lalu ke 'Song' di dalam store
    // Ini menyelesaikan error TS2322 pada AlbumGrid, GenreList, dll.
    playSong(track, queue);
  }, [playSong]);

  // LIST-1: onPress stabil via ref — dulu renderSongItem memakai arrow
  // inline yang menutup `filteredSource`/`selectedSongs`, tapi komparator
  // SongRow (dulu SongListItem) mengabaikan onPress, jadi baris yang sama
  // (id sama)
  // tetap memakai closure lama setelah filter/playlist berganti → ketuk
  // lagu memutar dengan antrean LAMA. Sekarang handler stabil (identitas
  // hanya berubah bila handleSongPress berubah) dan membaca sumber
  // TERBARU lewat ref.
  const filteredSourceRef = useRef(filteredSource);
  filteredSourceRef.current = filteredSource;
  const selectedSongsRef = useRef(playlistTab.selectedSongs);
  selectedSongsRef.current = playlistTab.selectedSongs;
  const onSongPress = useCallback(
    (song: Song) => handleSongPress(song, filteredSourceRef.current),
    [handleSongPress],
  );
  const onPlaylistSongPress = useCallback(
    (song: Song) => handleSongPress(song, selectedSongsRef.current),
    [handleSongPress],
  );

  // LIST-5: long-press → Song Detail — dulu di dalam SongRow
  // (useRouter per baris); sekarang satu handler stabil dari induk.
  const handleSongLongPress = useCallback(
    (song: Song) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({ pathname: "/song/[id]", params: { id: song.id } });
    },
    [router],
  );

  // ── Stabilisasi FlashList (lazyload-fix butir 2) ─────────────────────────
  // Dulu renderItem/keyExtractor/contentContainerStyle/refreshControl dibuat
  // ulang (inline) tiap render layar — FlashList (PureComponent) melihat
  // prop baru dan me-render ulang list, tepat saat fling. Sekarang semuanya
  // referensi stabil: renderItem hanya berubah bila lagu yang diputar /
  // favorit / warna / antrean berubah. `extraData={currentSongId}` memberi
  // tahu FlashList untuk me-render ulang baris saat lagu yang diputar
  // berganti, walau `data` tidak berubah. Semua dep di bawah stabil selama
  // playback (isFavorite: useCallback atas favoriteIds; toggleFavorite:
  // aksi store; handleSongPress: useCallback atas playSong; filteredSource /
  // selectedSongs: useMemo).
  const listContentStyle = useMemo(
    () => ({ paddingBottom: FLOATING_BOTTOM, paddingHorizontal: 12 }),
    [FLOATING_BOTTOM],
  );

  // AlphabetSlider (2026-11-30): strip 24 dp di tepi kanan menutupi
  // tombol hati/durasi baris lagu — beri ruang 28 dp di kanan hanya saat
  // slider tampil. Daftar detail playlist tetap pakai listContentStyle
  // (tanpa slider, tanpa ruang ekstra).
  const songsListContentStyle = useMemo(
    () => ({
      ...listContentStyle,
      paddingRight: showSongsSlider ? 40 : 12,
    }),
    [listContentStyle, showSongsSlider],
  );

  const renderSongItem = useCallback(
    ({ item }: { item: Song }) => (
      <SongRow
        item={item as any}
        isNowPlaying={currentSongId === item.id}
        isFavorite={isFavorite(item.id)}
        colors={colors}
        // LIST-1: onPress stabil (baca antrean terbaru lewat ref) —
        // dulu arrow inline menutup filteredSource saat itu.
        onPress={onSongPress}
        onLongPress={handleSongLongPress}
        onToggleFavorite={toggleFavorite}
      />
    ),
    [
      currentSongId,
      isFavorite,
      colors,
      onSongPress,
      handleSongLongPress,
      toggleFavorite,
    ],
  );

  const renderPlaylistSongItem = useCallback(
    ({ item }: { item: Song }) => (
      <SongRow
        item={item as any}
        isNowPlaying={currentSongId === item.id}
        isFavorite={isFavorite(item.id)}
        colors={colors}
        // LIST-1: onPress stabil (baca antrean terbaru lewat ref) —
        // dulu arrow inline menutup selectedSongs saat itu.
        onPress={onPlaylistSongPress}
        onLongPress={handleSongLongPress}
        onToggleFavorite={toggleFavorite}
        // Item CRUD playlist: tombol × hanya untuk playlist DB —
        // "Lagu Disukai" + smart playlist bukan playlist, jadi tidak
        // ada hapus item. `handleRemoveSong` (useCallback) diteruskan
        // LANGSUNG, bukan arrow inline: identitasnya stabil selama
        // playlist tidak berganti, jadi komparator SongRow tidak
        // batal — dulu `() => void handleRemoveSong(item)` baru
        // tiap render dan selalu menggagalkan komparator. Pola yang
        // sama sudah dipakai layar drawer Playlist. (Alternatif yang
        // TIDAK dipakai: mengeluarkan onRemove dari komparator —
        // closure lama akan tertinggal saat ganti playlist dengan lagu
        // yang sama, tombol × menghapus dari playlist yang salah.)
        onRemove={
          playlistTab.selectedPlaylist &&
          !isReadOnlyPlaylistId(playlistTab.selectedPlaylist.id)
            ? playlistTab.handleRemoveSong
            : undefined
        }
      />
    ),
    [
      currentSongId,
      isFavorite,
      colors,
      onPlaylistSongPress,
      handleSongLongPress,
      toggleFavorite,
      playlistTab.selectedPlaylist,
      playlistTab.handleRemoveSong,
    ],
  );

  const songsRefreshControl = useMemo(
    () => (
      <RefreshControl
        refreshing={refreshing}
        onRefresh={onRefresh}
        tintColor={colors.primary[500]}
        colors={[colors.primary[500]]}
      />
    ),
    [refreshing, onRefresh, colors],
  );

  return (
    <View style={[s.container, { backgroundColor: colors.background.primary }]}>
      {/* Header */}
      <View
        style={[
          s.header,
          { paddingTop: insets.top + 8, paddingHorizontal: 12 },
        ]}
      >
        <LibraryHeader
          showSearch={showSearch}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          onToggleSearch={toggleSearch}
          filterType={filterType}
          setFilterType={setFilterType}
          onManualRescan={handleManualRescan}
          onCancelScan={cancelScan}
        />
      </View>

      {/* Baris stats enrichment (2026-11-30 — header 3 tombol): pill
          Enhance pindah dari bar header ke sini. */}
      <EnrichmentStatsRow onEnhanceMetadata={handleEnhanceMetadata} />

      {/* Active Filter Indicator */}
      {filterType !== "all" && !showSearch && (
        <View
          style={[
            s.filterBadge,
            { backgroundColor: colors.primary[500] + "20" },
          ]}
        >
          <Text style={[s.filterBadgeText, { color: colors.primary[500] }]}>
            {filterType === "lossless" ? "📀 Lossless Only" : "🎧 Hi-Res Only"}
          </Text>
        </View>
      )}

      {/* Tab Bar — per-node render: angka progres dilanggan TabBar
          sendiri (hook per kelompok pemakai), bukan dioper dari layar. */}
      <LibraryTabBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onRefresh={onRefresh}
      />

      {/* U-P1-39: daftar lama tetap tampil, tapi error refresh tidak lagi
          sunyi — banner jujur + tombol coba lagi. */}
      {libraryError && tracks.length > 0 && (
        <View
          style={[
            s.errorBanner,
            { backgroundColor: colors.status.error + "1A" },
          ]}
        >
          <Text
            style={[s.errorBannerText, { color: colors.status.error }]}
            numberOfLines={2}
          >
            Gagal memperbarui library: {libraryError}
          </Text>
          <TouchableOpacity
            onPress={onRefresh}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Coba lagi memuat library"
          >
            <Text
              style={[s.retryBtnText, { color: colors.status.error }]}
            >
              Coba lagi
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Main Content */}
      <View style={s.content}>
        {renderContent()}
        {/* AlphabetSlider — tab Songs (2026-11-30): strip absolute di
            tepi kanan area list; hanya saat tab Songs + daftar panjang. */}
        {showSongsSlider && (
          <AlphabetSlider
            index={songsIndex}
            onSelectLetter={handleSongsLetter}
          />
        )}
      </View>

      {/* Enrich Metadata Modal — U-P1-30: hanya wiring (tombol → modal
          buka/tutup). Isi/klaim modal adalah U-P1-10, sengaja tidak diubah. */}
      <EnrichMetadataModal
        visible={showEnrichModal}
        onClose={() => setShowEnrichModal(false)}
      />


    </View>
  );
}

// ── Styles Definition (Fixed - colors passed as parameter) ─────────────────────
const createStyles = (colors: any) =>
  StyleSheet.create({
    container: { flex: 1 },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingBottom: 12,
    },
    headerCenter: {
      // Penpot Library: judul + stats rata kiri di samping drawer.
      alignItems: "flex-start",
      flex: 1,
      // 2026-11-30 (header 3 tombol): bar header 360 dp hanya muat
      // 3 tombol aksi + judul + stats (325,1 dp tanpa sufiks pending,
      // lebih 5,1 dp) — tengah boleh menyusut 5 dp, stats terpotong
      // satu-dua huruf, bukan mendorong tombol keluar layar lagi.
      flexShrink: 1,
      minWidth: 0,
    },
    headerTitle: {
      fontSize: 22,
      lineHeight: 26,
      // FASE 3 (1): judul layar Playfair Display lewat token (seperti
      // judul lagu Player) — keluarga Bold sudah membawa bobotnya.
      fontFamily: FONT_FAMILY.displayBold,
      letterSpacing: 0.5,
      textTransform: "uppercase",
    },
    headerStats: {
      fontSize: 11,
      fontFamily: FONT_FAMILY.medium,
      marginTop: 2,
    },
    headerActions: {
      flexDirection: "row",
      gap: 2,
      alignItems: "center",
    },
    // Utility group 4 aksi (Search/Filter/Statistik/Scan) di 360 dp:
    // ikon 36×44 + hitSlop 6, pill SCAN 68 — judul/stats tetap muat.
    headerIconBtn: {
      minWidth: 36,
      minHeight: 44,
      justifyContent: "center",
      alignItems: "center",
    },
    scanButton: {
      // Penpot Button Secondary: pill outline di kanan header.
      minWidth: 68,
      paddingHorizontal: 8,
      paddingVertical: 8,
      borderRadius: BASE_RADIUS.pill,
      borderWidth: 1,
      borderColor: colors.border.medium,
      backgroundColor: colors.background.elevated,
    },
    scanButtonActive: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: colors.primary[500] + "20",
    },
    scanningIndicator: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
    },
    scanningText: {
      fontSize: 12,
      fontFamily: FONT_FAMILY.bold,
      color: colors.primary[500],
    },
    enhanceBadge: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: BASE_RADIUS.md,
      gap: 4,
      backgroundColor: colors.status.success + "20",
    },
    enhanceBadgeText: {
      fontSize: 12,
      fontFamily: FONT_FAMILY.bold,
      color: colors.status.success,
    },
    // 2026-11-30 (header 3 tombol): baris stats enrichment — pill
    // Enhance yang dulu di bar header (ikon + angka) pindah ke sini
    // supaya Filter + Scan kembali muat di layar 360 dp. Kondisi
    // tampilnya SAMA dengan badge lama: bukan saat scan, ada yang
    // belum diperkaya. Angka tetap kelihatan di pill; teks di
    // sampingnya hanya penjelas ("lagu belum diperkaya").
    enrichRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 20,
      paddingBottom: 8,
    },
    enrichRowText: {
      fontSize: 12,
      fontFamily: FONT_FAMILY.medium,
    },
    // (Fase 3 Library: searchBar/searchInput dihapus — SearchInput
    // bersama yang dipakai, gayanya dari buildSearchInputStyles.)
    searchRow: {
      flexDirection: "row",
      alignItems: "center",
      flex: 1,
      gap: 12,
    },
    filterBadge: {
      alignSelf: "center",
      paddingHorizontal: 12,
      paddingVertical: 4,
      borderRadius: BASE_RADIUS.md,
      marginBottom: 8,
    },
    filterBadgeText: {
      fontSize: 10,
      fontFamily: FONT_FAMILY.bold,
    },
    content: {
      flex: 1,
    },
    center: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      gap: 12,
    },
    emptySearch: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      padding: 40,
    },
    // (Fase 3 Library: emptyTitle/emptySub/retryBtn dihapus —
    // cabang galat kini memakai ErrorState bersama.)
    errorBanner: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      marginHorizontal: 20,
      marginBottom: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: BASE_RADIUS.md,
    },
    errorBannerText: {
      flex: 1,
      fontSize: 13,
      fontFamily: FONT_FAMILY.medium,
    },
    retryBtnText: {
      fontSize: 14,
      fontFamily: FONT_FAMILY.bold,
    },
    // F: header detail playlist (pola yang sama dengan layar drawer
    // Playlist) — tombol kembali + judul + hapus.
    detailHeader: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 8,
      paddingTop: 12,
      paddingBottom: 8,
    },
    backBtn: {
      padding: 8,
    },
    detailTitleWrap: {
      flex: 1,
      marginLeft: 4,
    },
    detailTitle: {
      fontSize: 20,
      // FASE 3 (1): judul detail playlist = heading display (Playfair),
      // peran h4 (20/28).
      fontFamily: FONT_FAMILY.displayBold,
      lineHeight: 28,
    },
    detailSubtitle: {
      fontSize: 13,
      fontFamily: FONT_FAMILY.regular,
      marginTop: 2,
    },
  }); 