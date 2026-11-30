// Tes createThrottledPusher — satu util throttle (EQ-1/EQ-13).
//
// Yang dites: leading + trailing + nilai terbaru menang; gate Opsi 3
// (1 in-flight + 1 held, hanya selama drag); perbaikan EQ-13 —
// (a) push/fire non-drag mengosongkan `held` basi, (b) flush melepas
// `held` bila tidak ter-gate; mode flag (payload void, snapshot dibaca
// ulang saat fire); merge PATCH; peekPending; cancelPending.
//
// Logika murni, tanpa native — `send` di-mock; drag via setDragActive
// (modul dragState tanpa import, aman di jest).

import { createThrottledPusher } from "@/features/equalizer/api/throttledPusher";
import { setDragActive } from "@/features/equalizer/api/dragState";

const THROTTLE_MS = 100;

describe("createThrottledPusher", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    setDragActive(false);
  });

  it("leading langsung fire; tick dalam jendela digabung ke satu trailing fire, nilai terbaru menang", () => {
    const send = jest.fn(() => {});
    const onTick = jest.fn();
    const pusher = createThrottledPusher<number>({
      throttleMs: THROTTLE_MS,
      send,
      onTick,
    });
    pusher.push(100); // leading
    pusher.push(200); // trailing
    pusher.push(300); // dropped -> pending
    pusher.push(400); // dropped -> pending
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith(100, "leading");
    jest.advanceTimersByTime(99);
    expect(send).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(400, "trailing");
    expect(onTick.mock.calls.map((c) => c[0])).toEqual([
      "fired",
      "trailing",
      "dropped",
      "dropped",
    ]);
  });

  it("sesudah jendela habis, push berikutnya leading lagi", () => {
    const send = jest.fn(() => {});
    const pusher = createThrottledPusher<number>({
      throttleMs: THROTTLE_MS,
      send,
    });
    pusher.push(100);
    jest.advanceTimersByTime(100);
    pusher.push(200);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(200, "leading");
  });

  it("flush kirim pending segera; flush dua kali idempotent; tanpa pending no-op", () => {
    const send = jest.fn(() => {});
    const pusher = createThrottledPusher<number>({
      throttleMs: THROTTLE_MS,
      send,
    });
    pusher.flush(); // belum ada push — no-op
    expect(send).toHaveBeenCalledTimes(0);
    pusher.push(100); // leading
    pusher.push(200); // trailing terjadwal
    pusher.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(200, "flush");
    pusher.flush();
    jest.advanceTimersByTime(500);
    expect(send).toHaveBeenCalledTimes(2); // tidak ada kiriman ganda
  });

  it("send yang melempar sinkron ditelan pusher", () => {
    const send = jest.fn((): unknown => {
      throw new Error("sync throw");
    });
    const pusher = createThrottledPusher<number>({
      throttleMs: THROTTLE_MS,
      send,
    });
    expect(() => pusher.push(100)).not.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("send yang reject ditelan pusher (tidak unhandled)", async () => {
    const send = jest.fn(
      (): unknown => Promise.reject(new Error("bridge down")),
    );
    const pusher = createThrottledPusher<number>({
      throttleMs: THROTTLE_MS,
      send,
    });
    expect(() => pusher.push(100)).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("merge PATCH: push dalam jendela mengakumulasi field (leading sudah terkirim, tidak ikut lagi)", () => {
    type Patch = { freq?: number; intensity?: number };
    const send = jest.fn(() => {});
    const pusher = createThrottledPusher<Patch, Patch>({
      throttleMs: THROTTLE_MS,
      send,
      merge: (prev, next) => ({ ...prev, ...next }),
    });
    pusher.push({ freq: 528 }); // leading — langsung terkirim sendiri
    expect(send).toHaveBeenLastCalledWith({ freq: 528 }, "leading");
    pusher.push({ intensity: 0.7 }); // trailing terjadwal
    pusher.push({ freq: 432 }); // dropped -> pending digabung
    jest.advanceTimersByTime(100);
    expect(send).toHaveBeenCalledTimes(2);
    // Trailing hanya membawa yang belum terkirim (freq 528 sudah
    // terkirim leading, jadi tidak ikut lagi).
    expect(send).toHaveBeenLastCalledWith(
      { intensity: 0.7, freq: 432 },
      "trailing",
    );
  });

  it("peekPending: pending terlihat sebelum trailing fire, null sesudahnya", () => {
    const send = jest.fn(() => {});
    const pusher = createThrottledPusher<number>({
      throttleMs: THROTTLE_MS,
      send,
    });
    expect(pusher.peekPending()).toBeNull();
    pusher.push(100);
    expect(pusher.peekPending()).toBeNull(); // leading: tidak ada pending
    pusher.push(200);
    expect(pusher.peekPending()).toBe(200);
    jest.advanceTimersByTime(100);
    expect(pusher.peekPending()).toBeNull();
  });

  describe("gate Opsi 3 — maks 1 in-flight + 1 held, hanya selama drag", () => {
    let resolveSend!: (v: boolean) => void;
    let rejectSend!: (e: unknown) => void;
    const pendingSend = () =>
      new Promise<boolean>((resolve, reject) => {
        resolveSend = resolve;
        rejectSend = reject;
      });

    it("drag aktif + send belum resolve: tick berikut ditahan, nilai terbaru yang menang saat resolve", async () => {
      const send = jest.fn(pendingSend);
      const onTick = jest.fn();
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
        onTick,
      });
      setDragActive(true);
      pusher.push(100); // leading, in-flight
      expect(send).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(100); // jendela habis
      pusher.push(200); // ditahan
      pusher.push(300); // ditahan, menimpa 200
      expect(send).toHaveBeenCalledTimes(1);
      expect(onTick.mock.calls.map((c) => c[0])).toContain("dropped");

      resolveSend(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(300, "held");
    });

    it("nilai tertahan dari trailing timer ikut terkirim saat resolve", async () => {
      const send = jest.fn(pendingSend);
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
      });
      setDragActive(true);
      pusher.push(100); // leading, in-flight
      pusher.push(200); // trailing terjadwal
      jest.advanceTimersByTime(100); // trailing fire -> ditahan
      expect(send).toHaveBeenCalledTimes(1);
      resolveSend(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(200, "held");
    });

    it("send pertama reject: nilai tertahan tetap terkirim sesudahnya", async () => {
      const send = jest.fn(pendingSend);
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
      });
      setDragActive(true);
      pusher.push(100);
      jest.advanceTimersByTime(100);
      pusher.push(300); // ditahan
      rejectSend(new Error("bridge down"));
      await Promise.resolve();
      await Promise.resolve();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(300, "held");
    });

    it("di luar drag: push kembali sebelum send selesai tetap kirim (perilaku lama)", async () => {
      const send = jest.fn(pendingSend);
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
      });
      pusher.push(100);
      jest.advanceTimersByTime(100);
      pusher.push(200);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(200, "leading");
      resolveSend(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    it("isGated () => false: tanpa gate walau send mengembalikan janji", async () => {
      const send = jest.fn(pendingSend);
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
        isGated: () => false,
      });
      setDragActive(true); // drag aktif, tapi gate dimatikan
      pusher.push(100);
      jest.advanceTimersByTime(100);
      pusher.push(200);
      expect(send).toHaveBeenCalledTimes(2);
      resolveSend(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    it("cancelPending membuang nilai tertahan juga", async () => {
      const send = jest.fn(pendingSend);
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
      });
      setDragActive(true);
      pusher.push(100);
      jest.advanceTimersByTime(100);
      pusher.push(300); // ditahan
      pusher.cancelPending();
      resolveSend(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenLastCalledWith(100, "leading");
    });
  });

  describe("EQ-13 — `held` basi tidak boleh hidup melewati fire baru", () => {
    let resolveSend!: (v: boolean) => void;
    const pendingSend = () =>
      new Promise<boolean>((resolve) => {
        resolveSend = resolve;
      });

    it("(a) push non-drag mengosongkan held: settle lama tidak mengirim nilai LAMA sesudah nilai baru", async () => {
      const send = jest.fn(pendingSend);
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
      });
      setDragActive(true);
      pusher.push(100); // leading, in-flight
      jest.advanceTimersByTime(100);
      pusher.push(300); // ditahan (drag masih aktif)
      expect(send).toHaveBeenCalledTimes(1);

      // Drag selesai, nilai BARU masuk jalur non-drag.
      setDragActive(false);
      pusher.push(400); // langsung kirim + held dibersihkan
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(400, "leading");

      // Janji pertama selesai belakangan — tidak ada kiriman susulan.
      resolveSend(true);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(500);
      expect(send).toHaveBeenCalledTimes(2);
    });

    it("(b) flush sesudah drag selesai + in-flight masih jalan: no-op, settle yang mengirim sekali", async () => {
      const send = jest.fn(pendingSend);
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
      });
      setDragActive(true);
      pusher.push(100); // leading, in-flight
      jest.advanceTimersByTime(100);
      pusher.push(300); // ditahan
      // onFinalize: drag off DULU, baru flush — tapi janji in-flight
      // masih jalan, jadi flush TETAP no-op (saran: lepas held hanya
      // bila tak ada in-flight); settle yang mengirim 300 sekali.
      setDragActive(false);
      pusher.flush();
      expect(send).toHaveBeenCalledTimes(1);
      resolveSend(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(300, "held");
      jest.advanceTimersByTime(500);
      expect(send).toHaveBeenCalledTimes(2); // tidak ada kiriman ganda
    });

    it("(b) flush saat drag MASIH aktif + in-flight: no-op, settle yang mengirim sekali", async () => {
      const send = jest.fn(pendingSend);
      const pusher = createThrottledPusher<number>({
        throttleMs: THROTTLE_MS,
        send,
      });
      setDragActive(true);
      pusher.push(100); // leading, in-flight
      jest.advanceTimersByTime(100);
      pusher.push(300); // ditahan
      pusher.flush(); // drag masih aktif -> no-op
      expect(send).toHaveBeenCalledTimes(1);
      resolveSend(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(300, "held");
      jest.advanceTimersByTime(500);
      expect(send).toHaveBeenCalledTimes(2); // tidak ada kiriman ganda
    });
  });

  describe("mode flag — payload void, snapshot dibaca ulang saat fire", () => {
    it("trailing + held fire membaca nilai TERBARU, bukan nilai saat push", async () => {
      let current = 10;
      const send = jest.fn(() => current);
      const pusher = createThrottledPusher<void>({
        throttleMs: THROTTLE_MS,
        send,
      });
      pusher.push(undefined); // leading: kirim 10
      expect(send).toHaveReturnedWith(10);
      current = 20;
      pusher.push(undefined); // trailing
      current = 30;
      jest.advanceTimersByTime(100);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveReturnedWith(30); // dibaca saat fire
    });

    it("flag-held: settle mengirim snapshot terbaru", async () => {
      let resolveSend!: (v: boolean) => void;
      let current = 10;
      const seen: number[] = [];
      const pusher = createThrottledPusher<void>({
        throttleMs: THROTTLE_MS,
        send: () => {
          // Flag-held: nilai dibaca DI SINI (saat fire), bukan saat push.
          const v = current;
          seen.push(v);
          return new Promise<boolean>((resolve) => {
            resolveSend = resolve;
          });
        },
      });
      setDragActive(true);
      pusher.push(undefined); // leading, in-flight (nilai 10)
      expect(seen).toEqual([10]);
      jest.advanceTimersByTime(100);
      current = 30;
      pusher.push(undefined); // ditahan (flag — bukan nilai)
      expect(seen).toEqual([10]); // belum fire
      resolveSend(true); // janji pertama selesai -> settle -> fire held
      await Promise.resolve();
      await Promise.resolve();
      expect(seen).toEqual([10, 30]); // held fire membaca snapshot terbaru
    });
  });
});
