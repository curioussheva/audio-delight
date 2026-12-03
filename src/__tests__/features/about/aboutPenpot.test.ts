// Pin pemetaan visual Penpot About (2026-12-03): header Tentang,
// branding Playfair tengah, grid fitur 2x2, panel Connect tunggal.
// Info/link/aksi existing dipertahankan; versi dari Constants.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("about visual Penpot", () => {
  const screen = read("../../../app/(drawer)/about.tsx");

  test("header Tentang + branding Playfair + versi nyata", () => {
    expect(screen).toContain("Tentang");
    expect(screen).toContain("fontFamily: FONT_FAMILY.displayBold");
    expect(screen).toContain("Constants.expoConfig?.version");
    expect(screen).not.toContain("v1.0.37");
  });

  test("grid fitur 2x2 radius lg termasuk DSP & Solfeggio", () => {
    expect(screen).toContain('title: "DSP & Solfeggio"');
    expect(screen).toContain("minHeight: 104");
    expect(screen).toContain("borderRadius: BASE_RADIUS.lg");
    expect(screen).toContain("borderColor: colors.border.light");
  });

  test("panel Connect tunggal, link existing dipertahankan", () => {
    expect(screen).toContain("styles.connectPanel");
    expect(screen).toContain("https://www.facebook.com/share/1BC9oPdjdP/");
    expect(screen).toContain("mailto:curioussheva@gmail.com");
    expect(screen).toContain("Crafted with Precision for Audiophiles.");
  });
});
