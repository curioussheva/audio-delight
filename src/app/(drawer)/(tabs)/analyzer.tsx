// src/app/(drawer)/(tabs)/analyzer.tsx

import React, { memo, useCallback, useEffect, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Dimensions,
} from "react-native";
import { Image } from "expo-image";
import Slider from "@react-native-community/slider";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  RefreshCw,
  FileAudio,
  Cpu,
  Info,
  BarChart3,
  Music,
} from "lucide-react-native";

// Hooks & Store
import { useTheme } from "@/shared/context/ThemeContext";
import { ScreenHeader } from "@/shared/components/ui/ScreenHeader";
import { EmptyState } from "@/shared/components/ui/EmptyState";
import { PristineButton } from "@/shared/components/ui/PristineButton";
import {
  FONT_FAMILY,
  BASE_RADIUS,
  BASE_SHADOWS,
} from "@/shared/constants/themes/base";
import { accentOn } from "@/shared/utils/contrast";
import { usePlayerStore } from "@/features/player/store/playerStore";
import {
  isFailedArtworkUri,
  markArtworkUriFailed,
} from "@/features/library/utils/failedArtworkUris";
import { useAudioSessionRetry } from "@/features/player/hooks/useAudioSessionRetry";
import { useToastStore } from "@/shared/store/toastStore";
import { FLOATING_PLAYER_CLEARANCE } from "@/features/player/layout";
import { useAudioOutput } from "@/features/hardware/hooks/useAudioOutput";
import { useBitPerfectStatus } from "@/features/player/hooks/useBitPerfectStatus";
import { getOutputModeLabel } from "@/features/visualizer/api/outputModeLabel";

// Logic & Services
import {
  analyzeBitDepth,
  BitDepthAnalysis,
} from "@/features/audio/api/BitDepthVerifier";
import {
  BIT_DEPTH_DEBOUNCE_MS,
  getBitDepthCacheKey,
  getCachedBitDepth,
  setCachedBitDepth,
} from "@/features/audio/api/bitDepthCache";
import { AnalyzerSpectrum } from "@/features/visualizer/components/AnalyzerSpectrum";
import { formatFreq } from "@/features/visualizer/api/analyzerSpectrum";
import { cleanAnalyzerWarnings } from "@/features/visualizer/api/analyzerWarnings";
import { formatFileSize } from "@/shared/types/audio";
import SQLiteService from "@/shared/lib/sqlite";

const { width: screenWidth } = Dimensions.get("window");

