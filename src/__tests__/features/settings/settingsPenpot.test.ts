// Pin pemetaan visual Penpot Settings (2026-12-03): section label
// kapital, panel secondary radius lg + border.light, radio mode audio,
// toggle/slider aksen. Semua pengaturan/aksi existing dipertahankan.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("settings visual Penpot", () => {
  const screen = read("../../../app/(drawer)/settings.tsx");

  test("panel section secondary radius lg + label kapital", () => {
    expect(screen).toContain(
      "backgroundColor: colors.background.secondary",
    );
    expect(screen).toContain("borderRadius: BASE_RADIUS.lg");
    expect(screen).toContain("borderColor: colors.border.light");
    expect(screen).toContain('textTransform: "uppercase"');
    expect(screen).toContain("letterSpacing: 1.2");
    expect(screen).toContain('title="Tampilan"');
    expect(screen).toContain('title="Audio"');
    expect(screen).toContain('title="Library & Metadata"');
  });

  test("mode audio radio aksen + toggle/slider aksen", () => {
    expect(screen).toContain('accessibilityRole="radio"');
    expect(screen).toContain("styles.modeRadio");
    expect(screen).toContain("colors.accent.primary");
    expect(screen).toContain("colors.accent.onPrimary");
    expect(screen).toContain(
      "minimumTrackTintColor={colors.accent.primary}",
    );
  });

  test("pengaturan, dialog destruktif, render per-node dipertahankan", () => {
    expect(screen).toContain("handleSelectMode(m.id)");
    expect(screen).toContain("setAudioMode(\"bit-perfect\")");
    expect(screen).toContain(
      "<CrossfadeSetting colors={colors} spacing={spacing} />",
    );
    expect(screen).toContain("gaplessDescription(gaplessEnabled, crossfadeSeconds)");
    expect(screen).toContain("<TuningControl");
    expect(screen).toContain("exportSettingsBackup(theme.id)");
    expect(screen).toContain("importSettingsFile({");
    expect(screen).toContain("handleRescan");
    expect(screen).toContain('title="Reset Settings"');
    expect(screen).toContain('title="Bersihkan Cache"');
    expect(screen).toContain('title="Aktifkan Bit-Perfect?"');
  });
});
