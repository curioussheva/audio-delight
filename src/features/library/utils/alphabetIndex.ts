/**
 * src/features/library/utils/alphabetIndex.ts
 *
 * Logika indeks huruf untuk AlphabetSlider (2026-11-30) — fungsi murni,
 * tanpa React Native, supaya bisa dites di Jest (repo tanpa
 * testing-library). Dipakai semua tab list Library yang urutannya
 * alfabetis (Songs → title, Albums → nama album, Artists → nama artis,
 * Folders → nama folder).
 *
 * Huruf kunci = huruf pertama kunci urut, huruf besar A–Z; apa pun yang
 * bukan A–Z (angka, tanda baca, huruf beraksen seperti "É") masuk "#".
 * Itu sengaja: daftar csheva hampir seluruhnya ASCII, dan "#" adalah
 * bak penampung yang jujur — bukan tebakan transliterasi.
 */

// 27 entri strip: A–Z + "#" untuk kunci yang tidak diawali huruf A–Z.
export const ALPHABET_LETTERS: readonly string[] = [
  "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M",
  "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
  "#",
];

// Slider hanya tampil bila daftar cukup panjang untuk dinavigasi huruf —
// di bawah ini strip hanya memakan tempat (tab Genre/Filetype/Playlist
// yang isinya sedikit tersembunyi sendiri oleh ambang ini).
export const ALPHABET_MIN_ITEMS = 50;

export interface AlphabetIndex {
  /** Huruf → indeks PERTAMA item dengan huruf itu (dalam urutan tampil). */
  map: Record<string, number>;
  /** Jumlah item yang diindeks. */
  count: number;
}

/** Huruf kunci satu nilai: huruf pertama (case-insensitive) atau "#". */
export function letterForKey(value: string | null | undefined): string {
  const first = value?.trim().charAt(0) ?? "";
  if (!first) return "#";
  const upper = first.toUpperCase();
  return upper >= "A" && upper <= "Z" ? upper : "#";
}

/**
 * Indeks huruf pertama tiap huruf dari daftar yang SUDAH terurut
 * (urutan tampil — jangan diurutkan ulang di sini). Item di luar halaman
 * termuat tidak ada di indeks: pemanggil yang punya loadMore menangani
 * huruf yang belum termuat (lihat library.tsx — huruf tertunda).
 */
export function buildAlphabetIndex<T>(
  items: readonly T[],
  keyFn: (item: T) => string,
): AlphabetIndex {
  const map: Record<string, number> = {};
  items.forEach((item, i) => {
    const letter = letterForKey(keyFn(item));
    if (map[letter] === undefined) map[letter] = i;
  });
  return { map, count: items.length };
}

/** Indeks eksak huruf itu, atau null bila tidak ada item dengan huruf itu. */
export function exactLetterTarget(
  index: AlphabetIndex,
  letter: string,
): number | null {
  const target = index.map[letter];
  return target === undefined ? null : target;
}

/**
 * Target terdekat bila huruf yang diminta tidak ada di daftar termuat:
 * cari keluar dari huruf itu — huruf berikut dulu, lalu sebelumnya —
 * sampai ketemu huruf yang ada. null bila indeks kosong. Lompat ke huruf
 * terdekat TIDAK PERNAH salah lagu (selalu ke item pertama huruf itu);
 * yang tidak dijamin hanya hurufnya sama persis.
 */
export function resolveLetterTarget(
  index: AlphabetIndex,
  letter: string,
): number | null {
  const exact = exactLetterTarget(index, letter);
  if (exact !== null) return exact;
  const pos = ALPHABET_LETTERS.indexOf(letter);
  if (pos === -1) return null;
  for (let d = 1; d < ALPHABET_LETTERS.length; d++) {
    const next = ALPHABET_LETTERS[pos + d];
    if (next !== undefined && index.map[next] !== undefined) {
      return index.map[next];
    }
    const prev = ALPHABET_LETTERS[pos - d];
    if (prev !== undefined && index.map[prev] !== undefined) {
      return index.map[prev];
    }
  }
  return null;
}
