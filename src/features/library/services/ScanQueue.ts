/**
 * ScanQueue — antrean enrichment persisten di SQLite (LIB-25/LIB-11).
 *
 * Dulu SATU kunci AsyncStorage (`@pristine/scan_queue_v1`) berisi JSON
 * penuh: tiap `shift()` / `add()` / `retry()` / `remove()` / `getSize()`
 * = `getItem` + `JSON.parse` seluruh antrean + ubah + `JSON.stringify`
 * seluruh antrean + `setItem` (±0,8–1 MB JSON untuk 10 rb lagu, puluhan
 * ms blokir JS per lagu → belasan GB JSON selama satu putaran
 * enrichment), dan batas baris AsyncStorage Android (~2 MB
 * CursorWindow) tercapai di ±25 rb lagu → baca gagal → `getQueue`
 * mengembalikan `[]` dan antrean hilang diam-diam.
 *
 * Sekarang tabel `enrichment_queue(songId PK, uri, priority, level,
 * addedAt, retryCount)` + indeks `(priority DESC, addedAt)` (lihat
 * `sqlite.ts`): `shift` = SELECT … LIMIT 1 + DELETE, O(log n); `add`
 * dedupe lewat PRIMARY KEY (`INSERT OR IGNORE`); baca ukuran =
 * `SELECT COUNT(*)`. `db.execute` quick-sqlite SINKRON — tiap operasi
 * satu panggilan atomik di thread JS, jadi kunci rantai-promise N5
 * (baca–ubah–tulis AsyncStorage) tidak lagi dibutuhkan dan dihapus.
 *
 * Kontrak yang dipertahankan dari versi AsyncStorage:
 * - `add` mengabaikan duplikat (lagu yang sudah antre tidak masuk dua
 *   kali) dan mengembalikan jumlah yang benar-benar baru;
 * - urutan = priority DESC, lalu addedAt ASC;
 * - `retry` memindah item ke akhir (dalam priority-nya) dan menaikkan
 *   retryCount; di MAX_RETRIES item di-drop (dihapus);
 * - `shift` mengambil + menghapus item teratas; antrean kosong → null.
 *
 * Yang BERUBAH (LIB-20, bagian dari LIB-25): worker TIDAK lagi
 * `shift` per lagu (hapus-sebelum-sukses). Jalur baru: `peekChunk(n)`
 * (ambil tanpa hapus) → proses → tulis DB → `removeMany` SESUDAH
 * commit. Gagal proses = item TETAP di antrean (naik retryCount lewat
 * `retry`, bukan hilang). `shift()` dipertahankan untuk kompatibilitas
 * (dipakai test + pemanggil lama) sebagai peek-1 + hapus.
 *
 * Migrasi satu kali: antrean AsyncStorage lama (bila masih ada dari
 * instalasi sebelum ini) dipindah ke SQLite saat pertama dipakai, lalu
 * kuncinya dihapus — supaya lagu yang sudah antre tidak hilang diam-
 * diam saat update. Gagal migrasi = antrean lama tetap di AsyncStorage
 * (dicoba lagi pemakaian berikut), bukan crash.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { db } from "@/shared/lib/sqlite";
import { QueueItem } from "../types/scan";
import {
  ENRICHMENT_INTER_ITEM_YIELD_MS,
  ENRICHMENT_QUEUE_ADD_CHUNK_SIZE,
  yieldToEventLoop,
} from "./enrichmentPacing";

const QUEUE_KEY = "@pristine/scan_queue_v1";
const MAX_RETRIES = 3;

/** Ukuran chunk worker enrichment (LIB-25): ambil–proses–tulis–hapus. */
export const ENRICHMENT_QUEUE_CHUNK_SIZE = 20;

const INSERT_SQL = `INSERT OR IGNORE INTO enrichment_queue
  (songId, uri, priority, level, addedAt, retryCount)
  VALUES (?, ?, ?, ?, ?, ?)`;

const ORDER_SQL = `ORDER BY priority DESC, addedAt ASC`;

function rowToItem(row: any): QueueItem {
  return {
    songId: String(row.songId),
    uri: String(row.uri ?? ""),
    priority: Number(row.priority) || 0,
    level: (Number(row.level) || 2) as QueueItem["level"],
    addedAt: Number(row.addedAt) || 0,
    retryCount: Number(row.retryCount) || 0,
  };
}

function countRows(): number {
  try {
    const result = db.execute("SELECT COUNT(*) AS n FROM enrichment_queue");
    return Number(result.rows?._array?.[0]?.n) || 0;
  } catch (error) {
    console.error("[ScanQueue] Failed to count queue:", error);
    return 0;
  }
}

export class ScanQueue {
  private static migratedLegacy = false;

