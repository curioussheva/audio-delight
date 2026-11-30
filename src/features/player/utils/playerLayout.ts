/**
 * Geometri layar Player — logika murni (tanpa React/native) supaya bisa
 * diuji. Dipakai P2-7: bar utilitas + kontrol utama tidak boleh tergeser
 * keluar layar, dan ukuran harus mengikuti rotasi (dulu `Dimensions.get(
 * "window")` di level modul — nilainya dibekukan saat import, tidak pernah
 * berubah saat rotasi).
 */

/**
 * LAYOUT-V3 — tinggi kanvas visualizer (dp). Dulu 120: visualizer jatuh
 * di bawah lipatan di portrait POCO M6. 64 sejak LAYOUT-V3 — ruang TETAP
 * yang dihitung dalam anggaran vertikal, supaya visualizer selalu terlihat
 * tanpa scroll. 2026-11-30 (fix visualizer mentok): 64 → 96 — bar tengah
 * tidak lagi rata di langit-langit (sensitivity player 2.0 → 1.5).
 * Harga: chrome +32 (568 → 600); sampul POCO M6 119 → 96 (lantai) dan
 * kasus terburuk (judul 2 baris + chip direservasi) kelebihan 9dp —
 * ScrollView jadi pengaman scroll. Dipakai kanvas ParametricSpectrumView
 * + kolom skala dBFS (keduanya harus sama tinggi).
 */
export const VISUALIZER_CANVAS_HEIGHT = 96;

/**
 * LAYOUT-V3 — chrome vertikal tetap layar Player (dp, TANPA insets dan
 * TANPA sampul), dijumlah dari style `src/app/player/index.tsx`. Bila
 * style berubah, ubah konstanta ini juga — kalau tidak, anggaran
 * artworkSize meleset dan layar kembali butuh scroll:
 *   header 84 (kotak 76: panel pad 24 + paddingTop 8 + isi 44,
 *     + marginBottom 8)
 * + blok judul 128 (mt 8 + panel 112: pad 16 + judul 20px 2 baris 56
 *     + mb 6 + artis 14px 17 + info file mt 4 + 11px 13, + mb 8)
 * + visualizer 128 (panel 120: pad 24 + kanvas 96, + mb 8)
 * + kontrol 158 (panel 142: pad 24 + baris tombol 56 + slider 44 +
 *     baris waktu 18, + mb 16)
 * + utilitas 86 (mt 8 + paddingVertical 24 + isi 54: padding tombol
 *     20 + ikon 20 + label mt 2 + 12)
 * + gap bawah 8 (playerBottomPadding = insets.bottom + 8)
 * + marginBottom sampul 8
 * = 600.
 *
 * 2026-11-30 (fix visualizer mentok): chrome 568 → 600 (+32, kanvas
 * visualizer 64 → 96). Sampul POCO M6 119 → 96 (lantai) dan kasus
 * terburuk (judul 2 baris + chip direservasi) kelebihan 9dp — ScrollView
 * jadi pengaman scroll; judul 1 baris menyisakan 24dp sehingga tetap muat.
 *
 * LAYOUT-V4 (redesain Gemini, 2026-11-29): 552 → 568 (+16). Slider 40 →
 * 44 (+4, #6); baris waktu marginTop -8 → +4, kontribusinya 6 → 18 (+12,
 * #5). Hitungan Gemini (556) SALAH — dia hanya menghitung +4 slider dan
 * lupa +12 baris waktu; dikoreksi di sini + di playerLayout.test.ts.
 *
 * (Riwayat: FASE 3 (1): 578 → 586 (+8, judul Playfair); 2026-11-20:
 * 586 → 552 (−34, rapatkan ke spacing.sm).)
 *
 * Asumsi insets (bukan tebakan — layar 17:44 memakai nav 3-tombol):
 * insets.top 24 (status bar), insets.bottom 48 (nav bar). Bila device
 * memakai gesture nav (insets.bottom ~16–20), selisihnya jadi ruang
 * ekstra untuk sampul (artworkSize membesar sendiri).
 */
export const PLAYER_CHROME_DP = 600;

/** Tinggi bar chip speed/tuning (isi 21 + marginBottom 20). LAYOUT-V4:
// ruang ini SELALU direservasi (baris chip selalu dirender, kosong saat
// tak ada chip) supaya sampul tidak lompat saat chip muncul/hilang —
// layar memanggil artworkSize(..., true) tanpa syarat. */
export const PLAYER_CHIPS_DP = 41;

/** Lantai ukuran sampul — layar kecil/landscape tetap punya sampul. */
export const PLAYER_ARTWORK_MIN_DP = 96;

/**
 * Sisi kotak sampul/lirik (persegi). LAYOUT-V3: bukan lagi
 * `min(w,h) − 100` — ukuran dihitung dari ANGGARAN VERTIKAL supaya
 * seluruh layar (header + judul + sampul + visualizer + kontrol +
 * utilitas) muat 1 layar tanpa scroll di portrait POCO M6:
 *   tinggi layar − safeTop − safeBottom − PLAYER_CHROME_DP
 *   (− PLAYER_CHIPS_DP bila chip speed/tuning tampil).
 * Dibatasi lebar (kotak tidak boleh lebih lebar dari layar − 100,
 * aturan lama) dan lantai 96 — di layar kecil/landscape, ScrollView
 * tetap jadi pengaman scroll. Anggaran memakai judul 2 baris (kasus
 * terburuk); judul 1 baris menyisakan 24dp kosong di tengah.
 *
 * LAYOUT-V4 (2026-11-29): chrome 552 → 568, dan layar SELALU
 * mereservasi ruang chip — 360×800 (24/48): 119; 393×873 (24/48): 192.
 * Tanpa chip (hanya dipakai util/test): 160 / 233.
 * 2026-11-30 (fix visualizer mentok): chrome 568 → 600 (kanvas 64 → 96)
 * — 360×800 (24/48): 96 (lantai); 393×873 (24/48): 160. Tanpa chip:
 * 128 / 201.
 */
export function artworkSize(
  windowWidth: number,
  windowHeight: number,
  safeTop = 24,
  safeBottom = 48,
  chipsVisible = false,
): number {
  const fromHeight =
    windowHeight -
    safeTop -
    safeBottom -
    PLAYER_CHROME_DP -
    (chipsVisible ? PLAYER_CHIPS_DP : 0);
  return Math.max(
    PLAYER_ARTWORK_MIN_DP,
    Math.min(windowWidth - 100, fromHeight),
  );
}

/**
 * Lebar kanvas visualizer. Panel selebar layar - 48 (paddingHorizontal 24
 * x2 di konten ScrollView), dikurangi padding panel 24, kolom skala dBFS
 * 28, dan margin 8.
 */
export function visualizerWidth(windowWidth: number): number {
  return windowWidth - 108;
}

/**
 * Padding vertikal konten lirik (FullLyricsView). Ruang kosong agar lirik
 * awal/akhir bisa digulir ke tengah. Dulu `height / 2.5` dari tinggi layar
 * saat import — dibekukan saat rotasi.
 */
export function lyricsVerticalPadding(windowHeight: number): number {
  return windowHeight / 2.5;
}
