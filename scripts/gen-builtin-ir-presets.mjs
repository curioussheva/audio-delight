// scripts/gen-builtin-ir-presets.mjs
//
// Regenerasi `src/features/convolver/data/builtinIrPresets.ts` dari sumber
// kebenaran: `builtinIrPresets.json` (indeks: id/nama/deskripsi/sumber)
// + `data/ir/*.wav` (file WAV IR verbatim, satu file per preset).
//
// Jalankan: `node scripts/gen-builtin-ir-presets.mjs`
//
// JANGAN edit file hasil generate dengan tangan: edit JSON/.wav-nya, lalu
// jalankan ulang script ini. Test jest
// `src/__tests__/features/convolver/builtinIrPresets.test.ts` memastikan
// base64 di file hasil generate sama byte-per-byte dengan .wav-nya, dan
// setiap preset lolos aturan terima parser IR (`IRLoader.cpp` mirror),
// supaya keduanya tidak pernah melenceng diam-diam.
//
// Aturan terima (disalin dari IRLoader.cpp — JANGAN dilonggarkan di sini):
// RIFF/WAVE, fmt 1 (PCM 8/16/24/32-bit) atau 3 (float 32-bit), 1–2
// channel, laju 8–192 kHz, durasi mentah maks 10 dtk, kernel sesudah
// resample ke 48 kHz maks 98.304 tap (~2,05 dtk), tidak sunyi (peak > 0).
// WAVE_FORMAT_EXTENSIBLE (0xFFFE) DITOLAK parser — file seperti itu
// gagal di sini dengan sengaja.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = join(root, "src/features/convolver/data");

const MAX_KERNEL_TAPS_48K = 98304;
const MIN_SAMPLE_RATE_HZ = 8000;
const MAX_SAMPLE_RATE_HZ = 192000;
const MAX_RAW_DURATION_SEC = 10;

const index = JSON.parse(
  readFileSync(join(dataDir, "builtinIrPresets.json"), "utf-8"),
);

/**
 * Validasi header WAV + hitung metadata, mirror IRLoader::loadWavMono.
 * Return { sampleRateHz, taps48k, durationMs }. Throw bila tidak lolos.
 */
function validateWav(bytes, label) {
  const fail = (why) => {
    throw new Error(`${label}: ${why}`);
  };
  if (bytes.length < 44) fail("file terlalu kecil (< 44 byte)");
  if (bytes.toString("ascii", 0, 4) !== "RIFF") fail("bukan RIFF");
  if (bytes.toString("ascii", 8, 12) !== "WAVE") fail("bukan WAVE");

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let haveFmt = false;
  let dataOffset = -1;
  let dataSize = 0;
  let haveData = false;

  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const tag = bytes.toString("ascii", pos, pos + 4);
    const chunkSize = bytes.readUInt32LE(pos + 4);
    const bodyPos = pos + 8;
    if (bodyPos + chunkSize > bytes.length) fail("chunk melewati akhir file");
    if (tag === "fmt ") {
      if (chunkSize < 16) fail("chunk fmt terlalu kecil");
      audioFormat = bytes.readUInt16LE(bodyPos);
      numChannels = bytes.readUInt16LE(bodyPos + 2);
      sampleRate = bytes.readUInt32LE(bodyPos + 4);
      bitsPerSample = bytes.readUInt16LE(bodyPos + 14);
      haveFmt = true;
    } else if (tag === "data") {
      dataOffset = bodyPos;
      dataSize = chunkSize;
      haveData = true;
    }
    pos = bodyPos + chunkSize + (chunkSize & 1);
  }
  if (!haveFmt || !haveData) fail("tidak ada chunk fmt/data");

  if (audioFormat !== 1 && audioFormat !== 3) {
    fail(`format ${audioFormat} ditolak (hanya PCM 1 / float 3)`);
  }
  if (numChannels < 1 || numChannels > 2) {
    fail(`channel ${numChannels} ditolak (1–2)`);
  }
  if (sampleRate < MIN_SAMPLE_RATE_HZ || sampleRate > MAX_SAMPLE_RATE_HZ) {
    fail(`laju ${sampleRate} Hz di luar 8–192 kHz`);
  }
  if (audioFormat === 1) {
    if (![8, 16, 24, 32].includes(bitsPerSample)) {
      fail(`PCM ${bitsPerSample}-bit ditolak`);
    }
  } else if (bitsPerSample !== 32) {
    fail(`float ${bitsPerSample}-bit ditolak (hanya 32-bit)`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = bytesPerSample * numChannels;
  if (frameSize === 0 || dataSize % frameSize !== 0) {
    fail("chunk data tidak sejajar frame");
  }
  const frameCount = dataSize / frameSize;
  if (frameCount > sampleRate * MAX_RAW_DURATION_SEC) {
    fail(`durasi mentah > ${MAX_RAW_DURATION_SEC} dtk`);
  }
  if (frameCount === 0) fail("tidak ada frame");

  const taps48k = Math.round((frameCount * 48000) / sampleRate);
  if (taps48k > MAX_KERNEL_TAPS_48K) {
    fail(`kernel ${taps48k} tap @48 kHz melebihi maks ${MAX_KERNEL_TAPS_48K}`);
  }

  // Peak mono (mirror decode IRLoader): sunyi = ditolak.
  let peak = 0;
  for (let f = 0; f < frameCount; f++) {
    let mono = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const p = dataOffset + f * frameSize + ch * bytesPerSample;
      let value;
      if (audioFormat === 3) {
        value = bytes.readFloatLE(p);
      } else if (bitsPerSample === 8) {
        value = (bytes[p] - 128) / 128;
      } else if (bitsPerSample === 16) {
        value = bytes.readInt16LE(p) / 32768;
      } else if (bitsPerSample === 24) {
        let v = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16);
        if (v & 0x800000) v |= ~0xffffff;
        value = v / 8388608;
      } else {
        value = bytes.readInt32LE(p) / 2147483648;
      }
      if (!Number.isFinite(value)) fail("sampel tidak finite");
      mono += value;
    }
    if (numChannels === 2) mono *= 0.5;
    peak = Math.max(peak, Math.abs(mono));
  }
  if (!(peak > 0)) fail("IR sunyi (peak 0)");

  return {
    sampleRateHz: sampleRate,
    taps48k,
    durationMs: Math.round((frameCount * 1000) / sampleRate),
  };
}

