// src/features/convolver/data/builtinIrPresetLookup.ts
//
// Pencarian preset IR bawaan — logika murni (tanpa React Native)
// supaya bisa diuji di jest.
//
// Dipakai store (pilih preset by id) dan UI (tandai preset aktif dari
// path IR yang tersimpan: file preset tinggal di
// documentDirectory/convolver/presets/<id>.wav).

import {
  BUILTIN_IR_PRESETS,
  type BuiltinIrPreset,
} from "./builtinIrPresets";

/**
 * Subdirektori preset IR bawaan di dalam `convolver/`.
 *
 * SATU-SATUNYA sumber kebenaran nama ini — didefinisikan di sini
 * (modul murni, tanpa React Native) supaya lookup tetap bisa diuji
 * tanpa mock, dan `api/irFile` mengimpornya dari sini. Jangan
 * menduplikasi string "presets" di tempat lain.
 */
export const CONVOLVER_PRESETS_DIR_NAME = "presets";

/** Cari preset bawaan berdasarkan id stabil. Return undefined bila tidak ada. */
export function getBuiltinIrPreset(id: string): BuiltinIrPreset | undefined {
  return BUILTIN_IR_PRESETS.find((p) => p.id === id);
}

/**
 * Cocokkan path IR yang tersimpan dengan preset bawaan.
 *
 * Path preset selalu berakhir `convolver/presets/<id>.wav`. Path file
 * custom user (langsung di `convolver/`) tidak pernah cocok — jadi
 * preset tidak pernah ter-mark aktif untuk file custom.
 */
export function findBuiltinIrPresetByPath(
  path: string,
): BuiltinIrPreset | undefined {
  const marker = `/${CONVOLVER_PRESETS_DIR_NAME}/`;
  const idx = path.lastIndexOf(marker);
  if (idx < 0) return undefined;
  const fileName = path.slice(idx + marker.length);
  return BUILTIN_IR_PRESETS.find((p) => p.fileName === fileName);
}
