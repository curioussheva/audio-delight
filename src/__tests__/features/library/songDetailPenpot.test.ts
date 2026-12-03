// Pin pemetaan visual Penpot Song Detail (2026-12-03): header Detail
// Lagu, artwork radius xl, Putar + Lengkapi Metadata sejajar, panel
// secondary radius lg. Metadata/aksi/edit/enrichment manual existing
// dan langganan satu track dipertahankan.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("song detail visual Penpot", () => {
  const screen = read("../../../app/(drawer)/song/[id].tsx");

  test("header Detail Lagu + artwork radius xl + panel secondary", () => {
    expect(screen).toContain("Detail Lagu");
    expect(screen).toContain("styles.screenTitle");
    expect(screen).toContain("borderRadius: BASE_RADIUS.xl");
    expect(screen).toContain(
      "backgroundColor: colors.background.secondary",
    );
    expect(screen).toContain("borderRadius: BASE_RADIUS.lg");
    expect(screen).toContain("borderColor: colors.border.light");
    expect(screen).toContain('label="Judul"');
    expect(screen).toContain('label="Artis"');
    expect(screen).toContain("METADATA ALBUM");
    expect(screen).toContain("LIRIK");
  });

  test("Putar Sekarang + Lengkapi Metadata sejajar aksen", () => {
    expect(screen).toContain("styles.actionRow");
    expect(screen).toContain("PUTAR SEKARANG");
    expect(screen).toContain("Lengkapi Metadata");
    expect(screen).toContain("colors.accent.primary");
    expect(screen).toContain("colors.accent.onPrimary");
    expect(screen).toContain("borderRadius: BASE_RADIUS.pill");
  });

  test("metadata, edit, enrichment manual, satu track dipertahankan", () => {
    expect(screen).toContain(
      "state.tracks?.find((t) => t.id.toString() === id)",
    );
    expect(screen).toContain("<MetadataSyncModal");
    expect(screen).toContain("onSelect={handleApplyMetadata}");
    expect(screen).toContain("OnlineMetadataService.getArtistEnrichment");
    expect(screen).toContain("<EditForm");
    expect(screen).toContain('label="Komposer"');
    expect(screen).toContain("handleImportLrc");
    expect(screen).toContain("SPESIFIKASI AUDIO");
    expect(screen).toContain("LOKASI FILE");
  });
});
