// Filter file lagu untuk scan library.
//
// MediaStore menandai file .irs (impulse response convolver, isinya WAV
// berganti nama) sebagai IS_MUSIC, jadi selection IS_MUSIC saja
// memasukkan ribuan file IR ke library (log 2026-12-04: 14.441 file).
// Allowlist ekstensi audio yang didukung decoder app adalah penjaganya;
// durasi TIDAK disaring — lagu pendek/durasi 0 tetap lagu sah.
export const SONG_FILE_EXTENSIONS = [
  "mp3",
  "flac",
  "wav",
  "m4a",
  "mp4",
  "aac",
  "ogg",
  "opus",
  "alac",
  "aiff",
  "aif",
  "dsd",
  "dsf",
  "dff",
  "wma",
  "ape",
  "mka",
] as const;

const SONG_EXTENSION_SET = new Set<string>(SONG_FILE_EXTENSIONS);

export function isSongFilename(
  filename: string | null | undefined,
): boolean {
  if (!filename) return false;
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return SONG_EXTENSION_SET.has(ext);
}

export function filterSongFiles<T extends { filename?: string }>(
  files: T[],
): { songs: T[]; filteredCount: number } {
  const songs = files.filter((f) => isSongFilename(f?.filename));
  return { songs, filteredCount: files.length - songs.length };
}
