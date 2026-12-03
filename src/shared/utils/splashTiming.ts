// src/shared/utils/splashTiming.ts
//
// Durasi fase splash saat cold start (ms) — satu sumber kebenaran untuk
// RootLayout (`src/app/_layout.tsx`). Diukur dari kode, bukan dari logcat:
// tiap konstanta adalah jeda setTimeout yang nyata dijalankan.
//
// SEBELUM (HEAD 0b53c5881):
//   splash native hilang SEGERA setelah animasi keluar LoadingScreen
//   (500 ms) selesai, lalu ready 200 ms kemudian — di HP yang init-nya
//   cepat, splash.png (splash native, app.json) hanya berkedip.
// SESUDAH:
//   1. SPLASH_HOLD_MS — tahan splash native setelah LoadingScreen selesai
//      keluar, supaya gambarnya sempat terlihat.
//   2. SPLASH_IMAGE_MS — splash.png tampil lagi sebagai interstitial
//      in-app (SplashImageScreen, contain, latar splash native) sebelum
//      rute tampil.
//   3. SPLASH_READY_DELAY_MS — jeda lama sebelum ready (tidak berubah).
// Total tambahan first-run sebelum rute tampil: 900 + 1.200 = 2.100 ms.
// Diperpanjang lagi 2026-12-03 atas permintaan csheva dari 700 + 900 ms;
// pengguna lama hanya menanggung hold 900 ms (+ jeda ready 200 ms).
// Alur akhir: splash native (splash.png) → interstitial splash.png →
// index Redirect → onboarding (baru) / Library (sudah onboarded).
// Guard onboarding TIDAK disentuh — user yang sudah onboarded tidak
// pernah melihat onboarding lagi karena interstitial ini.
//
// LY-9 (2026-11-30): interstitial HANYA saat first-run (belum
// onboarded). Pengguna lama melewati fase "splash-image": sesudah
// SPLASH_HOLD_MS langsung ready (ditambah SPLASH_READY_DELAY_MS),
// jadi cold start mereka lebih cepat ~1.200 ms. Keputusan first-run
// dibaca dari `has_onboarded` di _layout.tsx (performInitialization),
// bukan dari modul ini.
export const SPLASH_HOLD_MS = 900;
export const SPLASH_IMAGE_MS = 1200;
export const SPLASH_READY_DELAY_MS = 200;

/** Total waktu tambahan sebelum rute tampil, dibanding alur lama. */
export const SPLASH_EXTRA_MS = SPLASH_HOLD_MS + SPLASH_IMAGE_MS;
