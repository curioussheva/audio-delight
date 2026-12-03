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
});
