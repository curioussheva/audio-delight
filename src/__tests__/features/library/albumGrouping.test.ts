// src/__tests__/features/library/albumGrouping.test.ts
//
// SEL-2: kompilasi tidak boleh pecah per artis. Kunci pengelompokan =
// albumId (MediaStore) bila ada, kalau tidak album + albumArtist.
import {
  getAlbumKey,
  getGroupedAlbums,
} from "@/features/library/utils/albumGrouping";

const track = (over: Record<string, any> = {}) => ({
  album: "Kompilasi Hits",
  artist: "Artis A",
  albumId: 55,
  albumArtist: "Various Artists",
  artwork: null,
  duration: 200,
  ...over,
});

describe("getAlbumKey", () => {
  it("albumId menang atas nama + artis", () => {
    expect(getAlbumKey(track({ artist: "Artis A" }))).toBe("id:55");
    expect(getAlbumKey(track({ artist: "Artis B" }))).toBe("id:55");
  });

  it("tanpa albumId: album + albumArtist menyatukan kompilasi", () => {
    expect(
      getAlbumKey(track({ albumId: 0, artist: "Artis A" })),
    ).toBe("name:Kompilasi Hits__Various Artists");
    expect(
      getAlbumKey(track({ albumId: 0, artist: "Artis B" })),
    ).toBe("name:Kompilasi Hits__Various Artists");
  });

  it("tanpa albumId dan albumArtist: kembali ke album + artis (perilaku lama)", () => {
    expect(
      getAlbumKey(
        track({ albumId: undefined, albumArtist: undefined, artist: "Solo" }),
      ),
    ).toBe("name:Kompilasi Hits__Solo");
  });
});

describe("getGroupedAlbums — kompilasi satu tile", () => {
  it("REGRESI: 3 artis, 1 albumId -> 1 album, artis tampil 'Various Artists'", () => {
    const albums = getGroupedAlbums([
      track({ artist: "Artis A" }),
      track({ artist: "Artis B" }),
      track({ artist: "Artis C" }),
    ]);
    expect(albums.length).toBe(1);
    expect(albums[0].count).toBe(3);
    expect(albums[0].duration).toBe(600);
    expect(albums[0].artist).toBe("Various Artists");
    expect(albums[0].isCompilation).toBe(true);
    expect(albums[0].key).toBe("id:55");
  });

  it("album biasa satu artis -> artis tampil tetap artis itu", () => {
    const albums = getGroupedAlbums([
      track({
        album: "Album Solo",
        artist: "Solo",
        albumId: 7,
        albumArtist: "Solo",
      }),
      track({
        album: "Album Solo",
        artist: "Solo",
        albumId: 7,
        albumArtist: "Solo",
      }),
    ]);
    expect(albums.length).toBe(1);
    expect(albums[0].artist).toBe("Solo");
    expect(albums[0].isCompilation).toBe(false);
  });

  it("nama album sama, albumId beda -> 2 album (bukan digabung)", () => {
    const albums = getGroupedAlbums([
      track({ albumId: 1, artist: "Artis A" }),
      track({ albumId: 2, artist: "Artis B" }),
    ]);
    expect(albums.length).toBe(2);
  });

  it("tanpa albumId, albumArtist 'Various Artists' tetap menyatukan", () => {
    const albums = getGroupedAlbums([
      track({ albumId: 0, artist: "Artis A" }),
      track({ albumId: 0, artist: "Artis B" }),
    ]);
    expect(albums.length).toBe(1);
    expect(albums[0].artist).toBe("Various Artists");
    expect(albums[0].isCompilation).toBe(true);
  });

  it("tanpa albumId dan albumArtist, artis beda tetap pecah (data tidak cukup)", () => {
    const albums = getGroupedAlbums([
      track({ albumId: 0, albumArtist: undefined, artist: "Artis A" }),
      track({ albumId: 0, albumArtist: undefined, artist: "Artis B" }),
    ]);
    expect(albums.length).toBe(2);
  });

  it("kosong/spasi -> Unknown Album/Artist; spasi tepi dibuang", () => {
    expect(
      getAlbumKey(track({ albumId: 0, album: "  ", artist: " ", albumArtist: " " })),
    ).toBe("name:Unknown Album__Unknown Artist");
    expect(
      getAlbumKey(track({ albumId: 0, album: "  Album  ", artist: "  Solo ", albumArtist: undefined })),
    ).toBe("name:Album__Solo");
    const albums = getGroupedAlbums([
      track({ albumId: 0, album: "", artist: "", albumArtist: undefined }),
      track({ albumId: 0, album: " ", artist: "  ", albumArtist: undefined }),
    ]);
    expect(albums).toHaveLength(1);
    expect(albums[0]).toMatchObject({
      name: "Unknown Album",
      artist: "Unknown Artist",
      count: 2,
    });
  });

  it("kosong -> []", () => {
    expect(getGroupedAlbums([])).toEqual([]);
  });
});
