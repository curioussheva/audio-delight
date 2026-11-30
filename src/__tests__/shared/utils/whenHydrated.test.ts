// EQ-10/LY-6/LIB-14 — whenHydrated menunggu sinyal rehydrate
// zustand-persist, bukan tebakan timer.
import {
  whenHydrated,
  type HydratableStore,
} from "../../../shared/utils/whenHydrated";

/** Store palsu dengan persist yang bisa diselesaikan manual. */
function makeStore(hydrated = false): HydratableStore & {
  finish: () => void;
} {
  let isHydrated = hydrated;
  const listeners = new Set<() => void>();
  return {
    persist: {
      hasHydrated: () => isHydrated,
      onFinishHydration: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      rehydrate: async () => {},
    },
    finish: () => {
      isHydrated = true;
      [...listeners].forEach((listener) => listener());
    },
  };
}

describe("whenHydrated", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("langsung resolve bila semua store sudah terhydrate", async () => {
    const store = makeStore(true);
    await expect(whenHydrated([store])).resolves.toBeUndefined();
  });

  test("menunggu onFinishHydration lalu resolve", async () => {
    const store = makeStore(false);
    const done = whenHydrated([store]);
    // Belum selesai — janji belum resolve walau timer jalan.
    let resolved = false;
    void done.then(() => {
      resolved = true;
    });
    await jest.advanceTimersByTimeAsync(100);
    expect(resolved).toBe(false);

    store.finish();
    await done;
    expect(resolved).toBe(true);
  });

  test("menunggu SEMUA store, bukan yang pertama", async () => {
    const first = makeStore(false);
    const second = makeStore(false);
    const done = whenHydrated([first, second]);
    let resolved = false;
    void done.then(() => {
      resolved = true;
    });

    first.finish();
    await jest.advanceTimersByTimeAsync(100);
    expect(resolved).toBe(false);

    second.finish();
    await done;
    expect(resolved).toBe(true);
  });

  test("timeout: resolve juga (tidak pernah reject) supaya boot tidak macet", async () => {
    const store = makeStore(false);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const done = whenHydrated([store], 5000);
      let resolved = false;
      void done.then(() => {
        resolved = true;
      });
      await jest.advanceTimersByTimeAsync(5000);
      await done;
      expect(resolved).toBe(true);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("[whenHydrated] Timeout 5000ms"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("timeout tidak memblokir store yang hydrate sesudahnya (tanpa warn)", async () => {
    const store = makeStore(false);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Hydrate selesai SEBELUM timeout — tidak ada peringatan.
      const done = whenHydrated([store], 5000);
      store.finish();
      await done;
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
