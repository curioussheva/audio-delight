// src/shared/utils/themeMode.ts
//
// Toggle terang ↔ gelap: sejak kurasi 2026-12-03 setiap tema punya
// pasangan lawan-mode satu keluarga (pairs.ts), jadi toggle selalu
// simetris dan tidak pernah mengganti keluarga tema. ID lama
// dimigrasi dulu sebelum dicarikan pasangannya.
import { ALL_THEMES, resolveThemeId } from "@/shared/constants/theme";
import { THEME_COUNTERPARTS } from "@/shared/constants/themes/pairs";
import type { ThemeId } from "@/shared/constants/themes/types";

/**
 * Pasangan lawan-mode satu keluarga untuk tema ini.
 * ID lama dimigrasi ke tema kurasi terdekat dulu; ID asing → null.
 */
export const findCounterpartTheme = (
  themeId: ThemeId | string,
): ThemeId | null => {
  const resolved = resolveThemeId(themeId);
  if (!resolved || !ALL_THEMES[resolved]) return null;
  return THEME_COUNTERPARTS[resolved] ?? null;
};

/**
 * Id tema berikutnya saat toggle ditekan. Selalu valid: ID asing
 * jatuh ke pasangan brand gelap (pristine-noir) supaya toggle tidak
 * pernah "mati".
 */
export const resolveToggleTarget = (themeId: ThemeId | string): ThemeId =>
  findCounterpartTheme(themeId) ?? "pristine-noir";
