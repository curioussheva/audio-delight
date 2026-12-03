// Pin pemetaan visual Penpot Stats (2026-12-03): header Playfair, chip
// rentang aksen, panel streak + kartu ringkasan secondary radius lg,
// artis/lagu teratas. Data nyata, aksi bagikan, dan empty state existing
// dipertahankan; node visual di-memo per komponen.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("stats visual Penpot", () => {
  const screen = read("../../../app/(drawer)/stats.tsx");

  test("header Playfair + chip rentang aksen pill", () => {
    expect(screen).toContain("Statistik Mendengarkan");
    expect(screen).toContain("fontFamily: FONT_FAMILY.displayBold");
    expect(screen).toContain("colors.accent.primary");
    expect(screen).toContain("colors.accent.onPrimary");
    expect(screen).toContain("borderRadius: BASE_RADIUS.pill");
    expect(screen).toContain("STATS_RANGES.map");
  });

  test("streak + kartu ringkasan panel secondary radius lg", () => {
    expect(screen).toContain("backgroundColor: colors.background.secondary");
    expect(screen).toContain("borderRadius: BASE_RADIUS.lg");
    expect(screen).toContain("borderColor: colors.border.light");
    expect(screen).toContain("minHeight: 76");
    expect(screen).toContain("minHeight: 92");
    expect(screen).toContain('label: "Total Putar"');
    expect(screen).toContain('label: "Waktu Dengar"');
    expect(screen).toContain('label: "Lagu Unik"');
    expect(screen).toContain('label: "Hari Aktif"');
  });

  test("data nyata, bagikan, empty state, node memo dipertahankan", () => {
    expect(screen).toContain("getStats(range)");
    expect(screen).toContain("stats.totalPlays");
    expect(screen).toContain("stats.totalSeconds");
    expect(screen).toContain("stats.distinctTracks");
    expect(screen).toContain("stats.distinctDays");
    expect(screen).toContain("stats.topArtists.map");
    expect(screen).toContain("stats.topTracks.map");
    expect(screen).toContain("ARTIS TERATAS");
    expect(screen).toContain("LAGU TERATAS");
    expect(screen).toContain('label="Bagikan Statistik"');
    expect(screen).toContain('title="Belum ada statistik"');
    expect(screen).toContain("const RangeChip = memo");
    expect(screen).toContain("const StreakBanner = memo");
    expect(screen).toContain("const SummaryCard = memo");
    expect(screen).toContain("const RankRow = memo");
  });
});