  /**
   * Pindah antrean AsyncStorage lama ke SQLite, sekali per proses.
   * Dijalankan malas (lazy) di awal tiap operasi publik — sesudah
   * migrasi pertama, penjaga ini hanya satu cek boolean.
   */
  private static async migrateLegacyQueue(): Promise<void> {
    if (this.migratedLegacy) return;
    this.migratedLegacy = true;
    try {
      const data = await AsyncStorage.getItem(QUEUE_KEY);
      if (!data) return;
      const items = JSON.parse(data) as QueueItem[];
      if (!Array.isArray(items) || items.length === 0) {
        await AsyncStorage.removeItem(QUEUE_KEY);
        return;
      }
      const rows = items
        .filter((i) => i && typeof i.songId === "string")
        .map((i) => [
          i.songId,
          i.uri ?? "",
          i.priority || 0,
          i.level || 2,
          i.addedAt || Date.now(),
          i.retryCount || 0,
        ]);
      // Chunk + yield: antrean lama bisa ribuan baris; satu
      // executeBatch raksasa menahan thread JS (log 2026-12-03:
      // queueSongs 1.915 baris = 2.455 ms sinkron).
      for (let i = 0; i < rows.length; i += ENRICHMENT_QUEUE_ADD_CHUNK_SIZE) {
        db.executeBatch([
          [INSERT_SQL, rows.slice(i, i + ENRICHMENT_QUEUE_ADD_CHUNK_SIZE)],
        ]);
        if (i + ENRICHMENT_QUEUE_ADD_CHUNK_SIZE < rows.length) {
          await yieldToEventLoop(ENRICHMENT_INTER_ITEM_YIELD_MS);
        }
      }
      await AsyncStorage.removeItem(QUEUE_KEY);
      console.log(`[ScanQueue] Migrated ${rows.length} legacy queue items to SQLite`);
    } catch (error) {
      // Gagal migrasi bukan fatal: antrean lama tetap di AsyncStorage
      // dan dicoba lagi di pemakaian berikut (flag sudah true supaya
      // tidak mengulang dalam proses yang sama — antrean baru tetap
      // jalan di SQLite sementara itu).
      console.warn("[ScanQueue] Legacy queue migration failed:", error);
    }
  }

  /**
   * Get current queue dari SQLite, urut priority DESC + addedAt ASC.
   */
  static async getQueue(): Promise<QueueItem[]> {
    await this.migrateLegacyQueue();
    try {
      const result = db.execute(
        `SELECT songId, uri, priority, level, addedAt, retryCount
         FROM enrichment_queue ${ORDER_SQL}`,
      );
      return (result.rows?._array ?? []).map(rowToItem);
    } catch (error) {
      console.error("[ScanQueue] Failed to get queue:", error);
      return [];
    }
  }

  /**
   * Add items ke queue — hindari duplikat (PRIMARY KEY songId +
   * INSERT OR IGNORE), urutan ditentukan indeks saat dibaca.
   * Mengembalikan jumlah yang benar-benar baru.
   */
  static async add(
    items: Omit<QueueItem, "addedAt" | "retryCount">[],
  ): Promise<number> {
    if (items.length === 0) return 0;
    await this.migrateLegacyQueue();
    try {
      const before = countRows();
      const now = Date.now();
      const rows = items.map((item) => [
        item.songId,
        item.uri ?? "",
        item.priority || 0,
        item.level || 2,
        now,
        0,
      ]);
      // Chunk per 250 + yield antar chunk: executeBatch sinkron
      // 1.915 baris menahan JS 2,5 dtk (log 2026-12-03). Tiap chunk
      // tetap satu transaksi native; dedupe PRIMARY KEY membuat
      // chunk yang sudah masuk aman bila proses mati di tengah —
      // sisa antrean dibangun lagi diff berikutnya (INSERT OR
      // IGNORE), tidak ada baris ganda.
      for (let i = 0; i < rows.length; i += ENRICHMENT_QUEUE_ADD_CHUNK_SIZE) {
        db.executeBatch([
          [INSERT_SQL, rows.slice(i, i + ENRICHMENT_QUEUE_ADD_CHUNK_SIZE)],
        ]);
        if (i + ENRICHMENT_QUEUE_ADD_CHUNK_SIZE < rows.length) {
          await yieldToEventLoop(ENRICHMENT_INTER_ITEM_YIELD_MS);
        }
      }
      const added = countRows() - before;
      if (added === 0) {
        console.log("[ScanQueue] All items already in queue");
      } else {
        console.log(`[ScanQueue] Added ${added} items`);
      }
      return added;
    } catch (error) {
      console.error("[ScanQueue] Failed to add items:", error);
      return 0;
    }
  }

  /**
   * Ambil chunk teratas TANPA menghapus (LIB-20: hapus sesudah sukses).
   * Pemanggil memproses chunk, lalu `removeMany` yang sukses dan
   * `retry` yang gagal.
   */
  static async peekChunk(limit: number): Promise<QueueItem[]> {
    if (limit <= 0) return [];
    await this.migrateLegacyQueue();
    try {
      const result = db.execute(
        `SELECT songId, uri, priority, level, addedAt, retryCount
         FROM enrichment_queue ${ORDER_SQL} LIMIT ?`,
        [limit],
      );
      return (result.rows?._array ?? []).map(rowToItem);
    } catch (error) {
      console.error("[ScanQueue] Failed to peek chunk:", error);
      return [];
    }
  }