export default function AnalyzerScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { colors } = theme;

  // Reaktif dari playerStore — session ID diset oleh playback.ts, bukan di sini
  const currentSong = usePlayerStore((state) => state.currentSong);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const audioSessionId = usePlayerStore((state) => state.audioSessionId);
  const {
    currentDevice,
    status: outputStatus,
    pathKind,
    pathLossy,
    canBeBitPerfect,
  } = useAudioOutput();

  // C-LABEL (2026-11-12): label "Mode" di bawah butuh status exclusive
  // NYATA, bukan yang diminta. isExclusiveModeActive() sync, tapi false
  // mentah tidak membedakan "AAudio menolak" dari "native belum siap /
  // bacaan basi saat pause" — hook ini yang membedakannya (unavailable /
  // stale), dan INITIAL-nya "belum tahu", bukan exclusive. Dipanggil di
  // atas early return `if (!currentSong)` (Rules of Hooks, U-P0-4).
  const bpStatus = useBitPerfectStatus();

  // Local state
  const [bitDepthAnalysis, setBitDepthAnalysis] =
    useState<BitDepthAnalysis | null>(null);
  // Lagu yang dimiliki hasil analisis di atas — ditampilkan di kartu
  // verdict supaya tidak tertukar dengan lagu yang sedang diputar.
  const [analyzedSong, setAnalyzedSong] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [artistImageUrl, setArtistImageUrl] = useState<string | null>(null);
  const [artistBio, setArtistBio] = useState<string | null>(null);
  // I2-revisi: bio/foto artis HANYA dari cache lokal (kolom
  // artist_image_url/artist_bio — diisi [id].tsx). Tidak ada fetch online
  // di layar ini lagi.
  const [enrichSource, setEnrichSource] = useState<"db" | null>(null);
  const [waitingForSession, setWaitingForSession] = useState(false);

  // Laju stream dipakai kartu spektrum (anak memo di bawah) — induk
  // tidak lagi menyimpan freqMaxHz (lihat SpectrumCard).
  const streamRate =
    bpStatus.actualSampleRate > 0 ? bpStatus.actualSampleRate : 48000;

  // U-P2-24: pola "tidak ada audio session" disamakan dengan tab
  // Visualizer — pesan yang sama + tombol retry yang benar-benar
  // memulihkan sesi (hook yang sama). Sebelumnya Analyzer cuma
  // menunggu tanpa tombol aksi.
  const { isRetrying, retryAudioSession } = useAudioSessionRetry();
  const showToast = useToastStore((s) => s.showToast);

  // N20: nilai kembali retry JANGAN dibuang — gagal pulih harus
  // dikabarkan ke user (toast), bukan diam.
  const handleRetrySession = useCallback(async () => {
    const ok = await retryAudioSession();
    if (!ok) {
      showToast(
        "Audio session gagal dipulihkan. Coba restart lagu.",
        "error",
      );
    }
  }, [retryAudioSession, showToast]);

  // ─── Effects ──────────────────────────────────────────────────────────────

  // Waiting indicator — tampilkan setelah 2 detik jika playing tapi belum ada session
  useEffect(() => {
    if (audioSessionId && audioSessionId > 0) {
      setWaitingForSession(false);
    } else if (isPlaying) {
      const timer = setTimeout(() => setWaitingForSession(true), 2000);
      return () => clearTimeout(timer);
    } else {
      setWaitingForSession(false);
    }
  }, [audioSessionId, isPlaying]);

  // Load artist metadata dari DB
  useEffect(() => {
    if (!currentSong?.id) {
      setArtistImageUrl(null);
      setArtistBio(null);
      setEnrichSource(null);
      return;
    }

    const loadFromDB = async () => {
      try {
        const result = SQLiteService.db.execute(
          `SELECT artist_image_url, artist_bio FROM songs WHERE id = ? LIMIT 1`,
          [currentSong.id],
        );
        const row = result.rows?.item?.(0);
        if (row?.artist_image_url || row?.artist_bio) {
          // Negative cache: URI foto yang terbukti gagal tidak
          // dicoba lagi tiap ganti lagu (pola SongRow).
          setArtistImageUrl(
            row.artist_image_url &&
              !isFailedArtworkUri(row.artist_image_url)
              ? row.artist_image_url
              : null,
          );
          setArtistBio(row.artist_bio ?? null);
          setEnrichSource("db");
        } else {
          setArtistImageUrl(null);
          setArtistBio(null);
          setEnrichSource(null);
        }
      } catch (e) {
        console.warn("[Analyzer] Failed to load artist metadata from DB:", e);
      }
    };

    loadFromDB();
  }, [currentSong?.id]);

  // Bit-depth analysis — debounce + cache (item 8 optimasi render):
  // pindah lagu cepat (skip beruntun / antrean baru) tidak lagi memicu
  // analisis tiap lagu yang dilewati — analisis baru jalan ~400 ms
  // sesudah lagu berganti, dan timer dibatalkan di cleanup bila lagu
  // berganti lagi / tab di-unmount sebelum timer jalan. Hasil lama tetap
  // dibersihkan segera saat lagu berganti (perilaku lama). Kalau hasil
  // lagu ini sudah ada di cache, tampilkan SEGERA tanpa debounce dan
  // tanpa analisis ulang. isAnalyzing hanya true saat analisis
  // benar-benar berjalan, bukan selama menunggu debounce.
  useEffect(() => {
    if (!currentSong) {
      setBitDepthAnalysis(null);
      setAnalyzedSong(null);
      setIsAnalyzing(false);
      return;
    }

    // Hasil lama dibersihkan saat lagu berganti — sebelumnya verdict lagu
    // lama tetap tampil sampai analisis baru selesai (atau selamanya kalau
    // analisis baru gagal), tanpa label file yang dianalisis.
    setBitDepthAnalysis(null);
    setAnalyzedSong(null);
    // Analisis lagu lama sudah dibatalkan (cleanup effect sebelumnya) —
    // jangan biarkan spinner-nya nyangkut saat lagu baru cache-hit
    // (tidak ada analisis baru yang akan mematikannya).
    setIsAnalyzing(false);

    const song = currentSong;
    const cacheKey = getBitDepthCacheKey(song);
    const cached = getCachedBitDepth(cacheKey);
    if (cached) {
      setBitDepthAnalysis(cached);
      setAnalyzedSong({ id: song.id, title: song.title });
      return;
    }

    let cancelled = false;
    const runAnalysis = async () => {
      setIsAnalyzing(true);
      try {
        const result = await analyzeBitDepth(song);
        if (cancelled) return;
        setCachedBitDepth(cacheKey, result);
        setBitDepthAnalysis(result);
        setAnalyzedSong({ id: song.id, title: song.title });
      } catch (err) {
        console.warn("[Analyzer] Bit depth analysis failed:", err);
      } finally {
        if (!cancelled) setIsAnalyzing(false);
      }
    };

    const timer = setTimeout(runAnalysis, BIT_DEPTH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // N33: dulu deps hanya [currentSong?.id] — lagu yang sama diputar
    // ulang sesudah metadata-nya berubah (edit di [id].tsx / rescan /
    // enrichment memperbarui bitDepth/sampleRate/fileSize lewat antrean
    // baru) tidak memicu analisis ulang, dan verdict "STUDIO MASTER" /
    // "CD QUALITY" tetap menampilkan hasil versi lama. Deps kini semua
    // field lagu yang dibaca analisis (analyzeBitDepth + analyzeSong:
    // uri/filename untuk file-nya, bitDepth/sampleRate/bitrate/codec/
    // fileSize sebagai klaim file, title untuk label hasil). Batas yang
    // dicatat: edit di [id].tsx hanya mengubah salinan libraryStore —
    // playerStore.currentSong tidak ikut berubah sampai lagu itu
    // diputar/diantre ulang — jadi analisis segar tampil sesudah lagu
    // diputar ulang, bukan seketika saat disimpan.
  }, [
    currentSong?.id,
    currentSong?.uri,
    currentSong?.filename,
    currentSong?.title,
    currentSong?.bitDepth,
    currentSong?.sampleRate,
    currentSong?.bitrate,
    currentSong?.codec,
    currentSong?.fileSize,
  ]);

  // ─── Helpers ───────────────────────────────────────────────────────────────

  const getReadablePath = (path?: string): string => {
    if (!path) return "Unknown";
    return path
      .replace(/^.*\/tree\/primary:|^\/storage\/emulated\/0\//, "")
      .replace(/\/$/, "");
  };

  // JANGAN pernah default ke AUTHENTIC (2026-11-11): kalau analisis
  // gagal / belum ada hasilnya, statusnya "TIDAK DAPAT DIVERIFIKASI" —
  // sebelumnya kegagalan tampil sebagai "STUDIO MASTER AUTHENTIC"
  // karena isFake=false adalah nilai default.
  const getQualityStatus = () => {
    if (isAnalyzing)
      return { text: "ANALYZING...", color: colors.text.tertiary };
    if (bitDepthAnalysis?.isFake) {
      // Label mengikuti JENIS temuan spektral — sebelumnya semua fake
      // tampil "UPSCALE DETECTED", termasuk padding (file 05).
      const v = bitDepthAnalysis.spectralVerdict;
      if (v === "padding")
        return { text: "PADDING DETECTED ⚠️", color: colors.status.error };
      if (v === "lossy-source")
        return { text: "LOSSY SOURCE ⚠️", color: colors.status.error };
      if (v === "upsample")
        return { text: "UPSCALE DETECTED ⚠️", color: colors.status.error };
      return { text: "TIDAK AUTENTIK ⚠️", color: colors.status.error };
    }
    if (!bitDepthAnalysis || bitDepthAnalysis.confidence === 0)
      return {
        text: "TIDAK DAPAT DIVERIFIKASI",
        color: colors.text.tertiary,
      };
    // AUTHENTIC hanya kalau BENAR-BENAR terukur dan konsisten (2026-11-11,
    // perbaikan U-P0-2): FFT native harus jalan dan verdict-nya konsisten,
    // dan metadata harus terbaca. Tanpa ukur — FFT gagal, atau metadata
    // gagal dibaca sehingga verdict cuma estimasi dari nama file & ukuran
    // — statusnya "TIDAK DAPAT DIVERIFIKASI", bukan AUTHENTIC.
    if (
      bitDepthAnalysis.spectralVerdict !== "consistent" ||
      bitDepthAnalysis.metadataFailed
    )
      return {
        text: "TIDAK DAPAT DIVERIFIKASI",
        color: colors.text.tertiary,
      };
    // "STUDIO MASTER" hanya untuk yang di atas CD-quality (U-P1-02):
    // file 16-bit/44,1 kHz yang terukur konsisten adalah CD quality,
    // bukan studio master. Nilai diambil mentah dari currentSong —
    // tanpa fallback 16/44100 (fallback itu yang membuat label palsu).
    const declaredDepth = currentSong?.bitDepth ?? 0;
    const declaredRate = currentSong?.sampleRate ?? 0;
    if (declaredDepth > 16 || declaredRate > 48000)
      return { text: "STUDIO MASTER AUTHENTIC", color: colors.status.success };
    return { text: "CD QUALITY AUTHENTIC", color: colors.status.success };
  };

  const bitrateDisplay = currentSong?.bitrate
    ? `${Math.round(currentSong.bitrate / 1000)} kbps`
    : "VBR";

  const sampleRateDisplay = currentSong?.sampleRate
    ? `${(currentSong.sampleRate / 1000).toFixed(1)} kHz`
    : "-";

  const status = getQualityStatus();

  // FASE 3 Analyzer: warna ikon tombol retry = warna label varian
  // sekunder PristineButton di atas kartu (accentOn yang sama dengan
  // yang dipakai buildButtonStyles).
  const retryIconColor = accentOn(
    [colors.accent.primary],
    colors.background.secondary,
    [colors.text.primary],
  );

  // ─── Render ─────────────────────────────────────────────────────────────────

  // FASE 3 Analyzer: keadaan kosong layar memakai komponen EmptyState
  // (Fase 2) — ikon + judul, tanpa aksi. Teks lama 16/400 tertiary kini
  // judul 16/600 primary dari builder EmptyState.
  if (!currentSong) {
    return (
      <View
        style={[styles.center, { backgroundColor: colors.background.primary }]}
      >
        <EmptyState
          title="Putar lagu untuk melihat analisis audio"
          icon={<Music size={48} color={colors.text.disabled} />}
        />
      </View>
    );
  }

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background.primary }]}
      contentContainerStyle={{
        paddingTop: insets.top + 16,
        paddingHorizontal: 16,
        paddingBottom: insets.bottom + FLOATING_PLAYER_CLEARANCE + 8,
      }}
    >
      {/* U-P2-53: header bersama. Judul 28/900 lama jadi 20/700 —
          perubahan visual kecil yang disengaja demi satu pola header.
          ScrollView sudah punya paddingHorizontal 16, jadi header ini
          tanpa padding horizontal sendiri; marginBottom 24 dipertahankan. */}
      <ScreenHeader
        title="Audio Analyzer"
        style={{ paddingHorizontal: 0, paddingVertical: 0, marginBottom: 24 }}
      />

      {/* 1. SPECTRUM VISUALIZER — kartu memo (SpectrumCard di bawah):
          drag slider batas frekuensi hanya me-render ulang kartu ini,
          bukan seluruh layar (dulu setFreqMaxHz di induk membangunkan
          semua kartu + efek tiap tick drag). */}
      <SpectrumCard
        streamRate={streamRate}
        isPlaying={isPlaying}
        audioSessionId={audioSessionId}
        colors={colors}
        isRetrying={isRetrying}
        waitingForSession={waitingForSession}
        retryIconColor={retryIconColor}
        onRetrySession={handleRetrySession}
      />

      {/* 2. AUTHENTICITY STATUS */}
      <View
        style={[styles.card, { backgroundColor: colors.background.secondary }]}
      >
        <Text style={[styles.label, { color: colors.primary[500] }]}>
          STREAM AUTHENTICITY
        </Text>
        <Text style={[styles.statusValue, { color: status.color }]}>
          {status.text}
        </Text>
        {bitDepthAnalysis && analyzedSong && (
          <Text style={[styles.warningText, { color: colors.text.tertiary }]}>
            Hasil untuk: {analyzedSong.title}
          </Text>
        )}
        {bitDepthAnalysis?.isFake && (
          <Text style={[styles.warningText, { color: colors.status.error }]}>
            File declares {bitDepthAnalysis.declaredDepth}-bit, but real data is{" "}
            {bitDepthAnalysis.realDepth}-bit.
          </Text>
        )}
        {bitDepthAnalysis?.fakeReason && (
          <Text style={[styles.warningText, { color: colors.status.error }]}>
            {bitDepthAnalysis.fakeReason.replace(/^\[FFT\] /, "")}
          </Text>
        )}
        {/* U-P2-21: warnings dibersihkan dari prefix "[FFT] " dan
            didedup terhadap fakeReason — temuan spektral yang sama
            jangan tampil dua kali (sekali bersih, sekali ber-tag). */}
        {cleanAnalyzerWarnings(
          bitDepthAnalysis?.warnings,
          bitDepthAnalysis?.fakeReason,
        ).map((w, i) => (
          <Text
            key={i}
            style={[styles.warningText, { color: colors.text.tertiary }]}
          >
            {w}
          </Text>
        ))}
      </View>

      {/* 2b. SPEKTRUM TERUKUR (FFT) — hanya kalau native berhasil */}
      {bitDepthAnalysis?.spectral && (
        <View
          style={[
            styles.card,
            { backgroundColor: colors.background.secondary },
          ]}
        >
          <View style={styles.cardHeader}>
            <BarChart3 size={16} color={colors.primary[500]} />
            <Text style={[styles.label, { color: colors.primary[500] }]}>
              SPEKTRUM TERUKUR (FFT)
            </Text>
          </View>
          <InfoRow
            label="Cutoff terukur"
            value={`${(bitDepthAnalysis.spectral.measuredCutoffHz / 1000).toFixed(1)} kHz`}
            colors={colors}
          />
          {/* U-P2-26: baris LSB hanya bermakna bila file mengaku 24-bit —
              untuk file 16-bit asli nilainya selalu ~100% menurut definisi
              (trivial, bukan temuan), jadi disembunyikan. */}
          {bitDepthAnalysis.declaredDepth === 24 && (
            <InfoRow
              label="LSB 16-bit"
              value={`${(bitDepthAnalysis.spectral.lsbZeroRatio16 * 100).toFixed(0)}% sampel di grid 16-bit`}
              colors={colors}
            />
          )}
          <InfoRow
            label="Peak / RMS"
            value={`${bitDepthAnalysis.spectral.peakDbfs.toFixed(1)} / ${bitDepthAnalysis.spectral.rmsDbfs.toFixed(1)} dBFS`}
            colors={colors}
          />
          <InfoRow
            label="Jendela FFT"
            value={`${bitDepthAnalysis.spectral.windowsUsed} × 8192 frame`}
            colors={colors}
          />
          {bitDepthAnalysis.spectralVerdict === "consistent" && (
            <Text style={[styles.warningText, { color: colors.text.tertiary }]}>
              Konten terukur konsisten dengan klaim file.
            </Text>
          )}
        </View>
      )}

      {/* 3. SONG INFORMATION */}
      <View
        style={[styles.card, { backgroundColor: colors.background.secondary }]}
      >
        <View style={styles.cardHeader}>
          <Info size={16} color={colors.primary[500]} />
          <Text style={[styles.label, { color: colors.primary[500] }]}>
            SONG INFORMATION
          </Text>
        </View>
        <InfoRow label="Title" value={currentSong.title} colors={colors} />
        <InfoRow label="Artist" value={currentSong.artist} colors={colors} />
        <InfoRow label="Album" value={currentSong.album} colors={colors} />
        <View
          style={[styles.divider, { backgroundColor: colors.border.light }]}
        />
        <InfoRow
          label="Filename"
          value={currentSong.filename}
          colors={colors}
        />
        <InfoRow
          label="Path"
          value={getReadablePath(currentSong.folder)}
          colors={colors}
          isPath
        />
      </View>

      {/* 4. TECHNICAL DETAILS */}
      <View
        style={[styles.card, { backgroundColor: colors.background.secondary }]}
      >
        <View style={styles.cardHeader}>
          <FileAudio size={16} color={colors.primary[500]} />
          <Text style={[styles.label, { color: colors.primary[500] }]}>
            TECHNICAL DETAILS
          </Text>
        </View>
        <InfoRow
          label="Format"
          value={currentSong.codec?.toUpperCase()}
          colors={colors}
        />
        <InfoRow
          label="Sample Rate"
          value={sampleRateDisplay}
          colors={colors}
        />
        <InfoRow
          label="Bit Depth"
          value={`${currentSong.bitDepth ?? 16}-bit`}
          colors={colors}
        />
        <InfoRow label="Bitrate" value={bitrateDisplay} colors={colors} />
        <InfoRow
          label="Size"
          value={formatFileSize(currentSong.fileSize ?? 0)}
          colors={colors}
        />
      </View>

      {/* 5. OUTPUT AKTIF - dari useAudioOutput (data NYATA)
          Sebelumnya blok ini memakai useUSBDAC, yang membaca modul stub
          (USBDACModule.kt tanpa JNI) sehingga nilainya karangan: perangkatnya
          bisa null, dan "Bit-Perfect (Direct)" muncul dari state lokal yang
          tidak pernah mencerminkan stream sebenarnya. */}
      {currentDevice && (
        <View
          style={[
            styles.card,
            { backgroundColor: colors.background.secondary },
          ]}
        >
          <View style={styles.cardHeader}>
            <Cpu size={16} color={colors.primary[500]} />
            <Text style={[styles.label, { color: colors.primary[500] }]}>
              OUTPUT AKTIF
            </Text>
          </View>
          <InfoRow
            label="Device"
            value={currentDevice.name || "Tidak diketahui"}
            colors={colors}
          />
          <InfoRow
            label="Jenis"
            value={currentDevice.type}
            colors={colors}
          />
          <InfoRow
            label="Laju"
            value={
              currentDevice.sampleRate
                ? `${(currentDevice.sampleRate / 1000).toFixed(1)} kHz`
                : "Tidak dilaporkan"
            }
            colors={colors}
          />
          <InfoRow
            label="Mode"
            value={getOutputModeLabel({
              canBeBitPerfect,
              rateHonored: outputStatus?.rateHonored ?? false,
              pathLossy,
              honored: outputStatus?.honored ?? false,
              streamExclusive: bpStatus.streamExclusive,
              // Belum terkonfirmasi = native belum siap ATAU bacaan bisa
              // basi (pause) — label jatuh ke "Tidak dapat diverifikasi",
              // bukan mengklaim Bit-Perfect (C-LABEL).
              exclusiveUnknown: bpStatus.unavailable || bpStatus.stale,
            })}
            colors={colors}
          />
          <InfoRow
            label="Jalur"
            value={
              pathKind === "direct"
                ? "Langsung ke perangkat"
                : pathKind === "audioflinger"
                  ? "Lewat mixer sistem"
                  : "Tidak diketahui"
            }
            colors={colors}
          />
        </View>
      )}

      {/* 6. ARTIST BIOGRAPHY */}
      <View
        style={[styles.card, { backgroundColor: colors.background.secondary }]}
      >
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.label, { color: colors.primary[500] }]}>
              ARTIST BIOGRAPHY
            </Text>
            {enrichSource === "db" && (
              <Text
                style={[styles.sourceTag, { color: colors.text.tertiary }]}
              >
                dari cache lokal
              </Text>
            )}
          </View>
        </View>

        <View style={styles.artistImageWrapper}>
          <View
            style={[
              StyleSheet.absoluteFill,
              {
                justifyContent: "center",
                alignItems: "center",
                backgroundColor: colors.background.tertiary,
                borderRadius: 16,
              },
            ]}
          >
            <Music size={48} color={colors.text.disabled} />
          </View>
          {artistImageUrl && (
            <Image
              source={{ uri: artistImageUrl }}
              style={styles.artistImage}
              contentFit="cover"
              transition={300}
              cachePolicy="memory-disk"
              onError={() => {
                markArtworkUriFailed(artistImageUrl);
                setArtistImageUrl(null);
              }}
            />
          )}
        </View>

        {/* I2-revisi: bio/foto hanya dari cache lokal ([id].tsx).
            Tidak ada fetch online + tidak ada tampilan error fetch lagi. */}
        {artistBio ? (
          <Text style={[styles.bioText, { color: colors.text.secondary }]}>
            {artistBio}
          </Text>
        ) : (
          <Text style={[styles.bioText, { color: colors.text.tertiary }]}>
            Belum ada biografi. Ambil foto & bio artis dari layar detail
            lagu.
          </Text>
        )}
      </View>
    </ScrollView>
  );
}

