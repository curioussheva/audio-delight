// Panduan DSP (2026-12-03): isi panduan harus mencakup kelompok efek
// yang benar-benar ada + contoh pakai + quick tips, dan aksesnya harus
// terpasang di layar Equalizer sebagai modal yang bisa di-scroll/ditutup.
import { readFileSync } from "fs";
import { resolve } from "path";
import {
  DSP_GUIDE_EXAMPLES,
  DSP_GUIDE_QUICK_TIPS,
  DSP_GUIDE_SECTIONS,
} from "@/features/equalizer/api/dspGuide";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

const allText = [
  ...DSP_GUIDE_SECTIONS.flatMap((s) => [
    s.title,
    ...s.items.flatMap((i) => [i.name, i.description]),
  ]),
  ...DSP_GUIDE_EXAMPLES.flatMap((e) => [e.title, e.recipe]),
  ...DSP_GUIDE_QUICK_TIPS,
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

describe("akses panduan DSP", () => {
  it("layar Equalizer memasang tombol panduan ringkas", () => {
    const src = read("../../../app/(drawer)/(tabs)/equalizer.tsx");
    expect(src).toContain(
      'import { DspGuideAccess } from "@/features/equalizer/components/DspGuideModal"',
    );
    expect(src).toContain("<DspGuideAccess />");
  });

  it("modal bisa di-scroll, ditutup, dan tidak melanggan store", () => {
    const src = read(
      "../../../features/equalizer/components/DspGuideModal.tsx",
    );
    expect(src).toContain("export const DspGuideAccess = memo");
    expect(src).toContain("accessibilityLabel=\"Buka panduan DSP");
    expect(src).toContain("<ScrollView");
    expect(src).toContain("onRequestClose={onClose}");
    expect(src).toContain("accessibilityLabel=\"Tutup panduan DSP\"");
    // render per-node: panduan statis, tanpa langganan store DSP
    expect(src).not.toContain("useEqualizerStore");
    expect(src).not.toContain("usePlayerStore");
    expect(src).not.toContain("useConvolverStore");
  });
});
