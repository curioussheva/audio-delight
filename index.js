// LIB-18 — entry kustom (bukan `expo-router/entry` langsung).
//
// `TaskManager.defineTask` HARUS dievaluasi saat bundle dimuat, termasuk
// saat OS membangunkan app dalam keadaan mati (headless): di proses itu
// tidak ada komponen yang mount, jadi modul route — termasuk
// `app/_layout.tsx` dan `settings.tsx`/`backupIO.ts` yang dulu menjadi
// satu-satunya pengimpor `BackgroundScanTask` — TIDAK PERNAH dievaluasi,
// sehingga `defineTask` tidak jalan dan task latar tidak pernah bangun.
// `expo-router/entry` sendiri hanya me-render root component; modul
// route dimuat malas (require.context) saat navigator mount.
//
// Karena itu entry ini mengimpor `BackgroundScanTask` DULU (side-effect:
// `defineTask` jalan di module-scope), baru `expo-router/entry` sebagai
// entry router biasa.
//
// RISIKO (blast radius maksimal): bila impor di sini gagal, app tidak
// boot sama sekali. Perubahan `main` ini wajib dites cold-start di
// device + boot check `runtime-test.yml` (workflow_dispatch) sebelum
// Preview berikutnya — `build-preview.yml` tidak punya jest/tsc/boot
// check.
import "./src/features/library/services/BackgroundScanTask";
import "expo-router/entry";
