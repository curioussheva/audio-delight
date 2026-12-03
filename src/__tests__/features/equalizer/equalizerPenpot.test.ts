// Pin pemetaan visual Penpot Equalizer (2026-12-03): header Equalizer
// di mode DSP, chip mode/seksi pill accent.primary, panel grafik
// berjudul, preset chip pill, panel koreksi headphone radius xl.
// Perilaku DSP/store tidak disentuh — ini tes properti sumber.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("equalizer visual Penpot", () => {
  const screen = read("../../../app/(drawer)/(tabs)/equalizer.tsx");

  test("header Equalizer + sub Pemrosesan DSP hanya di mode DSP", () => {
    expect(screen).toContain(
      'title={audioMode === "dsp" ? "Equalizer" : "Audio Mode"}',
    );
    expect(screen).toContain("Pemrosesan DSP · MODE ${modeLabel}");
  });

  test("chip mode + seksi aktif accent.primary pill", () => {
    expect(screen).toContain("? colors.accent.primary");
    expect(screen).toContain("borderRadius: BASE_RADIUS.pill");
    expect(screen).toContain("const chipBg = shown");
  });

  test("master ringkas + panel grafik berjudul, tanpa langganan baru", () => {
    expect(screen).toContain('"Master EQ aktif"');
    expect(screen).toContain("GRAFIK EQ");
    // Induk tetap hanya melanggan audioMode + isEQEnabled.
    const shell = screen.slice(
      screen.indexOf("export default function EqualizerScreen"),
    );
    expect(shell).not.toContain("useEqGraphState");
    expect(shell).not.toContain("useEqEffectsState");
  });

  test("preset chip pill + panel koreksi headphone radius xl", () => {
    const chip = read("../../../features/equalizer/components/PresetChip.tsx");
    expect(chip).toContain("borderRadius: BASE_RADIUS.pill");
    const headphone = read(
      "../../../features/headphone/components/HeadphoneSection.tsx",
    );
    expect(headphone).toContain("borderRadius: BASE_RADIUS.xl");
    expect(headphone).toContain("inCard");
  });
});
