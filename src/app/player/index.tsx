import React, { memo, useCallback, useState, useEffect, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  Modal,
  Pressable,
  Animated,
  ScrollView,
} from "react-native";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import * as Haptics from "expo-haptics";

import { useAudioProgress } from "@/features/player/hooks/useAudioProgress";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { useArtworkDisplayStore } from "@/features/player/store/artworkDisplayStore";
import {
  isFailedArtworkUri,
  markArtworkUriFailed,
} from "@/features/library/utils/failedArtworkUris";
import { useBitPerfectStatus } from "@/features/player/hooks/useBitPerfectStatus";
import { useFavorites } from "@/features/favorites/hooks/useFavorites";
import { formatTime } from "@/shared/utils/time";
import Slider from "@react-native-community/slider";
import { SleepTimerModal } from "@/features/player/components/SleepTimerModal";
import { QueueManager } from "@/features/player/components/QueueManager";
import { FullLyricsView } from "@/features/player/components/FullLyricsView";
import { PristineButton } from "@/shared/components/ui/PristineButton";
import { useTheme } from "@/shared/context/ThemeContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSafePadding } from "@/shared/hooks/useSafePadding";

// ✅ Parametric bar visualizer (ramp hangat mengikuti dB) — ganti
// SpectogramView (waterfall) di main player sejak 2026-11-17.
// BUKAN SpectrumAnalyzer (dead code, jangan dipakai).
import { ParametricSpectrumView } from "@/features/visualizer/components/ParametricSpectrumView";
import {
  accentOn,
  pickReadable,
  parseHex,
  AA_NORMAL,
} from "@/shared/utils/contrast";
import { safeGoBack } from "@/shared/utils/navigation";
import { findActiveLyricIndex } from "@/shared/utils/LrcParser";
import {
  sleepRemainingMinutes,
  formatTuningChip,
} from "@/features/player/utils/playbackStatus";
import {
  artworkSize,
  visualizerWidth,
  VISUALIZER_CANVAS_HEIGHT,
} from "@/features/player/utils/playerLayout";

// Lucide Icons
import {
  ChevronDown,
  Clock,
  Shuffle,
  SkipBack,
  SkipForward,
  Repeat,
  Play,
  Pause,
  Heart,
  ListMusic,
  Mic2,
  AudioWaveform,
  Sparkles,
  Info,
  TriangleAlert,
  Music,
  X,
} from "lucide-react-native";

