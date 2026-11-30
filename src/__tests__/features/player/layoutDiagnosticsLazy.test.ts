// LY-8 — modul diagnostik di _layout HANYA diimpor malas (dynamic
// import di efek dev-only), bukan static import di atas file.
//
// Tes properti sumber: impor statis akan menarik diagnostics/testMatrix/
// bridgeProbe/diagGate ke graf startup termasuk release, yang tidak
// pernah memakai efek diagnostik itu.
import { readFileSync } from "fs";
import { resolve } from "path";

const layoutSrc = readFileSync(
  resolve(__dirname, "../../../app/_layout.tsx"),
  "utf8",
);

const DIAGNOSTIC_MODULES = [
  "@/features/player/api/diagnostics",
  "@/features/player/api/testMatrix",
  "@/features/player/api/bridgeProbe",
  "@/shared/utils/diagGate",
];

describe("LY-8 diagnostik malas di root layout", () => {
  test.each(DIAGNOSTIC_MODULES)(
    "tidak ada static import nilai dari %s",
    (mod) => {
      // `import {...} from "mod"` atau `import X from "mod"` — tapi
      // `import type {...}` dikecualikan (dihapus saat kompilasi).
      const staticImport = new RegExp(
        `^import (?!type\\b)[^\\n]*from "${mod.replace(/\//g, "\\/")}"`,
        "m",
      );
      expect(layoutSrc).not.toMatch(staticImport);
    },
  );

  test.each(DIAGNOSTIC_MODULES)(
    "ada dynamic import %s di efek dev-only",
    (mod) => {
      expect(layoutSrc).toContain(`import("${mod}")`);
    },
  );

  test("import type AudioDiagnosticsHandle tetap ada (untuk diagRef)", () => {
    expect(layoutSrc).toContain(
      'import type { AudioDiagnosticsHandle } from "@/features/player/api/diagnostics";',
    );
  });

  test("NativeDSPModule + useCrossfadeStore tetap statis (sudah di graf lewat modul lain)", () => {
    expect(layoutSrc).toContain(
      'import NativeDSPModule from "@/specs/NativeDSPModule";',
    );
    expect(layoutSrc).toContain(
      'import { useCrossfadeStore } from "@/features/crossfade/store/crossfadeStore";',
    );
  });
});
