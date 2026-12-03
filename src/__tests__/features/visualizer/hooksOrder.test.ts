// Regresi "Rendered fewer hooks than expected" (log 2026-12-03,
// stack FolderList detail): hook tidak boleh berada sesudah cabang
// return kondisional komponen. Jumlah hook berubah saat cabang
// diambil/tidak (Player currentSong ada->null, Library list<->detail)
// dan React melempar error hooks-order.
//
// FolderList sendiri bersih (semua hook di atas if (!selectedFolder));
// pelanggaran sekelas ditemukan di PlayerScreen (titleLines),
// AlbumGrid (renderAlbumSongItem), dan ArtistList (renderArtistRow).
// Tes ini mengunci pola yang sama di komponen terkait: sesudah penanda
// cabang return, tidak ada panggilan hook lagi di file itu.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) =>
  readFileSync(resolve(__dirname, rel), "utf8");

const CASES: Array<[string, string]> = [
  ["../../../app/player/index.tsx", "if (!currentSong) {"],
  [
    "../../../features/library/components/AlbumGrid.tsx",
    "if (!selectedAlbum) {",
  ],
  [
    "../../../features/library/components/ArtistList.tsx",
    "if (selectedArtist) {",
  ],
  [
    "../../../features/library/components/FolderList.tsx",
    "if (!selectedFolder) {",
  ],
  [
    "../../../features/library/components/GenreList.tsx",
    "if (!selectedGenre) {",
  ],
  [
    "../../../features/library/components/FileTypeList.tsx",
    "if (!selectedType) {",
  ],
];

describe("hooks order", () => {
  test.each(CASES)(
    "%s: tidak ada hook sesudah cabang %s",
    (rel, branchMarker) => {
      const src = read(rel);
      const branchIndex = src.indexOf(branchMarker);
      expect(branchIndex).toBeGreaterThan(-1);
      const afterBranch = src.slice(branchIndex);
      expect(afterBranch.match(/\buse[A-Z]\w*\(/g) ?? []).toEqual([]);
    },
  );
});
