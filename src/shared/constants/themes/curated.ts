// src/shared/constants/themes/curated.ts
//
// Kurasi tema 2026-12-03: 8 dark + 8 light berpasangan. Empat tema
// brand tetap di pristine.ts/warm.ts (Noir↔Porcelain, Ember↔Hearth);
// file ini berisi 12 tema pendampingnya. Base color dibedakan dari
// keluarga hue + temperatur + saturasi — bukan sekadar ganti aksen di
// atas navy/hitam/cokelat yang sama — dan aksen mengikuti harmoni
// base-nya (bukan selalu gold).
//
// Pasangan (dark ↔ light):
//   pristine-noir (ink navy)  ↔ pristine-porcelain
//   charcoal                  ↔ stone
//   forest                    ↔ sage
//   deep-teal                 ↔ mint
//   burgundy                  ↔ blush
//   plum                      ↔ lavender
//   pristine-ember (espresso) ↔ pristine-hearth (sand)
//   slate-blue                ↔ sky
//
// Kontras pasangan utama (teks primer/sekunder/tersier, accent.primary,
// primary[500] sebagai teks) lolos WCAG AA 4.5:1 di semua permukaan —
// dikunci curatedThemes.test.ts + themeAccent.test.ts.

import type { Theme, ThemeId } from "./types";
import {
  BASE_RADIUS,
  BASE_SHADOWS,
  BASE_SPACING,
  BASE_TYPOGRAPHY,
} from "./base";

interface CuratedSpec {
  id: ThemeId;
  name: string;
  description: string;
  isDark: boolean;
  /** background.primary/secondary/tertiary/elevated */
  background: [string, string, string, string];
  /** text.primary/secondary/tertiary */
  text: [string, string, string];
  disabled: string;
  /** Aksen identitas tema (accent.primary). */
  accent: string;
  /** primary[500] — dipakai juga sebagai warna teks. */
  primary: string;
  secondary: string;
  onAccent: string;
  borderLight: string;
  borderMedium: string;
}

// Aksen semantik bersama per mode — dipilih supaya terbaca di semua
// base kurasi; accentOn() tetap jadi jaring pengaman di permukaan lain.
const DARK_SEMANTIC = {
  blue: "#8FB8E8",
  purple: "#C4A8FF",
  orange: "#F2A65A",
  red: "#F28B82",
  green: "#4CC38A",
};
const LIGHT_SEMANTIC = {
  blue: "#1D5FA8",
  purple: "#6D28D9",
  orange: "#9A5B13",
  red: "#B42318",
  green: "#177245",
};

function makeTheme(spec: CuratedSpec): Theme {
  const semantic = spec.isDark ? DARK_SEMANTIC : LIGHT_SEMANTIC;
  return {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    isDark: spec.isDark,
    colors: {
      primary: { 500: spec.primary },
      secondary: { 500: spec.secondary },
      background: {
        primary: spec.background[0],
        secondary: spec.background[1],
        tertiary: spec.background[2],
        elevated: spec.background[3],
        overlay: spec.isDark
          ? "rgba(0, 0, 0, 0.65)"
          : "rgba(20, 20, 30, 0.45)",
      },
      text: {
        primary: spec.text[0],
        secondary: spec.text[1],
        tertiary: spec.text[2],
        disabled: spec.disabled,
        inverse: spec.background[0],
      },
      accent: {
        ...semantic,
        primary: spec.accent,
        onPrimary: spec.onAccent,
        onPrimaryKey: spec.onAccent,
      },
      status: {
        success: semantic.green,
        warning: semantic.orange,
        error: semantic.red,
        info: semantic.blue,
      },
      warning: { 500: semantic.orange },
      border: {
        light: spec.borderLight,
        medium: spec.borderMedium,
        heavy: spec.background[1],
      },
      gradient: {
        primary: [spec.accent, spec.background[0]],
        accent: [spec.primary, spec.accent],
      },
    },
    spacing: BASE_SPACING,
    radius: BASE_RADIUS,
    typography: BASE_TYPOGRAPHY,
    shadows: BASE_SHADOWS,
  };
}

export const CHARCOAL = makeTheme({
  id: "charcoal",
  name: "Charcoal",
  description: "Neutral charcoal with warm silver",
  isDark: true,
  background: ["#121315", "#1B1D20", "#24272B", "#2D3036"],
  text: ["#F4F4F5", "#D4D4D8", "#A8ABB3"],
  disabled: "#5C5F66",
  accent: "#E4E4E7",
  primary: "#D6D3CD",
  secondary: "#9CA3AF",
  onAccent: "#121315",
  borderLight: "#2A2D31",
  borderMedium: "#45484F",
});

export const STONE = makeTheme({
  id: "stone",
  name: "Stone",
  description: "Warm stone grey with graphite",
  isDark: false,
  background: ["#F2F0EC", "#E8E4DD", "#DDD7CD", "#FFFFFF"],
  text: ["#292524", "#4F4A45", "#5F5851"],
  disabled: "#A8A29E",
  accent: "#44403C",
  primary: "#44403C",
  secondary: "#78716C",
  onAccent: "#FFFFFF",
  borderLight: "#D6D0C6",
  borderMedium: "#A8A29E",
});

