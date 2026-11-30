/**
 * replayGainReaderSdFallback.test.ts — fallback copy content:// di
 * resolveToLocalUri reader ReplayGain.
 *
 * Yang dikunci di sini (I/O ter-mock): pola resolve-nya identik dengan
 * analyzer — saat copy dari path mentah SD gagal, reader mencoba lagi
 * salin dari URI content:// aslinya; bila keduanya gagal, hasilnya null
 * tanpa throw (bukan crash); bila baca langsung content:// berhasil,
 * resolve tidak pernah dipanggil.
 *
 * Apakah copy content:// sungguh berhasil di HP — diverifikasi di device.
 */
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  copyAsync: jest.fn(),
  getInfoAsync: jest.fn(),
  readAsStringAsync: jest.fn(),
  deleteAsync: jest.fn(),
  EncodingType: { Base64: "base64" },
}));
jest.mock("expo-media-library", () => ({
  getAssetInfoAsync: jest.fn(),
}));

import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import { readReplayGainTags } from "@/features/replaygain/reader";

const copyMock = FileSystem.copyAsync as jest.Mock;
const getInfoMock = FileSystem.getInfoAsync as jest.Mock;
const readMock = FileSystem.readAsStringAsync as jest.Mock;
const deleteMock = FileSystem.deleteAsync as jest.Mock;
const getAssetMock = MediaLibrary.getAssetInfoAsync as jest.Mock;

const CONTENT_URI = "content://media/external/audio/media/1001031100";
const SD_PATH =
  "file:///storage/355B-0F22/Music/New Age/_Lullaby_ _ Loreena McKennitt(MP3_320K).mp3";
const FILENAME = "_Lullaby_ _ Loreena McKennitt(MP3_320K).mp3";

describe("readReplayGainTags — fallback copy content:// untuk file SD card", () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    getAssetMock.mockResolvedValue({ localUri: SD_PATH, uri: CONTENT_URI });
    getInfoMock.mockResolvedValue({ exists: true, size: 5000 });
    deleteMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("baca langsung gagal + copy dari path SD gagal -> salin dari content://", async () => {
    // Baca langsung content:// gagal (mis. range read tidak didukung),
    // lalu copy dari path mentah SD ditolak scoped storage.
    readMock.mockImplementation((uri: string) =>
      uri.startsWith("content://")
        ? Promise.reject(new Error("range read unsupported"))
        : Promise.resolve(""),
    );
    copyMock.mockImplementation(({ from }: { from: string }) =>
      from === SD_PATH
        ? Promise.reject(new Error("isn't readable"))
        : Promise.resolve(undefined),
    );

    const result = await readReplayGainTags(CONTENT_URI, FILENAME);

    expect(copyMock).toHaveBeenCalledTimes(2);
    expect(copyMock).toHaveBeenNthCalledWith(1, {
      from: SD_PATH,
      to: expect.stringContaining("file:///cache/rg_"),
    });
    expect(copyMock).toHaveBeenNthCalledWith(2, {
      from: CONTENT_URI,
      to: expect.stringContaining("file:///cache/rg_"),
    });
    expect(result).toBeNull();
  });

  it("kedua copy gagal -> null tanpa throw", async () => {
    readMock.mockImplementation((uri: string) =>
      uri.startsWith("content://")
        ? Promise.reject(new Error("range read unsupported"))
        : Promise.resolve(""),
    );
    copyMock.mockRejectedValue(new Error("isn't readable"));

    const result = await readReplayGainTags(CONTENT_URI, FILENAME);

    expect(copyMock).toHaveBeenCalledTimes(2);
    expect(result).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });

  it("baca langsung content:// berhasil -> resolve tidak dipanggil", async () => {
    readMock.mockResolvedValue("");

    const result = await readReplayGainTags(CONTENT_URI, FILENAME);

    expect(copyMock).not.toHaveBeenCalled();
    expect(getAssetMock).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });
});
