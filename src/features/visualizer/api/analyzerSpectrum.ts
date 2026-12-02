// src/features/visualizer/api/analyzerSpectrum.ts
//
// Matematika murni untuk spektrum analyzer ala Neutron di tab Analyzer.
// Dipisah dari komponen supaya bisa diuji tanpa React Native.
//
// Model data (harus sama dengan Kotlin NativeVisualizerBridge):
// - getFFTData() mengembalikan OUTPUT_BINS = 128 nilai 0..1, log-scaled.
// - Tiap bin b mencakup pita frekuensi logaritmik:
//     [20 * (nyquist/20)^(b/128), 20 * (nyquist/20)^((b+1)/128)] Hz
//   dengan nyquist = laju stream aktual / 2 (Kotlin membaca
//   EngineManager.actualSampleRate() per frame; TS menerima laju yang sama
//   lewat prop sampleRate — default 48 kHz -> nyquist 24 kHz).
// - Nilai ternormalisasi v memetakan ke dB lewat:
//     dB = DB_FLOOR + v * (DB_CEIL - DB_FLOOR), DB_FLOOR = -80, DB_CEIL = 0
//   (full scale sejak 2026-11-14; DULU ceil -10 sehingga bar terpotong).

export const ANALYZER_BIN_COUNT = 128;
export const ANALYZER_FREQ_MIN = 20;
/** Nyquist default (stream 48 kHz). Untuk laju lain, oper freqMax eksplisit. */
export const ANALYZER_FREQ_MAX = 24000;
/** Batas atas grafik yang masih muat satu layar (tanpa scroll) — 20 kHz,
 *  batas atas pendengaran manusia (keputusan csheva ronde 9, 2026-11-17).
 *  Di atas ini grafik boleh scroll untuk menampilkan konten ultrasonik. */
export const ANALYZER_FIT_MAX_HZ = 20000;
export const ANALYZER_DB_FLOOR = -80;
export const ANALYZER_DB_CEIL = 0;

/** Label sumbu frekuensi (Hz) yang digambar di bawah spektrum. */
export const ANALYZER_FREQ_LABELS = [
  20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000,
];

/** Garis grid dB (dB) yang digambar melintang spektrum. */
export const ANALYZER_DB_GRID = [0, -20, -40, -60, -80];

/**
 * Ambang warna bar (dB) — supaya user paham kapan audio menyentuh clip:
 * hijau di bawah WARN_DB, kuning WARN_DB..CLIP_WARN_DB, merah >= CLIP_WARN_DB.
 * CLIP_DB = ambang latch pill CLIP + peak hold merah (>= -1 dB).
 */
export const ANALYZER_WARN_DB = -12;
export const CLIP_WARN_DB = -3;
export const CLIP_DB = -1;

export const ANALYZER_COLOR_LOW = "#22C55E";
export const ANALYZER_COLOR_WARN = "#EAB308";
export const ANALYZER_COLOR_CLIP = "#EF4444";

export type AnalyzerDbZone = "low" | "warn" | "clip";

/** Zona warna untuk satu nilai dB. */
export function dbZone(db: number): AnalyzerDbZone {
  "worklet"; // dipanggil dari barsPath (useDerivedValue, UI thread)
  if (db >= CLIP_WARN_DB) return "clip";
  if (db >= ANALYZER_WARN_DB) return "warn";
  return "low";
}

/** Warna bar untuk satu nilai dB. */
export function dbColor(db: number): string {
  "worklet"; // dipanggil dari barsPath (useDerivedValue, UI thread)
  const zone = dbZone(db);
  if (zone === "clip") return ANALYZER_COLOR_CLIP;
  if (zone === "warn") return ANALYZER_COLOR_WARN;
  return ANALYZER_COLOR_LOW;
}

/**
 * Skala warna parametrik RAMP HANGAT untuk main player
 * (ParametricSpectrumView) — gradasi mengikuti dB.
 *
 * Riwayat: 2026-11-18 pagi csheva minta "-80 biru sampai 0 dB merah"
 * (biru→merah, dikunci test); 2026-11-18 sore, di Fase 3, dia memilih
 * ramp hangat ("visualizer sekalian dimodifikasi") — palet diganti,
 * merah di 0 dB dipertahankan sesuai permintaan awalnya.
 * Interpolasi KONTINU antar jangkar, bukan zona terpisah.
 * dB -80 cokelat-amber gelap, -60 amber, -40 emas, -20 kuning-emas,
 * -12 oranye, 0 merah. Ambang oranye/merah (-12/-3) tetap sama dengan
 * ambang warn/clip Analyzer supaya "keras" dan "clip" dibaca sama.
 * SINGLE-CHANNEL (mono): warna dihitung dari satu array FFT campuran
 * (getFFTData), BUKAN per-channel L/R — dual-channel butuh FFT native
 * per channel (follow-up, bukan di sini).
 */
