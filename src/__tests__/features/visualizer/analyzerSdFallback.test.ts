/**
 * analyzerSdFallback.test.ts — fallback copy content:// di resolveToLocalUri.
 *
 * Yang dikunci di sini (I/O ter-mock): saat copy dari path mentah SD
 * removable gagal ("isn't readable"), analisis mencoba lagi salin dari
 * URI content:// aslinya dan BERHASIL (bukan _unknownResult); bila
 * keduanya gagal, hasilnya _unknownResult tanpa throw; bila copy pertama
 * berhasil, tidak ada percobaan kedua.
 *
 * Apakah copy content:// sungguh berhasil di HP (ContentResolver) dan
 * apakah hasil analisis lagu SD terisi — diverifikasi di device, bukan
 * di sini.
 */
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  copyAsync: jest.fn(),
  getInfoAsync: jest.fn(),
  deleteAsync: jest.fn(),
}));
jest.mock("expo-media-library", () => ({
  getAssetInfoAsync: jest.fn(),
}));
jest.mock(
  "@missingcore/audio-metadata",
  () => ({
    getAudioMetadata: jest.fn(),
  }),
  { virtual: true },
);
jest.mock("@/features/visualizer/api/spectralAnalysis", () => ({
  analyzeFileSpectral: jest.fn(),
}));

import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import { getAudioMetadata } from "@missingcore/audio-metadata";
import { analyzeFileSpectral } from "@/features/visualizer/api/spectralAnalysis";
import { audioAnalyzer } from "@/features/visualizer/api/analyzer";
import type { Song } from "@/shared/types/audio";

const copyMock = FileSystem.copyAsync as jest.Mock;
const getInfoMock = FileSystem.getInfoAsync as jest.Mock;
const deleteMock = FileSystem.deleteAsync as jest.Mock;
const getAssetMock = MediaLibrary.getAssetInfoAsync as jest.Mock;
const getMetadataMock = getAudioMetadata as jest.Mock;
const spectralMock = analyzeFileSpectral as jest.Mock;

const CONTENT_URI = "content://media/external/audio/media/1001031100";
const SD_PATH =
  "file:///storage/355B-0F22/Music/New Age/_Lullaby_ _ Loreena McKennitt(MP3_320K).mp3";

const LULLABY: Song = {
  id: "1",
  uri: CONTENT_URI,
  title: "'Lullaby' ~ Loreena McKennitt",
  artist: "Loreena McKennitt",
  album: "The Book of Secrets",
  duration: 267000,
  filename: "_Lullaby_ _ Loreena McKennitt(MP3_320K).mp3",
};

describe("analyzeSong — fallback copy content:// untuk file SD card", () => {
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    // MediaLibrary mengembalikan path mentah SD (seperti di HP).
    getAssetMock.mockResolvedValue({ localUri: SD_PATH, uri: CONTENT_URI });
    getInfoMock.mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: 1_000_000,
    });
    getMetadataMock.mockResolvedValue({
      duration: 267000,
      bitrate: 320000,
      format: { sampleRate: 44100, bitsPerSample: 16, channels: 2, codec: "MP3" },
    });
    spectralMock.mockResolvedValue(null);
    deleteMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("copy dari path SD gagal -> salin dari content:// dan analisis berhasil", async () => {
    copyMock.mockImplementation(({ from }: { from: string }) =>
      from === SD_PATH
        ? Promise.reject(new Error("isn't readable"))
        : Promise.resolve(undefined),
    );

    const result = await audioAnalyzer.analyzeSong(LULLABY);

    expect(copyMock).toHaveBeenCalledTimes(2);
    expect(copyMock).toHaveBeenNthCalledWith(1, {
      from: SD_PATH,
      to: expect.stringContaining("file:///cache/analyze_"),
    });
    expect(copyMock).toHaveBeenNthCalledWith(2, {
      from: CONTENT_URI,
      to: expect.stringContaining("file:///cache/analyze_"),
    });
    // BUKAN _unknownResult: hasil ukur terisi dari metadata.
    expect(result.format.sampleRate).toBe(44100);
    expect(result.format.bitDepth).toBe(16);
    expect(result.format.codec).toBe("MP3");
    expect(result.warnings).not.toContain(
      "Analysis failed — unable to determine audio quality",
    );
  });

  it("copy dari path SD berhasil -> tidak ada percobaan kedua", async () => {
    copyMock.mockResolvedValue(undefined);

    const result = await audioAnalyzer.analyzeSong(LULLABY);

    expect(copyMock).toHaveBeenCalledTimes(1);
    expect(copyMock).toHaveBeenCalledWith({
      from: SD_PATH,
      to: expect.stringContaining("file:///cache/analyze_"),
    });
    expect(result.format.sampleRate).toBe(44100);
  });

  it("kedua copy gagal -> _unknownResult tanpa throw", async () => {
    copyMock.mockRejectedValue(new Error("isn't readable"));

    const result = await audioAnalyzer.analyzeSong(LULLABY);

    expect(copyMock).toHaveBeenCalledTimes(2);
    expect(result.format.sampleRate).toBe(0);
    expect(result.format.codec).toBe("UNKNOWN");
    expect(result.warnings).toContain(
      "Analysis failed — unable to determine audio quality",
    );
    expect(errorSpy).toHaveBeenCalled();
  });

  it("log #29, item 3: sukses analisis mencetak nama file + bit depth + sample rate", async () => {
    copyMock.mockResolvedValue(undefined);
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    await audioAnalyzer.analyzeSong(LULLABY);

    const lines = logSpy.mock.calls.map((c) => String(c[0]));
    const hit = lines.find((l) => l.includes("[Analyzer] analisis selesai"));
    expect(hit).toBeDefined();
    expect(hit).toContain("_Lullaby_ _ Loreena McKennitt(MP3_320K).mp3");
    expect(hit).toContain("16-bit");
    expect(hit).toContain("44100 Hz");
    logSpy.mockRestore();
  });
});
