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

/**
 * Label format tab Formats per ekstensi. Ekstensi adalah sumber utama:
 * codec DB bisa kosong/belum ter-enrich atau fallback native yang salah
 * (mis. AIFF/WMA/APE/MKA dulu jatuh ke "MP3"). MP4 digabung ke M4A
 * (wadah audio yang sama di library ini); AIF digabung ke AIFF.
 */
export const SONG_FORMAT_BY_EXTENSION: Record<string, string> = {
  mp3: "MP3",
  flac: "FLAC",
  wav: "WAV",
  m4a: "M4A",
  mp4: "M4A",
  aac: "AAC",
  ogg: "OGG",
  opus: "OPUS",
  alac: "ALAC",
  aiff: "AIFF",
  aif: "AIFF",
  dsd: "DSD",
  dsf: "DSF",
  dff: "DFF",
  wma: "WMA",
  ape: "APE",
  mka: "MKA",
};

const KNOWN_CODEC_FORMATS = new Set([
  ...Object.values(SONG_FORMAT_BY_EXTENSION),
  "WAVPACK",
  "TTA",
]);

/**
 * Format satu lagu untuk grouping. Filename berekstensi non-lagu
 * (termasuk .irs) selalu null walau codec-nya WAV; filename hilang/
 * tak dikenal baru jatuh ke codec yang dikenal.
 */
export function getSongFormat(
  filename: string | null | undefined,
  codec?: string | null,
): string | null {
  const ext = filename?.split(".").pop()?.toLowerCase() ?? "";
  if (filename && ext && filename.includes(".")) {
    return SONG_FORMAT_BY_EXTENSION[ext] ?? null;
  }
  const normalizedCodec = (codec ?? "").trim().toUpperCase();
  if (normalizedCodec === "MP4") return "M4A";
  if (normalizedCodec === "AIF") return "AIFF";
  return KNOWN_CODEC_FORMATS.has(normalizedCodec) ? normalizedCodec : null;
}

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
