/**
 * LIB-47: jadwal full diff berkala (JS-only).
 *
 * Latar: diff inkremental idealnya memakai `MediaStore.getGeneration`
 * (API 30+) — generasi sama → lewati diff (O(1)). Itu bagian NATIVE
 * (Kotlin + spec) dan BELUM ada: 0 hit `getGeneration` di src/ +
 * android/. Sampai native itu ada, satu-satunya jaring pengaman
 * terhadap library yang basi diam-diam adalah full diff BERKALA:
 * quickDiff (jalur resume) naik tingkat menjadi full diff bila sudah
 * jatuh tempo.
 *
 * Jatuh tempo bila SALAH SATU terpenuhi:
 * - belum pernah full diff (`lastFullDiffAt` null — termasuk instalasi
 *   lama yang upgrade ke versi ini);
 * - versi app berubah sejak full diff terakhir (update app bisa
 *   mengubah cara diff / klasifikasi — jangan percaya stempel lama);
 * - sudah lewat FULL_DIFF_INTERVAL_MS sejak full diff terakhir.
 *
 * N = 7 hari: cukup jarang untuk tidak membebani resume harian,
 * cukup sering untuk menangkap file yang berubah tanpa generasi
 * berubah (mis. edit tag / pindah file di luar MediaStore).
 *
 * `isFullDiffDue` murni (mudah diuji); `getAppVersion` membaca
 * `Constants.expoConfig?.version` — pola yang sama dipakai
 * _layout/about/settings/backupIO.
 */
import Constants from "expo-constants";

export const FULL_DIFF_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export function getAppVersion(): string {
  return Constants.expoConfig?.version ?? "unknown";
}

export function isFullDiffDue(
  lastFullDiffAt: number | null | undefined,
  lastFullDiffAppVersion: string | null | undefined,
  currentVersion: string,
  now: number = Date.now(),
): boolean {
  // Belum pernah full diff → jatuh tempo (sekali, sesudah itu stempel
  // terisi dan jadwal normal berlaku).
  if (lastFullDiffAt == null) return true;
  // Update app → stempel lama tidak bisa dipercaya.
  if (lastFullDiffAppVersion !== currentVersion) return true;
  // Jam mundur (clock skew): jangan full diff berulang — anggap belum
  // jatuh tempo sampai waktu mengejar stempel.
  if (lastFullDiffAt > now) return false;
  return now - lastFullDiffAt >= FULL_DIFF_INTERVAL_MS;
}
