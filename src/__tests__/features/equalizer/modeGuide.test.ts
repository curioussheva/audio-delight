// Panduan per mode (Fase 4, 2026-12-04): DSP, Bit-Perfect, dan
// Solfeggio masing-masing punya edukasi sendiri; akses di layar
// Equalizer mengikuti mode aktif sebagai modal scroll/tutup.
import { readFileSync } from "fs";
import { resolve } from "path";
import {
  DSP_GUIDE_EXAMPLES,
  DSP_GUIDE_QUICK_TIPS,
  DSP_GUIDE_SECTIONS,
} from "@/features/equalizer/api/dspGuide";
import {
  BIT_PERFECT_GUIDE,
  DSP_MODE_GUIDE,
  MODE_GUIDES,
  SOLFEGGIO_GUIDE,
  getModeGuide,
  type ModeGuide,
} from "@/features/equalizer/api/modeGuides";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

const allText = [
  ...DSP_GUIDE_SECTIONS.flatMap((s) => [
    s.title,
    ...s.items.flatMap((i) => [i.name, i.description]),
  ]),
  ...DSP_GUIDE_EXAMPLES.flatMap((e) => [e.title, e.recipe]),
  ...DSP_GUIDE_QUICK_TIPS,
].join("\n");

const guideText = (guide: ModeGuide) =>
  [
    guide.title,
    guide.hint,
    guide.intro,
    ...guide.sections.flatMap((section) => [
      section.title,
      ...section.items.flatMap((item) => [item.name, item.description]),
    ]),
    guide.examplesTitle,
    ...guide.examples.flatMap((example) => [example.title, example.recipe]),
    guide.tipsTitle,
    ...guide.tips,
  ].join("\n");

describe("isi panduan DSP", () => {
  it("tiap seksi dan item punya judul + penjelasan non-kosong", () => {
    expect(DSP_GUIDE_SECTIONS.length).toBeGreaterThanOrEqual(5);
    for (const section of DSP_GUIDE_SECTIONS) {
      expect(section.title.trim().length).toBeGreaterThan(0);
      expect(section.items.length).toBeGreaterThan(0);
      for (const item of section.items) {
        expect(item.name.trim().length).toBeGreaterThan(0);
        expect(item.description.trim().length).toBeGreaterThan(20);
      }
    }
  });

  it("mencakup semua kelompok efek yang ada di app", () => {
    for (const term of [
      "EQ 10-band",
      "Koreksi headphone",
      "Bass Boost",
      "Pelebar stereo",
      "HRTF",
      "Crossfeed",
      "Reverb",
      "Convolver",
      "Old Radio",
      "TOA/Megaphone",
      "Telepon",
      "Guitar Cabinet",
      "Wet / Mix",
      "Kompresor",
      "Loudness",
      "ReplayGain",
      "Limiter",
      "High-pass",
      "Low-pass",
      "Mono",
      "Tukar kanal",
      "invert fasa",
      "delay",
      "Dither",
      "Solfeggio",
      "binaural",
      "Bit-Perfect",
    ]) {
      expect(allText).toContain(term);
    }
  });

  it("contoh pakai mencakup lima skenario", () => {
    const titles = DSP_GUIDE_EXAMPLES.map((e) => e.title).join("\n");
    for (const term of [
      "Musik kamar",
      "Vokal lebih jelas",
      "malam",
      "Speaker kecil",
      "Efek khusus",
    ]) {
      expect(titles).toContain(term);
    }
    for (const example of DSP_GUIDE_EXAMPLES) {
      expect(example.recipe.trim().length).toBeGreaterThan(20);
    }
  });

  it("quick tips mencakup pengelolaan DSP inti", () => {
    const tips = DSP_GUIDE_QUICK_TIPS.join("\n");
    for (const term of [
      "Korektif dulu",
      "satu hal dalam satu waktu",
      "A/B",
      "Jangan hidupkan semua",
      "ruang dobel",
      "headroom",
      "Wet/mix mulai dari rendah",
      "prosesor dan baterai",
      "Bit-Perfect mematikan semua DSP",
    ]) {
      expect(tips).toContain(term);
    }
  });
});

