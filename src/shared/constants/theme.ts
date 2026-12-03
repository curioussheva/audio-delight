// src/shared/constants/theme.ts
//
// Registry tema kurasi 2026-12-03: 8 dark + 8 light berpasangan
// (pairs.ts), menggantikan 18 dark + 6 light lama yang base color-nya
// bergerombol di navy/hitam/cokelat dan putih/abu. ID lama dimigrasi
// lewat migration.ts (AsyncStorage + cadangan), tidak jatuh diam-diam
// ke default.
import type { Theme, ThemeId } from "./themes/types";
import { PRISTINE_NOIR, PRISTINE_PORCELAIN } from "./themes/pristine";
import { PRISTINE_EMBER, PRISTINE_HEARTH } from "./themes/warm";
import {
  BLUSH,
  BURGUNDY,
  CHARCOAL,
  DEEP_TEAL,
  FOREST,
  LAVENDER,
  MINT,
  PLUM,
  SAGE,
  SKY,
  SLATE_BLUE,
  STONE,
} from "./themes/curated";
import { THEME_PAIRS } from "./themes/pairs";
import { resolveThemeId } from "./themes/migration";

export { THEME_PAIRS, THEME_COUNTERPARTS } from "./themes/pairs";
export {
  CURRENT_THEME_IDS,
  LEGACY_THEME_ID_MAP,
  resolveThemeId,
} from "./themes/migration";

export const ALL_THEMES: Record<ThemeId, Theme> = {
  "pristine-noir": PRISTINE_NOIR,
  "pristine-porcelain": PRISTINE_PORCELAIN,
  charcoal: CHARCOAL,
  stone: STONE,
  forest: FOREST,
  sage: SAGE,
  "deep-teal": DEEP_TEAL,
  mint: MINT,
  burgundy: BURGUNDY,
  blush: BLUSH,
  plum: PLUM,
  lavender: LAVENDER,
  "pristine-ember": PRISTINE_EMBER,
  "pristine-hearth": PRISTINE_HEARTH,
  "slate-blue": SLATE_BLUE,
  sky: SKY,
};

// Default instalasi baru tetap pasangan hangat (ember gelap / hearth
// terang mengikuti mode sistem di ThemeContext).
export const DEFAULT_THEME = ALL_THEMES["pristine-ember"];

export const WARM_DEFAULT_THEME_IDS: readonly ThemeId[] = [
  "pristine-ember",
  "pristine-hearth",
];

/**
 * Tema untuk ID apa pun: ID kurasi langsung, ID lama lewat peta
 * migrasi, ID asing jatuh ke DEFAULT_THEME (satu-satunya default).
 */
export const getThemeById = (id: ThemeId | string): Theme => {
  const resolved = resolveThemeId(id);
  return resolved ? ALL_THEMES[resolved] : DEFAULT_THEME;
};

export const getRandomTheme = (excludeId?: ThemeId | string): Theme => {
  // Tema aktif dikecualikan (U-P2-35); ID lama yang dikecualikan
  // dimigrasi dulu supaya tema hasil migrasinya ikut terkecuali.
  const exclude = excludeId ? resolveThemeId(excludeId) : null;
  const keys = (Object.keys(ALL_THEMES) as ThemeId[]).filter(
    (k) => k !== exclude,
  );
  const pool = keys.length > 0 ? keys : (Object.keys(ALL_THEMES) as ThemeId[]);
  return ALL_THEMES[pool[Math.floor(Math.random() * pool.length)]];
};

export const THEMES_LIST = Object.values(ALL_THEMES);

// Kategori picker diturunkan dari pasangan: dark = sisi gelap tiap
// pasangan, light = sisi terangnya, urutan pasangan dipertahankan.
export const THEME_CATEGORIES: Record<string, ThemeId[]> = {
  dark: THEME_PAIRS.map(([dark]) => dark),
  light: THEME_PAIRS.map(([, light]) => light),
};

export const THEME_CATEGORY_LABELS: Record<string, string> = {
  dark: "🌙 Dark",
  light: "☀️ Light",
  premium: "💎 Premium",
  nature: "🌿 Nature",
  lainnya: "📦 Lainnya",
};

export function themeCategoryLabel(key: string): string {
  return (
    THEME_CATEGORY_LABELS[key] ??
    `📦 ${key.charAt(0).toUpperCase()}${key.slice(1)}`
  );
}

const THEME_CATEGORY_ORDER = ["dark", "light", "premium", "nature", "lainnya"];

export function sortThemeCategoryKeys(keys: string[]): string[] {
  const rank = (key: string): number => {
    const i = THEME_CATEGORY_ORDER.indexOf(key);
    return i === -1 ? THEME_CATEGORY_ORDER.length : i;
  };
  return [...keys].sort((a, b) => rank(a) - rank(b));
}
