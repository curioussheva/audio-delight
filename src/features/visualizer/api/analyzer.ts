// src/features/visualizer/api/analyzer.ts

import { Song } from "@/shared/types/audio";
// FIX (2026-11-10): import dari "expo-file-system/legacy". Entry utama
// expo-file-system di SDK 54+ adalah API baru (File/Directory); fungsi
// legacy seperti getInfoAsync/copyAsync di sana THROW saat runtime —
// analyzeSong gagal untuk setiap track ("Audio analysis failed").
// API legacy lengkap tetap tersedia lewat subpath /legacy.
import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import { getAudioMetadata } from "@missingcore/audio-metadata";
import {
  analyzeFileSpectral,
  type SpectralResult,
} from "./spectralAnalysis";
import {
  deriveSpectralVerdict,
  type SpectralVerdictKind,
} from "./spectralVerdict";
import { isLosslessCodec } from "@/shared/utils/audioQuality";

// (Dulu ada daftar LOSSLESS_CODECS lokal di sini — hanya 8 codec, tanpa
//  DSF/DFF. U-P1-01: daftar codec lossless tinggal di audioQuality.ts.)

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface AnalysisResult {
  songId: string;
  isLossless: boolean;
  confidence: number;
  detectedBitrateKbps: number;
  estimatedSpectralCutoffHz: number;
  /**
   * Dynamic range (dB). 0 = TIDAK DIUKUR. Jangan pernah mengisinya
   * dengan rumus teoretis dari bitDepth (6.02N + 1.76) — itu sirkular:
   * BitDepthVerifier membalik rumus yang sama, sehingga estimatedDepth
   * selalu == declaredDepth dan isFake tidak pernah true (U-P0-2,
   * 2026-11-11). DR yang jujur butuh pengukuran level PCM; sampai ada,
   * verdict palsu hanya boleh datang dari ukur spektral FFT.
   */
  estimatedDynamicRangeDb: number;
  peakFrequencyHz: number;
  warnings: string[];
  analysisMethod: "heuristic" | "fft" | "metadata";
  /** true kalau getAudioMetadata gagal dan hasil ini memakai fallback. */
  metadataFailed?: boolean;
  /**
   * Hasil ukur spektral native (FFT) — null kalau native tidak tersedia /
   * gagal. Kalau ada, estimatedSpectralCutoffHz di bawah ini adalah nilai
   * TERUKUR, bukan tebakan tabel.
   */
  spectral?: SpectralResult | null;
  spectralVerdict?: SpectralVerdictKind;
  format: {
    codec: string;
    sampleRate: number;
    bitDepth: number;
    channels: number;
  };
}