export const PARAMETRIC_DB_AMBER = -60;
export const PARAMETRIC_DB_GOLD = -40;
export const PARAMETRIC_DB_YELLOW = -20;
export const PARAMETRIC_DB_ORANGE = -12;
export const PARAMETRIC_DB_RED = -3;

/** -80: cokelat-amber gelap (stop gradient Ember — tema hangat). */
export const PARAMETRIC_COLOR_BROWN = "#5C3D16";
/** -60: amber (aksen hangat #B7791F). */
export const PARAMETRIC_COLOR_AMBER = "#B7791F";
/** -40: emas. */
export const PARAMETRIC_COLOR_GOLD = "#D9A441";
export const PARAMETRIC_COLOR_YELLOW = ANALYZER_COLOR_WARN;
export const PARAMETRIC_COLOR_ORANGE = "#F97316";
export const PARAMETRIC_COLOR_RED = ANALYZER_COLOR_CLIP;

/** Jangkar gradient parametrik (dB → warna). Dipakai parametricDbColor
 * dan shader LinearGradient di ParametricSpectrumView (posisinya lewat
 * dbToValue). */
export const PARAMETRIC_GRADIENT_STOPS: readonly {
  db: number;
  color: string;
}[] = [
  { db: ANALYZER_DB_FLOOR, color: PARAMETRIC_COLOR_BROWN },
  { db: PARAMETRIC_DB_AMBER, color: PARAMETRIC_COLOR_AMBER },
  { db: PARAMETRIC_DB_GOLD, color: PARAMETRIC_COLOR_GOLD },
  { db: PARAMETRIC_DB_YELLOW, color: PARAMETRIC_COLOR_YELLOW },
  { db: PARAMETRIC_DB_ORANGE, color: PARAMETRIC_COLOR_ORANGE },
  { db: ANALYZER_DB_CEIL, color: PARAMETRIC_COLOR_RED },
];

export type ParametricDbZone =
  | "brown"
  | "amber"
  | "gold"
  | "yellow"
  | "orange"
  | "red";

/** Zona warna parametrik (ramp hangat) untuk satu nilai dB. */
export function parametricDbZone(db: number): ParametricDbZone {
  "worklet"; // dipanggil dari barsPath (useDerivedValue, UI thread)
  if (db >= PARAMETRIC_DB_RED) return "red";
  if (db >= PARAMETRIC_DB_ORANGE) return "orange";
  if (db >= PARAMETRIC_DB_YELLOW) return "yellow";
  if (db >= PARAMETRIC_DB_GOLD) return "gold";
  if (db >= PARAMETRIC_DB_AMBER) return "amber";
  return "brown";
}

/** "#RRGGBB" -> [r, g, b] 0..255. Murni, worklet-safe. */
function hexToRgb(hex: string): [number, number, number] {
  "worklet";
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

/** [r, g, b] 0..255 -> "#RRGGBB" (huruf besar). Murni, worklet-safe. */
function rgbToHex(r: number, g: number, b: number): string {
  "worklet";
  const d = "0123456789ABCDEF";
  const h = (n: number) => {
    const v = Math.round(Math.max(0, Math.min(255, n)));
    return d[Math.floor(v / 16)] + d[v % 16];
  };
  return `#${h(r)}${h(g)}${h(b)}`;
}

/**
 * Warna parametrik (ramp hangat) untuk satu nilai dB — interpolasi
 * KONTINU (lerp RGB) antar jangkar PARAMETRIC_GRADIENT_STOPS, bukan
 * warna zona yang patah. -80 dB = cokelat-amber gelap, 0 dB = merah;
 * di luar rentang di-clamp ke ujung. Dipakai test + spesifikasi
 * gradient; gambar bar sendiri memakai shader LinearGradient dengan
 * jangkar yang sama.
 */
export function parametricDbColor(db: number): string {
  "worklet";
  const stops = PARAMETRIC_GRADIENT_STOPS;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (db <= first.db) return first.color;
  if (db >= last.db) return last.color;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (db >= a.db && db <= b.db) {
      const t = (db - a.db) / (b.db - a.db);
      const [r1, g1, b1] = hexToRgb(a.color);
      const [r2, g2, b2] = hexToRgb(b.color);
      return rgbToHex(
        r1 + (r2 - r1) * t,
        g1 + (g2 - g1) * t,
        b1 + (b2 - b1) * t,
      );
    }
  }
  return last.color;
}

