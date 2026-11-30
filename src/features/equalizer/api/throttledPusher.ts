// src/features/equalizer/api/throttledPusher.ts
//
// SATU util throttle (EQ-1/EQ-13) untuk semua jalur drag — menggantikan
// 5 varian tulisan-tangan yang perilakunya bisa berbeda halus:
//   - createEffectPusher (bass/widener/reverb) — menahan NILAI
//   - fireEqApply/applyEqThrottled — menahan FLAG (snapshot dibaca ulang
//     saat fire, jadi selalu terbaru)
//   - fireMasterGain/pushMasterGainThrottled — menahan NILAI
//   - throttle store setBandGain (Fix G) + throttledScalarSet — throttle
//     set() store, tanpa gate native
//   - pushSolfeggioThrottled (playerStore) — menahan PATCH per-field
//
// Semantik yang DIPERTAHANKAN (SYN-1: "jangan hapus Opsi 3" — drag
// release sehat DENGAN gate, tidak ada bukti tanpa gate pun sehat):
//   - leading + trailing, 100 ms (nilai akhir selalu terkirim)
//   - gate Opsi 3 (log #15): SELAMA DRAG, maks 1 panggilan native
//     in-flight + 1 tertahan (yang terbaru) per pusher. Di luar drag
//     tanpa gating (perilaku lama). Gate hidup hanya bila `send`
//     mengembalikan janji (setter sync tidak pernah in-flight).
//
// Perbaikan EQ-13 yang ikut masuk ke util ini (bukan di varian lama):
//   (a) `held` basi: push/fire di jalur NON-drag mengosongkan `held` —
//       settle janji in-flight yang datang kemudian tidak lagi
//       mengirim nilai LAMA sesudah nilai baru.
//   (b) `flush()` melepas `held` bila tak ada in-flight — nilai akhir
//       drag tidak terdampar bila flag in-flight bersih tanpa settle.
//       Selama ADA in-flight, flush tetap no-op dan settle yang
//       mengirimnya, tepat sekali.
//
// Modul ini SENGAJA tidak mengimpor react-native / spec TurboModule /
// store: logika murni yang bisa diuji jest (aturan jest.config.cjs).
// `send` disuntikkan pemakai; `isGated` default = isDragActive.

import { isDragActive } from "@/features/equalizer/api/dragState";

/** Dari mana fire dipicu — dipakai `send` yang perilakunya beda di trailing (mis. solfeggio: tulis storage hanya saat drag berhenti). */
export type ThrottledPushSource = "leading" | "trailing" | "flush" | "held";

/** Hasil satu tick throttle (untuk [DRAG-DIAG]). */
export type ThrottleTickKind = "fired" | "trailing" | "dropped";

export interface ThrottledPusherOptions<Push, Merged> {
  /** Jendela throttle (ms) — 100, sama seperti semua varian lama. */
  throttleMs: number;
  /**
   * Kirim payload ke tujuan. HARUS fire-and-forget dari sisi pusher:
   * pusher tidak pernah menunggu hasilnya dan tidak pernah melempar
   * (throw sinkron ditelan). Boleh mengembalikan janji — pusher
   * melacaknya sebagai in-flight untuk gate Opsi 3; janji yang
   * reject tetap settle (pusher memasang .catch pengaman).
   */
  send: (payload: Merged, source: ThrottledPushSource) => unknown;
  /**
   * Gabungkan payload pending dengan push baru. Default: ganti dengan
   * yang terbaru (nilai menang). Dipakai varian PATCH (bands store,
   * skalar, solfeggio) yang mengakumulasi field.
   */
  merge?: (prev: Merged | null, next: Push) => Merged;
  /** Dipanggil tiap tick untuk diagnostik ([DRAG-DIAG]) — opsional. */
  onTick?: (kind: ThrottleTickKind) => void;
  /**
   * Predikat gate Opsi 3 — bila true, fire ditahan selagi ada
   * in-flight. Default: isDragActive. Teruskan () => false untuk
   * throttle tanpa gate (set() store, setter sync).
   */
  isGated?: () => boolean;
}

export interface ThrottledPusher<Push, Merged = Push> {
  /**
   * Jadwalkan payload terbaru. Leading (≥ jendela sejak fire terakhir):
   * langsung fire. Dalam jendela: hanya payload terbaru (hasil merge)
   * yang disimpan; trailing fire paling lambat satu jendela kemudian.
   */
  push(payload: Push): void;
  /**
   * Batalkan trailing fire yang masih tertunda (payload pending + held
   * dibuang). Dipakai aksi yang mengganti state secara wholesale
   * (preset/reset) supaya nilai drag basi tidak menimpa state baru.
   */
  cancelPending(): void;
  /**
   * Kirim payload pending/tertahan SEKARANG (bukan menunggu timer
   * trailing) — dipakai saat drag dilepas (onFinalize) supaya nilai
   * akhir drag terkirim sekali saat release. Tanpa pending/held:
   * no-op (idempotent, tidak double-fire).
   */
  flush(): void;
  /** Payload pending (trailing) saat ini, atau null — dipakai apply EQ yang membaca snapshot pending store (N24). */
  peekPending(): Merged | null;
}