describe("panduan per mode", () => {
  it("memetakan tiga mode ke panduan dan labelnya sendiri", () => {
    expect(getModeGuide("dsp")).toBe(DSP_MODE_GUIDE);
    expect(getModeGuide("bit-perfect")).toBe(BIT_PERFECT_GUIDE);
    expect(getModeGuide("immersive")).toBe(SOLFEGGIO_GUIDE);
    expect(MODE_GUIDES.dsp.title).toBe("Panduan DSP");
    expect(MODE_GUIDES["bit-perfect"].title).toBe("Panduan Bit-Perfect");
    expect(MODE_GUIDES.immersive.title).toBe("Panduan Solfeggio");
  });

  it("tiap panduan punya intro, seksi, contoh, dan tips non-kosong", () => {
    for (const guide of Object.values(MODE_GUIDES)) {
      expect(guide.hint.trim().length).toBeGreaterThan(10);
      expect(guide.intro.trim().length).toBeGreaterThan(20);
      expect(guide.sections.length).toBeGreaterThanOrEqual(3);
      expect(guide.examples.length).toBeGreaterThanOrEqual(4);
      expect(guide.tips.length).toBeGreaterThanOrEqual(5);
      for (const section of guide.sections) {
        expect(section.items.length).toBeGreaterThan(0);
        for (const item of section.items) {
          expect(item.description.trim().length).toBeGreaterThan(20);
        }
      }
    }
  });

  it("Bit-Perfect mengajarkan syarat, jalur, DAC, fallback, visualizer", () => {
    const text = guideText(BIT_PERFECT_GUIDE);
    for (const term of [
      "PCM tanpa diubah",
      "Sample rate dan bit depth sama",
      "resampling",
      "mixer",
      "volume digital",
      "EQ",
      "DSP",
      "Exclusive mode (AAudio/MM...)",
      "USB Direct",
      "DAC saja tidak cukup",
      "Gate dan batas DAC",
      "Fallback shared",
      "tap copy-only",
    ]) {
      expect(text).toContain(term);
    }
    expect(text).not.toContain("Panduan DSP");
  });

  it("Solfeggio mengajarkan template, Off, slider terpisah, binaural, tuning", () => {
    const text = guideText(SOLFEGGIO_GUIDE);
    for (const term of [
      "396",
      "963 Hz",
      "Off",
      "Intensitas resonansi",
      "Intensitas binaural terpisah",
      "carrier",
      "200 Hz",
      "Delta 2,5",
      "Gamma 40 Hz",
      "headphone/IEM/TWS",
      "A=440",
      "A=432",
      "Koreksi headphone",
      "widener",
      "bukan bit-perfect",
    ]) {
      expect(text).toContain(term);
    }
    expect(text).not.toContain("Panduan DSP");
  });
});

describe("akses panduan per mode", () => {
  it("layar Equalizer memasang tombol panduan ringkas", () => {
    const src = read("../../../app/(drawer)/(tabs)/equalizer.tsx");
    expect(src).toContain(
      'import { ModeGuideAccess } from "@/features/equalizer/components/ModeGuideModal"',
    );
    expect(src).toContain("<ModeGuideAccess />");
    expect(src).not.toContain("DspGuideAccess");
  });

  it("modal mengikuti mode, bisa di-scroll/ditutup, render per-node", () => {
    const src = read(
      "../../../features/equalizer/components/ModeGuideModal.tsx",
    );
    expect(src).toContain("export const ModeGuideAccess = memo");
    expect(src).toContain("usePlayerStore((s) => s.audioMode)");
    expect(src).toContain("getModeGuide(audioMode)");
    expect(src).toContain("accessibilityLabel={`Buka ${guide.title}");
    expect(src).toContain("{guide.title}");
    expect(src).toContain("{guide.hint}");
    expect(src).toContain("<ScrollView");
    expect(src).toContain("onRequestClose={onClose}");
    expect(src).toContain("accessibilityLabel={`Tutup ${guide.title}`}");
    // render per-node: hanya audioMode, tanpa langganan store efek
    expect(src).not.toContain("useEqualizerStore");
    expect(src).not.toContain("useConvolverStore");
    expect(src).not.toContain("Panduan DSP");
  });
});