/**
 * Peak hold (main player): laju jatuh puncak, AMP/DETIK — berbasis
 * WAKTU, bukan per tick. 0.3 amp/detik ≈ 24 dB/detik — puncak turun
 * pelan, ~3 detik dari 0 dB ke lantai, pada tick rate berapa pun.
 * (Dulu 0.03/tick dengan asumsi reaction ~10 Hz; reaction ternyata
 * jalan di frame rate karena feedback prevData → cap hilang ~0,5 dtk.
 * Ronde 12. Sekarang dtMs dihitung pemanggil dari Date.now().)
 */
export const PEAK_HOLD_DECAY_RATE_PER_SEC = 0.3;
/** Lantai peak hold — sama dengan lantai bar diam (0.05). */
export const PEAK_HOLD_FLOOR = 0.05;
/** dtMs maksimum per tick — mengunci lompatan setelah background/jeda. */
export const PEAK_HOLD_MAX_DT_MS = 1000;

/**
 * Langkah peak hold berikutnya: naik INSTAN ke nilai saat ini, turun
 * pelan (PEAK_HOLD_DECAY_RATE_PER_SEC × dtMs) bila nilai saat ini di
 * bawah puncak, tidak pernah di bawah lantai. Murni, bisa diuji jest;
 * dipanggil dari useAnimatedReaction di ParametricSpectrumView
 * (UI thread). dtMs default 100 (nominal poll 10 Hz — perilaku lama).
 */
export function nextPeakHold(
  peak: number,
  current: number,
  dtMs: number = 100,
): number {
  "worklet";
  if (current >= peak) return current;
  const dt = Math.min(PEAK_HOLD_MAX_DT_MS, Math.max(0, dtMs)) / 1000;
  return Math.max(
    PEAK_HOLD_FLOOR,
    peak - PEAK_HOLD_DECAY_RATE_PER_SEC * dt,
  );
}

/**
 * ITEM 4 (2026-11-21): epsilon perubahan spektrum — ambang di bawah
 * mana dua nilai bin dianggap "tidak berubah". 0.001 pada skala 0..1
 * = 0,08 dB (dB = -80 + v*80) ≈ 0,1 px pada bar 120 px — di bawah
 * ambang terlihat, jadi bar yang dilewati redraw-nya tidak tampak
 * beku; passage tenang tetap bergerak normal karena perubahan bin
 * musik pelan yang nyata (> 0.001) tetap lolos.
 */
export const SPECTRUM_CHANGE_EPSILON = 0.001;

/**
 * ITEM 4: true bila dua array bin sama panjang dan tiap elemen berbeda
 * paling banyak `epsilon`. Dipakai VisualizerService (lewati fan-out
 * bila smoothed tidak berubah) dan processedData kedua komponen
 * (kembalikan referensi array lama bila hasil hitung tidak berubah,
 * supaya Reanimated tidak menganggap ada perubahan — valueSetter
 * 4.2.1 melewatkan notifikasi mapper bila `mutable._value === value`).
 * "worklet" supaya bisa dipanggil dari useDerivedValue (UI thread);
 * pemanggilan dari JS thread (service/jest) tetap jalan — pola yang
 * sama dengan dbToValue/nextPeakHold di file ini.
 */
export function arraysCloseEnough(
  a: readonly number[],
  b: readonly number[],
  epsilon: number = SPECTRUM_CHANGE_EPSILON,
): boolean {
  "worklet";
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av === bv) continue;
    if (Math.abs(av - bv) > epsilon) return false;
  }
  return true;
}

/**
 * ITEM 4: true bila ada topi peak hold yang masih di atas barnya lebih
 * dari `epsilon`. Dipakai processedData sebagai pengecualian settle:
 * bila bar sudah tidak berubah tapi topi masih melayang di atas bar,
 * loop umpan-balik dibiarkan jalan satu putaran lagi supaya reaction
 * bisa menurunkan peak — settle hanya bila peak juga sudah menyentuh
 * bar (kalau tidak, topi akan membeku di udara saat bar sudah di
 * lantai). Peak yang sudah di bawah bar (overshoot decay) dianggap
 * settle — selisihnya sub-pixel dan reaction berikutnya akan
 * menaikannya lagi ke bar saat data berubah.
 */
export function anyPeakAboveBars(
  peaks: readonly number[],
  bars: readonly number[],
  epsilon: number = SPECTRUM_CHANGE_EPSILON,
): boolean {
  "worklet";
  const n = Math.min(peaks.length, bars.length);
  for (let i = 0; i < n; i++) {
    if ((peaks[i] ?? 0) > (bars[i] ?? 0) + epsilon) return true;
  }
  return false;
}

/**
 * Label frekuensi yang ditampilkan untuk satu freqMax: label kanonik yang
 * <= freqMax, ditambah freqMax sendiri sebagai label ujung bila belum ada.
 */
