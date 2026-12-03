/**
 * Preset IR bawaan: setiap preset harus lolos parser aplikasi sendiri.
 *
 * Dua lapis verifikasi (sengaja rangkap, bukan duplikat):
 *  1. Test ini (jest): mirror aturan terima `IRLoader::loadWavMono`
 *     dari `android/app/src/main/cpp/dsp/convolution/IRLoader.cpp`,
 *     diterapkan ke SEMUA preset bawaan — baik dari file `.wav` sumber
 *     maupun dari modul TS hasil generate. Aturannya disalin apa adanya
 *     (lihat komentar di `parseWavMirror`): RIFF/WAVE, fmt 1 (PCM
 *     8/16/24/32-bit) atau 3 (float 32-bit), 1–2 channel, laju 8–192
 *     kHz, durasi mentah maks 10 dtk, kernel sesudah resample ke 48 kHz
 *     maks 98.304 tap, tidak sunyi (peak > 0).
 *  2. `scripts/gen-builtin-ir-presets.mjs`: validasi yang sama di
 *     generator — file yang gagal tidak pernah sampai ke modul TS.
 *     Test ini TIDAK menggantikan (2) — ia memastikan data yang
 *     dibundel ke aplikasi (modul TS) sama byte-per-byte dengan yang
 *     diverifikasi (2), dan menjaga konsistensi indeks + metadata.
 *
 * Kalau ada preset yang gagal di sini, perbaiki DATANYA (ambil ulang
 * dari repo sumber / buang presetnya) — jangan pernah melonggarkan
 * test ini.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  BUILTIN_IR_PRESETS,
  type BuiltinIrPreset,
} from "@/features/convolver/data/builtinIrPresets";
import {
  getBuiltinIrPreset,
  findBuiltinIrPresetByPath,
} from "@/features/convolver/data/builtinIrPresetLookup";

const DATA_DIR = join(__dirname, "../../../features/convolver/data");

interface IndexEntry {
  category: "room" | "effect";
  id: string;
  name: string;
  description: string;
  source: string;
  sourceName: string;
  file: string;
}

const MAX_KERNEL_TAPS_48K = 98304;
const MIN_SAMPLE_RATE_HZ = 8000;
const MAX_SAMPLE_RATE_HZ = 192000;
const MAX_RAW_DURATION_SEC = 10;

/**
 * Mirror IRLoader::loadWavMono (C++) — baca header WAV + hitung peak
 * mono. Throw bila ada satu aturan yang dilanggar.
 */
