/**
 * Pin UI dropdown preset IR bawaan: tertutup default (kartu ringkas),
 * terkelompok Ruang vs Efek, preset aktif terlihat, aksesibilitas radio.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dropdown = readFileSync(
  join(
    __dirname,
    "../../../features/convolver/components/BuiltinIrPresetDropdown.tsx",
  ),
  "utf-8",
);
const equalizer = readFileSync(
  join(__dirname, "../../../app/(drawer)/(tabs)/equalizer.tsx"),
  "utf-8",
);

describe("BuiltinIrPresetDropdown", () => {
  it("tertutup default, state expanded lokal, memo per-node", () => {
    expect(dropdown).toContain("useState(false)");
    expect(dropdown).toContain("memo(");
    expect(dropdown).toContain("accessibilityState={{ expanded, disabled }}");
  });

  it("terkelompok RUANG vs EFEK dengan radio terpilih", () => {
    expect(dropdown).toContain('{ category: "room", label: "RUANG" }');
    expect(dropdown).toContain('{ category: "effect", label: "EFEK" }');
    expect(dropdown).toContain('accessibilityRole="radiogroup"');
    expect(dropdown).toContain('accessibilityRole="radio"');
    expect(dropdown).toContain("selected: active");
  });

  it("preset aktif terlihat di tombol tertutup; memilih menutup dropdown", () => {
    expect(dropdown).toContain("· AKTIF");
    expect(dropdown).toContain("setExpanded(false)");
  });

  it("kartu convolver memakai dropdown, bukan daftar preset selalu terbuka", () => {
    expect(equalizer).toContain("<BuiltinIrPresetDropdown");
    expect(equalizer).not.toContain("BUILTIN_IR_PRESETS.map");
    expect(equalizer).not.toContain("PRESET BAWAAN — RUANG");
  });
});