export const FOREST = makeTheme({
  id: "forest",
  name: "Forest",
  description: "Deep forest green with fresh leaf",
  isDark: true,
  background: ["#0C1F16", "#122A1E", "#193626", "#21452F"],
  text: ["#EEF7F0", "#CDE3D3", "#A3C4AE"],
  disabled: "#55705F",
  accent: "#7ED3A2",
  primary: "#7ED3A2",
  secondary: "#5FA87C",
  onAccent: "#0C1F16",
  borderLight: "#1E3D2B",
  borderMedium: "#35604A",
});

export const SAGE = makeTheme({
  id: "sage",
  name: "Sage",
  description: "Soft sage with deep moss",
  isDark: false,
  background: ["#EEF3EA", "#E2EBDD", "#D3E0CB", "#FBFDF9"],
  text: ["#21301F", "#3C5138", "#50664B"],
  disabled: "#93A58C",
  accent: "#3F6212",
  primary: "#3F6212",
  secondary: "#5B7A4E",
  onAccent: "#FFFFFF",
  borderLight: "#CBD9C2",
  borderMedium: "#93A58C",
});

export const DEEP_TEAL = makeTheme({
  id: "deep-teal",
  name: "Deep Teal",
  description: "Deep teal with bright aqua",
  isDark: true,
  background: ["#06272B", "#0A3439", "#0F4248", "#15525A"],
  text: ["#E8F7F7", "#C2E3E3", "#94C2C5"],
  disabled: "#4E7A7E",
  accent: "#5EEAD4",
  primary: "#2DD4BF",
  secondary: "#38B2A6",
  onAccent: "#06272B",
  borderLight: "#12454C",
  borderMedium: "#2A6B73",
});

export const MINT = makeTheme({
  id: "mint",
  name: "Mint",
  description: "Fresh mint with deep teal",
  isDark: false,
  background: ["#E9F7F2", "#D9F0E7", "#C6E6D8", "#FFFFFF"],
  text: ["#12332A", "#2C5144", "#406557"],
  disabled: "#8FB3A6",
  accent: "#0F766E",
  primary: "#0F766E",
  secondary: "#2A8C7F",
  onAccent: "#FFFFFF",
  borderLight: "#BFE0D2",
  borderMedium: "#8FB3A6",
});

export const BURGUNDY = makeTheme({
  id: "burgundy",
  name: "Burgundy",
  description: "Dark burgundy with rose",
  isDark: true,
  background: ["#2A0E16", "#38141F", "#471B29", "#562334"],
  text: ["#FFF1F2", "#F3CBD2", "#D1A3AD"],
  disabled: "#7A4A56",
  accent: "#FDA4AF",
  primary: "#FB9AAB",
  secondary: "#C96F80",
  onAccent: "#2A0E16",
  borderLight: "#4E1F2D",
  borderMedium: "#7A3A4B",
});

export const BLUSH = makeTheme({
  id: "blush",
  name: "Blush",
  description: "Soft blush with deep rose",
  isDark: false,
  background: ["#FDF0F2", "#F9E1E6", "#F3CED7", "#FFFFFF"],
  text: ["#3B1720", "#5E2C39", "#74424E"],
  disabled: "#C29AA3",
  accent: "#BE123C",
  primary: "#BE123C",
  secondary: "#C94F6D",
  onAccent: "#FFFFFF",
  borderLight: "#EFC3CD",
  borderMedium: "#C29AA3",
});

export const PLUM = makeTheme({
  id: "plum",
  name: "Plum",
  description: "Dark plum with lilac",
  isDark: true,
  background: ["#21102E", "#2D173E", "#3A1F4F", "#482861"],
  text: ["#F7EEFF", "#E2CFF5", "#BEA0D6"],
  disabled: "#6E5585",
  accent: "#D8B4FE",
  primary: "#C99CFC",
  secondary: "#A678D8",
  onAccent: "#21102E",
  borderLight: "#3E2454",
  borderMedium: "#62447F",
});

export const LAVENDER = makeTheme({
  id: "lavender",
  name: "Lavender",
  description: "Soft lavender with deep violet",
  isDark: false,
  background: ["#F2EFFC", "#E6E0F7", "#D8CFF1", "#FFFFFF"],
  text: ["#2E2145", "#473763", "#5A4A78"],
  disabled: "#A99BC4",
  accent: "#6D28D9",
  primary: "#6D28D9",
  secondary: "#8B5CF6",
  onAccent: "#FFFFFF",
  borderLight: "#D2C7EC",
  borderMedium: "#A99BC4",
});

export const SLATE_BLUE = makeTheme({
  id: "slate-blue",
  name: "Slate Blue",
  description: "Slate blue with clear sky accent",
  isDark: true,
  background: ["#162233", "#1E2E44", "#273A54", "#324863"],
  text: ["#EFF6FF", "#CBDDF2", "#A3B9D1"],
  disabled: "#5E748C",
  accent: "#93C5FD",
  primary: "#7FB3F7",
  secondary: "#6E93BC",
  onAccent: "#0F1D2E",
  borderLight: "#2A3E59",
  borderMedium: "#48637F",
});

export const SKY = makeTheme({
  id: "sky",
  name: "Sky",
  description: "Pale sky with deep azure",
  isDark: false,
  background: ["#EDF6FD", "#DDEEF9", "#CBE3F5", "#FFFFFF"],
  text: ["#16324A", "#2F4F6B", "#45657E"],
  disabled: "#93AEC2",
  accent: "#0369A1",
  primary: "#0369A1",
  secondary: "#2E7FB8",
  onAccent: "#FFFFFF",
  borderLight: "#C2DCEF",
  borderMedium: "#93AEC2",
});
