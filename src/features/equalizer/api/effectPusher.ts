// src/features/equalizer/api/effectPusher.ts
//
// Throttle leading + trailing (100 ms) untuk SATU nilai efek drag
// (bass / widener / reverb) + fire-and-forget ke native.
//
// Dulu modul ini berisi implementasi throttle sendiri; sejak EQ-1/EQ-13
// ia hanya fasad tipis di atas `createThrottledPusher` (satu util untuk
// semua jalur drag — lihat throttledPusher.ts: gate Opsi 3, perbaikan
// EQ-13 `held` basi + flush melepas `held`). API + perilaku dipertahankan
// persis: `push(value, sessionId, commit?)`, `cancelPending()`, `flush()`.
// `commit` (bila ada) dijalankan saat fire — bukan saat push — supaya
// store `set()` ikut dithrottle.
//
// Modul ini SENGAJA tidak mengimpor react-native / spec TurboModule /
// store: logika murni yang bisa diuji jest (aturan jest.config.cjs).
// `send` + `commit` disuntikkan pemakai (equalizerStore) supaya modul
// ini tidak bergantung pada store (circular import).

import {
  noteThrottleTick,
  type ThrottleName,
} from "@/features/equalizer/api/dragDiag";
import {
  createThrottledPusher,
  type ThrottledPusher as GenericThrottledPusher,
} from "@/features/equalizer/api/throttledPusher";

/** Satu panggilan drag yang tertunda (nilai terbaru yang menang). */
interface PendingPush {
  value: number;
  sessionId: number;
  commit?: () => void;
}

export interface EffectPusherOptions {
  /** Nama throttle untuk [DRAG-DIAG] ("bass" | "widener" | "reverb"). */
  throttleName: ThrottleName;
  /** Jendela throttle (ms) — 100, sama seperti gain + band. */
  throttleMs: number;
  /**
   * Kirim nilai ke native. HARUS fire-and-forget: pusher tidak pernah
   * menunggu hasilnya (void / janji yang tidak di-await). Boleh
   * mengembalikan janji — pusher memasang .catch pengaman supaya
   * rejection tidak jadi unhandled — tapi `send` tetap WAJIB mencatat
   * errornya sendiri bila perlu (lihat equalizerStore).
   */
  send: (value: number, sessionId: number) => unknown;
}

export interface EffectPusher {
  /**
   * Jadwalkan nilai terbaru. Leading (≥ jendela sejak fire terakhir):
   * langsung fire. Dalam jendela: hanya nilai terbaru yang disimpan
   * sebagai pending; trailing fire paling lambat satu jendela kemudian.
   * `commit` (bila ada) dijalankan saat fire — bukan saat push — supaya
   * store `set()` ikut dithrottle (bagian 3).
   */
  push(value: number, sessionId: number, commit?: () => void): void;
  /**
   * Batalkan trailing fire yang masih tertunda (nilai pending dibuang).
   * Dipakai aksi yang mengganti state secara wholesale (reset) supaya
   * nilai drag basi tidak menimpa state baru sesudahnya.
   */
  cancelPending(): void;
  /**
   * Kirim nilai pending SEKARANG (bukan menunggu timer trailing) —
   * dipakai saat drag dilepas (onFinalize) supaya nilai akhir drag
   * terkirim sekali saat release. Bila ada pending: commit + send
   * seperti fire, lalu timer dibersihkan (tidak ada pengiriman ulang).
   * Bila tidak ada pending: no-op (idempotent, tidak double-fire).
   */
  flush(): void;
}

/** Throttle 100 ms untuk nilai efek drag (lihat header modul). */
export function createEffectPusher(
  options: EffectPusherOptions,
): EffectPusher {
  const inner: GenericThrottledPusher<PendingPush> = createThrottledPusher(
    {
      throttleMs: options.throttleMs,
      onTick: (kind) => noteThrottleTick(options.throttleName, kind),
      // Store dulu, native sesudahnya — nilai yang dilihat UI sama
      // dengan nilai yang dikirim ke native.
      send: (p) => {
        p.commit?.();
        return options.send(p.value, p.sessionId);
      },
    },
  );

  return {
    push(value: number, sessionId: number, commit?: () => void) {
      inner.push({ value, sessionId, commit });
    },

    cancelPending() {
      inner.cancelPending();
    },

    flush() {
      inner.flush();
    },
  };
}