  /**
   * Ambil dan hapus item pertama dari queue (FIFO dengan priority).
   * Dipertahankan untuk kompatibilitas — worker baru memakai
   * peekChunk + removeMany (hapus sesudah sukses).
   */
  static async shift(): Promise<QueueItem | null> {
    await this.migrateLegacyQueue();
    try {
      const chunk = await this.peekChunk(1);
      if (chunk.length === 0) return null;
      const item = chunk[0];
      db.execute("DELETE FROM enrichment_queue WHERE songId = ?", [
        item.songId,
      ]);
      return item;
    } catch (error) {
      console.error("[ScanQueue] Failed to shift:", error);
      return null;
    }
  }

  /**
   * Retry failed item — pindah ke akhir antrean (addedAt = sekarang,
   * dalam priority yang sama) dengan increment retry count.
   * addedAt baru WAJIB lebih besar dari semua addedAt yang ada
   * (MAX + 1): Date.now() saja tidak cukup — retry dalam milidetik
   * yang sama dengan add membuat addedAt seri, dan SQLite tidak
   * menjamin urutan antar nilai seri (item lama menang lewat rowid),
   * sehingga item gagal tidak benar-benar pindah ke akhir.
   * Returns false jika max retries reached (item di-drop = dihapus).
   */
  static async retry(item: QueueItem): Promise<boolean> {
    if (item.retryCount >= MAX_RETRIES) {
      console.warn(
        `[ScanQueue] Max retries reached for ${item.songId}, dropping`,
      );
      await this.remove(item.songId);
      return false;
    }
    await this.migrateLegacyQueue();
    try {
      const maxResult = db.execute(
        "SELECT MAX(addedAt) AS m FROM enrichment_queue",
      );
      const maxAddedAt = Number(maxResult.rows?._array?.[0]?.m) || 0;
      const newAddedAt = Math.max(Date.now(), maxAddedAt + 1);
      db.execute(
        `UPDATE enrichment_queue
         SET retryCount = retryCount + 1, addedAt = ?
         WHERE songId = ?`,
        [newAddedAt, item.songId],
      );
      console.log(
        `[ScanQueue] Retrying ${item.songId} (attempt ${item.retryCount + 1})`,
      );
      return true;
    } catch (error) {
      console.error("[ScanQueue] Failed to retry:", error);
      return false;
    }
  }

  /**
   * Remove specific item dari queue
   */
  static async remove(songId: string): Promise<void> {
    await this.migrateLegacyQueue();
    try {
      db.execute("DELETE FROM enrichment_queue WHERE songId = ?", [songId]);
    } catch (error) {
      console.error("[ScanQueue] Failed to remove:", error);
    }
  }

  /**
   * Hapus banyak item sekaligus (sukses satu chunk — LIB-20).
   * Dipanggil SESUDAH tulis DB commit, supaya gagal tulis tidak
   * menghilangkan antrean.
   */
  static async removeMany(songIds: string[]): Promise<void> {
    if (songIds.length === 0) return;
    await this.migrateLegacyQueue();
    try {
      for (let i = 0; i < songIds.length; i += 500) {
        const chunk = songIds.slice(i, i + 500);
        const placeholders = chunk.map(() => "?").join(", ");
        db.execute(
          `DELETE FROM enrichment_queue WHERE songId IN (${placeholders})`,
          chunk,
        );
      }
    } catch (error) {
      console.error("[ScanQueue] Failed to remove many:", error);
    }
  }

  /**
   * Clear entire queue
   */
  static async clear(): Promise<void> {
    await this.migrateLegacyQueue();
    try {
      db.execute("DELETE FROM enrichment_queue");
      console.log("[ScanQueue] Queue cleared");
    } catch (error) {
      console.error("[ScanQueue] Failed to clear:", error);
    }
  }

  /**
   * Get queue size — SELECT COUNT(*), tanpa mem-parse antrean.
   */
  static async getSize(): Promise<number> {
    await this.migrateLegacyQueue();
    return countRows();
  }

  /**
   * Peek at queue tanpa menghapus
   */
  static async peek(limit: number = 10): Promise<QueueItem[]> {
    return this.peekChunk(limit);
  }

  /**
   * Check if queue contains specific songId
   */
  static async contains(songId: string): Promise<boolean> {
    await this.migrateLegacyQueue();
    try {
      const result = db.execute(
        "SELECT 1 AS x FROM enrichment_queue WHERE songId = ? LIMIT 1",
        [songId],
      );
      return (result.rows?._array?.length ?? 0) > 0;
    } catch (error) {
      console.error("[ScanQueue] Failed to check queue:", error);
      return false;
    }
  }
}
