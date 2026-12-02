/**
 * toNativePath — regresi 2026-12-01: load IR selalu gagal FileError
 * ("File IR tidak bisa dibaca.") karena path `file://` dari
 * expo-file-system diteruskan apa adanya ke native, dan fopen()
 * tidak pernah berhasil membuka URI berskema. Native harus menerima
 * path filesystem polos; URI tetap dipakai state + FileSystem.
 */
// irFile.ts mengimpor spec NativeDSPModule (ConvolverIrStatus) +
// expo-document-picker + expo-file-system — ketiganya di-mock di
// sini seperti di convolverStore.test.ts supaya modul bisa dimuat
// di jest tanpa native.
jest.mock("@/specs/NativeDSPModule", () => ({
  __esModule: true,
  default: {},
  ConvolverIrStatus: {
    Ok: 0,
    FileError: 1,
    FormatError: 2,
    TooLong: 3,
    Silent: 4,
    RateError: 5,
  TooHot: 6,
  },
}));

jest.mock("expo-document-picker", () => ({
  getDocumentAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));

jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///doc/",
  cacheDirectory: "file:///cache/",
  getInfoAsync: jest.fn(async () => ({ exists: false })),
  makeDirectoryAsync: jest.fn(async () => {}),
  copyAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
}));

import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import {
  convolverIrErrorMessage,
  pickIrFile,
  saveIrFile,
  toNativePath,
} from "@/features/convolver/api/irFile";

describe("toNativePath", () => {
  it("mengkupas prefix file:// dari URI documentDirectory", () => {
    expect(
      toNativePath("file:///data/user/0/com.pristineaudio.app/files/convolver/Marshall Vintage 1.wav"),
    ).toBe(
      "/data/user/0/com.pristineaudio.app/files/convolver/Marshall Vintage 1.wav",
    );
  });

  it("path polos tanpa skema dibiarkan apa adanya", () => {
    expect(toNativePath("/doc/convolver/Hall Besar.wav")).toBe(
      "/doc/convolver/Hall Besar.wav",
    );
  });

  it("hanya prefix awal yang dikupas, file:// di tengah nama dibiarkan", () => {
    expect(toNativePath("file:///doc/file://x.wav")).toBe(
      "/doc/file://x.wav",
    );
  });
});

/**
 * Terima .irs sejajar .wav (2026-12-02): picker dilonggarkan ke "*\/*"
 * karena .irs tidak punya MIME standar di Android; sanitize
 * mempertahankan akhiran .irs; validasi isi tetap di native
 * (FormatError untuk non-WAV).
 */
describe("pickIrFile (.irs)", () => {
  const getDocumentAsync = DocumentPicker.getDocumentAsync as jest.Mock;

  it("memanggil picker dengan type */* supaya file .irs tampil", async () => {
    getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: "file:///cache/abc.irs", name: "Phantom Room - Studio.irs" }],
    });
    const picked = await pickIrFile();
    expect(getDocumentAsync).toHaveBeenCalledWith({
      type: "*/*",
      copyToCacheDirectory: true,
    });
    expect(picked).toEqual({
      uri: "file:///cache/abc.irs",
      name: "Phantom Room - Studio.irs",
    });
  });

  it("batal = null, bukan error", async () => {
    getDocumentAsync.mockResolvedValueOnce({ canceled: true, assets: [] });
    await expect(pickIrFile()).resolves.toBeNull();
  });
});

describe("saveIrFile (sanitize .irs)", () => {
  const copyAsync = FileSystem.copyAsync as jest.Mock;

  beforeEach(() => {
    copyAsync.mockClear();
  });

  it("nama .irs dipertahankan apa adanya", async () => {
    const dest = await saveIrFile(
      "file:///cache/abc.irs",
      "Phantom Room - Studio.irs",
    );
    expect(dest).toBe(
      "file:///doc/convolver/Phantom Room - Studio.irs",
    );
    expect(copyAsync).toHaveBeenCalledWith({
      from: "file:///cache/abc.irs",
      to: "file:///doc/convolver/Phantom Room - Studio.irs",
    });
  });

  it("nama .wav tetap dipertahankan", async () => {
    const dest = await saveIrFile("file:///cache/x", "Hall.wav");
    expect(dest).toBe("file:///doc/convolver/Hall.wav");
  });

  it("nama tanpa ekstensi mendapat .wav", async () => {
    const dest = await saveIrFile("file:///cache/x", "TanpaNama");
    expect(dest).toBe("file:///doc/convolver/TanpaNama.wav");
  });
});

describe("convolverIrErrorMessage", () => {
  it("FormatError menyebut .wav/.irs", () => {
    expect(convolverIrErrorMessage(2)).toContain(".wav/.irs");
  });

  it("TooHot menyebut batas peak 16× full-scale", () => {
    expect(convolverIrErrorMessage(6)).toContain("16× full-scale");
  });
});
