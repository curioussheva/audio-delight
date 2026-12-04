// Stabilisasi baris lagu (audit Library 2026-11-22, P2; disatukan LIST-6/7/8/9,
// item 16, 2026-11-30).
//
// Jest di repo ini hanya untuk logika murni (tanpa React Native,
// tanpa @testing-library/react-native, testMatch hanya `*.test.ts`),
// jadi render-count baris TIDAK bisa diuji di sini. Yang diuji
// adalah properti sumber yang menghidupkan kembali memo baris:
//
//  (1) SATU SongRow bersama menggantikan 7 implementasi baris lagu
//      (SongListItem, AlbumSongRow, ArtistSongRow, FolderSongRow,
//      FileTypeSongRow, GenreSongRow, PickerSongRow) — keempat baris
//      detail + GenreSongRow + PickerSongRow tidak lagi didefinisikan
//      di file-nya masing-masing; komparator SongRow membandingkan
//      referensi item + callback stabil (bukan field satu-satu, bukan
//      mengabaikan callback);
//  (2) handler tekan lagu stabil via useStableQueuePress (ref atas
//      antrean) di kelima detail view — pola lama `useCallback((t) =>
//      onSongPress(t, filteredSongs), [onSongPress, filteredSongs])` +
//      arrow renderItem menutup antrean saat itu, dan komparator lama
//      mengabaikan onPress sehingga antrean detail bisa basi dengan
//      mekanisme IDENTIK LIST-1;
//  (3) onRemove detail playlist meneruskan handleRemoveSong
//      (useCallback) langsung — bukan arrow inline — supaya
//      komparator SongRow tidak batal; pola yang sama dengan layar
//      drawer Playlist;
//  (4) LIST-8: default favoriteIds stabil (konstanta level modul,
//      bukan `new Set()` di default param) + selectedArtist bertipe +
//      `enrichedArtists` (salah nama) jadi `sortedArtists`.
//
// REVISI item 16 (alasan perubahan test, bukan pelonggaran): test lama
// mengunci komparator kustom field-per-field yang MENGABAIKAN callback
// di 4 baris detail + GenreSongRow sebagai pola acuan. Niat itu
// DIBALIK item 16: callback kini stabil via ref DI INDUK, jadi
// komparator WAJIB ikut membandingkan callback (closure basi tertangkap)
// dan item WAJIB by-reference (mergeTrackList mempertahankan referensi
// lagu tak berubah; update metadata menghasilkan objek baru).

import * as fs from "fs";
import * as path from "path";

