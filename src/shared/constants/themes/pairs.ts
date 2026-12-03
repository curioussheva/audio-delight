// src/shared/constants/themes/pairs.ts
//
// Pasangan dark ↔ light kurasi 2026-12-03 (8 pasangan). Satu sumber
// untuk: kategori picker (dark/light), toggle Mode Gelap (pasangan
// satu keluarga), dan urutan tampil. Tema brand masuk sebagai dua
// pasangan pertama/ketujuh: Noir↔Porcelain dan Ember(espresso)↔
// Hearth(sand).
import type { ThemeId } from "./types";

export const THEME_PAIRS: readonly (readonly [ThemeId, ThemeId])[] = [
  ["pristine-noir", "pristine-porcelain"],
  ["charcoal", "stone"],
  ["forest", "sage"],
  ["deep-teal", "mint"],
  ["burgundy", "blush"],
  ["plum", "lavender"],
  ["pristine-ember", "pristine-hearth"],
  ["slate-blue", "sky"],
];

/** Pasangan lawan-mode tiap tema (simetris, satu keluarga). */
export const THEME_COUNTERPARTS: Record<ThemeId, ThemeId> =
  Object.fromEntries(
    THEME_PAIRS.flatMap(([dark, light]) => [
      [dark, light],
      [light, dark],
    ]),
  ) as Record<ThemeId, ThemeId>;