const presets = index.map((entry) => {
  if (entry.category !== "room" && entry.category !== "effect") {
    throw new Error(`${entry.id}: category harus "room" atau "effect"`);
  }
  const { file, ...meta } = entry;
  const bytes = readFileSync(join(dataDir, file));
  const info = validateWav(bytes, file);
  return {
    ...meta,
    fileName: `${entry.id}.wav`,
    ...info,
    base64: bytes.toString("base64"),
  };
});

const header = `// src/features/convolver/data/builtinIrPresets.ts
//
// FILE HASIL GENERATE — jangan edit dengan tangan.
// Sumber: builtinIrPresets.json + data/ir/*.wav (file WAV IR verbatim).
// Regenerasi: \`node scripts/gen-builtin-ir-presets.mjs\`.
//
// 4 preset ruang (gradasi kecil → besar) dari eedeidk/PulseAudio-IRSs
// (lisensi CC0-1.0 — bebas pakai) + 4 preset efek sintetis pendek
// (Old Radio, TOA/megaphone, telepon, guitar cabinet) yang dibuat
// deterministik oleh scripts/gen-synthetic-effect-irs.mjs — tanpa
// unduhan/lisensi pihak ketiga. DIHAPUS 2026-12-02 (audit noise):
// DFX Concert Hall, Large Ambience, Very Large Ambience — kernel gema
// (lonjakan −0,88 di 186 ms), bukan ruang.
//
// Data yang dibundel = byte WAV apa adanya (base64). Saat dipilih, JS
// menulisnya ke documentDirectory/convolver/presets/<id>.wav lalu
// memuat lewat loader native yang sudah ada — TANPA perubahan native.

export type BuiltinIrPresetCategory = "room" | "effect";

export interface BuiltinIrPreset {
  /** Kelompok UI: ruang vs efek cabinet/speaker. */
  category: BuiltinIrPresetCategory;
  /** Id stabil, mis. "builtin-ir-phantom-room-studio". */
  id: string;
  /** Nama ramah user di UI, mis. "Phantom Room — Studio". */
  name: string;
  /** Deskripsi satu baris di UI. */
  description: string;
  /** URL repo sumber (ruang) atau path script generator (efek sintetis). */
  source: string;
  /** Nama file asli/sintetis, mis. "Phantom Room - Studio.irs". */
  sourceName: string;
  /** Nama file cache di perangkat, "<id>.wav". */
  fileName: string;
  /** Laju sampel file IR (Hz, dari header WAV — terverifikasi). */
  sampleRateHz: number;
  /** Tap sesudah resample ke 48 kHz (<= 98.304 — terverifikasi). */
  taps48k: number;
  /** Durasi IR pada laju aslinya (ms). */
  durationMs: number;
  /** Byte WAV apa adanya, base64. */
  base64: string;
}

export const BUILTIN_IR_PRESETS: BuiltinIrPreset[] = `;

const body = JSON.stringify(presets, null, 2);

writeFileSync(
  join(dataDir, "builtinIrPresets.ts"),
  `${header}${body};\n`,
);
console.log(`builtinIrPresets.ts: ${presets.length} preset ditulis.`);
