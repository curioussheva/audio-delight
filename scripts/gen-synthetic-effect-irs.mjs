// scripts/gen-synthetic-effect-irs.mjs
//
// Membuat IR efek sintetis PristineAudio secara deterministik (tanpa
// random, tanpa unduhan): impuls satuan dilewatkan rangkaian biquad
// RBJ (high-pass / low-pass / peaking), lalu diberi envelope decay
// eksponensial pendek. Hasilnya karakter cabinet/speaker sempit —
// Old Radio, TOA/megaphone, telepon, guitar cabinet — bukan ruang.
//
// Jalankan: `node scripts/gen-synthetic-effect-irs.mjs`
// Sesudahnya regenerasi modul preset:
//   `node scripts/gen-builtin-ir-presets.mjs`
//
// Keamanan level: tiap IR diskalakan dari respons frekuensi DFT-nya
// supaya gain maksimum <= 0,90 (tidak menekan limiter), dan durasi
// <= 100 ms (<= 4.800 tap @48 kHz — ringan CPU). Tidak ada refleksi
// telat/spike gema: energi terbesar di awal kernel lalu meluruh.

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const irDir = join(root, "src/features/convolver/data/ir");
const SAMPLE_RATE = 48000;
const MAX_GAIN = 0.9;

function biquadCoefficients(type, freq, q, gainDb = 0) {
  const w = (2 * Math.PI * freq) / SAMPLE_RATE;
  const cos = Math.cos(w);
  const sin = Math.sin(w);
  const alpha = sin / (2 * q);
  let b0;
  let b1;
  let b2;
  let a0;
  let a1;
  let a2;
  if (type === "highpass") {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === "lowpass") {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === "peaking") {
    const a = 10 ** (gainDb / 40);
    b0 = 1 + alpha * a;
    b1 = -2 * cos;
    b2 = 1 - alpha * a;
    a0 = 1 + alpha / a;
    a1 = -2 * cos;
    a2 = 1 - alpha / a;
  } else {
    throw new Error(`tipe biquad tidak dikenal: ${type}`);
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function applyBiquad(samples, coeff) {
  const out = new Float64Array(samples.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y =
      coeff.b0 * x + coeff.b1 * x1 + coeff.b2 * x2 - coeff.a1 * y1 - coeff.a2 * y2;
    out[i] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
  return out;
}

function maxFrequencyGain(samples) {
  // DFT langsung pada grid log 40 Hz–20 kHz; N kecil (<=4.800), cukup.
  let max = 0;
  const points = 512;
  for (let p = 0; p < points; p++) {
    const freq = 40 * (20000 / 40) ** (p / (points - 1));
    const w = (2 * Math.PI * freq) / SAMPLE_RATE;
    let re = 0;
    let im = 0;
    for (let n = 0; n < samples.length; n++) {
      re += samples[n] * Math.cos(w * n);
      im -= samples[n] * Math.sin(w * n);
    }
    max = Math.max(max, Math.hypot(re, im));
  }
  return max;
}

function renderIr({ durationMs, decayTauMs, filters }) {
  const length = Math.round((durationMs / 1000) * SAMPLE_RATE);
  let samples = new Float64Array(length);
  samples[0] = 1;
  for (const [type, freq, q, gainDb] of filters) {
    samples = applyBiquad(samples, biquadCoefficients(type, freq, q, gainDb));
  }
  const tau = (decayTauMs / 1000) * SAMPLE_RATE;
  for (let i = 0; i < length; i++) {
    samples[i] *= Math.exp(-i / tau);
  }
  const gain = maxFrequencyGain(samples);
  const scale = MAX_GAIN / gain;
  let peak = 0;
  for (let i = 0; i < length; i++) {
    samples[i] *= scale;
    peak = Math.max(peak, Math.abs(samples[i]));
  }
  return { samples, peak, maxGain: MAX_GAIN };
}

function writeWavPcm16(path, samples) {
  const dataSize = samples.length * 2;
  const bytes = Buffer.alloc(44 + dataSize);
  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(36 + dataSize, 4);
  bytes.write("WAVE", 8, "ascii");
  bytes.write("fmt ", 12, "ascii");
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); // PCM
  bytes.writeUInt16LE(1, 22); // mono
  bytes.writeUInt32LE(SAMPLE_RATE, 24);
  bytes.writeUInt32LE(SAMPLE_RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36, "ascii");
  bytes.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    bytes.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  writeFileSync(path, bytes);
}

const EFFECTS = [
  {
    file: "synthetic-old-radio.wav",
    durationMs: 100,
    decayTauMs: 18,
    // Radio tabung kecil: bass dipotong, treble cepat jatuh, honk tengah.
    filters: [
      ["highpass", 320, 0.707],
      ["highpass", 320, 0.707],
      ["lowpass", 3000, 0.707],
      ["lowpass", 3000, 0.707],
      ["peaking", 950, 1.1, 5],
    ],
  },
  {
    file: "synthetic-toa-megaphone.wav",
    durationMs: 80,
    decayTauMs: 12,
    // Horn TOA: sempit, agresif di presence, tanpa bass/treble.
    filters: [
      ["highpass", 500, 0.707],
      ["highpass", 500, 0.707],
      ["lowpass", 4200, 0.707],
      ["lowpass", 4200, 0.707],
      ["peaking", 1200, 2, 7],
      ["peaking", 2400, 2.5, 4],
    ],
  },
  {
    file: "synthetic-telephone.wav",
    durationMs: 70,
    decayTauMs: 10,
    // Kanal telepon klasik ~300–3.400 Hz, relatif datar di tengah.
    filters: [
      ["highpass", 300, 0.707],
      ["highpass", 300, 0.707],
      ["highpass", 300, 0.707],
      ["lowpass", 3400, 0.707],
      ["lowpass", 3400, 0.707],
      ["lowpass", 3400, 0.707],
      ["peaking", 1000, 0.8, 2],
    ],
  },
  {
    file: "synthetic-guitar-cabinet.wav",
    durationMs: 60,
    decayTauMs: 8,
    // Cabinet gitar 1x12: thump rendah, scoop tengah, bite lalu rolloff.
    filters: [
      ["highpass", 75, 0.707],
      ["highpass", 75, 0.707],
      ["lowpass", 5200, 0.707],
      ["lowpass", 5200, 0.707],
      ["peaking", 110, 1, 3],
      ["peaking", 650, 1, -3],
      ["peaking", 2400, 1.2, 4],
      ["peaking", 3800, 1.5, -5],
    ],
  },
];

for (const effect of EFFECTS) {
  const { samples, peak } = renderIr(effect);
  writeWavPcm16(join(irDir, effect.file), samples);
  console.log(
    `${effect.file}: ${samples.length} tap, ${effect.durationMs} ms, peak ${peak.toFixed(3)}, gain maks ${MAX_GAIN}`,
  );
}
