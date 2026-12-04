import {
  filterSongFiles,
  isSongFilename,
} from "../../../features/library/services/songFileFilter";

describe("songFileFilter", () => {
  it(".irs dan file non-lagu tersaring", () => {
    expect(isSongFilename("Phantom Room.irs")).toBe(false);
    expect(isSongFilename("cover.jpg")).toBe(false);
    expect(isSongFilename("notes.txt")).toBe(false);
    expect(isSongFilename("tanpa-ekstensi")).toBe(false);
    expect(isSongFilename("")).toBe(false);
    expect(isSongFilename(null)).toBe(false);
  });

  it("lagu sah tetap masuk, termasuk pendek/durasi 0 (filter hanya ekstensi)", () => {
    for (const name of [
      "intro.mp3",
      "Lagu.FLAC",
      "a.wav",
      "b.m4a",
      "c.aac",
      "d.ogg",
      "e.opus",
      "f.dsf",
      "g.dff",
      "h.ape",
    ]) {
      expect(isSongFilename(name)).toBe(true);
    }
  });

  it("filterSongFiles menghitung yang tersaring", () => {
    const { songs, filteredCount } = filterSongFiles([
      { filename: "a.mp3" },
      { filename: "ir.irs" },
      { filename: "b.flac" },
      { filename: "ir2.IRS" },
    ]);
    expect(songs.map((s) => s.filename)).toEqual(["a.mp3", "b.flac"]);
    expect(filteredCount).toBe(2);
  });
});