function readSource(rel: string): string {
  const raw = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
  return raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

const SONG_ROW = "../../../features/library/components/SongRow.tsx";

describe("LIST-6 — satu SongRow bersama, 7 baris lama dihapus", () => {
  it.each([
    { file: "AlbumGrid", row: "AlbumSongRow", variant: "album" },
    { file: "ArtistList", row: "ArtistSongRow", variant: "artist" },
    { file: "FolderList", row: "FolderSongRow", variant: "folder" },
    { file: "FileTypeList", row: "FileTypeSongRow", variant: "filetype" },
    { file: "GenreList", row: "GenreSongRow", variant: "genre" },
  ])(
    "$file: $row tidak lagi didefinisikan; pakai SongRow variant $variant",
    ({ file, row, variant }) => {
      const src = readSource(
        `../../../features/library/components/${file}.tsx`,
      );
      expect(src).not.toContain(`const ${row}`);
      expect(src).toContain('from "@/features/library/components/SongRow"');
      expect(src).toContain("<SongRow");
      expect(src).toContain(`variant="${variant}"`);
      // Komparator kustom baris lagu hilang — kecuali GenreList yang
      // MASIH punya komparator tile GenreRow (bukan baris lagu; dicek
      // di test "GenreRow (tile) DIBIARKAN" di bawah).
      if (file === "GenreList") {
        expect(src).not.toContain("prev.track.id === next.track.id");
      } else {
        expect(src).not.toContain("(prev, next) =>");
      }
    },
  );

  it("AddSongsModal: PickerSongRow tidak lagi didefinisikan; pakai SongRow picker", () => {
    const src = readSource(
      "../../../features/playlist/components/AddSongsModal.tsx",
    );
    expect(src).not.toContain("function PickerSongRow");
    expect(src).toContain('from "@/features/library/components/SongRow"');
    expect(src).toContain("<SongRow");
    expect(src).toContain('variant="picker"');
  });

  it("library.tsx + playlist.tsx: SongListItem diganti SongRow", () => {
    for (const rel of [
      "../../../app/(drawer)/(tabs)/library.tsx",
      "../../../app/(drawer)/playlist.tsx",
    ]) {
      const src = readSource(rel);
      expect(src).not.toContain("SongListItem");
      expect(src).toContain("<SongRow");
    }
    expect(() =>
      fs.readFileSync(
        path.resolve(
          __dirname,
          "../../../features/library/components/SongListItem.tsx",
        ),
        "utf8",
      ),
    ).toThrow();
  });

  it("SongRow: komparator bandingkan referensi item + variant + flag + callback", () => {
    const row = readSource(SONG_ROW);
    expect(row).toContain("prev.item === next.item");
    expect(row).toContain("prev.variant === next.variant");
    expect(row).toContain("prev.isNowPlaying === next.isNowPlaying");
    expect(row).toContain("prev.isFavorite === next.isFavorite");
    expect(row).toContain("prev.onPress === next.onPress");
    expect(row).toContain("prev.onLongPress === next.onLongPress");
    expect(row).toContain("prev.onToggleFavorite === next.onToggleFavorite");
    expect(row).toContain("prev.onRemove === next.onRemove");
    expect(row).toContain("prev.colors === next.colors");
    // Field tampil tidak lagi dibandingkan satu-satu (referensi item
    // sudah cukup — mergeTrackList mempertahankan referensi lagu tak
    // berubah). Jangan kembalikan perbandingan id di sini.
    expect(row).not.toContain("prev.item.id === next.item.id");
  });

  it("GenreRow (tile) DIBIARKAN: komparator tile GenreList:114 bukan baris lagu", () => {
    const src = readSource("../../../features/library/components/GenreList.tsx");
    expect(src).toContain("(prev, next) =>");
    expect(src).toContain("prev.item.name === next.item.name");
    expect(src).toContain("prev.item.count === next.item.count");
  });
});

describe("LIST-7 — handler tekan lagu stabil via useStableQueuePress", () => {
  it.each(["AlbumGrid", "ArtistList", "FolderList", "FileTypeList", "GenreList"])(
    "%s: handleSongPress dari hook + onPress diteruskan langsung",
    (file) => {
      const src = readSource(
        `../../../features/library/components/${file}.tsx`,
      );
      expect(src).toContain(
        "const handleSongPress = useStableQueuePress(onSongPress, filteredSongs);",
      );
      expect(src).toContain("onPress={handleSongPress}");
      // Pola lama: useCallback atas filteredSongs + arrow renderItem.
      expect(src).not.toContain("const handleSongPress = useCallback(");
      expect(src).not.toContain("onPress={() => handleSongPress(item)}");
      expect(src).not.toContain(
        "onPress={() => onSongPress(item, filteredSongs)}",
      );
    },
  );

  it("useStableQueuePress: ref atas antrean + callback stabil atas onSongPress", () => {
    const hook = readSource(
      "../../../features/library/hooks/useStableQueuePress.ts",
    );
    expect(hook).toContain("queueRef.current = queue");
    expect(hook).toContain("onSongPress(song, queueRef.current)");
    expect(hook).toMatch(/useCallback\(\s*\(song: T\) => onSongPress/);
    expect(hook).toContain("[onSongPress]");
  });

  it("PlaylistTab: onAdd meneruskan handleAddSong langsung (bukan arrow inline)", () => {
    const tab = readSource(
      "../../../features/library/components/PlaylistTab.tsx",
    );
    expect(tab).toContain("onAdd={tab.handleAddSong}");
    expect(tab).not.toContain("onAdd={(song) => void tab.handleAddSong(song)}");
  });
});

describe("LIST-1+LIST-2+LIST-10 — onPress stabil via ref + komparator referensi", () => {
  it("Library: onPress stabil via filteredSourceRef + selectedSongsRef", () => {
    const library = readSource("../../../app/(drawer)/(tabs)/library.tsx");
    expect(library).toContain("filteredSourceRef");
    expect(library).toContain("selectedSongsRef");
    expect(library).toContain("onPress={onSongPress}");
    expect(library).toContain("onPress={onPlaylistSongPress}");
    // Tidak ada lagi arrow inline yang menutup antrean saat itu.
    expect(library).not.toContain("handleSongPress(item, filteredSource)");
    expect(library).not.toContain("handleSongPress(item, selectedSongs)");
  });

  it("Playlist drawer: handleSongPress stabil via selectedSongsRef", () => {
    const playlist = readSource("../../../app/(drawer)/playlist.tsx");
    expect(playlist).toContain("selectedSongsRef");
    expect(playlist).toContain("playSong(song, selectedSongsRef.current)");
  });

  it("Search: handleResultPress stabil via resultsRef + komparator ikut onPress", () => {
    const search = readSource("../../../app/(drawer)/search.tsx");
    expect(search).toContain("resultsRef");
    expect(search).toContain("playSong(song, resultsRef.current)");
    expect(search).toContain("prev.onPress === next.onPress");
    expect(search).not.toContain("playSong(song, results)");
  });
});

describe("LIST-5 — pickReadable hanya di cabang isNowPlaying; long-press dari induk", () => {
  it("SongRow: tanpa useRouter; onLongPress opsional; colors ThemeColors", () => {
    const row = readSource(SONG_ROW);
    expect(row).not.toContain("useRouter");
    expect(row).toContain("onLongPress?: (song: Song) => void");
    expect(row).toContain("colors: ThemeColors");
    expect(row).not.toContain("colors: any");
    expect(row).toContain("prev.onLongPress === next.onLongPress");
  });

  it("ArtworkThumb: pickReadable hanya di dalam cabang isNowPlaying", () => {
    const row = readSource(SONG_ROW);
    // pickReadable muncul tepat sekali — di dalam `if (isNowPlaying)`.
    expect(row.match(/pickReadable\(/g)?.length).toBe(1);
    expect(row.indexOf("if (isNowPlaying)")).toBeLessThan(
      row.indexOf("pickReadable("),
    );
  });

  it("induk mengirim handler long-press stabil (Library ×2, Playlist ×1, detail ×5)", () => {
    for (const rel of [
      "../../../app/(drawer)/(tabs)/library.tsx",
      "../../../app/(drawer)/playlist.tsx",
      "../../../features/library/components/AlbumGrid.tsx",
      "../../../features/library/components/ArtistList.tsx",
      "../../../features/library/components/GenreList.tsx",
      "../../../features/library/components/FolderList.tsx",
      "../../../features/library/components/FileTypeList.tsx",
    ]) {
      const src = readSource(rel);
      expect(src).toContain("handleSongLongPress");
      expect(src).toContain("onLongPress={handleSongLongPress}");
    }
  });
});

describe("LIST-3 — reset imgError saat uri berubah + recyclingKey", () => {
  it("ArtworkThumb: reset imgError di useEffect [uri] + recyclingKey", () => {
    const row = readSource(SONG_ROW);
    expect(row).toContain("useEffect(() => setImgError(false), [uri])");
    expect(row).toContain("recyclingKey={uri ?? undefined}");
  });

  it("AlbumTile: reset imgError saat artwork berubah", () => {
    const grid = readSource(
      "../../../features/library/components/AlbumGrid.tsx",
    );
    expect(grid).toContain(
      "useEffect(() => setImgError(false), [item.artwork])",
    );
  });

  it("AlbumGrid (log #29, item 4): tile + hero memakai negative cache artwork gagal", () => {
    // AlbumGrid satu-satunya pemakai cover yang belum memakai cache
    // ini (SongRow, Player, FloatingPlayer sudah) — URI mati yang
    // sudah terbukti di daftar lagu dicoba lagi tiap tab Albums dibuka.
    const grid = readSource(
      "../../../features/library/components/AlbumGrid.tsx",
    );
    expect(grid).toContain("isFailedArtworkUri(item.artwork)");
    expect(grid).toContain("markArtworkUriFailed(item.artwork)");
    expect(grid).toContain("isFailedArtworkUri(selectedAlbum.artwork)");
    expect(grid).toContain("markArtworkUriFailed(selectedAlbum.artwork)");
  });
});

describe("detail playlist — onRemove stabil supaya komparator SongRow hidup", () => {
  const library = readSource("../../../app/(drawer)/(tabs)/library.tsx");
  // LIB-55: handler playlist pindah ke usePlaylistTab — wiring di
  // layar kini lewat `playlistTab`, definisi tetap di hook.
  const hook = readSource(
    "../../../features/library/hooks/usePlaylistTab.ts",
  );

  it("onRemove meneruskan handleRemoveSong langsung (bukan arrow inline)", () => {
    expect(library).toContain("? playlistTab.handleRemoveSong");
    expect(library).not.toContain("() => void handleRemoveSong(item)");
    expect(hook).not.toContain("() => void handleRemoveSong(item)");
  });

  it("handleRemoveSong tetap useCallback (stabil selama playlist tidak berganti)", () => {
    expect(hook).toContain("const handleRemoveSong = useCallback(");
  });

  it("SongRow: komparator masih membandingkan onRemove (closure basi tertangkap)", () => {
    const row = readSource(SONG_ROW);
    expect(row).toContain("prev.onRemove === next.onRemove");
  });
});

describe("LIST-8 — default favoriteIds stabil + selectedArtist bertipe", () => {
  it.each(["ArtistList", "GenreList", "FolderList", "FileTypeList"])(
    "%s: favoriteIds default konstanta level modul, bukan new Set() inline",
    (file) => {
      const src = readSource(
        `../../../features/library/components/${file}.tsx`,
      );
      expect(src).toContain("const EMPTY_FAVORITE_IDS: Set<string> = new Set();");
      expect(src).toContain("favoriteIds = EMPTY_FAVORITE_IDS,");
      expect(src).not.toContain("favoriteIds = new Set(),");
    },
  );

  it("ArtistList: selectedArtist bertipe; enrichedArtists jadi sortedArtists", () => {
    const src = readSource(
      "../../../features/library/components/ArtistList.tsx",
    );
    expect(src).toContain("useState<ArtistItem | null>");
    // Summary SQL seluruh DB, bukan turunan useMemo atas tracks.
    expect(src).toContain("LibraryScanner.getLibraryArtists({");
    expect(src).toContain("data: sortedArtists,");
    expect(src).not.toContain("enrichedArtists");
  });
});
