/**
 * LIB-25/LIB-11: antrean enrichment di SQLite (bukan satu kunci JSON
 * AsyncStorage). Fake DB di sini meniru tabel `enrichment_queue`
 * (Map songId → baris) + subset SQL yang dipakai ScanQueue — cukup
 * untuk mengunci semantik antrean: urutan, dedupe, peek tanpa hapus,
 * removeMany sesudah sukses, retry, dan migrasi antrean lama.
 *
 * ScanQueue. Flag `migratedLegacy` (sekali per proses) di-reset tiap
 * test supaya tiap test mendapat giliran migrasi sendiri.
 */
jest.mock("@/shared/lib/sqlite", () => {
  const table = new Map<string, any>();
  const sorted = () =>
    [...table.values()].sort(
      (a, b) => b.priority - a.priority || a.addedAt - b.addedAt,
    );
  const db = {
    __table: table,
    __reset: () => table.clear(),
    execute: jest.fn((sql: string, params: any[] = []) => {
      if (sql.includes("SELECT COUNT(*)")) {
        return { rows: { _array: [{ n: table.size }] } };
      }
      if (sql.includes("SELECT 1 AS x")) {
        const hit = table.has(params[0]);
        return { rows: { _array: hit ? [{ x: 1 }] : [] } };
      }
      if (sql.includes("SELECT MAX(addedAt)")) {
        let m = 0;
        for (const row of table.values()) m = Math.max(m, row.addedAt || 0);
        return { rows: { _array: [{ m }] } };
      }
      // DELETE dulu: SQL DELETE juga mengandung "FROM enrichment_queue"
      // — bila dicek sesudah cabang SELECT, baris tidak pernah terhapus.
      if (sql.startsWith("DELETE FROM enrichment_queue WHERE songId IN")) {
        for (const id of params) table.delete(id);
        return { rows: { _array: [] } };
      }
      if (sql.startsWith("DELETE FROM enrichment_queue WHERE songId")) {
        table.delete(params[0]);
        return { rows: { _array: [] } };
      }
      if (sql.startsWith("DELETE FROM enrichment_queue")) {
        table.clear();
        return { rows: { _array: [] } };
      }
      if (sql.includes("FROM enrichment_queue")) {
        let rows = sorted();
        if (typeof params[0] === "number") rows = rows.slice(0, params[0]);
        return { rows: { _array: rows } };
      }
      if (sql.includes("UPDATE enrichment_queue")) {
        const row = table.get(params[1]);
        if (row) {
          row.retryCount += 1;
          row.addedAt = params[0];
        }
        return { rows: { _array: [] } };
      }
      throw new Error("fake db: SQL tak dikenal: " + sql);
    }),
    executeBatch: jest.fn((commands: Array<[string, any[]]>) => {
      for (const [sql, rows] of commands) {
        if (!sql.includes("INSERT OR IGNORE INTO enrichment_queue")) {
          throw new Error("fake batch: SQL tak dikenal: " + sql);
        }
        for (const r of rows as any[][]) {
          const [songId, uri, priority, level, addedAt, retryCount] = r;
          if (!table.has(songId)) {
            table.set(songId, {
              songId,
              uri,
              priority,
              level,
              addedAt,
              retryCount,
            });
          }
        }
      }
      return { rowsAffected: 0 };
    }),
  };
  return { db };
});

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
  },
}));

import { db } from "@/shared/lib/sqlite";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ScanQueue } from "../../../features/library/services/ScanQueue";

const fakeDb = db as unknown as {
  __table: Map<string, any>;
  __reset: () => void;
  execute: jest.Mock;
  executeBatch: jest.Mock;
};
const asyncStorage = AsyncStorage as unknown as {
  getItem: jest.Mock;
  removeItem: jest.Mock;
};

const item = (
  over: Record<string, any> = {},
): Omit<
  import("../../../features/library/types/scan").QueueItem,
  "addedAt" | "retryCount"
> => ({
  songId: "1",
  uri: "content://media/external/audio/media/1",
  priority: 0,
  level: 2 as const,
  ...over,
});