// ─── SpectrumCard ───────────────────────────────────────────────────────
// Kartu spektrum + slider batas frekuensi, memo + state drag lokal.
// freqMaxHz tinggal di sini (bukan di AnalyzerScreen) supaya tiap tick
// drag slider hanya me-render ulang kartu ini — induk + kartu lain diam.
// E: batas atas grafik (Hz). null = Nyquist stream penuh (default,
// keputusan csheva 2026-11-17) — slider mengisinya saat digeser;
// nilainya dijepit ke Nyquist bila laju stream turun.
interface SpectrumCardProps {
  streamRate: number;
  isPlaying: boolean;
  audioSessionId: number | null;
  colors: any;
  isRetrying: boolean;
  waitingForSession: boolean;
  retryIconColor: string;
  onRetrySession: () => Promise<void>;
}

const SpectrumCard = memo(function SpectrumCard({
  streamRate,
  isPlaying,
  audioSessionId,
  colors,
  isRetrying,
  waitingForSession,
  retryIconColor,
  onRetrySession,
}: SpectrumCardProps) {
  const [freqMaxHz, setFreqMaxHz] = useState<number | null>(null);
  const streamNyquist = streamRate / 2;
  const effectiveFreqMax = freqMaxHz ?? streamNyquist;

  // Jepit nilai slider bila Nyquist stream turun (ganti file/laju) di
  // bawah nilai yang dipilih — jangan tampilkan rentang yang tidak ada.
  useEffect(() => {
    setFreqMaxHz((prev) =>
      prev == null ? null : Math.min(prev, streamNyquist),
    );
  }, [streamNyquist]);

  if (!(audioSessionId && audioSessionId > 0)) {
    return (
      <View
        style={[
          styles.card,
          { backgroundColor: colors.background.secondary },
        ]}
      >
        <View style={styles.visualizerPlaceholder}>
          {isPlaying ? (
            <>
              <ActivityIndicator color={colors.primary[500]} />
              {waitingForSession ? (
                <>
                  <Text
                    style={{ color: colors.text.tertiary, marginTop: 12 }}
                  >
                    Audio session tidak tersedia. Coba restart lagu.
                  </Text>
                  {/* FASE 3 Analyzer: tombol retry memakai PristineButton
                      sekunder (Fase 2) — permukaan kartu sebagai surface
                      supaya warna aksen diukur di atas kartu. */}
                  <PristineButton
                    label="Coba lagi"
                    onPress={onRetrySession}
                    disabled={isRetrying}
                    variant="secondary"
                    icon={<RefreshCw size={16} color={retryIconColor} />}
                    surface={colors.background.secondary}
                    style={{ marginTop: 12 }}
                    accessibilityLabel="Coba pulihkan audio session"
                  />
                </>
              ) : (
                <Text style={{ color: colors.text.tertiary, marginTop: 12 }}>
                  Mempersiapkan visualizer...
                </Text>
              )}
            </>
          ) : (
            <Text style={{ color: colors.text.tertiary, fontSize: 13 }}>
              Putar lagu untuk melihat spektrum
            </Text>
          )}
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.background.secondary, padding: 16 },
      ]}
    >
      <View style={[styles.cardHeader, { marginBottom: 12 }]}>
        <BarChart3 size={16} color={colors.primary[500]} />
        <Text style={[styles.label, { color: colors.primary[500] }]}>
          SPECTRUM ANALYZER
        </Text>
      </View>
      {/* Spektrum ala Neutron (keputusan csheva 2026-11-13): sumbu Hz
          berlabel + skala dB + peak hold + frekuensi dominan.
          Menggantikan SpectrumAnalyzer (bar polos) hanya di tab ini;
          tab Visualizer sudah dihapus. Full scale 0 dB + Nyquist stream
          + warna clip + scroll horizontal (keputusan 2026-11-14):
          sensitivity 1 + flatResponse supaya bar mencerminkan dB apa
          adanya; sampleRate = laju stream aktual (bukan deklarasi file). */}
      <AnalyzerSpectrum
        width={screenWidth - 64}
        height={160}
        barCount={48}
        color={colors.primary[500]}
        backgroundColor="transparent"
        sensitivity={1}
        flatResponse
        sampleRate={streamRate}
        freqMaxHz={effectiveFreqMax}
        isPlaying={isPlaying}
        audioSessionId={audioSessionId}
      />
      {/* E: slider batas atas grafik — default Nyquist penuh; geser
          ke 20 kHz untuk fokus rentang terdengar, ke Nyquist untuk
          memeriksa konten ultrasonik (hi-res asli vs upsample).
          Bar + label Hz + grid mengikuti nilai slider. */}
      <View style={{ marginTop: 12 }}>
        <View style={styles.freqSliderRow}>
          <Text
            style={[
              styles.freqSliderLabel,
              { color: colors.text.secondary },
            ]}
          >
            BATAS ATAS GRAFIK
          </Text>
          <Text
            style={[
              styles.freqSliderValue,
              { color: colors.primary[500] },
            ]}
          >
            {formatFreq(effectiveFreqMax)}
          </Text>
        </View>
        <Slider
          style={{ width: "100%", height: 40 }}
          minimumValue={Math.min(20000, streamNyquist)}
          maximumValue={streamNyquist}
          step={50}
          value={effectiveFreqMax}
          onValueChange={setFreqMaxHz}
          minimumTrackTintColor={colors.primary[500]}
          maximumTrackTintColor={colors.background.tertiary}
          thumbTintColor={colors.primary[500]}
          accessibilityLabel="Batas atas frekuensi grafik"
          accessibilityRole="adjustable"
        />
        <Text
          style={[
            styles.freqSliderHint,
            { color: colors.text.tertiary },
          ]}
        >
          20 kHz – {formatFreq(streamNyquist)} (Nyquist). Geser ke 20
          kHz untuk fokus rentang terdengar; ke Nyquist untuk memeriksa
          konten ultrasonik.
        </Text>
      </View>
    </View>
  );
});

