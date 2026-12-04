// Tes properti sumber (bukan hitungan render — repo tanpa testing-library):
// layar Playlist harus memenuhi prinsip render per-node:
// - playerStore selector per nilai (bukan seluruh store); hanya id lagu
//   yang diputar yang dilanggan
// - callback modal stabil + modal memo
// - useFavorites: selector turunan + shallow, bukan seluruh array tracks
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) =>
  readFileSync(resolve(__dirname, rel), "utf8");
const stripComments = (s: string) =>
  s.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("playlist node render", () => {
  test("playerStore selector per nilai, hanya id lagu yang diputar", () => {
    const src = stripComments(read("../../../app/(drawer)/playlist.tsx"));
    expect(src).toContain("usePlayerStore((state) => state.playSong)");
    expect(src).toContain(
      "usePlayerStore((state) => state.currentSong?.id)",
    );
    expect(src).not.toMatch(/usePlayerStore\(\);/);
    expect(src).not.toMatch(/const \{[^}]*\} = usePlayerStore\(\);/);
    expect(src).toContain("isNowPlaying={currentSongId === item.id}");
  });

  test("callback modal stabil + modal memo", () => {
    const src = read("../../../app/(drawer)/playlist.tsx");
    expect(src).toContain("handleCloseAddModal = useCallback");
    expect(src).toContain("handleCloseCreateModal = useCallback");
    expect(src).toContain("handleCancelDelete = useCallback");
    expect(src).toContain("onAdd={handleAddSong}");
    expect(src).toContain("onClose={handleCloseAddModal}");
    expect(src).toContain("onConfirm={handleConfirmDeletePlaylist}");
    expect(src).toContain("onCancel={handleCancelDelete}");
    expect(src).not.toContain("onAdd={(song) => void handleAddSong(song)}");

    const add = read(
      "../../../features/playlist/components/AddSongsModal.tsx",
    );
    expect(add).toContain("memo(({");
    const create = read(
      "../../../features/playlist/components/CreatePlaylistModal.tsx",
    );
    expect(create).toContain("memo(({");
    const confirm = read("../../../shared/components/ui/ConfirmDialog.tsx");
    expect(confirm).toContain("memo(function ConfirmDialog");
  });

  test("useFavorites: selector turunan + shallow, bukan array tracks utuh", () => {
    const src = read("../../../features/favorites/hooks/useFavorites.ts");
    expect(src).toContain('import { shallow } from "zustand/shallow"');
    // FAV-1: favoriteIds dari Set store (bukan filter tracks O(n) tiap
    // selector run); isFavorite = Set.has O(1).
    expect(src).toContain("[...state.favoriteIdSet]");
    expect(src).toContain("favoriteIdSet.has(songId)");
    // favoriteSongs dari cermin DB seluruhnya, bukan filter halaman.
    expect(src).toContain("state.favoriteSongs as unknown as Song[],");
    expect(src).toContain("syncFavoritesFromDb");
    expect(src).toContain("shallow,");
    expect(src).not.toContain("useLibraryStore((state) => state.tracks)");
  });

  test("LIB-57 — impor M3U satu hook useImportM3U di kedua layar", () => {
    const hook = read("../../../features/playlist/hooks/useImportM3U.ts");
    expect(hook).toContain("DocumentPicker.getDocumentAsync");
    expect(hook).toContain("parseM3U(file.uri)");
    expect(hook).toContain("importM3UPaths(");
    // LIB-55: panggilan useImportM3U di sisi Library pindah ke
    // usePlaylistTab (layar memakai hasilnya via playlistTab).
    expect(
      read("../../../features/library/hooks/usePlaylistTab.ts"),
    ).toContain("useImportM3U(importM3UPaths)");
    for (const rel of [
      "../../../app/(drawer)/(tabs)/library.tsx",
      "../../../app/(drawer)/playlist.tsx",
    ]) {
      const src = stripComments(read(rel));
      // Tidak ada lagi handler inline duplikat di layar.
      expect(src).not.toContain("DocumentPicker.getDocumentAsync");
      expect(src).not.toContain("parseM3U(file.uri)");
      expect(src).not.toContain('import * as DocumentPicker');
      expect(src).not.toContain('import { parseM3U }');
    }
    // Layar Playlist tetap memanggil hook-nya langsung.
    expect(
      stripComments(read("../../../app/(drawer)/playlist.tsx")),
    ).toContain("useImportM3U(importM3UPaths)");
  });
});
