// src/features/library/utils/albumGrouping.ts
//
// Pengelompokan album — SATU sumber kebenaran untuk grid album
// (AlbumGrid) dan detail album. Dipisah dari komponen supaya logikanya
// bisa diuji tanpa React Native.
//
// SEL-2: dulu AlbumGrid mengelompokkan dengan kunci
// `${album}__${artist}` — album kompilasi (satu album, banyak artis)
// pecah jadi satu tile per artis. Kunci baru:
//
//   1. albumId (MediaStore ALBUM_ID) bila ada — MediaStore sendiri
//      mengelompokkan kompilasi lewat id ini, bukan lewat nama.
//   2. Bila tidak ada (lagu lama sebelum backfill / albumId 0):
//      `${album}__${albumArtist || artist}` — album artist menyatukan
//      kompilasi yang albumId-nya belum terisi ("Various Artists").
//   3. Terakhir: `${album}__${artist}` (perilaku lama).
//
// Artis yang ditampilkan: bila satu grup berisi >1 artis berbeda,
// tampilkan albumArtist ("Various Artists") — bukan artis lagu pertama
// yang kebetulan masuk duluan. Bila hanya satu artis, tampilkan artis
// itu (albumArtist yang sama nilainya tidak mengubah apa pun).

export interface AlbumTrackLike {
  album?: string | null;
  artist?: string | null;
  albumId?: number | null;
  albumArtist?: string | null;
  compilation?: boolean | null;
  artwork?: string | null;
  duration?: number | null;
}

export interface Album {
  /** Kunci pengelompokan — dipakai juga untuk filter detail album. */
  key: string;
  /** id stabil untuk FlatList/FlashList (sama dengan key). */
  id: string;
  name: string;
  artist: string;
  /** Album artist apa adanya (bila ada) — untuk label detail. */
  albumArtist?: string;
  isCompilation: boolean;
  artwork?: string | null;
  count: number;
  duration: number;
}

// Normalisasi yang sama dengan SQL grouping (scanner.ts): spasi tepi
// dibuang, kosong/spasi menjadi label Unknown; kapitalisasi tidak
// dilipat.
const trimmed = (value: string | null | undefined): string =>
  (value ?? "").trim();

export function getAlbumKey(track: AlbumTrackLike): string {
  const album = trimmed(track.album) || "Unknown Album";
  if (track.albumId) return `id:${track.albumId}`;
  const owner =
    trimmed(track.albumArtist) || trimmed(track.artist) || "Unknown Artist";
  return `name:${album}__${owner}`;
}

export function getGroupedAlbums<T extends AlbumTrackLike>(
  tracks: T[],
): Album[] {
  if (!tracks?.length) return [];

  const map = new Map<string, Album & { artists: Set<string> }>();

  tracks.forEach((track) => {
    const key = getAlbumKey(track);
    const name = trimmed(track.album) || "Unknown Album";
    const artist = trimmed(track.artist) || "Unknown Artist";
    const albumArtist = trimmed(track.albumArtist) || undefined;

    const existing = map.get(key);
    if (!existing) {
      const artists = new Set<string>([artist]);
      map.set(key, {
        key,
        id: key,
        name,
        artist,
        albumArtist,
        isCompilation: Boolean(track.compilation),
        artwork: track.artwork || null,
        count: 1,
        duration: track.duration || 0,
        artists,
      });
    } else {
      if (existing.name === "Unknown Album" && name !== "Unknown Album") {
        existing.name = name;
      }
      existing.artists.add(artist);
      existing.count += 1;
      existing.duration += track.duration || 0;
      if (!existing.artwork && track.artwork) {
        existing.artwork = track.artwork;
      }
      if (track.compilation) existing.isCompilation = true;
      if (!existing.albumArtist && albumArtist) {
        existing.albumArtist = albumArtist;
      }
    }
  });

  return Array.from(map.values())
    .map(({ artists, ...album }) => {
      // Kompilasi = >1 artis berbeda dalam satu grup. Artis tampil =
      // album artist bila ada, kalau tidak "Various Artists" — jangan
      // artis lagu pertama (acak, tergantung urutan scan).
      const isCompilation =
        album.isCompilation || artists.size > 1;
      return {
        ...album,
        isCompilation,
        artist: isCompilation
          ? album.albumArtist || "Various Artists"
          : album.artist,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