// ─── Sub-components ─────────────────────────────────────────────────────────

const InfoRow = memo(({ label, value, colors, isPath }: any) => (
  <View style={[styles.infoRow, { borderBottomColor: colors.border.light }]}>
    <Text style={[styles.infoLabel, { color: colors.text.tertiary }]}>
      {label}
    </Text>
    <Text
      style={[styles.infoValue, { color: colors.text.primary }]}
      numberOfLines={isPath ? 2 : 1}
      ellipsizeMode={isPath ? "middle" : "tail"}
    >
      {value || "-"}
    </Text>
  </View>
));

// ─── Styles ─────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 40,
  },
  card: {
    padding: 20,
    // FASE 3 Analyzer: radius kartu + bayangan dari token (xl + bayangan
    // md hangat — sama dengan kartu SectionCard). Padding 20 dipertahankan.
    borderRadius: BASE_RADIUS.xl,
    marginBottom: 16,
    ...BASE_SHADOWS.md,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 15,
  },
  // U-P2-53: `screenHeaderRow` dihapus — header layar sekarang
  // ScreenHeader (lihat di atas). `headerRow` yang tersisa adalah baris
  // kartu (space-between), bukan header layar.
  // FASE 3 Analyzer: bobot → keluarga font token (ukuran tidak berubah).
  label: {
    fontSize: 11,
    fontFamily: FONT_FAMILY.bold,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  // Verdict 20px = display (peran h4) — Playfair Display Bold, seperti
  // judul lagu di Player. 20px bold = teks besar WCAG (ambang 3:1).
  statusValue: {
    fontSize: 20,
    fontFamily: FONT_FAMILY.displayBold,
    lineHeight: 28,
    marginVertical: 4,
  },
  warningText: {
    fontSize: 12,
    fontFamily: FONT_FAMILY.semiBold,
    marginTop: 8,
  },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 12,
    borderBottomWidth: 0.5,
  },
  infoLabel: {
    fontSize: 13,
    fontFamily: FONT_FAMILY.medium,
    flex: 0.4,
  },
  infoValue: {
    fontSize: 14,
    fontFamily: FONT_FAMILY.semiBold,
    flex: 0.6,
    textAlign: "right",
  },
  divider: { height: 1, marginVertical: 8, opacity: 0.3 },
  visualizerPlaceholder: {
    height: 160,
    justifyContent: "center",
    alignItems: "center",
  },
  freqSliderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  freqSliderLabel: {
    fontSize: 11,
    fontFamily: FONT_FAMILY.bold,
    letterSpacing: 0.8,
  },
  freqSliderValue: { fontSize: 13, fontFamily: FONT_FAMILY.bold },
  freqSliderHint: {
    fontSize: 11,
    fontFamily: FONT_FAMILY.regular,
    lineHeight: 16,
    marginTop: 2,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 15,
  },
  sourceTag: {
    fontSize: 10,
    fontFamily: FONT_FAMILY.regular,
    marginTop: 2,
    fontStyle: "italic",
  },
  artistImageWrapper: {
    width: "100%",
    height: 220,
    borderRadius: BASE_RADIUS.lg,
    overflow: "hidden",
    marginBottom: 16,
  },
  artistImage: { width: "100%", height: "100%" },
  bioText: {
    fontSize: 14,
    fontFamily: FONT_FAMILY.regular,
    lineHeight: 22,
    textAlign: "justify",
  },
});
