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

import { toNativePath } from "@/features/convolver/api/irFile";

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
