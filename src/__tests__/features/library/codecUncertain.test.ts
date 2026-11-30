// LIB-51 — kelas "tak pasti" untuk M4A di semua modul JS (item 17).
//
// M4A/MP4 adalah wadah yang bisa berisi ALAC (lossless) atau AAC
// (lossy) — dari namanya saja tidak bisa dibedakan, jadi jangan klaim
// lossless DAN jangan klaim lossy. Modul yang menarik expo/react-native
// (analyzer.ts, metadata.ts, ScanDiffEngine.ts, service.ts, scanner.ts
// sudah diuji SQL-nya di scannerGetLibrarySongs.test.ts) diuji sebagai
// properti sumber (pola libraryRowMemo.test.ts); predikat kanoniknya
// sendiri diuji langsung di audioQuality.test.ts.

import * as fs from "fs";
import * as path from "path";

function readSource(rel: string): string {
  const raw = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
  return raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("LIB-51 — analyzer: m4a bukan ALAC, tanpa daftar ekstensi kedua", () => {
  const analyzer = readSource(
    "../../../features/visualizer/api/analyzer.ts",
  );

  it("EXT_TO_CODEC: m4a -> M4A (bukan ALAC)", () => {
    expect(analyzer).toContain('m4a: "M4A"');
    expect(analyzer).not.toContain('m4a: "ALAC"');
  });

  it("skor + warnings: predikat kanonik atas codec turunan ekstensi", () => {
    expect(analyzer).toContain(
      "isLosslessCodec(EXT_TO_CODEC[ext] ?? ext)",
    );
    // Daftar ekstensi kedua yang dulu melenceng (tanpa WAVPACK/TTA/DSD).
    expect(analyzer).not.toContain(
      '["flac", "wav", "aiff", "alac", "ape", "dsf"]',
    );
    expect(analyzer).not.toContain('"alac",');
  });
});

describe("LIB-51 — codec dari nama file: M4A bukan AAC (samakan Kotlin)", () => {
  it("metadata.ts extractCodecFromFilename", () => {
    const src = readSource("../../../features/library/api/metadata.ts");
    expect(src).toContain('M4A: "M4A"');
    expect(src).not.toContain('M4A: "AAC"');
  });

  it("ScanDiffEngine.ts _getCodecFromFilename", () => {
    const src = readSource(
      "../../../features/library/services/ScanDiffEngine.ts",
    );
    expect(src).toContain('M4A: "M4A"');
    expect(src).not.toContain('M4A: "AAC"');
  });
});

describe("LIB-51 — createSmartPlaylist: predikat kanonik, bukan heuristik bitrate", () => {
  const service = readSource("../../../features/playlist/api/service.ts");

  it("pakai isLosslessCodec + isUncertainCodec, hormati nilai kriteria", () => {
    expect(service).toContain("isLosslessCodec(s.codec)");
    expect(service).toContain("!isUncertainCodec(s.codec)");
  });

  it("heuristik lama hilang (bitrate > 800 atau FLAC/ALAC saja)", () => {
    expect(service).not.toContain("(s.bitrate || 0) > 800");
  });
});
