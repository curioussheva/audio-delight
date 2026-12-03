// src/shared/constants/themes/migration.ts
//
// Migrasi ID tema lama (24 tema sebelum kurasi 2026-12-03) ke 16 tema
// kurasi. ID lama yang tersimpan di AsyncStorage / file cadangan TIDAK
// boleh jatuh diam-diam ke default (pristine-ember) — rasa temanya
// bisa sama sekali lain. Setiap ID lama dipetakan ke tema terdekat
// keluarga warnanya; ID yang tidak dikenal sama sekali mengembalikan
// null supaya pemanggil memutuskan (default untuk simpanan lokal,
// lewati seksi untuk cadangan).
import type { ThemeId } from "./types";

export const CURRENT_THEME_IDS: readonly ThemeId[] = [
  "pristine-noir",
  "pristine-porcelain",
  "charcoal",
  "stone",
  "forest",
  "sage",
  "deep-teal",
  "mint",
  "burgundy",
  "blush",
  "plum",
  "lavender",
  "pristine-ember",
  "pristine-hearth",
  "slate-blue",
  "sky",
];

/** ID tema sebelum kurasi → tema kurasi terdekat. */
export const LEGACY_THEME_ID_MAP: Record<string, ThemeId> = {
  // Navy/biru gelap → ink navy atau slate blue
  "deep-navy": "pristine-noir",
  "midnight-blue": "slate-blue",
  "blue-jeans": "slate-blue",
  "graphite-slate": "slate-blue",
  "ocean-wave": "deep-teal",
  // Hitam/abu gelap → charcoal
  obsidian: "charcoal",
  "charcoal-black": "charcoal",
  "vinyl-noir": "charcoal",
  // Hijau gelap → forest
  "emerald-noir": "forest",
  "forest-green": "forest",
  // Ungu/merah gelap → plum/burgundy
  "neon-cyber": "plum",
  "rose-gold": "burgundy",
  // Cokelat/emas/oranye hangat gelap → espresso (ember)
  "cozy-metallic": "pristine-ember",
  "aged-whiskey": "pristine-ember",
  "golden-hour": "pristine-ember",
  "sunset-orange": "pristine-ember",
  // Terang lama → keluarga terang terdekat
  "light-elegant": "sky",
  "light-silver": "stone",
  "light-gray": "stone",
  "pure-white": "pristine-porcelain",
};

/**
 * Selesaikan ID apa pun (kurasi, lama, atau asing) ke ThemeId kurasi.
 * Mengembalikan null untuk ID asing/kosong/bukan string.
 */
export function resolveThemeId(id: unknown): ThemeId | null {
  if (typeof id !== "string" || id.length === 0) return null;
  if ((CURRENT_THEME_IDS as readonly string[]).includes(id)) {
    return id as ThemeId;
  }
  return LEGACY_THEME_ID_MAP[id] ?? null;
}
