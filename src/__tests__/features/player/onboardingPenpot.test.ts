// Pin pemetaan visual Penpot Onboarding (2026-12-03): judul Playfair,
// kartu mode panel secondary radius lg, pilihan aktif border aksen +
// lingkaran centang, tombol Lanjut pill aksen. Guard first-run, izin,
// dan aksi existing dipertahankan; klaim Solfeggio tidak melebihi yang
// ada (tanpa tag 432 Hz / binaural yang bukan default mode).
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("onboarding visual Penpot", () => {
  const screen = read("../../../app/onboarding.tsx");

  test("header Playfair + kartu mode panel secondary radius lg", () => {
    expect(screen).toContain("PristineAudio");
    expect(screen).toContain("Choose Your Audio Experience");
    expect(screen).toContain("fontFamily: FONT_FAMILY.displayBold");
    expect(screen).toContain("backgroundColor: colors.background.secondary");
    expect(screen).toContain("borderRadius: BASE_RADIUS.lg");
    expect(screen).toContain("colors.border.light");
    expect(screen).toContain("minHeight: 122");
  });

  test("pilihan aktif border aksen + centang, tombol pill aksen", () => {
    expect(screen).toContain("colors.accent.primary");
    expect(screen).toContain("borderWidth: isSelected ? 2 : 1");
    expect(screen).toContain('name="checkmark"');
    expect(screen).toContain("colors.accent.onPrimary");
    expect(screen).toContain("borderRadius: BASE_RADIUS.pill");
    expect(screen).toContain("width: 168");
    expect(screen).toContain("height: 52");
  });

  test("guard, izin, dan aksi existing dipertahankan", () => {
    expect(screen).toContain("shouldRedirectFromOnboarding");
    expect(screen).toContain("resolveOnboardingBack");
    expect(screen).toContain("MediaLibrary.requestPermissionsAsync()");
    expect(screen).toContain("POST_NOTIFICATIONS");
    expect(screen).toContain('AsyncStorage.setItem("has_onboarded", "true")');
    expect(screen).toContain("await setAudioMode(selectedMode)");
    expect(screen).toContain("Langkah berikutnya: izin akses media");
  });

  test("klaim mode jujur, tanpa 432 Hz / binaural sebagai bawaan", () => {
    expect(screen).toContain(
      "DSP + resonansi solfeggio, harmonic exciter, & spatial field.",
    );
    expect(screen).not.toContain("432 HZ");
    expect(screen).not.toContain("BINAURAL");
  });

  test("latar interstitial splash sama dengan splash native", () => {
    const splash = read(
      "../../../shared/components/ui/SplashImageScreen.tsx",
    );
    expect(splash).toContain('backgroundColor: "#040B13"');
    expect(splash).toContain('contentFit="contain"');
  });
});
