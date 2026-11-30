// EQ-10/LY-6/LIB-14 — tunggu rehydrate zustand-persist sebelum boot
// membaca state tersimpan.
//
// Masalah yang diperbaiki: tiga "jam" hydrate di kode lama semuanya
// memakai tebakan waktu, bukan sinyal selesai:
// - `equalizerStore.ts` (module-scope): `setTimeout(initialize, 1000)`
//   — bila rehydrate persist butuh >1 dtk, EQ tersimpan tidak diterapkan
//   (EQ-10); bila engine belum siap, sesi -1 → applyAll dilewati dan
//   `catch` mengunci `isInitialized=true` tanpa retry (LY-6).
// - `useScanManager.ts`: `setTimeout(..., 1000)` sebelum membaca
//   `tracks.length` / `hasCompletedInitialScan` (LIB-14).
// - Task latar membaca `getState()` tanpa tunggu sama sekali (LIB-13,
//   lihat `BackgroundScanTask.ts`).
//
// Util ini menunggu sinyal `onFinishHydration` dari zustand (bukan
// timer), dengan batas timeout supaya boot tidak pernah macet bila
// storage lambat/rusak: kalau timeout, boot lanjut dengan state
// default + peringatan di log.

/** Store zustand dengan middleware persist (subset API yang dipakai). */
export interface HydratableStore {
  persist: {
    hasHydrated: () => boolean;
    onFinishHydration: (listener: () => void) => () => void;
    rehydrate: () => Promise<void> | void;
  };
}

/** Batas tunggu hydrate sebelum boot lanjut apa adanya (default 5 dtk). */
export const DEFAULT_HYDRATE_TIMEOUT_MS = 5000;

/**
 * Resolves begitu SEMUA store sudah ter-rehydrate, atau setelah
 * `timeoutMs` (resolve juga — tidak pernah reject — supaya boot tidak
 * macet karena storage lambat).
 */
export async function whenHydrated(
  stores: HydratableStore[],
  timeoutMs: number = DEFAULT_HYDRATE_TIMEOUT_MS,
): Promise<void> {
  const pending = stores.filter((store) => !store.persist.hasHydrated());
  if (pending.length === 0) return;

  const waitForStore = (store: HydratableStore): Promise<void> =>
    new Promise<void>((resolve) => {
      if (store.persist.hasHydrated()) {
        resolve();
        return;
      }
      const unsubscribe = store.persist.onFinishHydration(() => {
        unsubscribe();
        resolve();
      });
      // Rehydrate bisa selesai di antara dua baris di atas — cek lagi
      // supaya tidak menunggu sampai timeout untuk sesuatu yang sudah
      // selesai.
      if (store.persist.hasHydrated()) {
        unsubscribe();
        resolve();
      }
    });

  await Promise.race([
    Promise.all(pending.map(waitForStore)),
    new Promise<void>((resolve) => {
      setTimeout(() => {
        const stillPending = pending.filter(
          (store) => !store.persist.hasHydrated(),
        ).length;
        if (stillPending > 0) {
          console.warn(
            `[whenHydrated] Timeout ${timeoutMs}ms — lanjut boot tanpa menunggu ${stillPending} store (state bisa masih default).`,
          );
        }
        resolve();
      }, timeoutMs);
    }),
  ]);
}