/** Satu util throttle leading + trailing + gate Opsi 3 (lihat header modul). */
export function createThrottledPusher<Push, Merged = Push>(
  options: ThrottledPusherOptions<Push, Merged>,
): ThrottledPusher<Push, Merged> {
  const merge =
    options.merge ??
    ((prev: Merged | null, next: Push) => next as unknown as Merged);
  const isGated = options.isGated ?? isDragActive;

  let lastAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: Merged | null = null;
  // Opsi 3 (log #15): satu panggilan native in-flight per pusher, dan
  // paling satu payload tertahan (yang terbaru) — hanya selama drag.
  let inFlight = false;
  let held: Merged | null = null;

  // Dipanggil saat janji native in-flight selesai (resolve ATAU reject).
  // Kirim payload tertahan bila ada, tepat sekali.
  const settleFlight = () => {
    inFlight = false;
    const h = held;
    held = null;
    if (h !== null) {
      try {
        fire(h, "held");
      } catch {
        // Payload tertahan sudah dibuang; tidak ada retry.
      }
    }
  };

  // Kembalikan true bila payload benar-benar dikirim, false bila
  // ditahan (drag aktif + ada in-flight).
  const fire = (
    payload: Merged,
    source: ThrottledPushSource,
  ): boolean => {
    // Opsi 3: selama drag, JANGAN kirim selagi ada in-flight — tahan
    // payload terbaru. lastAt TIDAK dimajukan: tick berikut tetap lewat
    // cabang leading dan menimpa `held` dengan yang lebih baru.
    // Di luar drag: tanpa gating (perilaku lama).
    if (isGated() && inFlight) {
      held = payload;
      timer = null;
      pending = null;
      return false;
    }
    // EQ-13 (a): jalur non-gate mengosongkan `held` — nilai tertahan
    // dari drag sebelumnya TIDAK BOLEH hidup melewati fire baru; kalau
    // tidak, settle janji in-flight lama mengirim nilai LAMA sesudah
    // nilai baru (settle yang datang kemudian). Semua jalur non-drag
    // melewati fire(), jadi satu baris ini menutup semua jalurnya.
    held = null;
    lastAt = Date.now();
    timer = null;
    pending = null;
    // Fire-and-forget: pusher TIDAK PERNAH menunggu / melempar.
    try {
      const result: unknown = options.send(payload, source);
      if (
        result !== null &&
        typeof result === "object" &&
        typeof (result as { then?: unknown }).then === "function"
      ) {
        // Opsi 3: lacak janji ini sebagai in-flight — settle-nya yang
        // melepas payload tertahan. Janji yang tidak pernah settle
        // (thread JS kelaparan) menahan `held` sampai drag selesai
        // dan thread bebas — nilai akhir tetap mendarat, sekali.
        inFlight = true;
        (result as Promise<unknown>).then(settleFlight, settleFlight);
        (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      // send yang melempar sinkron: telan — pusher tidak pernah melempar.
    }
    return true;
  };

  return {
    push(payload: Push) {
      const now = Date.now();
      if (now - lastAt >= options.throttleMs) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        pending = null;
        // Tick yang langsung fire (leading) — atau ditahan (opsi 3)
        // bila ada in-flight selama drag. fire() dipanggil SEBAGAI
        // STATEMENT: `onTick?.(fire(...) ? ...)` tidak boleh dipakai —
        // optional call tidak mengevaluasi argumennya bila onTick
        // undefined, jadi fire tidak akan pernah jalan.
        const sent = fire(merge(null, payload), "leading");
        options.onTick?.(sent ? "fired" : "dropped");
      } else if (!timer) {
        pending = merge(pending, payload);
        options.onTick?.("trailing");
        timer = setTimeout(
          () => {
            const p = pending;
            pending = null;
            timer = null;
            if (p !== null) fire(p, "trailing");
          },
          options.throttleMs - (now - lastAt),
        );
      } else {
        // Tick dalam jendela + trailing sudah terjadwal = digabung ke
        // trailing fire (nilai akhir tetap terkirim, tick ini hilang).
        pending = merge(pending, payload);
        options.onTick?.("dropped");
      }
    },

    cancelPending() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
      // Opsi 3: payload tertahan ikut dibuang — aksi wholesale (reset)
      // tidak boleh membiarkan nilai drag basi terkirim sesudahnya.
      held = null;
    },

    flush() {
      // Ada trailing terjadwal: kirim pending sekarang.
      if (timer) {
        clearTimeout(timer);
        timer = null;
        const p = pending;
        pending = null;
        // fire() membersihkan state + memajukan lastAt seperti trailing
        // fire biasa. Bila fire menahan payload (drag aktif +
        // in-flight), payload itu terkirim saat settle — flush tetap
        // tepat sekali, tidak dobel.
        if (p !== null) fire(p, "flush");
        return;
      }
      // EQ-13 (b): tanpa timer trailing, payload bisa tetap ada di
      // `held` (timer sudah null saat fire menahannya). Lepas `held`
      // HANYA bila tidak ada in-flight — selama ada janji in-flight,
      // settle-nya yang mengirim `held`, tepat sekali (flush no-op).
      // Klausul ini jaring pengaman: `held` tanpa in-flight tidak
      // terjadi lewat API publik (settle selalu menguras `held`), tapi
      // flush tidak boleh membiarkan nilai tertahan terdampar bila flag
      // in-flight pernah bersih tanpa settle.
      if (held !== null && !inFlight) {
        const h = held;
        held = null;
        fire(h, "flush");
      }
    },

    peekPending() {
      return pending;
    },
  };
}