function parseWavMirror(bytes: Buffer, label: string) {
  const fail = (why: string) => {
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

  let peak = 0;
  let peakFrame = 0;
  let latePeak = 0;
  for (let f = 0; f < frameCount; f++) {
    let mono = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const p = dataOffset + f * frameSize + ch * bytesPerSample;
      let value: number;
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
    if (Math.abs(mono) > peak) {
      peak = Math.abs(mono);
      peakFrame = f;
    }
    if (f >= sampleRate * 0.03) latePeak = Math.max(latePeak, Math.abs(mono));
  }
  if (!(peak > 0)) fail("IR sunyi (peak 0)");

  return {
    sampleRateHz: sampleRate,
    taps48k,
    durationMs: Math.round((frameCount * 1000) / sampleRate),
    peak,
    peakMs: (peakFrame * 1000) / sampleRate,
    latePeak,
  };
}

describe("builtinIrPresets", () => {
  it("indeks JSON cocok dengan modul hasil generate (id + urutan)", () => {
    const index: IndexEntry[] = JSON.parse(
      readFileSync(join(DATA_DIR, "builtinIrPresets.json"), "utf-8"),
    );
    expect(index.length).toBe(8);
    expect(BUILTIN_IR_PRESETS.map((p) => p.id)).toEqual(
      index.map((e) => e.id),
    );
    for (const [i, entry] of index.entries()) {
      const preset = BUILTIN_IR_PRESETS[i];
      expect(preset.category).toBe(entry.category);
      expect(preset.name).toBe(entry.name);
      expect(preset.description).toBe(entry.description);
      expect(preset.source).toBe(entry.source);
      expect(preset.sourceName).toBe(entry.sourceName);
      expect(preset.fileName).toBe(`${entry.id}.wav`);
    }
  });

  it("id unik, field wajib terisi", () => {
    const ids = new Set<string>();
    for (const p of BUILTIN_IR_PRESETS) {
      expect(p.id).toMatch(/^builtin-ir-[a-z0-9-]+$/);
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      expect(p.name.trim().length).toBeGreaterThan(0);
      expect(p.description.trim().length).toBeGreaterThan(0);
      if (p.id === "builtin-ir-dfx-chamber-music") {
        // Chamber soft sintetis (pengganti kernel DFX spike 186 ms).
        expect(p.source).toBe("scripts/gen-soft-chamber-ir.mjs");
        expect(p.sourceName).toBe("synthetic-chamber-soft.wav");
      } else if (p.category === "room") {
        expect(p.source).toMatch(/^https:\/\/raw\.githubusercontent\.com\//);
        expect(p.sourceName.endsWith(".irs")).toBe(true);
      } else {
        // Efek sintetis: sumbernya script generator lokal, bukan unduhan.
        expect(p.source).toBe("scripts/gen-synthetic-effect-irs.mjs");
        expect(p.sourceName.endsWith(".wav")).toBe(true);
      }
      expect(p.base64.length).toBeGreaterThan(0);
    }
  });

  it("base64 sama byte-per-byte dengan .wav sumber + lolos mirror parser + metadata cocok", () => {
    const index: IndexEntry[] = JSON.parse(
      readFileSync(join(DATA_DIR, "builtinIrPresets.json"), "utf-8"),
    );
    for (const entry of index) {
      const preset: BuiltinIrPreset = BUILTIN_IR_PRESETS.find(
        (p) => p.id === entry.id,
      )!;
      const sourceBytes = readFileSync(join(DATA_DIR, entry.file));
      const bundledBytes = Buffer.from(preset.base64, "base64");
      expect(bundledBytes.equals(sourceBytes)).toBe(true);

      const info = parseWavMirror(bundledBytes, entry.id);
      expect(preset.sampleRateHz).toBe(info.sampleRateHz);
      expect(preset.taps48k).toBe(info.taps48k);
      expect(preset.durationMs).toBe(info.durationMs);
    }
  });

  it("4 ruang + 4 efek; IR efek pendek, peak aman, tanpa spike gema telat", () => {
    expect(BUILTIN_IR_PRESETS.filter((p) => p.category === "room")).toHaveLength(4);
    const effects = BUILTIN_IR_PRESETS.filter((p) => p.category === "effect");
    expect(effects.map((p) => p.id)).toEqual([
      "builtin-ir-synthetic-old-radio",
      "builtin-ir-synthetic-toa-megaphone",
      "builtin-ir-synthetic-telephone",
      "builtin-ir-synthetic-guitar-cabinet",
    ]);
    for (const preset of effects) {
      const info = parseWavMirror(
        Buffer.from(preset.base64, "base64"),
        preset.id,
      );
      expect(preset.durationMs).toBeLessThanOrEqual(100);
      expect(preset.taps48k).toBeLessThanOrEqual(4800);
      expect(info.peak).toBeLessThanOrEqual(0.2);
      expect(info.peakMs).toBeLessThan(1);
      expect(info.latePeak).toBeLessThan(0.01);
    }
  });

  it("Chamber soft: peak di awal, tanpa spike gema telat", () => {
    const chamber = getBuiltinIrPreset("builtin-ir-dfx-chamber-music")!;
    const info = parseWavMirror(
      Buffer.from(chamber.base64, "base64"),
      chamber.id,
    );
    expect(chamber.durationMs).toBe(250);
    expect(chamber.taps48k).toBe(12000);
    expect(info.peak).toBeLessThanOrEqual(0.1);
    expect(info.peakMs).toBeLessThan(1);
    // Kernel lama: spike -0,88 di 186 ms. Yang baru harus jauh di bawah.
    expect(info.latePeak).toBeLessThan(0.01);
  });

  it("lookup: by id + by path (preset aktif vs file custom)", () => {
    expect(getBuiltinIrPreset("builtin-ir-phantom-room-studio")?.name).toBe(
      "Phantom Room — Studio",
    );
    expect(getBuiltinIrPreset("tidak-ada")).toBeUndefined();

    expect(
      findBuiltinIrPresetByPath(
        "file:///doc/convolver/presets/builtin-ir-phantom-room-live.wav",
      )?.id,
    ).toBe("builtin-ir-phantom-room-live");
    // File custom (langsung di convolver/) tidak pernah cocok.
    expect(
      findBuiltinIrPresetByPath("file:///doc/convolver/Hall Besar.wav"),
    ).toBeUndefined();
    expect(findBuiltinIrPresetByPath("file:///doc/convolver/x.wav")).toBeUndefined();
  });
});
