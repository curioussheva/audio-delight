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
 * 2026-11-30 (rapatkan gap): 96 → 108 — didanai perapatan gap
 * (header→judul −8, visualizer→kontrol −8 = −16; kanvas +12, net
 * chrome −4). Sensitivity player 1.5 → 1.8 (ambang pinning −33 →
 * −41 dBFS — sebagian dataran rata kembali, dinilai di device).
 */
export const VISUALIZER_CANVAS_HEIGHT = 108;

/**
 * PENPOT (2026-12-03): chrome 519 → 528 (+9). Pemetaan desain Penpot
 * Berkas Baru 1: header ramping Playfair + sub mode/file (−20), artwork
 * di atas panel judul tengah tanpa baris file (−11), chip speed/codec/
 * tuning di bawah panel judul (reservasi PLAYER_CHIPS_DP tetap), panel
 * visualizer padding 8 + mb 8 (net 0, kanvas tetap 108), preview lirik
 * 24, seek di atas transport, play 64 (+16), utilitas disc (−4).
 * Sampul 360×800 judul 1 baris: 204 → 195.
 *
 * LAYOUT-V3 — chrome vertikal tetap layar Player (dp, TANPA insets dan
 * TANPA sampul), dijumlah dari style `src/app/player/index.tsx`. Bila
 * style berubah, ubah konstanta ini juga — kalau tidak, anggaran
 * artworkSize meleset dan layar kembali butuh scroll:
 *   header 76 (kotak 72: panel pad 24 + paddingTop 4 + isi 44,
 *     + marginBottom 4)
 * + blok judul 106 (mt 0 + panel 102: pad 16 + judul 17px 2 baris 48
 *     + mb 4 + artis 14px 17 + info file mt 4 + 11px 13, + mb 4)
 * + visualizer 132 (panel 132: pad 24 + kanvas 108, + mb 0)
 * + panel gabungan 193 (panel 190: pad 20 [atas 8 + bawah 12] + baris
 *     tombol 48 + slider 44 + baris waktu 18 + divider 9 + isi utilitas
 *     54 — TANPA baris chip 29, yang tetap direservasi terpisah di
 *     PLAYER_CHIPS_DP)
 * + gap bawah 8 (playerBottomPadding = insets.bottom + 8)
 * + marginBottom sampul 4
 * = 519.
 *
 * 2026-11-30 (rapatkan gap — go csheva): chrome 523 → 519 (net −4).
 * Perapatan margin −16: header→judul −8 (header paddingTop 8 → 4,
 * judul mt 4 → 0), visualizer→kontrol −8 (visualizer mb 4 → 0, panel
 * gabungan paddingTop 12 → 8). Kanvas 96 → 108 (+12) didanai dari
 * perapatan itu; sisa −4 ke sampul (kasus terburuk 176 → 180).
 * KOREKSI ATAS ASUMSI AWAL: gap visualizer→kontrol yang PALING BESAR
 * di screenshot (11:30, judul 1 baris) BUKAN margin — margin di sana
 * cuma 4dp. Sumbernya slack 24dp anggaran judul 2 baris yang mengendap
 * di bawah ScrollView saat judul cuma 1 baris. Slack itu kini diserap
 * sampul lewat param titleLines artworkSize (diukur onTextLayout di
 * layar): judul 1 baris → sampul 180 → 204 di 360×800; gap hilang.
 * Judul ganti per lagu, jadi sampul berubah antar lagu (stabil selama
 * satu lagu diputar — reservasi chip tetap berlaku, tidak ada lompatan
 * saat chip muncul/hilang).
 *
 * 2026-11-30 (panel gabungan — go csheva "kontrol + utilitas
 * disatukan"): chrome 538 → 523 (−15). Panel kontrol + bar utilitas
 * jadi SATU panel (latar secondary solid): isi panel 226 = pad 24 +
 * tombol 48 + slider 44 + waktu 18 + chip 29 + divider 9 + utilitas
 * 54; baris chip tetap direservasi terpisah (PLAYER_CHIPS_DP 29),
 * jadi chrome dihitung tanpa chip: 226 − 29 = 197 (dulu kontrol 138
 * + utilitas 74 = 212). Sampul POCO M6 161 → 176 (dengan chip);
 * tanpa chip 190 → 205. Total kasus terburuk tetap pas 800.
 *
 * 2026-11-30 (layout padat — koreksi csheva "kontrol diturunkan"):
 * chrome 600 → 538 (−62). Panel kontrol POSISINYA diturunkan
 * mendekati bar utilitas (bukan sekadar diringkas): jarak kontrol →
 * utilitas 65 → 37dp (kontrol mb 16 → 4, chip mb 20 → 8, utilitas
 * mt 8 → 4); 29dp di antaranya adalah baris chip yang selalu
 * direservasi — itu minimum tanpa mengorbankan jaminan sampul tidak
 * lompat saat chip muncul/hilang. Rincian hemat: judul 128 → 110
 * (−18: font 20 → 17, mt/mb 8 → 4, mb judul 6 → 4), kontrol 158 →
 * 138 (−20: tombol 56 → 48, mb 16 → 4), utilitas 86 → 74 (−12),
 * header 84 → 80 (−4), visualizer 128 → 124 (−4), sampul mb 8 → 4
 * (−4). Sampul POCO M6 96 → 161 (lantai tidak lagi kena); kelebihan
 * 9dp kasus terburuk (judul 2 baris + chip) hilang — total pas 800.
 *
 * 2026-11-30 (fix visualizer mentok): chrome 568 → 600 (+32, kanvas
 * visualizer 64 → 96). Sampul POCO M6 119 → 96 (lantai) dan kasus
 * terburuk (judul 2 baris + chip direservasi) kelebihan 9dp — ScrollView
 * jadi pengaman scroll; judul 1 baris menyisakan 24dp sehingga tetap muat.
 * (Kelebihan itu kini tertutup layout padat 2026-11-30 — lihat di atas.)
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
export const PLAYER_CHROME_DP = 528;

/** Tinggi bar chip speed/tuning (isi 21 + marginBottom 8). LAYOUT-V4:
// ruang ini SELALU direservasi (baris chip selalu dirender, kosong saat
// tak ada chip) supaya sampul tidak lompat saat chip muncul/hilang —
// layar memanggil artworkSize(..., true) tanpa syarat.
// 2026-11-30 (layout padat): marginBottom 20 → 8, jadi 41 → 29.
// 2026-11-30 (panel gabungan): baris chip pindah KE DALAM panel gabungan,
// tapi reservasi 29 tetap terpisah di anggaran (chrome dihitung tanpa
// chip) supaya sampul tidak lompat. */
export const PLAYER_CHIPS_DP = 29;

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
 * 2026-11-30 (layout padat): chrome 600 → 538, chip 41 → 29 —
 * 360×800 (24/48): 161; 393×873 (24/48): 234. Tanpa chip: 190 / 263.
 * Lantai 96 tidak lagi kena di 360×800 (kasus terburuk pun pas 800).
 * 2026-11-30 (panel gabungan): chrome 538 → 523 (chip tetap 29) —
 * 360×800 (24/48): 176; 393×873 (24/48): 249. Tanpa chip: 205 / 278.
 * 2026-11-30 (rapatkan gap): chrome 523 → 519 (kanvas 96 → 108,
 * gap header→judul −8, visualizer→kontrol −8) — 360×800 (24/48):
 * 180; 393×873 (24/48): 253. Tanpa chip: 209 / 282. Judul 1 baris
 * (titleLines=1): +24 — 360×800: 204 (chip) / 233; 393×873: 277 / 293
 * (tanpa chip 1 baris dibatasi lebar layar − 100 = 293).
 */
export const TITLE_LINE_DP = 24;

export function artworkSize(
  windowWidth: number,
  windowHeight: number,
  safeTop = 24,
  safeBottom = 48,
  chipsVisible = false,
  titleLines = 2,
): number {
  // Anggaran memakai judul 2 baris (kasus terburuk); tiap baris di
  // bawah 2 membebaskan TITLE_LINE_DP (lineHeight judul 17px).
  const lines = Math.min(2, Math.max(1, Math.floor(titleLines)));
  const fromHeight =
    windowHeight -
    safeTop -
    safeBottom -
    (PLAYER_CHROME_DP - (2 - lines) * TITLE_LINE_DP) -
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
