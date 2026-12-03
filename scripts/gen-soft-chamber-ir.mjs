// scripts/gen-soft-chamber-ir.mjs
//
// Chamber soft PristineAudio: pengganti kernel DFX lama yang punya spike
// -0,88 di 186 ms (gema telat ekstrem, dry hilang di wet 100%).
// Kernel sintetis deterministik: direct + refleksi awal kecil yang
// meluruh + ekor difus noise ter-lowpass (hangat) dengan decay
// eksponensial dan fade-out. Tidak ada refleksi telat besar.
//
// Jalankan: `node scripts/gen-soft-chamber-ir.mjs`
// Sesudahnya: `node scripts/gen-builtin-ir-presets.mjs`
//
// Keamanan: 250 ms / 12.000 tap @48 kHz, gain frekuensi maksimum
// diskalakan ke 0,90, peak di awal kernel, energi sesudah 100 ms
// kecil. Angka dicetak script dan dikunci test builtinIrPresets.

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outPath = join(
  root,
  "src/features/convolver/data/ir/synthetic-chamber-soft.wav",
);
const SAMPLE_RATE = 48000;
const DURATION_MS = 250;
const MAX_GAIN = 0.9;
const length = Math.round((DURATION_MS / 1000) * SAMPLE_RATE);
const samples = new Float64Array(length);

// Direct sound dominan supaya wet 100% tetap terasa dekat/jelas.
samples[0] = 1;

// Refleksi awal ruang kecil: makin telat makin kecil, polaritas
// bergantian ringan, tanpa spike tunggal besar.
const reflections = [
  [7, 0.32],
  [13, -0.24],
  [21, 0.18],
  [32, -0.09],
  [47, 0.06],
  [68, -0.04],
];
for (const [ms, amp] of reflections) {
  const at = Math.round((ms / 1000) * SAMPLE_RATE);
  // Sebarkan refleksi beberapa tap (permukaan tidak ideal).
  for (let k = 0; k < 24; k++) {
    samples[at + k] += amp * Math.exp(-k / 6) * (k === 0 ? 1 : 0.35);
  }
}

// Ekor difus: noise deterministik (LCG) ter-lowpass satu kutub,
// mulai sesudah 25 ms, decay tau 55 ms, fade-out 40 ms terakhir.
let seed = 0x12345678;
let lp = 0;
const fadeStart = length - Math.round(0.04 * SAMPLE_RATE);
for (let i = Math.round(0.025 * SAMPLE_RATE); i < length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const noise = seed / 0x80000000 - 1;
  lp += 0.18 * (noise - lp); // hangat: treble ekor cepat jatuh
  const decay = Math.exp(-(i / SAMPLE_RATE - 0.025) / 0.055);
  const fade = i > fadeStart ? (length - i) / (length - fadeStart) : 1;
  samples[i] += lp * 0.22 * decay * fade;
}

function maxFrequencyGain(x) {
  let max = 0;
  const points = 512;
  for (let p = 0; p < points; p++) {
    const freq = 40 * (20000 / 40) ** (p / (points - 1));
    const w = (2 * Math.PI * freq) / SAMPLE_RATE;
    let re = 0;
    let im = 0;
    for (let n = 0; n < x.length; n++) {
      re += x[n] * Math.cos(w * n);
      im -= x[n] * Math.sin(w * n);
    }
    max = Math.max(max, Math.hypot(re, im));
  }
  return max;
}

const scale = MAX_GAIN / maxFrequencyGain(samples);
let peak = 0;
let peakAt = 0;
let energy = 0;
let lateEnergy = 0;
let latePeak = 0;
for (let i = 0; i < length; i++) {
  samples[i] *= scale;
  const a = Math.abs(samples[i]);
  if (a > peak) {
    peak = a;
    peakAt = i;
  }
  energy += samples[i] * samples[i];
  if (i >= 0.1 * SAMPLE_RATE) {
    lateEnergy += samples[i] * samples[i];
    latePeak = Math.max(latePeak, a);
  }
}

const dataSize = length * 2;
const bytes = Buffer.alloc(44 + dataSize);
bytes.write("RIFF", 0, "ascii");
bytes.writeUInt32LE(36 + dataSize, 4);
bytes.write("WAVE", 8, "ascii");
bytes.write("fmt ", 12, "ascii");
bytes.writeUInt32LE(16, 16);
bytes.writeUInt16LE(1, 20);
bytes.writeUInt16LE(1, 22);
bytes.writeUInt32LE(SAMPLE_RATE, 24);
bytes.writeUInt32LE(SAMPLE_RATE * 2, 28);
bytes.writeUInt16LE(2, 32);
bytes.writeUInt16LE(16, 34);
bytes.write("data", 36, "ascii");
bytes.writeUInt32LE(dataSize, 40);
for (let i = 0; i < length; i++) {
  const clamped = Math.max(-1, Math.min(1, samples[i]));
  bytes.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
}
writeFileSync(outPath, bytes);
console.log(
  `synthetic-chamber-soft.wav: ${length} tap, ${DURATION_MS} ms, ` +
    `peak ${peak.toFixed(3)} @${((peakAt / SAMPLE_RATE) * 1000).toFixed(2)} ms, ` +
    `latePeak>100ms ${latePeak.toFixed(4)}, ` +
    `energi telat ${(lateEnergy / energy).toFixed(4)}, gain maks ${MAX_GAIN}`,
);
