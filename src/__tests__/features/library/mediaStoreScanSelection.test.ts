/**
 * Selection scan native: folder 18 file hanya tampil 14 karena query
 * MediaStore membuang lagu <=10 detik / durasi tak diketahui
 * (DURATION > 10000). Pin sumber Kotlin: IS_MUSIC tetap penjaga
 * ringtone/notifikasi, filter durasi tidak boleh kembali.
 */
import * as fs from "fs";
import * as path from "path";

const kt = fs.readFileSync(
  path.resolve(
    __dirname,
    "../../../../android/app/src/main/java/com/pristineaudio/media/MediaStoreModule.kt",
  ),
  "utf8",
);

describe("MediaStoreModule queryAudioFiles selection", () => {
  it("menyaring IS_MUSIC saja, tanpa filter durasi", () => {
    expect(kt).toContain("IS_MUSIC} != 0");
    expect(kt).not.toMatch(/DURATION\}\s*>/);
  });

  it("tanpa MediaMetadataRetriever per lagu — teknis dari kolom terindeks", () => {
    // quickDiff 214,9 dtk untuk 1.915 lagu = retriever per lagu
    // (log 2026-12-03). Query scan hanya membaca cursor MediaStore.
    expect(kt).not.toContain("MediaMetadataRetriever()");
    expect(kt).not.toContain("getAudioTechnicalInfo");
    expect(kt).toContain("MediaStore.Audio.Media.BITRATE");
    expect(kt).toContain("MediaStore.Audio.Media.SAMPLERATE");
    expect(kt).toContain("MediaStore.Audio.Media.BITS_PER_SAMPLE");
  });
});