interface AnalyzerConfig {
  losslessCutoffHz?: number;
  mp3128CutoffHz?: number;
  mp3320CutoffHz?: number;
  highBitrateThresholdKbps?: number;
  veryHighBitrateThresholdKbps?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_CONFIG: Required<AnalyzerConfig> = {
  losslessCutoffHz: 22050,
  mp3128CutoffHz: 16000,
  mp3320CutoffHz: 20000,
  highBitrateThresholdKbps: 650,
  veryHighBitrateThresholdKbps: 1400,
};

const LOSSY_CODECS = new Set([
  "MP3",
  "AAC",
  "OGG",
  "VORBIS",
  "OPUS",
  "WMA",
  "MUSEPACK",
]);

const EXT_TO_CODEC: Record<string, string> = {
  mp3: "MP3",
  flac: "FLAC",
  wav: "WAV",
  wave: "WAV",
  aiff: "AIFF",
  aif: "AIFF",
  // LIB-51: m4a BUKAN "ALAC" — wadah itu bisa berisi ALAC (lossless)
  // atau AAC (lossy); klaim ALAC dari ekstensi saja salah. "M4A"
  // kelasnya tak pasti (lihat codecQualityClass di audioQuality.ts),
  // sama seperti Kotlin (MediaStoreModule.kt:174: "M4A", "MP4" -> "M4A").
  m4a: "M4A",
  aac: "AAC",
  ogg: "OGG",
  opus: "OPUS",
  wma: "WMA",
  ape: "APE",
  dsf: "DSD",
  dff: "DSD",
};

// ─────────────────────────────────────────────────────────────────────────────
// URI Resolver — content:// → file:// cache
// ─────────────────────────────────────────────────────────────────────────────

async function resolveToLocalUri(
  uri: string,
  filename: string,
): Promise<{ localUri: string; tempPath: string | null }> {
  // file:// sudah bisa langsung dipakai
  if (!uri.startsWith("content://")) return { localUri: uri, tempPath: null };

  const assetId = uri.split("/").pop() ?? "";
  const assetInfo = await MediaLibrary.getAssetInfoAsync(assetId);
  const sourceUri = assetInfo.localUri ?? assetInfo.uri;

  if (!sourceUri) throw new Error(`Cannot resolve localUri for: ${uri}`);

  const ext = filename.split(".").pop()?.toLowerCase() ?? "mp3";
  const tempPath = `${FileSystem.cacheDirectory}analyze_${Date.now()}.${ext}`;
  try {
    await FileSystem.copyAsync({ from: sourceUri, to: tempPath });
  } catch (firstErr) {
    // SD card (2026-11-30): localUri hasil MediaLibrary bisa berupa path
    // mentah SD removable (file:///storage/XXXX-XXXX/...) yang diblokir
    // scoped storage untuk dibaca langsung — copyAsync ditolak ("isn't
    // readable") padahal file-nya diputar normal lewat content://.
    // Fallback: salin dari URI content:// aslinya (Expo baca via
    // ContentResolver). Gagal dua-duanya -> lempar seperti semula
    // (catch analyzeSong menangani -> _unknownResult).
    if (sourceUri === uri) throw firstErr;
    console.warn(
      `Audio analysis: salin dari ${sourceUri} gagal, fallback ke content://`,
      firstErr,
    );
    await FileSystem.copyAsync({ from: uri, to: tempPath });
  }

  return { localUri: tempPath, tempPath };
}

async function cleanupTemp(tempPath: string | null): Promise<void> {
  if (!tempPath) return;
  try {
    await FileSystem.deleteAsync(tempPath, { idempotent: true });
  } catch {}
}

// ─────────────────────────────────────────────────────────────────────────────
// Codec Detection
// ─────────────────────────────────────────────────────────────────────────────

function detectCodec(song: Song, metaCodec?: string): string {
  // 1. Dari metadata (paling akurat)
  if (metaCodec) return metaCodec.toUpperCase();

  // 2. Dari extension filename (lebih reliable dari URI untuk content://)
  const source = song.filename || song.uri;
  const ext = source.split(".").pop()?.toLowerCase() ?? "";
  return (EXT_TO_CODEC[ext] ?? "UNKNOWN").toUpperCase();
}

// ─────────────────────────────────────────────────────────────────────────────
// Lossless Score
// ─────────────────────────────────────────────────────────────────────────────

interface LosslessScore {
  isLikelyLossless: boolean;
  confidence: number;
}

function scoreLossless(params: {
  codec: string;
  filename: string;
  bitDepth: number;
  sampleRate: number;
  bitrateKbps: number;
  uncompressedKbps: number;
}): LosslessScore {
  const {
    codec,
    filename,
    bitDepth,
    sampleRate,
    bitrateKbps,
    uncompressedKbps,
  } = params;
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  // LIB-51: jangan daftar ekstensi kedua yang bisa melenceng dari
  // isLosslessCodec (dulu daftar ini tanpa WAVPACK/TTA/DSD, dan
  // "alac" sebagai ekstensi tidak sama dengan codec ALAC) — turunkan
  // codec dari ekstensi (EXT_TO_CODEC; m4a → "M4A", tak pasti) lalu
  // pakai predikat kanonik.
  const extLossless = isLosslessCodec(EXT_TO_CODEC[ext] ?? ext);

  let score = 0;
  let weight = 0;

  const add = (s: number, w: number) => {
    score += s;
    weight += w;
  };

  if (extLossless) add(30, 30);
  if (isLosslessCodec(codec)) add(35, 35);
  else if (LOSSY_CODECS.has(codec)) add(-20, 20);
  if (bitDepth > 16) add(25, 25);
  if (sampleRate > 48000) add(10, 10);

  const bitrateRatio =
    uncompressedKbps > 0 ? bitrateKbps / uncompressedKbps : 0;
  if (bitrateRatio > 0.5) add(15, 15);
  else if (bitrateRatio < 0.3 && bitrateKbps > 0) add(-25, 25);

  const isLikelyLossless = score > weight * 0.6;
  const confidence = Math.min(
    100,
    Math.max(0, 50 + (score / Math.max(weight, 1)) * 50),
  );

  return { isLikelyLossless, confidence: Math.round(confidence) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Spectral Cutoff Estimation
// ─────────────────────────────────────────────────────────────────────────────

function estimateSpectralCutoff(
  codec: string,
  bitrateKbps: number,
  sampleRate: number,
  isLossless: boolean,
  config: Required<AnalyzerConfig>,
): number {
  const nyquist = sampleRate / 2;

  if (isLossless) return Math.min(nyquist, config.losslessCutoffHz);

  if (codec === "MP3") {
    if (bitrateKbps <= 128) return config.mp3128CutoffHz;
    if (bitrateKbps <= 192) return 18000;
    if (bitrateKbps <= 320) return config.mp3320CutoffHz;
    return 20000;
  }

  if (codec === "AAC" || codec === "OGG" || codec === "OPUS") {
    return Math.min(20000, nyquist * 0.9);
  }

  return bitrateKbps < 200 ? config.mp3128CutoffHz : config.mp3320CutoffHz;
}

// ─────────────────────────────────────────────────────────────────────────────
// Warnings
// ─────────────────────────────────────────────────────────────────────────────

function collectWarnings(params: {
  codec: string;
  filename: string;
  bitDepth: number;
  sampleRate: number;
  bitrateKbps: number;
  isLossless: boolean;
}): string[] {
  const { codec, filename, bitDepth, sampleRate, bitrateKbps, isLossless } =
    params;
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  // LIB-51: sama seperti skor di atas — predikat kanonik atas codec
  // turunan ekstensi, bukan daftar kedua (dulu tanpa WAVPACK/TTA/DSD).
  const extLossless = isLosslessCodec(EXT_TO_CODEC[ext] ?? ext);
  const warnings: string[] = [];

  if (isLossless && LOSSY_CODECS.has(codec))
    warnings.push(
      `High quality indicators but codec is ${codec} (typically lossy)`,
    );

  if (!isLossless && isLosslessCodec(codec))
    warnings.push(
      `${codec} file but bitrate (${bitrateKbps} kbps) unusually low`,
    );

  if (bitrateKbps > 0 && bitrateKbps < 128)
    warnings.push(
      `Very low bitrate (${bitrateKbps} kbps) — heavily compressed`,
    );

  if (sampleRate < 44100)
    warnings.push(`Low sample rate (${sampleRate} Hz) — below CD quality`);

  if (bitDepth > 24)
    warnings.push(`Unusual bit depth (${bitDepth}-bit) — verify authenticity`);

  if (extLossless && bitrateKbps > 0 && bitrateKbps < 400)
    warnings.push(
      "Possible transcode from lossy source (bitrate too low for lossless)",
    );

  return warnings;
}

// ─────────────────────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────────────────────

export class AudioAnalyzerService {
  private config: Required<AnalyzerConfig>;

  constructor(config: AnalyzerConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  async analyzeSong(song: Song): Promise<AnalysisResult> {
    let tempPath: string | null = null;

    try {
      // 1. Resolve URI ke file:// yang bisa dibaca
      const resolved = await resolveToLocalUri(song.uri, song.filename ?? "");
      tempPath = resolved.tempPath;
      const workingUri = resolved.localUri;

      // 2. Verifikasi file ada
      const fileInfo = await FileSystem.getInfoAsync(workingUri);
      if (!fileInfo.exists || fileInfo.isDirectory) {
        throw new Error(`File not found: ${workingUri}`);
      }

      // 3. Baca metadata — dengan FALLBACK (2026-11-11): kalau
      // getAudioMetadata throw (mis. lib belum ter-patch / file aneh),
      // analisis TETAP jalan dengan estimasi dari ekstensi + ukuran file,
      // bukan gagal total. Sebelumnya satu throw di sini membatalkan
      // seluruh analisis (toast "Audio analysis failed" untuk tiap track).
      let meta: any = {};
      let metadataFailed = false;
      try {
        meta = await getAudioMetadata(workingUri, [
          "name",
          "artist",
          "album",
          "duration",
          "bitrate",
        ] as any);
      } catch (e) {
        metadataFailed = true;
        console.warn(
          `Audio metadata unreadable for "${song.title ?? song.id}", memakai fallback:`,
          e,
        );
      }

      // 3b. Analisis spektral native (FFT, best-effort — 2026-11-11):
      // decode + FFT file aslinya. Gagal (native tak tersedia / file tak
      // bisa di-decode) -> null, dan analisis tetap jalan dengan heuristik
      // seperti sebelumnya. JANGAN biarkan kegagalan FFT membatalkan
      // analisis metadata.
      const spectral = await analyzeFileSpectral(workingUri);

      // 4. Ekstrak fields
      const durationMs = Number(meta.duration ?? 0);
      const durationSec = durationMs > 5000 ? durationMs / 1000 : durationMs;
      const fmt = (meta.format as Record<string, any>) ?? {};
      const sampleRate = Number(fmt.sampleRate ?? song.sampleRate ?? 44100);
      const bitDepth = Number(fmt.bitsPerSample ?? song.bitDepth ?? 16);
      const channels = Number(fmt.channels ?? 2);
      const codec = detectCodec(song, fmt.codec);

      // 5. Bitrate
      const metaBitrateKbps =
        Number(meta.bitrate ?? 0) > 1000
          ? Math.round(Number(meta.bitrate) / 1000)
          : 0;
      const calcBitrateKbps =
        durationSec > 0.1
          ? Math.round((fileInfo.size * 8) / durationSec / 1000)
          : 0;
      const bitrateKbps = metaBitrateKbps || calcBitrateKbps;

      const uncompressedKbps = (sampleRate * bitDepth * channels) / 1000;

      // 6. Lossless scoring
      const { isLikelyLossless, confidence } = scoreLossless({
        codec,
        filename: song.filename ?? "",
        bitDepth,
        sampleRate,
        bitrateKbps,
        uncompressedKbps,
      });

      // 7. Spectral cutoff — TERUKUR kalau FFT native berhasil (2026-11-11).
      // estimateSpectralCutoff di bawah ini hanya TABEL dari codec/bitrate
      // (bukan hasil ukur); dipakai hanya sebagai fallback kalau FFT gagal.
      const spectralCutoff = spectral?.ok
        ? spectral.measuredCutoffHz
        : estimateSpectralCutoff(
            codec,
            bitrateKbps,
            sampleRate,
            isLikelyLossless,
            this.config,
          );

      // Verdict spektral: bandingkan hasil ukur dengan klaim file.
      const spectralVerdict = deriveSpectralVerdict({
        declaredSampleRate: sampleRate,
        declaredBitDepth: bitDepth,
        isLosslessContainer: isLosslessCodec(codec),
        spectral: spectral?.ok
          ? {
              measuredCutoffHz: spectral.measuredCutoffHz,
              lsbZeroRatio16: spectral.lsbZeroRatio16,
            }
          : null,
      });

      // 8. Dynamic range — TIDAK DIUKUR (2026-11-11, perbaikan U-P0-2).
      // Dulu nilainya rumus teoretis dari bitDepth yang diklaim file
      // (6.02N + 1.76), lalu BitDepthVerifier membalik rumus yang sama —
      // estimatedDepth selalu == declaredDepth dan isFake tidak pernah
      // true. 0 = tidak ada bukti; verdict palsu hanya boleh datang
      // dari ukur spektral FFT (spectralVerdict di bawah).
      const dynamicRange = 0;

      // 9. Warnings
      const warnings = collectWarnings({
        codec,
        filename: song.filename ?? "",
        bitDepth,
        sampleRate,
        bitrateKbps,
        isLossless: isLikelyLossless,
      });
      if (metadataFailed) {
        warnings.unshift(
          "Metadata tidak bisa dibaca — verdict ini estimasi dari nama file & ukuran, bukan hasil ukur",
        );
      }
      // Temuan spektral (kalau ada) masuk warnings supaya tampil di UI.
      for (const note of spectralVerdict.notes) {
        warnings.push(`[FFT] ${note}`);
      }

      // Log #29, item 3: cetak hasil analisis ke logcat supaya bukti
      // fix SD terbaca tanpa cek visual — nama file + bit depth +
      // sample rate + codec + durasi. Satu baris per lagu yang
      // dianalisis (volume sama dengan log native "analyzeFile selesai"
      // yang sudah ada per file).
      console.log(
        `[Analyzer] analisis selesai: "${song.filename ?? song.title ?? song.id}" — ${bitDepth}-bit / ${sampleRate} Hz / ${codec} / ${durationSec.toFixed(1)} dtk`,
      );

      return {
        songId: song.id,
        isLossless: isLikelyLossless,
        confidence,
        detectedBitrateKbps: bitrateKbps,
        estimatedSpectralCutoffHz: Math.round(spectralCutoff),
        estimatedDynamicRangeDb: dynamicRange,
        peakFrequencyHz: Math.round(spectralCutoff * 0.95),
        warnings,
        analysisMethod: spectral?.ok ? "fft" : "heuristic",
        metadataFailed,
        spectral: spectral ?? null,
        spectralVerdict: spectralVerdict.kind,
        format: { codec, sampleRate, bitDepth, channels },
      };
    } catch (error) {
      console.error(
        `Audio analysis failed for "${song.title ?? song.id}":`,
        error,
      );
      return this._unknownResult(song.id);
    } finally {
      await cleanupTemp(tempPath);
    }
  }

  async batchAnalyze(
    songs: Song[],
    options: {
      chunkSize?: number;
      onProgress?: (done: number, total: number) => void;
    } = {},
  ): Promise<AnalysisResult[]> {
    const { chunkSize = 4, onProgress } = options;
    const results: AnalysisResult[] = [];
    let processed = 0;

    for (let i = 0; i < songs.length; i += chunkSize) {
      const chunk = songs.slice(i, i + chunkSize);
      const chunkResults = await Promise.all(
        chunk.map(async (song) => {
          const result = await this.analyzeSong(song);
          onProgress?.(++processed, songs.length);
          return result;
        }),
      );
      results.push(...chunkResults);
    }

    return results;
  }

  private _unknownResult(songId: string): AnalysisResult {
    return {
      songId,
      isLossless: false,
      confidence: 0,
      detectedBitrateKbps: 0,
      estimatedSpectralCutoffHz: 0,
      estimatedDynamicRangeDb: 0,
      peakFrequencyHz: 0,
      warnings: ["Analysis failed — unable to determine audio quality"],
      analysisMethod: "heuristic",
      format: { codec: "UNKNOWN", sampleRate: 0, bitDepth: 0, channels: 0 },
    };
  }
}

export const audioAnalyzer = new AudioAnalyzerService();
