import {
  artworkSize,
  visualizerWidth,
  lyricsVerticalPadding,
  VISUALIZER_CANVAS_HEIGHT,
  PLAYER_CHROME_DP,
  PLAYER_CHIPS_DP,
  PLAYER_ARTWORK_MIN_DP,
} from "@/features/player/utils/playerLayout";

describe("playerLayout — artworkSize (LAYOUT-V3: anggaran vertikal)", () => {
  it("POCO M6 360x800 muat 1 layar: 800 - 24 - 48 - 523 = 205", () => {
    expect(artworkSize(360, 800)).toBe(205);
  });

  it("POCO M6 393x873 muat 1 layar: 873 - 24 - 48 - 523 = 278", () => {
    expect(artworkSize(393, 873)).toBe(278);
  });

  it("chip speed/tuning tampil: sampul mengecil 29dp supaya tetap muat", () => {
    // 360x800: 205 - 29 = 176; 393x873: 278 - 29 = 249.
    // 2026-11-30 (layout padat): chrome 600 -> 538, chip 41 -> 29 —
    // lantai 96 tidak lagi kena di 360x800 (dulu 96, kasus terburuk
    // kelebihan 9dp).
    // 2026-11-30 (panel gabungan): chrome 538 -> 523 (chip tetap 29).
    expect(artworkSize(360, 800, 24, 48, true)).toBe(176);
    expect(artworkSize(393, 873, 24, 48, true)).toBe(249);
  });

  it("LAYOUT-V4: layar selalu mereservasi ruang chip — sampul yang tampil selalu 176/249", () => {
    // Layar memanggil artworkSize(..., true) tanpa syarat (baris chip
    // selalu dirender); angka tanpa chip (190/263) hanya perilaku util.
    // 2026-11-30: 96/160 -> 161/234 (chrome 600 -> 538, chip 41 -> 29).
    // 2026-11-30 (panel gabungan): 161/234 -> 176/249 (chrome 538 -> 523).
    expect(artworkSize(360, 800, 24, 48, true)).toBe(176);
    expect(artworkSize(393, 873, 24, 48, true)).toBe(249);
  });

  it("gesture nav (insets.bottom kecil): selisihnya jadi ruang sampul", () => {
    // insets.bottom 20 (bukan 48): 800 - 24 - 20 - 523 = 233.
    expect(artworkSize(360, 800, 24, 20)).toBe(233);
  });

  it("dibatasi lebar: tidak lebih dari lebar layar - 100", () => {
    // Layar sangat tinggi: anggaran tinggi 750, tapi lebar 800 - 100 = 700.
    expect(artworkSize(800, 1400)).toBe(700);
  });

  it("layar kecil/landscape: lantai 96, ScrollView jadi pengaman scroll", () => {
    expect(artworkSize(360, 640)).toBe(96);
    expect(artworkSize(800, 360)).toBe(96);
    expect(artworkSize(873, 393)).toBe(96);
  });

  it("konstanta anggaran terdokumentasi (bila style berubah, ubah ini)", () => {
    // 2026-11-30: chrome 600 -> 538, chip 41 -> 29 (layout padat —
    // judul 20 -> 17, tombol kontrol mengecil, jarak antar blok
    // dirapatkan, panel kontrol diturunkan mendekati bar utilitas).
    // 2026-11-30: chrome 538 -> 523, chip tetap 29 (panel gabungan —
    // kontrol + utilitas satu panel, latar secondary solid).
    expect(PLAYER_CHROME_DP).toBe(523);
    expect(PLAYER_CHIPS_DP).toBe(29);
    expect(PLAYER_ARTWORK_MIN_DP).toBe(96);
    expect(VISUALIZER_CANVAS_HEIGHT).toBe(96);
  });
});

describe("playerLayout — visualizerWidth", () => {
  it("lebar layar - 108 (padding konten 48 + panel 24 + skala 28 + margin 8)", () => {
    expect(visualizerWidth(393)).toBe(285);
    expect(visualizerWidth(800)).toBe(692);
  });
});

describe("playerLayout — lyricsVerticalPadding", () => {
  it("tinggi layar / 2,5 (sama seperti sebelumnya, tapi reaktif rotasi)", () => {
    expect(lyricsVerticalPadding(873)).toBeCloseTo(349.2);
    expect(lyricsVerticalPadding(436)).toBeCloseTo(174.4);
  });
});
