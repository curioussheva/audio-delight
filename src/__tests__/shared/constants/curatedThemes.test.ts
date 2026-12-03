/**
 * Kurasi tema 2026-12-03: 8 dark + 8 light berpasangan, base color
 * beda keluarga, kontras AA pasangan utama, migrasi ID lama.
 */
import {
  ALL_THEMES,
  CURRENT_THEME_IDS,
  LEGACY_THEME_ID_MAP,
  THEME_CATEGORIES,
  THEME_PAIRS,
  getThemeById,
  resolveThemeId,
} from "@/shared/constants/theme";
import { findCounterpartTheme } from "@/shared/utils/themeMode";
import { AA_NORMAL, contrastRatio } from "@/shared/utils/contrast";
import type { ThemeId } from "@/shared/constants/themes/types";

const themes = Object.values(ALL_THEMES);
const SURFACES = ["primary", "secondary", "tertiary", "elevated"] as const;

describe("kurasi 8 dark + 8 light", () => {
  it("tepat 16 tema: 8 gelap, 8 terang", () => {
    expect(themes).toHaveLength(16);
    expect(themes.filter((t) => t.isDark)).toHaveLength(8);
    expect(themes.filter((t) => !t.isDark)).toHaveLength(8);
    expect([...CURRENT_THEME_IDS].sort()).toEqual(
      Object.keys(ALL_THEMES).sort(),
    );
  });

  it("kategori picker hanya dark/light, masing-masing 8", () => {
    expect(Object.keys(THEME_CATEGORIES).sort()).toEqual(["dark", "light"]);
    expect(THEME_CATEGORIES.dark).toHaveLength(8);
    expect(THEME_CATEGORIES.light).toHaveLength(8);
    for (const id of THEME_CATEGORIES.dark) {
      expect(ALL_THEMES[id].isDark).toBe(true);
    }
    for (const id of THEME_CATEGORIES.light) {
      expect(ALL_THEMES[id].isDark).toBe(false);
    }
  });

  it("base color semua tema berbeda", () => {
    const bases = themes.map((t) => t.colors.background.primary);
    expect(new Set(bases).size).toBe(16);
  });

  it("setiap pasangan dark↔light satu keluarga dan simetris", () => {
    expect(THEME_PAIRS).toHaveLength(8);
    for (const [dark, light] of THEME_PAIRS) {
      expect(ALL_THEMES[dark].isDark).toBe(true);
      expect(ALL_THEMES[light].isDark).toBe(false);
      expect(findCounterpartTheme(dark)).toBe(light);
      expect(findCounterpartTheme(light)).toBe(dark);
    }
  });

  it("tema brand/default dipertahankan", () => {
    expect(ALL_THEMES["pristine-ember"].colors.background.primary).toBe(
      "#1D130C",
    );
    expect(ALL_THEMES["pristine-hearth"].colors.background.primary).toBe(
      "#FDF9F1",
    );
    expect(ALL_THEMES["pristine-noir"].colors.background.primary).toBe(
      "#0A1628",
    );
    expect(ALL_THEMES["pristine-porcelain"].colors.background.primary).toBe(
      "#F7F5F0",
    );
  });
});

describe("kontras AA pasangan utama", () => {
  const BRAND = [
    "pristine-noir",
    "pristine-porcelain",
    "pristine-ember",
    "pristine-hearth",
  ];
  const curated = themes.filter((t) => !BRAND.includes(t.id));

  it("12 tema kurasi: teks primer/sekunder/tersier AA di semua permukaan", () => {
    expect(curated).toHaveLength(12);
    for (const t of curated) {
      for (const surface of SURFACES) {
        const bg = t.colors.background[surface];
        for (const key of ["primary", "secondary", "tertiary"] as const) {
          expect(
            contrastRatio(t.colors.text[key], bg),
          ).toBeGreaterThanOrEqual(AA_NORMAL);
        }
      }
    }
  });

  it("tema brand: teks primer/sekunder AA di semua permukaan, tersier AA di latar utama", () => {
    for (const id of BRAND) {
      const t = ALL_THEMES[id as ThemeId];
      for (const surface of SURFACES) {
        const bg = t.colors.background[surface];
        expect(contrastRatio(t.colors.text.primary, bg)).toBeGreaterThanOrEqual(
          AA_NORMAL,
        );
        expect(
          contrastRatio(t.colors.text.secondary, bg),
        ).toBeGreaterThanOrEqual(AA_NORMAL);
      }
      expect(
        contrastRatio(t.colors.text.tertiary, t.colors.background.primary),
      ).toBeGreaterThanOrEqual(AA_NORMAL);
    }
  });

  it("primary[500] AA sebagai teks di semua tema; accent kurasi AA di latar utama", () => {
    for (const t of themes) {
      expect(
        contrastRatio(t.colors.primary[500], t.colors.background.primary),
      ).toBeGreaterThanOrEqual(AA_NORMAL);
    }
    for (const t of curated) {
      expect(
        contrastRatio(t.colors.accent.primary, t.colors.background.primary),
      ).toBeGreaterThanOrEqual(AA_NORMAL);
    }
  });
});

describe("migrasi ID tema lama", () => {
  it("semua ID lama terpetakan ke tema kurasi yang ada", () => {
    const legacyIds = Object.keys(LEGACY_THEME_ID_MAP);
    expect(legacyIds).toHaveLength(20);
    for (const legacy of legacyIds) {
      const mapped = LEGACY_THEME_ID_MAP[legacy];
      expect(ALL_THEMES[mapped]).toBeDefined();
      expect(resolveThemeId(legacy)).toBe(mapped);
      expect(getThemeById(legacy).id).toBe(mapped);
    }
  });

  it("pemetaan menjaga keluarga warna/mode", () => {
    const expected: Record<string, ThemeId> = {
      "deep-navy": "pristine-noir",
      obsidian: "charcoal",
      "charcoal-black": "charcoal",
      "emerald-noir": "forest",
      "forest-green": "forest",
      "ocean-wave": "deep-teal",
      "neon-cyber": "plum",
      "rose-gold": "burgundy",
      "golden-hour": "pristine-ember",
      "light-elegant": "sky",
      "light-gray": "stone",
      "pure-white": "pristine-porcelain",
    };
    for (const [legacy, mapped] of Object.entries(expected)) {
      expect(resolveThemeId(legacy)).toBe(mapped);
    }
    // Mode tidak berubah oleh migrasi untuk contoh di atas.
    for (const legacy of Object.keys(expected)) {
      const mapped = resolveThemeId(legacy)!;
      const wasLight = legacy.startsWith("light-") || legacy === "pure-white";
      expect(ALL_THEMES[mapped].isDark).toBe(!wasLight);
    }
  });

  it("ID asing/kosong → null, getThemeById jatuh ke default", () => {
    expect(resolveThemeId("tidak-ada")).toBeNull();
    expect(resolveThemeId("")).toBeNull();
    expect(resolveThemeId(null)).toBeNull();
    expect(resolveThemeId(undefined)).toBeNull();
    expect(getThemeById("tidak-ada").id).toBe("pristine-ember");
  });

  it("toggle dari ID lama memakai pasangan hasil migrasi", () => {
    expect(findCounterpartTheme("emerald-noir")).toBe("sage");
    expect(findCounterpartTheme("light-gray")).toBe("charcoal");
  });
});
