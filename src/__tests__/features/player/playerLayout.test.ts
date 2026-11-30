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
  it("POCO M6 360x800 muat 1 layar: 800 - 24 - 48 - 600 = 128", () => {
    expect(artworkSize(360, 800)).toBe(128);
  });

  it("POCO M6 393x873 muat 1 layar: 873 - 24 - 48 - 600 = 201", () => {
    expect(artworkSize(393, 873)).toBe(201);
  });

  it("chip speed/tuning tampil: sampul mengecil 41dp supaya tetap muat", () => {
    // 360x800: 128 - 41 = 87 -> lantai 96 (2026-11-30: kanvas 64 -> 96).
    expect(artworkSize(360, 800, 24, 48, true)).toBe(96);
    expect(artworkSize(393, 873, 24, 48, true)).toBe(160);
  });

  it("LAYOUT-V4: layar selalu mereservasi ruang chip — sampul yang tampil selalu 96/160", () => {
    // Layar memanggil artworkSize(..., true) tanpa syarat (baris chip
    // selalu dirender); angka tanpa chip (128/201) hanya perilaku util.
    // 2026-11-30: 119/192 -> 96/160 (chrome 568 -> 600, kanvas 64 -> 96).
    expect(artworkSize(360, 800, 24, 48, true)).toBe(96);
    expect(artworkSize(393, 873, 24, 48, true)).toBe(160);
  });

  it("gesture nav (insets.bottom kecil): selisihnya jadi ruang sampul", () => {
    // insets.bottom 20 (bukan 48): 800 - 24 - 20 - 600 = 156.
    expect(artworkSize(360, 800, 24, 20)).toBe(156);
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
    // 2026-11-30: chrome 568 -> 600, kanvas 64 -> 96 (fix visualizer
    // mentok — bar tengah tidak lagi rata di langit-langit).
    expect(PLAYER_CHROME_DP).toBe(600);
    expect(PLAYER_CHIPS_DP).toBe(41);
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