export function freqLabelsFor(freqMax: number): number[] {
  const labels = ANALYZER_FREQ_LABELS.filter((f) => f <= freqMax);
  if (labels[labels.length - 1] !== freqMax) labels.push(freqMax);
  return labels;
}

/** Frekuensi tengah (Hz) bin ke-`bin` dari `bins` bin logaritmik. */
export function binCenterFreq(
  bin: number,
  bins: number = ANALYZER_BIN_COUNT,
  freqMax: number = ANALYZER_FREQ_MAX,
): number {
  "worklet"; // dipanggil dari AnalyzerSpectrum (useAnimatedReaction, UI thread)
  const t = (bin + 0.5) / bins;
  return ANALYZER_FREQ_MIN * Math.pow(freqMax / ANALYZER_FREQ_MIN, t);
}

/** Posisi fraksional (0..1) sebuah frekuensi pada sumbu log 20 Hz–freqMax. */
export function freqToFraction(
  freqHz: number,
  freqMax: number = ANALYZER_FREQ_MAX,
): number {
  "worklet"; // dipanggil dari gridPath (useDerivedValue, UI thread)
  const t =
    Math.log(freqHz / ANALYZER_FREQ_MIN) /
    Math.log(freqMax / ANALYZER_FREQ_MIN);
  return Math.max(0, Math.min(1, t));
}

/** Nilai ternormalisasi 0..1 -> dB. */
export function valueToDb(value: number): number {
  "worklet"; // dipanggil dari barsPath/peakPath (useDerivedValue, UI thread)
  const v = Math.max(0, Math.min(1, value));
  return ANALYZER_DB_FLOOR + v * (ANALYZER_DB_CEIL - ANALYZER_DB_FLOOR);
}

/** dB -> nilai ternormalisasi 0..1. */
export function dbToValue(db: number): number {
  "worklet"; // dipanggil dari gridPath (useDerivedValue, UI thread)
  const v = (db - ANALYZER_DB_FLOOR) / (ANALYZER_DB_CEIL - ANALYZER_DB_FLOOR);
  return Math.max(0, Math.min(1, v));
}

/**
 * Faktor skala normalisasi bar ke kanvas (2026-12-02, inversi
 * kanvas/bar Player): tinggi kanvas TETAP dari layout (108dp); bar
 * yang menyesuaikan kanvas, bukan sebaliknya. Kembalikan 1 bila
 * puncak frame tidak akan pin (tampilan lama, tanpa perubahan), atau
 * `ceiling / frameMax` bila akan pin — jadi hanya bar tertinggi yang
 * menyentuh langit-langit, bukan seluruh bar duduk rata di sana
 * (sensitivity 1,8: pin mulai −44,5 dBFS di tengah, jadi dataran rata
 * itu merata di musik normal, bukan kasus tepi).
 * NaN / <= 0 / tak hingga = 1: data rusak tidak boleh membisukan bar.
 * "worklet" supaya bisa dipanggil dari useDerivedValue (UI thread);
 * pemanggilan dari JS thread (jest) tetap jalan — pola yang sama
 * dengan dbToValue/arraysCloseEnough di file ini.
 */
export function normalizeBarScale(
  frameMax: number,
  ceiling: number = 1,
): number {
  "worklet";
  if (!(frameMax > 0) || frameMax === Infinity) return 1;
  if (!(ceiling > 0) || ceiling === Infinity) return 1;
  return frameMax > ceiling ? ceiling / frameMax : 1;
}

/** Format frekuensi untuk label: "440 Hz", "1.2 kHz", "10 kHz". */
export function formatFreq(hz: number): string {
  "worklet"; // dipanggil dari AnalyzerSpectrum (useAnimatedReaction, UI thread)
  if (hz >= 1000) {
    const k = hz / 1000;
    const s = k >= 10 ? String(Math.round(k)) : k.toFixed(1).replace(/\.0$/, "");
    return `${s} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

/**
 * Indeks bin dengan nilai terbesar, atau -1 bila data kosong/semua nol.
 * `upto` (E): batasi pencarian ke bin [0, upto) — frekuensi dominan
 * hanya dihitung dari bin yang tampil di grafik (di bawah batas atas
 * slider); default seluruh data (perilaku lama).
 */
export function dominantBin(
  data: readonly number[],
  upto: number = data.length,
): number {
  "worklet"; // dipanggil dari AnalyzerSpectrum (useAnimatedReaction, UI thread)
  let best = -1;
  let bestVal = 0;
  const limit = Math.max(0, Math.min(data.length, upto));
  for (let i = 0; i < limit; i++) {
    const v = data[i] ?? 0;
    if (v > bestVal) {
      bestVal = v;
      best = i;
    }
  }
  return best;
}
