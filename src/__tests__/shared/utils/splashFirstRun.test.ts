// LY-9: interstitial splash.png HANYA saat first-run — tes properti
// sumber (bukan hitungan render, repo tanpa testing-library):
// - flag level modul diisi dari `has_onboarded` saat init (tanpa I/O
//   tambahan — nilai `needsOnboarding` sudah dibaca untuk urutan izin)
// - handleLoadingComplete bercabang: first-run → "splash-image",
//   pengguna lama → langsung ready sesudah SPLASH_READY_DELAY_MS
// - logika fix splash H1 TIDAK rusak: remount di proses hidup dengan
//   init selesai tetap langsung "loading" (tanpa init ulang).
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) =>
  readFileSync(resolve(__dirname, rel), "utf8");
const stripComments = (s: string) =>
  s.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("LY-9 splash interstitial hanya first-run", () => {
  test("flag modul diisi dari needsOnboarding saat init", () => {
    const src = stripComments(read("../../../app/_layout.tsx"));
    expect(src).toContain("let splashShowInterstitial = false;");
    expect(src).toContain("splashShowInterstitial = needsOnboarding;");
  });

  test("handleLoadingComplete bercabang: first-run ke splash-image, lama langsung ready", () => {
    const src = stripComments(read("../../../app/_layout.tsx"));
    const body = src.slice(src.indexOf("const handleLoadingComplete"));
    expect(body).toContain("if (splashShowInterstitial) {");
    expect(body).toContain('setAppState("splash-image");');
    // Jalur pengguna lama: ready sesudah jeda yang sama seperti ujung
    // fase splash-image (bukan langsung tanpa jeda).
    expect(body).toContain("}, SPLASH_READY_DELAY_MS);");
    expect(body).toContain("goReady();");
    // goReady: ready + fade-in 500 ms (satu sumber, dipakai dua jalur).
    expect(src).toContain("const goReady = useCallback(() => {");
    const goReady = src.slice(src.indexOf("const goReady = useCallback"));
    expect(goReady).toContain('setAppState("ready");');
    expect(goReady).toContain("duration: 500,");
  });

  test("fase splash-image tetap berakhir di goReady (bukan duplikat logika)", () => {
    const src = stripComments(read("../../../app/_layout.tsx"));
    const effect = src.slice(src.indexOf('if (appState !== "splash-image")'));
    expect(effect).toContain("goReady();");
    expect(effect).toContain("SPLASH_IMAGE_MS + SPLASH_READY_DELAY_MS");
  });

  test("H1 utuh: remount + init selesai langsung loading tanpa init ulang", () => {
    const src = stripComments(read("../../../app/_layout.tsx"));
    const boot = src.slice(src.indexOf("if (hasCompletedInitialization) {"));
    expect(boot).toContain('setAppState("loading");');
  });
});
