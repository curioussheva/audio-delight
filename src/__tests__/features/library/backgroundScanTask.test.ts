// LIB-18/LIB-13 — entry kustom + rehydrate task latar.
//
// Tes properti sumber (repo tanpa testing-library; modul task latar
// mengimpor expo-task-manager + native specs sehingga tidak di-require
// langsung di jest node): pastikan wiring-nya ada dan berurutan.
import { readFileSync } from "fs";
import { resolve } from "path";

const read = (rel: string) =>
  readFileSync(resolve(__dirname, rel), "utf8");

describe("LIB-18 entry kustom", () => {
  test("package.json main menunjuk entry kustom, bukan expo-router/entry", () => {
    const pkg = JSON.parse(read("../../../../package.json")) as {
      main?: string;
    };
    expect(pkg.main).toBe("index.js");
  });

  test("index.js mengimpor BackgroundScanTask SEBELUM expo-router/entry", () => {
    const entry = read("../../../../index.js");
    const taskImport = entry.indexOf(
      'import "./src/features/library/services/BackgroundScanTask"',
    );
    const routerImport = entry.indexOf('import "expo-router/entry"');
    expect(taskImport).toBeGreaterThan(-1);
    expect(routerImport).toBeGreaterThan(-1);
    // defineTask harus dievaluasi dulu — impor task di atas impor router.
    expect(taskImport).toBeLessThan(routerImport);
  });
});

describe("LIB-13 rehydrate + deadline task latar", () => {
  const src = read(
    "../../../features/library/services/BackgroundScanTask.ts",
  );

  test("callback menunggu rehydrate SEBELUM membaca gerbang auto-scan", () => {
    const hydrateAt = src.indexOf("await whenHydrated([useLibraryStore]");
    const gateAt = src.indexOf("useLibraryStore.getState()");
    expect(hydrateAt).toBeGreaterThan(-1);
    expect(gateAt).toBeGreaterThan(-1);
    expect(hydrateAt).toBeLessThan(gateAt);
  });

  test("deadline + AbortSignal diteruskan ke runMediaStoreDiff", () => {
    expect(src).toContain("new AbortController()");
    expect(src).toContain("TASK_DEADLINE_MS");
    expect(src).toContain(
      "ScanDiffEngine.runMediaStoreDiff(\n      undefined,\n      abortController.signal,",
    );
    // Timer deadline dibersihkan di finally (tidak bocor antar wakeup).
    expect(src).toContain("clearTimeout(deadlineTimer);");
  });

  test("batal sesudah diff tidak dilanjutkan ke antre/notifikasi", () => {
    const abortCheckAt = src.indexOf(
      "if (abortController.signal.aborted)",
    );
    const queueAt = src.indexOf("MetadataEnricher.queueSongs(");
    expect(abortCheckAt).toBeGreaterThan(-1);
    expect(queueAt).toBeGreaterThan(-1);
    expect(abortCheckAt).toBeLessThan(queueAt);
  });
});