describe("ScanQueue (SQLite, LIB-25/LIB-11)", () => {
  beforeEach(() => {
    fakeDb.__reset();
    fakeDb.execute.mockClear();
    fakeDb.executeBatch.mockClear();
    asyncStorage.getItem.mockClear();
    asyncStorage.getItem.mockResolvedValue(null);
    asyncStorage.removeItem.mockClear();
    // Flag migrasi sekali-per-proses — reset supaya tiap test
    // mendapat giliran migrasi sendiri (private di TS, tapi hanya
    // penanda runtime — tidak ada akses privat sungguhan).
    (ScanQueue as unknown as { migratedLegacy: boolean }).migratedLegacy =
      false;
  });

  it("add dedupe (INSERT OR IGNORE) + getSize = COUNT tanpa parse antrean", async () => {
    expect(await ScanQueue.add([item(), item({ songId: "2" })])).toBe(2);
    // Duplikat diabaikan — kembalian = jumlah yang benar-benar baru.
    expect(await ScanQueue.add([item(), item({ songId: "2" })])).toBe(0);
    expect(await ScanQueue.getSize()).toBe(2);
    // Satu batch per add (bukan satu tulis per lagu).
    expect(fakeDb.executeBatch).toHaveBeenCalledTimes(2);
  });

  it("add besar di-chunk per 250 executeBatch (bukan satu batch raksasa)", async () => {
    const items = Array.from({ length: 600 }, (_, i) =>
      item({ songId: String(i) }),
    );
    expect(await ScanQueue.add(items)).toBe(600);
    // 600 = 250 + 250 + 100, yield antar chunk.
    expect(fakeDb.executeBatch).toHaveBeenCalledTimes(3);
    expect(await ScanQueue.getSize()).toBe(600);
  });

  it("urutan: priority DESC lalu addedAt ASC", async () => {
    await ScanQueue.add([
      item({ songId: "low", priority: 0 }),
      item({ songId: "high", priority: 5 }),
      item({ songId: "mid", priority: 1 }),
    ]);
    const queue = await ScanQueue.getQueue();
    expect(queue.map((q) => q.songId)).toEqual(["high", "mid", "low"]);
  });

  it("peekChunk TIDAK menghapus (LIB-20) — removeMany sesudah commit", async () => {
    await ScanQueue.add([item({ songId: "a" }), item({ songId: "b" })]);
    const chunk = await ScanQueue.peekChunk(2);
    expect(chunk.map((q) => q.songId)).toEqual(["a", "b"]);
    expect(await ScanQueue.getSize()).toBe(2);
    await ScanQueue.removeMany(["a"]);
    expect(await ScanQueue.getSize()).toBe(1);
    expect((await ScanQueue.peek(10)).map((q) => q.songId)).toEqual(["b"]);
  });

  it("shift ambil + hapus item teratas; antrean kosong → null", async () => {
    await ScanQueue.add([item({ songId: "a" }), item({ songId: "b" })]);
    const first = await ScanQueue.shift();
    expect(first?.songId).toBe("a");
    expect(await ScanQueue.getSize()).toBe(1);
    await ScanQueue.clear();
    expect(await ScanQueue.shift()).toBeNull();
  });

  it("retry naikkan retryCount + pindah ke akhir; max → drop", async () => {
    await ScanQueue.add([
      item({ songId: "a" }),
      item({ songId: "b" }),
    ]);
    const [a] = await ScanQueue.peekChunk(1);
    expect(await ScanQueue.retry(a)).toBe(true);
    // a pindah ke akhir (addedAt baru) — b kini teratas.
    expect((await ScanQueue.peekChunk(1))[0].songId).toBe("b");
    // Max retries (3): item di-drop dari antrean.
    const dropped = { ...a, retryCount: 3 };
    expect(await ScanQueue.retry(dropped)).toBe(false);
    expect(await ScanQueue.contains("a")).toBe(false);
    expect(await ScanQueue.getSize()).toBe(1);
  });

  it("retry pindah ke akhir walau jam sama (addedAt seri) — MAX+1", async () => {
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      await ScanQueue.add([item({ songId: "a" }), item({ songId: "b" })]);
      const [a] = await ScanQueue.peekChunk(1);
      expect(a.songId).toBe("a");
      expect(await ScanQueue.retry(a)).toBe(true);
      // Jam tidak bergerak: tanpa MAX+1, addedAt seri dan "a" tetap
      // teratas (seri = urutan tak terjamin) — test ini dulu flaky.
      expect((await ScanQueue.peekChunk(1))[0].songId).toBe("b");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("contains + remove + clear", async () => {
    await ScanQueue.add([item({ songId: "a" })]);
    expect(await ScanQueue.contains("a")).toBe(true);
    expect(await ScanQueue.contains("zzz")).toBe(false);
    await ScanQueue.remove("a");
    expect(await ScanQueue.contains("a")).toBe(false);
    await ScanQueue.add([item({ songId: "b" })]);
    await ScanQueue.clear();
    expect(await ScanQueue.getSize()).toBe(0);
  });

  it("migrasi antrean AsyncStorage lama sekali, lalu kunci dihapus", async () => {
    const legacy = [
      { ...item({ songId: "old1" }), addedAt: 1000, retryCount: 0 },
      { ...item({ songId: "old2" }), addedAt: 2000, retryCount: 1 },
    ];
    asyncStorage.getItem.mockResolvedValueOnce(JSON.stringify(legacy));
    expect(await ScanQueue.getSize()).toBe(2);
    expect(asyncStorage.removeItem).toHaveBeenCalledWith(
      "@pristine/scan_queue_v1",
    );
    // Pemakaian berikut tidak membaca AsyncStorage lagi.
    asyncStorage.getItem.mockClear();
    expect(await ScanQueue.getSize()).toBe(2);
    expect(asyncStorage.getItem).not.toHaveBeenCalled();
  });
});
