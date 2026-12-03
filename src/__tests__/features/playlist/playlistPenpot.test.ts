// Pin pemetaan visual Penpot Playlist (2026-12-03): header detail +
// Putar Semua/Tambah Lagu + ANTREAN PLAYLIST; baris playlist panel
// secondary radius lg. Fungsi playlist/smart/queue/menu dipertahankan.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("playlist visual Penpot", () => {
  const screen = read("../../../app/(drawer)/playlist.tsx");
  const list = read("../../../features/library/components/PlaylistList.tsx");

  test("detail: Putar Semua antrean penuh + Tambah Lagu read-only gate", () => {
    expect(screen).toContain('label="Putar Semua"');
    expect(screen).toContain("playSong(songs[0], songs)");
    expect(screen).toContain('label="Tambah Lagu"');
    expect(screen).toContain("ANTREAN PLAYLIST");
    expect(screen).toContain("fontFamily: FONT_FAMILY.displayBold");
  });

  test("daftar: panel secondary radius lg + section label Penpot", () => {
    expect(list).toContain("backgroundColor: colors.background.secondary");
    expect(list).toContain("borderColor: colors.border.light");
    expect(list).toContain("borderRadius: BASE_RADIUS.lg");
    expect(list).toContain("PLAYLIST OTOMATIS");
    expect(list).toContain("PLAYLIST SAYA");
  });

  test("fungsi existing tidak hilang", () => {
    expect(screen).toContain("loadSmartPlaylist");
    expect(screen).toContain("handleRemoveSong");
    expect(screen).toContain("ConfirmDialog");
    expect(list).toContain("onImportM3U");
    expect(list).toContain("Lagu Disukai");
  });
});