// ON/OFF Shuffle/Repeat — latar disc ON = tint primary 15% di atas panel
// (pola "selected": hexToRGBA(color, 0.15)). Nama + rumus sama seperti
// salinan lokal di repo (library.tsx, FloatingPlayer.tsx) supaya dedup di
// masa depan tinggal pindah ke shared.
// parseHex mengembalikan null untuk hex yang tidak terbaca → fallback ke
// warna aslinya (tanpa tint), bukan hitam buta.
const hexToRGBA = (hex: string, opacity: number): string => {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${opacity})`;
};

// ─── PlayerSeekBar ────────────────────────────────────────────────────────
// Slider + waktu putar, memo + langganan posisi sendiri. Dulu
// `useAudioProgress()` + `dragPosition` tinggal di PlayerScreen — tiap
// tick posisi (~2/dtk) DAN tiap tick drag slider me-render ulang SELURUH
// layar (sampul, visualizer, kontrol, utilitas). Sekarang tick itu hanya
// me-render ulang node ini; induk diam. Props semuanya primitif / aksi
// store stabil, jadi memo() efektif. U-P2-11 dipertahankan: selama drag,
// slider menampilkan nilai lokal dan baru commit seek saat dilepas;
// lagu berganti di tengah drag membatalkan drag (songId).
const PlayerSeekBar = memo(function PlayerSeekBar({
  songId,
  seek,
  primaryColor,
  borderColor,
  textTertiary,
}: {
  songId: string;
  seek: (pos: number) => Promise<void>;
  primaryColor: string;
  borderColor: string;
  textTertiary: string;
}) {
  const { position, duration } = useAudioProgress();
  const [dragPosition, setDragPosition] = useState<number | null>(null);

  // U-P2-11: lagu berganti di tengah drag — batalkan drag supaya seek
  // saat jari dilepas tidak jatuh ke lagu yang baru.
  useEffect(() => {
    setDragPosition(null);
  }, [songId]);

  // LAYOUT-V2 (3): slider + waktu — pindah dari panel progres terpisah
  // ke dalam panel kontrol. Selama drag, slider menampilkan nilai lokal
  // (onValueChange) dan baru commit seek saat dilepas
  // (onSlidingComplete); watcher posisi native tidak boleh menarik balik
  // nilai selama drag. Saat durasi 0, slider tidak dirender sama sekali
  // (max=0 tidak berguna) — diganti trek statis supaya layout tidak
  // lompat.
  return (
    <>
      {duration > 0 ? (
        <Slider
          style={styles.slider}
          minimumValue={0}
          maximumValue={duration}
          value={dragPosition ?? position}
          accessibilityRole="adjustable"
          accessibilityLabel="Posisi pemutaran"
          accessibilityValue={{
            min: 0,
            max: Math.round(duration),
            now: Math.round(dragPosition ?? position),
          }}
          onSlidingStart={(value) => setDragPosition(value)}
          onValueChange={(value) => setDragPosition(value)}
          onSlidingComplete={(value) => {
            setDragPosition(null);
            void seek(value);
          }}
          minimumTrackTintColor={primaryColor}
          maximumTrackTintColor={borderColor}
          thumbTintColor={primaryColor}
        />
      ) : (
        <View
          style={styles.slider}
          accessibilityRole="progressbar"
          accessibilityLabel="Posisi pemutaran belum tersedia"
        >
          <View
            style={[
              styles.sliderDisabledTrack,
              { backgroundColor: borderColor },
            ]}
          />
        </View>
      )}
      <View style={styles.timeRow}>
        <Text style={[styles.timeText, { color: textTertiary }]}>
          {formatTime(dragPosition ?? position)}
        </Text>
        <Text style={[styles.timeText, { color: textTertiary }]}>
          {formatTime(duration)}
        </Text>
      </View>
    </>
  );
});

// ─── SleepTimerButton ─────────────────────────────────────────────────────
// Tombol timer tidur di bar utilitas, memo + jam detik sendiri. Dulu
// `sleepNow` + interval 1 detik tinggal di PlayerScreen — selama timer
// aktif, SELURUH layar render ulang tiap detik. Sekarang detak itu hanya
// me-render ulang tombol ini; induk diam. Langganan sleepTimerEnd per
// nilai (bukan seluruh store).
const SleepTimerButton = memo(function SleepTimerButton({
  onPress,
  primaryColor,
  iconColorDefault,
  textSecondary,
  playIconColor,
  discColor,
}: {
  onPress: () => void;
  primaryColor: string;
  iconColorDefault: string;
  textSecondary: string;
  playIconColor: string;
  discColor: string;
}) {
  const sleepTimerEnd = usePlayerStore((state) => state.sleepTimerEnd);
  // A4: jam untuk indikator sleep timer — detak tiap detik hanya saat
  // timer aktif, supaya sisa menit tidak basi (pola SleepTimerModal).
  const [sleepNow, setSleepNow] = useState(() => Date.now());
  useEffect(() => {
    if (sleepTimerEnd === null) return;
    const id = setInterval(() => setSleepNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [sleepTimerEnd]);

  // A4: indikator sleep timer — null bila timer mati, 0 saat baru habis.
  const sleepRemainingMin = sleepRemainingMinutes(sleepTimerEnd, sleepNow);
  const sleepActive = sleepRemainingMin !== null && sleepRemainingMin > 0;

  return (
    <TouchableOpacity
      onPress={onPress}
      style={[
        styles.utilityBtn,
        styles.sleepBtn,
        { backgroundColor: discColor },
      ]}
      accessibilityRole="button"
      accessibilityLabel={
        sleepActive
          ? `Timer tidur aktif, sisa ${sleepRemainingMin} menit`
          : "Timer tidur"
      }
      accessibilityState={{ selected: sleepActive }}
    >
      <Clock size={20} color={sleepActive ? primaryColor : iconColorDefault} />
      {sleepActive && (
        <>
          <View
            style={[styles.repeatOneDot, { backgroundColor: primaryColor }]}
          />
          <View style={[styles.sleepBadge, { backgroundColor: primaryColor }]}>
            <Text style={[styles.sleepBadgeText, { color: playIconColor }]}>
              {`${sleepRemainingMin} mnt`}
            </Text>
          </View>
        </>
      )}
      {/* LAYOUT-V2 (2): label teks supaya fungsi tombol jelas —
          kata sama dengan accessibilityLabel ("Timer Tidur"). */}
      <Text
        style={[
          styles.utilityLabel,
          { color: sleepActive ? primaryColor : textSecondary },
        ]}
        numberOfLines={1}
      >
        Timer Tidur
      </Text>
    </TouchableOpacity>
  );
});

// ─── LyricsPreview ───────────────────────────────────────────────────────
// Baris preview lirik ala desain Penpot: label "Lirik" + baris aktif.
// Memo + langganan lyrics/position sendiri — tick posisi hanya
// me-render ulang baris ini, bukan layar. Ketuk membuka lirik penuh.
const LyricsPreview = memo(function LyricsPreview({
  onPress,
  textPrimary,
  textSecondary,
}: {
  onPress: () => void;
  textPrimary: string;
  textSecondary: string;
}) {
  const lyrics = usePlayerStore((state) => state.lyrics);
  const position = usePlayerStore((state) => state.position);
  const activeIndex = findActiveLyricIndex(lyrics, position);
  const line =
    activeIndex >= 0
      ? lyrics[activeIndex]?.text
      : lyrics.length
        ? lyrics[0]?.text
        : "Lirik tidak tersedia";
  return (
    <TouchableOpacity
      onPress={onPress}
      style={styles.lyricsPreview}
      accessibilityRole="button"
      accessibilityLabel="Buka lirik"
    >
      <Text style={[styles.lyricsPreviewLabel, { color: textPrimary }]}>
        Lirik
      </Text>
      <Text
        style={[styles.lyricsPreviewLine, { color: textSecondary }]}
        numberOfLines={1}
      >
        {line}
      </Text>
    </TouchableOpacity>
  );
});

export default function PlayerScreen() {
  const { theme } = useTheme();
  const { colors, isDark } = theme;
  // FASE 3 (1): judul lagu + heading display Player memakai Playfair
  // Display lewat token (theme.typography.fontFamily.displayBold) —
  // BUKAN hardcoded nama font. Semua tema memakai BASE_TYPOGRAPHY, jadi
  // nilainya selalu ada; bila tidak ada, undefined → font sistem
  // (fallback yang sama seperti loadAppFonts gagal). Dipakai judul lagu
  // + judul empty state; artis, info file, label waktu + header tetap
  // Inter (body/UI).
  const displayFont = theme.typography?.fontFamily?.displayBold;
  const safePadding = useSafePadding();
  // Follow-up P2-7: padding bawah lokal TANPA reservasi +110
  // FloatingPlayer. useSafePadding() memberi insets.bottom + 110 saat ada
  // lagu (ruang untuk FloatingPlayer) — tapi layar ini TIDAK merender
  // FloatingPlayer (hanya layout tab yang merendernya,
  // (tabs)/_layout.tsx:102), jadi +110 itu dead space di bawah bar
  // utilitas + mencuri 110dp dari viewport tengah. Hook bersama TIDAK
  // diubah (tidak ada pemakai lain saat ini, tapi cadangannya tetap benar
  // untuk layar tab). Dipakai fixedBottom + wadah modal antrean; empty
  // state dan fixedTop tetap pakai safePadding (tanpa +110 saat tak ada
  // lagu / hanya paddingTop).
  // LAYOUT-V3: +20 → +12 — bagian dari anggaran vertikal supaya semua
  // muat 1 layar (lihat PLAYER_CHROME_DP di playerLayout.ts).
  // 2026-11-20 (sampul contain + rapatkan): +12 → +8 — bagian dari
  // chrome 586 → 552.
  const insets = useSafeAreaInsets();
  const playerBottomPadding = insets.bottom + 8;
  // P2-7: dimensi REAKTIF terhadap rotasi (dulu `Dimensions.get("window")`
  // di level modul — dibekukan saat import). Hook HARUS di atas return
  // kondisional, jangan dipindah ke bawah (U-P0-4: Rules of Hooks).
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // LAYOUT-V3: artSize dihitung dari anggaran vertikal (playerLayout.ts)
  // — didefinisikan di bawah, sesudah speedChip/tuningChip, karena
  // ukurannya ikut mengecil bila chip tampil.
  const router = useRouter();

  const [showLyrics, setShowLyrics] = useState(false);
  const [isTimerVisible, setIsTimerVisible] = useState(false);
  const [isQueueVisible, setIsQueueVisible] = useState(false);

  // Per-node render (2026-11-22): dulu `usePlayerStore()` TANPA selector —
  // SELURUH store dilanggan, jadi tiap tick posisi (~2/dtk), tiap
  // perubahan antrean/lirik/mode, dan tiap set() apa pun me-render ulang
  // layar 1495 baris ini. Sekarang selector per nilai; posisi/durasi
  // bahkan tidak dilanggan induk sama sekali (lihat PlayerSeekBar di
  // bawah — tick posisi hanya me-render ulang seek bar-nya).
  const currentSong = usePlayerStore((state) => state.currentSong);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playError = usePlayerStore((state) => state.playError);
  const clearPlayError = usePlayerStore((state) => state.clearPlayError);
  const playSong = usePlayerStore((state) => state.playSong);
  const togglePlay = usePlayerStore((state) => state.togglePlay);
  const seek = usePlayerStore((state) => state.seek);
  const playNext = usePlayerStore((state) => state.playNext);
  const playPrevious = usePlayerStore((state) => state.playPrevious);
  const shuffle = usePlayerStore((state) => state.shuffle);
  const repeat = usePlayerStore((state) => state.repeat);
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle);
  const toggleRepeat = usePlayerStore((state) => state.toggleRepeat);
  const audioMode = usePlayerStore((state) => state.audioMode);
  const audioSessionId = usePlayerStore((state) => state.audioSessionId);
  const playbackSpeed = usePlayerStore((state) => state.playbackSpeed);
  const tuningCents = usePlayerStore((state) => state.tuningCents);

  // U-P1-19: hati memakai state favorit asli (libraryStore, dicerminkan
  // dari kolom songs.isFavorite) — hook HARUS di atas return kondisional,
  // jangan dipindah ke bawah (U-P0-4: Rules of Hooks).
  const { isFavorite, toggleFavorite } = useFavorites();

  // 2026-11-20: tampilan sampul (contain default, bisa diubah di
  // Settings → Tampilan). Store persist sendiri — dibaca di sini supaya
  // ganti pengaturan langsung mengubah contentFit tanpa reload.
  const artworkFit = useArtworkDisplayStore((s) => s.artworkFit);

  // Follow-up lazyload: artwork rusak tidak dicoba lagi (negative cache
  // bersama SongListItem + FloatingPlayer). State error di-reset saat lagu
  // berganti — layar ini bertahan antar lagu.
  const [artworkError, setArtworkError] = useState(false);
  useEffect(() => {
    setArtworkError(false);
  }, [currentSong?.id]);

  const artworkScale = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    Animated.spring(artworkScale, {
      toValue: isPlaying ? 1 : 0.98,
      tension: 80,
      friction: 12,
      useNativeDriver: true,
    }).start();
  }, [isPlaying]);

  useEffect(() => {
    usePlayerStore.getState().setMainPlayerOpen(true);
    return () => usePlayerStore.getState().setMainPlayerOpen(false);
  }, []);

  const handleOpenTimer = useCallback(() => setIsTimerVisible(true), []);

  const handlePlayPause = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    togglePlay();
  };

  const handleSkip = (action: () => void) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    Animated.sequence([
      Animated.timing(artworkScale, {
        toValue: 0.95,
        duration: 100,
        useNativeDriver: true,
      }),
      Animated.spring(artworkScale, {
        toValue: 1,
        tension: 100,
        friction: 10,
        useNativeDriver: true,
      }),
    ]).start();
    action();
  };

  const handleLike = () => {
    if (!currentSong) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // U-P1-19: tulis ke sumber kebenaran yang sama (kolom songs.isFavorite
    // via libraryStore) — bukan state lokal. Dulu hati lagu A tetap menyala
    // di lagu B dan hilang saat player ditutup.
    toggleFavorite(currentSong.id);
  };

  const handleOpenDetail = () => {
    if (currentSong?.id) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      router.push({
        pathname: "/(drawer)/song/[id]",
        params: { id: currentSong.id },
      });
    }
  };

  // 🔥 Badge mode audio yang jujur. audioMode = pilihan user; AAudio bisa
  // menolak exclusive → fallback shared. Tanpa ini badge "BIT-PERFECT"
  // bohong kalau device menolak.
  //
  // Hook ini HARUS di atas `if (!currentSong) return null` (2026-11-11,
  // perbaikan U-P0-4): hook setelah return kondisional melanggar Rules
  // of Hooks — jumlah hook berubah saat currentSong null ↔ ada, React
  // melempar "Rendered more hooks than during the previous render" dan
  // layar crash. Dulu pemanggilannya ada di bawah return (baris ~156).
  const bpStatus = useBitPerfectStatus();

  // titleLines HARUS di atas early return !currentSong: hook sesudah
  // return kondisional membuat jumlah hook berubah saat lagu habis/
  // berganti ke null ("Rendered fewer hooks than expected").
  const [titleLines, setTitleLines] = useState(2);
  useEffect(() => {
    setTitleLines(2);
  }, [currentSong?.id]);

  // Warna tombol Play dihitung di sini (sebelum early return U-P1-20)
  // karena empty/error state juga memakai tombol primary.
  const primaryColor = colors.primary[500];
  // Ikon/teks di atas tombol primary — warnanya harus dibaca dari
  // LUMINANSI primary, bukan dari gelap/terang tema. Dulu isDark ? "#000"
  // : "#FFF": di 8/20 tema ikon tidak terbaca (tema gelap + primary gelap
  // → hitam di atas gelap).
  const playIconColor =
    pickReadable(["#FFFFFF", "#000000"], primaryColor, AA_NORMAL) ?? "#FFFFFF";

  // ON/OFF Shuffle/Repeat — SATU mekanisme untuk kedua ikon (request
  // terakhir csheva 18:09): ON = ikon primary + disc tint 15% + stroke
  // lebih tebal (2.5, "bold"); OFF = ikon default polos tanpa latar.
  // Status terbaca dari bentuk (ada/tidak ada disc) + bobot, bukan hanya
  // warna — di tema terang pun tidak tertukar. repeatOn dipakai ikon
  // Repeat (warna + disc + stroke) dan accessibilityState.
  const repeatOn = repeat !== "off";
  const toggleOnBackground = hexToRGBA(primaryColor, 0.15);

  // LAYOUT-V4 (redesain Gemini, diverifikasi — #1): panel isi (judul,
  // visualizer, kontrol) translusen 0.92 supaya gradien hangat kelihatan.
  // Diukur worst-case atas SELURUH gradien (101 titik), 3 tema merek:
  // teks 4.52–7.25, primary[500] 4.59–7.16, badge emas 4.59–10.31,
  // ikon di atas disc 3.77–5.44 — semua lolos ambang (teks 4.5, ikon 3.0).
  // Alpha 0.85 GAGAL (teks Noir 4.15, Porcelain 4.09). Header TIDAK ikut
  // (tetap solid) — teks FALLBACK merah di Porcelain 4.18 di atas komposit
  // 0.92, bahkan 4.34 di 0.95, di bawah 4.5.
  const panelTranslucent = hexToRGBA(colors.background.primary, 0.92);

  // U-P1-20: jangan `return null` — layar hitam tanpa penjelasan saat
  // player dibuka tanpa lagu (deep link / antrean habis). Cabang ini tetap
  // SETELAH semua hook di atas (U-P0-4), hanya mengganti layar kosong
  // dengan empty/error state yang jujur: playError store akhirnya dibaca.
  if (!currentSong) {
    const isError = !!playError;
    return (
      <View
        style={[
          styles.container,
          styles.emptyContainer,
          {
            backgroundColor: colors.background.primary,
            paddingTop: safePadding.paddingTop,
            paddingBottom: safePadding.paddingBottom,
          },
        ]}
      >
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.headerBtn}
            onPress={() => safeGoBack(router)}
            accessibilityLabel="Tutup player"
          >
            <ChevronDown size={28} color={colors.text.primary} />
          </TouchableOpacity>
        </View>
        <View style={styles.emptyContent}>
          {isError ? (
            <TriangleAlert size={48} color={colors.status.error} />
          ) : (
            <Music size={48} color={colors.text.tertiary} />
          )}
          <Text
            style={[
              styles.emptyTitle,
              { color: colors.text.primary, fontFamily: displayFont },
            ]}
          >
            {isError ? "Lagu gagal diputar" : "Tidak ada lagu yang diputar"}
          </Text>
          <Text
            style={[styles.emptySubtitle, { color: colors.text.secondary }]}
          >
            {isError
              ? playError
              : "Buka library dan pilih lagu untuk mulai memutar."}
          </Text>
          {/* FASE 3 (4): tombol empty state memakai PristineButton
              (Fase 2) — primer "Buka Library" + teks "Tutup", satu pola
              tombol dengan seluruh aplikasi. Dulu TouchableOpacity +
              gaya tombol lokal (bg primary[500], radius 28). */}
          <PristineButton
            label="Buka Library"
            onPress={() => router.push("/(drawer)/(tabs)/library")}
            variant="primary"
            style={{ marginTop: 12 }}
          />
          <PristineButton
            label="Tutup"
            onPress={() => safeGoBack(router)}
            variant="text"
          />
        </View>
      </View>
    );
  }

  // U-P1-19: hati menyala hanya bila lagu yang SEDANG diputar ini favorit —
  // dihitung tiap render dari store, jadi ikut ganti lagu dengan benar
  // (dulu state lokal false yang tidak pernah reset saat ganti lagu).
  const isLiked = isFavorite(currentSong.id);

  // Helper warna dinamis
  const goldColor = accentOn(
    [colors.accent.primary],
    colors.background.primary,
    [colors.text.primary],
  );
  const textPrimary = colors.text.primary;
  const textSecondary = colors.text.secondary;
  const textTertiary = colors.text.tertiary;
  const backgroundColor = colors.background.primary;
  const backgroundSecondary = colors.background.secondary;
  const borderColor = colors.border?.light || colors.background.tertiary;
  const errorColor = colors.status.error;

  // U-P2-13: dulu fallback gradien memakai "#000000" hardcoded saat tema
  // tidak mendefinisikan gradient. Sekarang kedua stop dari token tema.
  const gradientColors = colors.gradient?.primary || [
    backgroundColor,
    colors.background.secondary,
  ];

  const iconColorDefault = isDark ? textTertiary : textSecondary;

  // P2: chip status speed/tuning — hanya tampil bila bukan default
  // (tampilan saja, tidak mengubah perilaku).
  const tuningChip = formatTuningChip(tuningCents);

  // LAYOUT-V3: info file menyatu ke blok judul (dulu panel terpisah di
  // fixed bottom — dihapus di bawah). Tanpa metadata jangan klaim angka
  // mustahil (U-P1-06): bagian yang tidak ada tampil "-".
  const fileInfoText = [
    currentSong.sampleRate
      ? `${(currentSong.sampleRate / 1000).toFixed(0)} kHz`
      : "-",
    currentSong.bitDepth ? `${currentSong.bitDepth} bit` : "-",
    currentSong.codec?.toUpperCase() || "-",
  ].join(" · ");

  // LAYOUT-V3: ukuran sampul dari anggaran vertikal (playerLayout.ts) —
  // tinggi layar − insets − chrome tetap 519 (−29 ruang chip, SELALU
  // direservasi — LAYOUT-V4 #8), supaya header + judul + sampul +
  // visualizer + kontrol + utilitas muat 1 layar tanpa scroll di portrait
  // POCO M6 (360×800: 180, 393×873: 253). Dibatasi lebar (layar − 100)
  // dan lantai 96. 2026-11-30: chrome 523 → 519 (rapatkan gap:
  // header→judul −8, visualizer→kontrol −8; kanvas 96 → 108).
  // 2026-11-30 (rapatkan gap): titleLines AKTUAL (diukur onTextLayout
  // di bawah) — judul 1 baris membebaskan 24dp yang dulu mengendap
  // sebagai gap visualizer→kontrol; sampul menyerapnya (360×800:
  // 180 → 204). Default 2 (konservatif) sampai terukur; direset tiap
  // ganti lagu. Satu render ekstra per ganti lagu, bukan per frame —
  // judul tidak berubah selama satu lagu diputar.
  const artSize = artworkSize(
    windowWidth,
    windowHeight,
    insets.top,
    insets.bottom,
    true,
    titleLines,
  );

  return (
    <View style={[styles.container, { backgroundColor }]}>
      <LinearGradient
        colors={gradientColors as [string, string, ...string[]]}
        locations={gradientColors.length === 3 ? [0, 0.5, 1] : [0, 1]}
        style={StyleSheet.absoluteFill}
      />

      {/* P2-7: header + banner error FIXED di atas (bukan bagian
          ScrollView) supaya tombol tutup + pesan error tidak pernah
          tergeser keluar layar di layar kecil. Posisi/jarak sama seperti
          sebelumnya: paddingTop safe-area + margin header seperti saat
          masih di dalam ScrollView. */}
      <View style={[styles.fixedTop, { paddingTop: safePadding.paddingTop }]}>
        {/* HEADER — A3: panel solid (background.primary) di belakang
            ikon/teks. Warna token dirancang untuk latar solid ini, bukan
            untuk gradien — terukur lolos WCAG di Noir/Ember/Porcelain
            (lihat player-fix-report.md). Pola yang sama dengan panel
            solid FullLyricsView. LAYOUT-V4: header TETAP solid, tidak ikut
            translusen 0.92 panel isi — teks FALLBACK merah di Porcelain
            4.18 < 4.5 di atas komposit (lihat panelTranslucent). */}
        <View
          style={[
            styles.header,
            styles.panel,
            { backgroundColor: colors.background.primary },
          ]}
        >
          <TouchableOpacity
            style={styles.headerBtn}
            onPress={() => safeGoBack(router)}
            accessibilityRole="button"
            accessibilityLabel="Tutup player"
          >
            <ChevronDown size={28} color={textPrimary} />
          </TouchableOpacity>

          <View style={styles.headerTitle}>
            <Text
              style={[
                styles.nowPlayingText,
                { color: textPrimary, fontFamily: displayFont },
              ]}
            >
              SEDANG DIPUTAR
            </Text>
            <View style={styles.audioModeBadge}>
              {/* Verdict live (FALLBACK / laju) hanya saat status tidak
                  basi: saat pause polling berhenti, jadi badge hanya
                  menampilkan label mode (U-P1-04). */}
              {audioMode === "bit-perfect" &&
              !bpStatus.stale &&
              bpStatus.exclusiveFailed ? (
                // Bit-perfect diminta tapi AAudio menolak — jangan pamer
                // label "BIT-PERFECT" yang tidak benar.
                <TriangleAlert size={12} color={errorColor} />
              ) : (
                <Sparkles size={12} color={goldColor} />
              )}
              <Text
                style={[
                  styles.audioModeText,
                  {
                    color:
                      audioMode === "bit-perfect" &&
                      !bpStatus.stale &&
                      bpStatus.exclusiveFailed
                        ? errorColor
                        : goldColor,
                  },
                ]}
              >
                {audioMode === "bit-perfect"
                  ? !bpStatus.stale && bpStatus.exclusiveFailed
                    ? "FALLBACK"
                    : !bpStatus.stale && bpStatus.actualSampleRate > 0
                      ? `BIT-PERFECT ${bpStatus.actualSampleRate / 1000}K`
                      : "BIT-PERFECT"
                  : audioMode === "immersive"
                    ? "SOLFEGGIO"
                    : audioMode === "dsp"
                      ? "DSP"
                      : "STANDARD"}
              </Text>
              <Text style={[styles.headerFileInfo, { color: textTertiary }]}>
                {` · ${fileInfoText}`}
              </Text>
            </View>
          </View>

          <TouchableOpacity
            style={styles.headerBtn}
            onPress={handleOpenDetail}
            accessibilityRole="button"
            accessibilityLabel="Lihat detail lagu"
          >
            <Info size={24} color={textPrimary} strokeWidth={2} />
          </TouchableOpacity>
        </View>

        {/* U-P1-20: playError akhirnya dibaca. Store mengisi playError
            BERSAMA currentSong saat native play() gagal — tanpa banner ini
            kegagalan itu tetap tak terlihat meski lagunya tampil. */}
        {playError ? (
          <View
            style={[
              styles.errorBanner,
              { backgroundColor: colors.background.secondary },
            ]}
          >
            <TriangleAlert size={18} color={errorColor} />
            <Text
              style={[styles.errorBannerText, { color: colors.text.primary }]}
              numberOfLines={2}
            >
              {playError}
            </Text>
            <TouchableOpacity
              onPress={() => void playSong(currentSong)}
              hitSlop={8}
            >
              <Text style={[styles.errorBannerRetry, { color: primaryColor }]}>
                Coba lagi
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={clearPlayError}
              hitSlop={13}
              accessibilityRole="button"
              accessibilityLabel="Tutup pesan error"
            >
              <X size={18} color={textTertiary} />
            </TouchableOpacity>
          </View>
        ) : null}
      </View>

      {/* P2-7: hanya konten TENGAH yang boleh di-scroll (sampul/lirik,
          info lagu, visualizer). Kontrol + bar utilitas ada di fixed
          bottom di bawah ScrollView supaya tidak pernah tergeser keluar. */}
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* ARTWORK SECTION — ketuk artwork / tombol lirik untuk beralih
            ke tampilan lirik (FullLyricsView). Sebelumnya showLyrics hanya
            mengubah warna ikon Mic — lirik tidak pernah dirender. */}
        {showLyrics ? (
          // Kotak lirik sama besar dengan artwork (artSize) supaya layout
          // tidak lompat saat beralih (FullLyricsView flex:1 mengisinya).
          <View
            style={[styles.artworkSection, { width: artSize, height: artSize }]}
          >
            <FullLyricsView />
            {/* LAYOUT-V4 (#2): tombol tutup lirik — masuk lewat ketuk
                sampul, keluar harus bisa dari tempat yang sama (dulu hanya
                lewat tombol "Lirik" di bar utilitas bawah). */}
            <TouchableOpacity
              onPress={() => setShowLyrics(false)}
              style={[
                styles.lyricsCloseBtn,
                {
                  backgroundColor: colors.background.secondary,
                  borderWidth: 1,
                  borderColor: colors.border.medium,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Tutup lirik"
            >
              <X size={20} color={textPrimary} />
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.artworkSection}>
            <Pressable
              onPress={() => setShowLyrics(!showLyrics)}
              accessibilityRole="button"
              accessibilityLabel="Tampilkan lirik"
              accessibilityHint="Ketuk untuk melihat lirik lagu"
            >
              <Animated.View
                style={[
                  styles.artworkContainer,
                  { width: artSize, height: artSize },
                  { transform: [{ scale: artworkScale }] },
                  // 2026-11-20 (sampul contain): latar kotak = background
                  // panel (token tema) supaya pita letterbox sampul
                  // landscape terbaca sebagai permukaan kartu, bukan
                  // lubang kosong — di tema gelap pun tetap konsisten
                  // (background.primary gelap di sana).
                  { backgroundColor: colors.background.primary },
                  theme.shadows.xl,
                ]}
              >
                <Image
                  source={
                    currentSong.artwork &&
                    !artworkError &&
                    !isFailedArtworkUri(currentSong.artwork)
                      ? { uri: currentSong.artwork }
                      : require("../../../assets/images/icon.png")
                  }
                  style={styles.artwork}
                  contentFit={artworkFit}
                  transition={300}
                  onError={() => {
                    markArtworkUriFailed(currentSong.artwork);
                    setArtworkError(true);
                  }}
                />
                {/* P2: petunjuk visual bahwa sampul bisa diketuk untuk
                    lirik — pil solid supaya kontras terjamin di atas foto.
                    2026-11-20 (sampul contain): border tipis supaya pil
                    tetap terbedakan saat jatuh di atas pita letterbox
                    (latar pil = background.primary, sama dengan latar
                    kotak) — di atas foto, border ini tidak mengganggu. */}
                <View
                  style={[
                    styles.artworkLyricsHint,
                    {
                      backgroundColor: colors.background.primary,
                      borderWidth: 1,
                      borderColor: colors.border.medium,
                    },
                  ]}
                >
                  <Mic2 size={12} color={textPrimary} />
                  <Text
                    style={[
                      styles.artworkLyricsHintText,
                      { color: textPrimary },
                    ]}
                  >
                    Lirik
                  </Text>
                </View>
              </Animated.View>
            </Pressable>
          </View>
        )}

        {/* PENPOT: panel judul/artis di bawah artwork, teks tengah,
            Like absolut kanan. Info file pindah ke sub header. */}
        <View
          style={[
            styles.panel,
            styles.songInfoContainer,
            { backgroundColor: panelTranslucent },
          ]}
        >
          <View style={styles.songTextWrapper}>
            <Text
              style={[
                styles.songTitle,
                { color: textPrimary, fontFamily: displayFont },
              ]}
              numberOfLines={2}
              onTextLayout={(e) => {
                // 2026-11-30 (rapatkan gap): ukur baris judul aktual —
                // sampul menyerap slack 24dp saat judul 1 baris.
                // setState nilai sama di-bail-out React, tidak ada loop.
                const lines = e.nativeEvent.lines.length;
                if (lines >= 1 && lines <= 2) setTitleLines(lines);
              }}
            >
              {currentSong.title}
            </Text>
            <Text
              style={[styles.artistName, { color: textSecondary }]}
              numberOfLines={1}
            >
              {currentSong.artist}
            </Text>
          </View>
          <TouchableOpacity
            onPress={handleLike}
            style={styles.likeBtn}
            accessibilityRole="button"
            accessibilityLabel="Suka"
            accessibilityState={{ selected: isLiked }}
          >
            <Heart
              size={28}
              color={isLiked ? errorColor : textTertiary}
              fill={isLiked ? errorColor : "transparent"}
            />
          </TouchableOpacity>
        </View>

        {/* P2: chip status speed/tuning — LAYOUT-V4 (#8): SELALU dirender
          (kosong saat default) supaya sampul tidak lompat; lihat
          playbackChips minHeight. */}
        <View style={styles.playbackChips}>
          {
            <View
              style={[
                styles.playbackChip,
                { backgroundColor: colors.background.tertiary },
              ]}
            >
              <Text
                style={[
                  styles.playbackChipText,
                  { color: colors.text.secondary },
                ]}
              >
                {`${playbackSpeed.toFixed(2)}×`}
              </Text>
            </View>
          }
          {tuningChip && (
            <View
              style={[
                styles.playbackChip,
                { backgroundColor: colors.background.tertiary },
              ]}
            >
              <Text
                style={[
                  styles.playbackChipText,
                  { color: colors.text.secondary },
                ]}
              >
                {tuningChip}
              </Text>
            </View>
          )}
          {currentSong.codec ? (
            <View
              style={[
                styles.playbackChip,
                styles.playbackChipActive,
                { backgroundColor: primaryColor },
              ]}
            >
              <Text style={[styles.playbackChipText, { color: playIconColor }]}>
                {currentSong.codec.toUpperCase()}
              </Text>
            </View>
          ) : null}
        </View>

        {/* ✅ PARAMETRIC SPECTRUM VIEW (bar ramp hangat mengikuti dB) —
            ganti SpectogramView (waterfall) sejak 2026-11-17.
            Single-channel (mono FFT); dual-channel L/R butuh FFT native
            per channel (follow-up). P2: panel solid + skala dBFS di kiri
            (0 atas, −80 bawah) + label aksesibilitas — kanvas Skia
            sendiri dekoratif. */}
        <View
          style={[
            styles.visualizerPanel,
            { backgroundColor: panelTranslucent },
          ]}
          accessible
          accessibilityRole="image"
          accessibilityLabel="Visualizer spektrum, skala dBFS"
        >
          <View style={styles.visualizerScale}>
            <Text
              style={[styles.visualizerScaleText, { color: textSecondary }]}
            >
              0
            </Text>
            <Text style={[styles.visualizerScaleUnit, { color: textTertiary }]}>
              dBFS
            </Text>
            <Text
              style={[styles.visualizerScaleText, { color: textSecondary }]}
            >
              −80
            </Text>
          </View>
          <ParametricSpectrumView
            width={visualizerWidth(windowWidth)}
            height={VISUALIZER_CANVAS_HEIGHT}
            isPlaying={isPlaying}
            audioSessionId={audioSessionId}
            barCount={48}
            sensitivity={2.0}
          />
        </View>

        <LyricsPreview
          onPress={() => setShowLyrics(true)}
          textPrimary={textPrimary}
          textSecondary={textSecondary}
        />
      </ScrollView>

      {/* P2-7: kontrol utama + bar utilitas FIXED di bawah (bukan bagian
          ScrollView) — kontrol, chip, bar utilitas. 2026-11-30: kontrol +
          utilitas DIGABUNG jadi satu panel (go csheva) — isi: tombol,
          seek, chip, divider, utilitas. LAYOUT-V3: panel info
          audio sudah tidak di sini (isinya menyatu ke blok judul).
          Urutan/jarak sama seperti sebelumnya. paddingBottom =
          playerBottomPadding (safe-area + 12) — TANPA reservasi +110
          FloatingPlayer dari useSafePadding: layar Player tidak merender
          FloatingPlayer, jadi +110 itu dead space + mencuri 110dp dari
          viewport tengah (follow-up P2-7). */}
      <View
        style={[styles.fixedBottom, { paddingBottom: playerBottomPadding }]}
      >
        {/* PANEL GABUNGAN kontrol + utilitas (2026-11-30, go csheva):
            dulu dua panel terpisah (controlsSection translusen +
            bottomUtilities solid) dengan baris chip di antaranya — jarak
            kontrol → utilitas 37dp. Kini SATU panel: baris 5 tombol,
            seek + waktu, baris chip (tetap direservasi, LAYOUT-V4 #8),
            divider, baris 4 tombol utilitas. Satu latar, satu
            borderRadius, satu set padding — hemat 15dp (chrome 538 →
            523, sampul 161 → 176 di 360×800). LAYOUT-V2 (3): panel
            progres terpisah DIHAPUS — slider + waktu di DALAM panel,
            di bawah tombol-tombol. Perilaku seek tidak berubah
            (lihat U-P2-11 di bawah). Latar: backgroundSecondary solid
            (bukan panelTranslucent) — label utilitas 10px textSecondary
            dikunci 4.5:1 di atas secondary oleh playerContrast.test.ts,
            dan pasangan kontrol di atas secondary terukur lolos
            (teks 4.57–16.21, ikon 3.85–7.46, disc 1.21–1.31). */}
        <View
          style={[
            styles.panel,
            { backgroundColor: backgroundSecondary, paddingTop: 8 },
          ]}
        >
          {/* Seek bar memo (PlayerSeekBar di bawah): tick posisi +
              drag slider hanya me-render ulang node ini, bukan layar. */}
          <PlayerSeekBar
            songId={currentSong.id}
            seek={seek}
            primaryColor={primaryColor}
            borderColor={borderColor}
            textTertiary={textTertiary}
          />

          {/* LAYOUT-V2 (3): baris tombol — slider ada di bawah baris ini,
              di dalam panel yang sama. */}
          <View style={styles.controlsRow}>
            <TouchableOpacity
              onPress={toggleShuffle}
              style={[
                styles.controlBtn,
                shuffle && styles.controlToggleOn,
                shuffle && { backgroundColor: toggleOnBackground },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Acak"
              accessibilityState={{ selected: shuffle }}
            >
              <Shuffle
                size={20}
                color={shuffle ? primaryColor : iconColorDefault}
                strokeWidth={shuffle ? 2.5 : 2}
              />
            </TouchableOpacity>

          <TouchableOpacity
            onPress={() => handleSkip(playPrevious)}
              style={[
                styles.controlBtn,
                styles.transportDisc,
                { backgroundColor: colors.background.tertiary },
              ]}
            accessibilityRole="button"
            accessibilityLabel="Lagu sebelumnya"
          >
            <SkipBack size={28} color={textPrimary} strokeWidth={2} />
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.playBtn, { backgroundColor: primaryColor }]}
            onPress={handlePlayPause}
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? "Jeda" : "Putar"}
          >
            {isPlaying ? (
                <Pause size={28} color={playIconColor} strokeWidth={2.5} />
            ) : (
              <Play
                size={28}
                color={playIconColor}
                strokeWidth={2.5}
                style={{ marginLeft: 2 }}
              />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => handleSkip(playNext)}
              style={[
                styles.controlBtn,
                styles.transportDisc,
                { backgroundColor: colors.background.tertiary },
              ]}
            accessibilityRole="button"
            accessibilityLabel="Lagu berikutnya"
          >
            <SkipForward size={28} color={textPrimary} strokeWidth={2} />
          </TouchableOpacity>

          {/* U-P2-10: Repeat One harus bisa dibedakan dari Repeat All —
              dulu hanya warna ikon berubah. LAYOUT-V2 (4): indikator One
              kini badge angka "1" di bawah ikon (dulu dot 5px) — pola
              badge yang sama dengan sleepBadge. ON/OFF: ikon ON = primary
              + disc tint 15% + stroke 2.5 — mekanisme yang SAMA dengan
              Shuffle (lihat toggleOnBackground di atas); badge "1" tetap
              di atas disc saat mode track. Label aksesibilitas ikut
              membedakan modenya. */}
          <TouchableOpacity
            onPress={toggleRepeat}
            style={[
              styles.controlBtn,
              styles.repeatBtn,
              repeatOn && styles.controlToggleOn,
              repeatOn && { backgroundColor: toggleOnBackground },
            ]}
            accessibilityRole="button"
            accessibilityLabel={
              repeat === "track"
                ? "Ulangi satu lagu"
                : repeat === "all"
                  ? "Ulangi semua lagu"
                  : "Ulangi mati"
            }
            accessibilityState={{
              selected: repeatOn,
            }}
          >
            <Repeat
              size={20}
              color={repeatOn ? primaryColor : iconColorDefault}
              strokeWidth={repeatOn ? 2.5 : 2}
            />
            {repeat === "track" && (
              <View
                style={[
                  styles.repeatOneBadge,
                  { backgroundColor: primaryColor },
                ]}
              >
                <Text
                  style={[
                    styles.repeatOneBadgeText,
                    { color: playIconColor },
                  ]}
                >
                  1
                </Text>
              </View>
            )}
          </TouchableOpacity>
          </View>

          {/* Divider pemisah kontrol vs utilitas di dalam panel gabungan —
              warna border token yang sudah ada (borderColor), tanpa warna
              baru. */}
          <View
            style={[styles.mergedDivider, { backgroundColor: borderColor }]}
          />

          {/* Baris 4 tombol utilitas — dulu panel sendiri (bottomUtilities,
              latar secondary solid); kini baris di dalam panel gabungan.
              Tombol, hit area, dan label tidak berubah. */}
          <View style={styles.utilityRow}>
            <SleepTimerButton
              onPress={handleOpenTimer}
              primaryColor={primaryColor}
              iconColorDefault={iconColorDefault}
              textSecondary={textSecondary}
              playIconColor={playIconColor}
              discColor={colors.background.tertiary}
            />

            <TouchableOpacity
              onPress={() => setShowLyrics(!showLyrics)}
              style={[
                styles.utilityBtn,
                { backgroundColor: colors.background.tertiary },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Lirik"
              accessibilityState={{ selected: showLyrics }}
            >
              <Mic2
                size={20}
                color={showLyrics ? primaryColor : iconColorDefault}
              />
              {/* LAYOUT-V2 (2): label teks "Lirik". */}
              <Text
                style={[
                  styles.utilityLabel,
                  { color: showLyrics ? primaryColor : textSecondary },
                ]}
                numberOfLines={1}
              >
                Lirik
              </Text>
            </TouchableOpacity>

            {/* A5: antrean — lihat + ketuk untuk lompat (tanpa reorder/hapus). */}
            <TouchableOpacity
              onPress={() => setIsQueueVisible(true)}
              style={[
                styles.utilityBtn,
                { backgroundColor: colors.background.tertiary },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Antrean"
            >
              <ListMusic size={20} color={iconColorDefault} />
              {/* LAYOUT-V2 (2): label teks "Antrean". */}
              <Text
                style={[styles.utilityLabel, { color: textSecondary }]}
                numberOfLines={1}
              >
                Antrean
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => router.push("/(drawer)/analyzer")}
              style={[
                styles.utilityBtn,
                { backgroundColor: colors.background.tertiary },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Buka analyzer"
            >
              <AudioWaveform size={20} color={iconColorDefault} />
              {/* LAYOUT-V2 (2): label teks "Analyzer". */}
              <Text
                style={[styles.utilityLabel, { color: textSecondary }]}
                numberOfLines={1}
              >
                Analyzer
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Sleep Timer Modal */}
      <SleepTimerModal
        visible={isTimerVisible}
        onClose={() => setIsTimerVisible(false)}
      />

      {/* Antrean — A5: modal daftar + ketuk untuk lompat. */}
      <Modal
        visible={isQueueVisible}
        animationType="slide"
        onRequestClose={() => setIsQueueVisible(false)}
      >
        <View
          style={[
            styles.queueModalContainer,
            {
              backgroundColor: colors.background.primary,
              paddingTop: safePadding.paddingTop,
              // Follow-up P2-7: sama seperti fixedBottom — tanpa reservasi
              // +110 FloatingPlayer (modal ini bagian dari layar Player).
              paddingBottom: playerBottomPadding,
            },
          ]}
        >
          <QueueManager
            visible={isQueueVisible}
            onClose={() => setIsQueueVisible(false)}
          />
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 24,
  },
  // P2-7: header (atas) dan kontrol+bar utilitas (bawah) FIXED — bukan
  // bagian ScrollView — supaya tidak pernah tergeser keluar layar di
  // layar kecil. paddingHorizontal sama dengan konten ScrollView (24)
  // supaya posisi horizontal tidak berubah; paddingTop/paddingBottom
  // safe-area diberikan inline (butuh nilai useSafePadding).
  fixedTop: {
    paddingHorizontal: 24,
  },
  fixedBottom: {
    paddingHorizontal: 24,
  },
  // A3: panel solid background.primary di belakang teks/ikon (warna latar
  // diterapkan inline karena butuh token tema). Warna token dirancang
  // untuk latar solid ini — terukur lolos WCAG di Noir/Ember/Porcelain
  // (lihat player-fix-report.md). Pola yang sama dengan panel solid
  // FullLyricsView.
  panel: {
    borderRadius: 20,
    padding: 12,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    // LAYOUT-V3: marginBottom 20 → 12 — bagian dari anggaran vertikal
    // (isi header tidak berubah, hanya jarak ke panel judul).
    // 2026-11-20 (rapatkan): 12 → 8 (spacing.sm) — chrome 586 → 552.
    // 2026-11-30 (layout padat): 8 → 4 — chrome 600 → 538, header
    // 84 → 80.
    // 2026-11-30 (rapatkan gap): paddingTop 8 → 4 — header 80 → 76.
    marginBottom: 4,
    paddingTop: 4,
    paddingBottom: 4,
  },
  headerBtn: {
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  headerTitle: {
    alignItems: "center",
  },
  nowPlayingText: {
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: 1,
  },
  headerFileInfo: {
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.5,
  },
  audioModeBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 4,
  },
  audioModeText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
  },
  artworkSection: {
    alignItems: "center",
    // LAYOUT-V4 (#2): relative supaya tombol tutup lirik (absolute)
    // bisa berlabuh di pojok kotak lirik.
    position: "relative",
    // LAYOUT-V2 (1): marginTop 20 → 0 — jarak dari header kini diberikan
    // songInfoContainer (marginTop 20); jarak info→sampul tetap 20
    // dari marginBottom songInfoContainer.
    // LAYOUT-V3: marginBottom 30 → 12 — bagian dari anggaran vertikal.
    // 2026-11-20 (rapatkan): 12 → 8 (spacing.sm) — chrome 586 → 552.
    // 2026-11-30 (layout padat): 8 → 4 — chrome 600 → 538.
    marginTop: 0,
    marginBottom: 8,
  },
  artworkContainer: {
    borderRadius: 20,
    overflow: "hidden",
  },
  artwork: {
    width: "100%",
    height: "100%",
  },
  // P2: pil petunjuk "sampul bisa diketuk untuk lirik" — latar solid
  // supaya kontras terjamin di atas foto sampul.
  artworkLyricsHint: {
    position: "absolute",
    bottom: 10,
    right: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  artworkLyricsHintText: {
    fontSize: 11,
    fontWeight: "700",
  },
  // LAYOUT-V4 (#2): tombol tutup lirik — lingkaran 44dp di pojok kanan
  // atas kotak lirik (latar + border diisi inline, pola yang sama dengan
  // pil petunjuk lirik di sampul).
  lyricsCloseBtn: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: "center",
    alignItems: "center",
  },
  // P2: panel visualizer — skala dBFS di kiri (kolom 28px, tinggi sama
  // dengan kanvas; 0 di atas = 0 dB, −80 di bawah = lantai).
  // LAYOUT-V3: kanvas 120 → VISUALIZER_CANVAS_HEIGHT (108) + marginBottom
  // 20 → 12 — visualizer mendapat ruang TETAP yang dihitung dalam
  // anggaran vertikal (bukan lagi konten yang jatuh di bawah lipatan).
  // 2026-11-20 (rapatkan): 12 → 8 (spacing.sm) — chrome 586 → 552.
  // 2026-11-30 (layout padat): 8 → 4 — chrome 600 → 538; kanvas 96
  // TIDAK berubah (fix visualizer mentok c0c7c81a2 tetap).
  // 2026-11-30 (rapatkan gap): marginBottom 4 → 0 — visualizer 124 → 120
  // (sebelum kanvas 96 → 108); gap ke panel kontrol kini 0 — sisa gap
  // yang terlihat dulu adalah slack judul 1 baris, kini diserap sampul.
  visualizerPanel: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 20,
    padding: 8,
    marginBottom: 8,
  },
  visualizerScale: {
    width: 28,
    height: VISUALIZER_CANVAS_HEIGHT,
    justifyContent: "space-between",
    alignItems: "center",
    marginRight: 8,
  },
  // LAYOUT-V4 (#4): angka skala 10 → 12 + tebal + secondary (dulu 10px
  // tertiary, susah dibaca); satuan dBFS dibedakan dari angka — 10px +
  // tertiary + letterSpacing, supaya tidak kebaca sebagai nilai.
  visualizerScaleText: {
    fontSize: 12,
    fontWeight: "700",
  },
  visualizerScaleUnit: {
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 1,
  },
  // P2: chip status speed/tuning.
  // LAYOUT-V4 (#8, koreksi usulan Gemini): minHeight 21 SAJA tidak cukup
  // — container conditional tidak mereservasi apa-apa saat hilang. Baris
  // ini SELALU dirender (kosong saat tak ada chip), jadi tinggi 21 + mb 8
  // = 29dp selalu direservasi (= PLAYER_CHIPS_DP) dan sampul tidak lompat.
  // 2026-11-30 (layout padat, koreksi csheva "kontrol diturunkan"):
  // mb 20 → 8 — jarak panel kontrol → bar utilitas 65 → 37dp (kontrol
  // mb 4 + chip 29 + utilitas mt 4); 21dp di antaranya adalah baris chip
  // yang selalu direservasi (kosong saat tak ada chip) — itu minimum
  // tanpa mengorbankan jaminan sampul tidak lompat.
  playbackChips: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
    marginBottom: 8,
    minHeight: 21,
  },
  playbackChip: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  playbackChipText: {
    fontSize: 11,
    fontWeight: "700",
  },
  playbackChipActive: {
    borderWidth: 0,
  },
  lyricsPreview: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    height: 24,
    paddingHorizontal: 4,
  },
  lyricsPreviewLabel: {
    fontSize: 14,
    fontWeight: "700",
  },
  lyricsPreviewLine: {
    flex: 1,
    fontSize: 13,
  },
  transportDisc: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: "center",
    alignItems: "center",
  },
  // LAYOUT-V3: judul 24 → 20 (tetap maks 2 baris), artis 16 → 14,
  // + baris info file 11px di bawah artis (dulu panel terpisah di fixed
  // bottom). Warna textTertiary di atas background.primary sudah dikunci
  // playerContrast.test.ts (pasangan yang sama dengan teks waktu).
  // FASE 3 (1): judul memakai Playfair Display Bold lewat token
  // (fontFamily inline di JSX — dari theme.typography, bukan hardcoded).
  // Bobot TIDAK ditulis di sini: keluarga Bold sudah membawa bobotnya
  // (konvensi weightToFamily di uiStyles: bobot → keluarga, bukan
  // keduanya). lineHeight 24 = peran h4 token (17/600/24) — Playfair
  // diukur dari file TTF-nya: natural ~22,7dp @17px (26,7 @20px) —
  // jadi judul 2 baris 48 (dulu 56 @20px, lihat PLAYER_CHROME_DP).
  // 2026-11-30 (layout padat): judul 20 → 17, lineHeight 28 → 24,
  // marginBottom 6 → 4 — blok judul 128 → 110.
  songTitle: {
    fontSize: 20,
    lineHeight: 26,
    marginBottom: 2,
    textAlign: "center",
  },
  artistName: {
    fontSize: 14,
    fontWeight: "500",
    textAlign: "center",
  },
  songFileInfo: {
    fontSize: 11,
    fontWeight: "500",
    marginTop: 4,
  },
  slider: {
    width: "100%",
    // LAYOUT-V4 (#6): 40 → 44 — standar sentuh minimum.
    height: 44,
  },
  // U-P2-11: trek statis pengganti slider saat durasi 0 — tinggi sama
  // dengan slider supaya layout tidak lompat. marginTop 20 menengahkan
  // trek 4dp di dalam slider 44 (20 + 2 = 22 = tengah).
  sliderDisabledTrack: {
    height: 4,
    borderRadius: 2,
    marginTop: 20,
  },
  timeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    // LAYOUT-V4 (#5): marginTop -8 → 4 — negative margin rapuh, ganti
    // jarak bersih. Anggaran: baris waktu 6 → 18 (+12, lihat
    // PLAYER_CHROME_DP di playerLayout.ts).
    marginTop: 4,
    paddingHorizontal: 8,
  },
  timeText: {
    fontSize: 12,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  // LAYOUT-V2 (3): baris 5 tombol kontrol di dalam panel kontrol.
  controlsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  // Target sentuh >= 40dp: Shuffle/Repeat (ikon 20 + padding 10x2 =
  // 40); Skip (ikon 28 + padding 10x2 = 48) sama dengan tombol Play 48.
  // 2026-11-30 (layout padat): padding 11 → 10, ikon Shuffle/Repeat
  // 22 → 20, Skip 32 → 28 — baris tombol tetap 48 (Play), hit area
  // tidak ada yang di bawah 40.
  controlBtn: {
    padding: 10,
  },
  // ON/OFF Shuffle/Repeat — disc ON: tombol 40×40 (ikon 20 + padding
  // 10×2) jadi lingkaran penuh (radius 20). Latar tint diisi inline
  // (toggleOnBackground) karena warnanya ikut primary[500] tema.
  // 2026-11-30 (layout padat): 44 → 40, radius 22 → 20.
  controlToggleOn: {
    borderRadius: 20,
  },
  // U-P2-10: pembungkus relatif supaya dot Repeat One bisa diposisikan
  // absolut di bawah ikon (pola yang sama dengan FloatingPlayer).
  repeatBtn: {
    position: "relative",
  },
  repeatOneDot: {
    position: "absolute",
    width: 5,
    height: 5,
    borderRadius: 3,
    bottom: 2,
    alignSelf: "center",
  },
  // LAYOUT-V2 (4): badge angka "1" pengganti dot Repeat One — posisi
  // sama (di bawah ikon, tengah), gaya badge yang sama dengan sleepBadge
  // (latar primaryColor, teks playIconColor). repeatOneDot di atas tetap
  // dipakai dot indikator sleep (A4).
  // LAYOUT-V4 (#7): 14 → 18, teks 9 → 10 — badge 14px terlalu kecil.
  repeatOneBadge: {
    position: "absolute",
    bottom: 0,
    alignSelf: "center",
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 3,
  },
  repeatOneBadgeText: {
    fontSize: 10,
    fontWeight: "800",
    textAlign: "center",
  },
  // LAYOUT-V3: 64 → 56 — bagian dari anggaran vertikal; tetap di atas
  // target sentuh 44dp.
  // 2026-11-30 (layout padat): 56 → 48, ikon Play/Pause 32 → 28 —
  // baris tombol 56 → 48; hit area 48 tetap di atas 44.
  playBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    justifyContent: "center",
    alignItems: "center",
  },
  songInfoContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    // LAYOUT-V2 (1): panel info kini anak pertama ScrollView — marginTop
    // 20 menggantikan marginTop artworkSection yang dulu memberi jarak
    // dari header fixed.
    // LAYOUT-V3: margin 20/20 → 10/10, padding 8 (menang atas padding 12
    // panel karena urutan style dibalik di JSX) — bagian dari anggaran
    // vertikal. Panel: pad 16 + isi 96 (judul 2 baris 56 + mb 6 + artis
    // 17 + info file 17) = 112; total blok 132.
    // 2026-11-20 (rapatkan): margin 10/10 → 8/8 (spacing.sm) — total
    // blok 128; chrome 586 → 552.
    // FASE 3 (1): judul 2 baris 48 → 56 (Playfair, lineHeight 28 peran
    // h4) — +8 diserap PLAYER_CHROME_DP (578 → 586), sampul mengecil
    // 8dp; anggaran total tetap pas 800/873.
    // 2026-11-30 (layout padat): margin 8/8 → 4/4, judul 20 → 17
    // (2 baris 56 → 48) — total blok 128 → 110; chrome 600 → 538.
    // 2026-11-30 (rapatkan gap): marginTop 4 → 0 — blok judul 110 → 106.
    marginTop: 0,
    marginBottom: 8,
    padding: 8,
    width: "100%",
    position: "relative",
  },
  songTextWrapper: {
    flex: 1,
    alignItems: "center",
    paddingHorizontal: 44,
  },
  likeBtn: {
    position: "absolute",
    right: 4,
    padding: 10,
  },
  // 2026-11-30 (panel gabungan, go csheva): bottomUtilities (panel
  // sendiri, latar secondary solid) DIGABUNG ke panel kontrol — kini
  // baris di dalam panel gabungan (latar secondary solid). Baris ini
  // tanpa margin/padding/borderRadius sendiri; panel yang memberi
  // padding 12 + radius 16. Tombol utilitas tidak berubah (ikon 20 +
  // padding 10 = sentuh 54).
  utilityRow: {
    flexDirection: "row",
    justifyContent: "space-around",
    alignItems: "center",
  },
  // Divider pemisah kontrol vs utilitas di dalam panel gabungan —
  // tinggi 1 + marginBottom 8 (jarak atasnya sudah dari marginBottom 8
  // baris chip). Warna diisi inline (borderColor — token yang sudah
  // ada), tanpa warna baru.
  mergedDivider: {
    height: 1,
    marginBottom: 8,
  },
  // Target sentuh >= 44dp (U-P1-38): ikon 20px + padding 10 di tiap sisi
  // + label = 54 — tetap di atas 44.
  // LAYOUT-V2 (2): kolom (ikon di atas, label di bawah) — alignItems
  // center supaya label rata tengah di bawah ikon.
  // LAYOUT-V3: padding 12 → 10 — bagian dari anggaran vertikal.
  utilityBtn: {
    width: 72,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 16,
    alignItems: "center",
  },
  // LAYOUT-V2 (2): label teks 4 item bar utilitas. Warna textSecondary
  // (bukan tertiary) supaya kontras teks 4.5:1 di atas
  // background.secondary terjamin — dikunci playerContrast.test.ts.
  utilityLabel: {
    fontSize: 10,
    fontWeight: "600",
    marginTop: 2,
  },
  // A4: pembungkus relatif supaya dot + badge sisa waktu bisa diposisikan
  // absolut (pola yang sama dengan repeatBtn Repeat One).
  sleepBtn: {
    position: "relative",
  },
  sleepBadge: {
    position: "absolute",
    top: 2,
    right: 2,
    borderRadius: 999,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  sleepBadgeText: {
    fontSize: 9,
    fontWeight: "800",
  },
  // A5: wadah modal antrean (QueueManager mengisi sisanya).
  queueModalContainer: {
    flex: 1,
  },
  // U-P1-20: empty/error state — bukan layar hitam.
  emptyContainer: {
    paddingHorizontal: 24,
  },
  emptyContent: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  // FASE 3 (1): heading display Player — Playfair Display Bold lewat
  // token (fontFamily inline di JSX), lineHeight 28 peran h4. Bobot
  // tidak ditulis (keluarga Bold sudah membawanya). Bukan bagian
  // anggaran layout-v3 (cabang empty state terpisah).
  emptyTitle: {
    fontSize: 20,
    lineHeight: 28,
    textAlign: "center",
    marginTop: 8,
  },
  emptySubtitle: {
    fontSize: 14,
    fontWeight: "500",
    textAlign: "center",
    lineHeight: 20,
    paddingHorizontal: 16,
  },
  // U-P1-20: banner saat lagu tampil tapi pemutaran gagal.
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    marginBottom: 16,
  },
  errorBannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 18,
  },
  // LAYOUT-V4 (#3): 13 → 14 + padding supaya target sentuh ≥44dp:
  // teks ~17 + padding 16 = 33 visual + hitSlop 8×2 = 49 efektif.
  // (Angka literal, bukan token spacing — StyleSheet ini statis.)
  errorBannerRetry: {
    fontSize: 14,
    fontWeight: "700",
    paddingVertical: 8,
    paddingHorizontal: 8,
  },
});
