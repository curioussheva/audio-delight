// src/features/library/services/BackgroundScanTask.ts

import * as TaskManager from "expo-task-manager";
import * as BackgroundTask from "expo-background-task";
import * as Notifications from "expo-notifications";
import * as MediaLibrary from "expo-media-library";
const Platform = require("react-native").Platform;

import { ScanDiffEngine } from "./ScanDiffEngine";
import { MetadataEnricher } from "./MetadataEnricher"; // ✅ Import MetadataEnricher
import { useLibraryStore } from "../store/libraryStore";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { shouldAutoStartEnrichmentWorker } from "./autoEnrichingGuard";
import { whenHydrated } from "@/shared/utils/whenHydrated";

const TASK_NAME = "PRISTINE_BACKGROUND_SCAN";
const NOTIF_CHANNEL = "media-scanner";

// LIB-13 — batas waktu rehydrate persist di task latar: store dibaca
// dari AsyncStorage, dan di proses headless `getState()` masih
// mengembalikan nilai default bila tidak ditunggu — gerbang auto-scan
// bisa salah baca (default OFF → task meng-unregister diri padahal user
// menghidupkannya; log "[BackgroundTask] Auto-scan is DISABLED" saat
// setting ON adalah gejala race ini).
const REHYDRATE_TIMEOUT_MS = 10_000;
// LIB-13 — deadline eksekusi task latar: kerja dihentikan paksa via
// AbortSignal supaya task tidak menggantung melewati jendela background
// OS. Full diff ~1000 lagu biasanya selesai dalam hitungan detik;
// 120 dtk adalah pagar, bukan target.
const TASK_DEADLINE_MS = 120_000;

let isTaskRunning = false;

/**
 * DEFINISI TASK
 * Berjalan secara periodik di background Android
 */
TaskManager.defineTask(TASK_NAME, async () => {
  console.log("🔄 [BackgroundTask] Woke up...");

  // Guard 1: Jangan double run
  if (isTaskRunning) return BackgroundTask.BackgroundTaskResult.Success;

  // LIB-13 — deadline: AbortSignal diteruskan ke runMediaStoreDiff
  // (sudah menerima `signal`) dan dicek sebelum langkah lanjutan, supaya
  // task yang macet berhenti sendiri, bukan digantung OS. Timer
  // dibersihkan di finally di bawah.
  const abortController = new AbortController();
  const deadlineTimer = setTimeout(
    () => abortController.abort(),
    TASK_DEADLINE_MS,
  );

  isTaskRunning = true;

  try {
    // LIB-13: di proses headless, persist zustand BELUM ter-rehydrate
    // saat callback jalan — tunggu SEBELUM membaca gerbang auto-scan.
    // Timeout: bila storage lambat, lanjut dengan default + peringatan
    // (whenHydrated tidak pernah reject).
    await whenHydrated([useLibraryStore], REHYDRATE_TIMEOUT_MS);

    // Guard 2: Cek apakah user mengizinkan Auto Discovery di store
    // (scan-split: `isAutoScanEnabled` kini eksplisit gerbang idle —
    // resume quickDiff, autoScan, dan task ini).
    const { isAutoScanEnabled } = useLibraryStore.getState();
    if (!isAutoScanEnabled) {
      console.log(
        "[BackgroundTask] Auto-scan is DISABLED by user. Unregistering task...",
      );
      await BackgroundTask.unregisterTaskAsync(TASK_NAME).catch(() => {});
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const shouldProceed = await _checkConditions();
    if (!shouldProceed) return BackgroundTask.BackgroundTaskResult.Success;

    // 1. Jalankan Full Diff (signal: batal bila deadline tercapai —
    // query bridge yang sudah jalan tidak bisa dibatalkan, tapi diff /
    // tulis / hapus sesudahnya berhenti di checkpoint-nya).
    const result = await ScanDiffEngine.runMediaStoreDiff(
      undefined,
      abortController.signal,
    );

    if (result.newCount === 0 && result.deletedCount === 0) {
      console.log("[BackgroundTask] No changes detected.");
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    // Deadline tercapai di tengah diff: jangan antre/notifikasi atas
    // hasil yang mungkin setengah jalan — kembalikan Failed supaya OS
    // boleh menjadwalkan ulang.
    if (abortController.signal.aborted) {
      console.warn(
        "[BackgroundTask] Deadline tercapai sesudah diff — batal sebelum antre/notifikasi.",
      );
      return BackgroundTask.BackgroundTaskResult.Failed;
    }

    // 2. ✅ PENTING: Antrekan lagu baru untuk ekstraksi artwork/metadata
    if (result.newCount > 0 && result.newSongs && result.newSongs.length > 0) {
      console.log(
        `[BackgroundTask] Queuing ${result.newCount} new songs for artwork enrichment...`,
      );

      await MetadataEnricher.queueSongs(
        result.newSongs.map((s: any) => ({
          id: s.id,
          uri: s.uri,
          priority: 0,
          level: 2, // Level 2 untuk ekstraksi lengkap (termasuk artwork)
        })),
      );

      // Jalankan worker di background (jangan ditunggu/await agar task tidak timeout).
      // Auto Enriching: start OTOMATIS hanya bila toggle ON — task ini
      // sendiri sudah digerbang Auto Discovery di atas. OFF = lagu baru
      // tetap diantre (persisten) untuk aksi manual berikutnya.
      if (
        shouldAutoStartEnrichmentWorker({
          isAutoEnrichingEnabled:
            useLibraryStore.getState().isAutoEnrichingEnabled,
        })
      ) {
        MetadataEnricher.startBackgroundWorker(undefined, {
          isPlaying: () => usePlayerStore.getState().isPlaying,
        }).catch((err) => {
          console.warn(
            "[BackgroundTask] Background worker encountered an error:",
            err,
          );
        });
      } else {
        console.log(
          "[BackgroundTask] Auto Enriching OFF — worker tidak di-start, antrean menunggu aksi manual",
        );
      }
    }

    // 3. Beritahu user jika ada perubahan koleksi
    await _sendChangeNotification(result.newCount, result.deletedCount);

    console.log(
      `✅ [BackgroundTask] Success: +${result.newCount}, -${result.deletedCount}`,
    );
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (error) {
    console.error("[BackgroundTask] Task execution failed:", error);
    return BackgroundTask.BackgroundTaskResult.Failed;
  } finally {
    clearTimeout(deadlineTimer);
    isTaskRunning = false;
  }
});

// ── Public API ─────────────────────────────────────────────────
export const BackgroundScanTask = {
  /**
   * Mendaftarkan task ke Android System.
   *
   * Less aggressive (2026-11-18): interval default 240 menit (4 jam,
   * dulu 60). Koleksi musik berubah jarang; resume quickDiff sudah
   * menangkap perubahan saat app dibuka, jadi cadence background 4 jam
   * tetap menemukan lagu baru di hari yang sama dengan wakeup 4x lebih
   * jarang (8x dari 30 menit yang dipakai Settings sebelumnya).
   */
  async register(intervalMinutes = 240): Promise<boolean> {
    if (Platform.OS !== "android") return false;

    const { isAutoScanEnabled } = useLibraryStore.getState();
    if (!isAutoScanEnabled) {
      console.log(
        "[BackgroundTask] Skip registration: User disabled auto-scan.",
      );
      return false;
    }

    const { status: mediaPerm } = await MediaLibrary.requestPermissionsAsync();
    const { status: notifPerm } = await Notifications.requestPermissionsAsync();

    if (mediaPerm !== "granted") {
      console.warn("[BackgroundTask] Permission missing.");
      return false;
    }

    // N28: izin notifikasi dulu diminta tapi TIDAK PERNAH diperiksa —
    // register tetap sukses, toggle ON, tapi _sendChangeNotification
    // tidak akan pernah sampai ke user. Sekarang ditolak = register
    // gagal (false), supaya rollback di Settings jalan (toggle kembali
    // OFF + toast "Periksa izin media & notifikasi"). Alternatif yang
    // tidak diambil: tetap register tanpa notifikasi (scan tetap jalan,
    // hanya diam) — itu menyembunyikan bahwa hasil scan tidak akan
    // pernah diberitahukan.
    if (notifPerm !== "granted") {
      console.warn(
        "[BackgroundTask] Notification permission denied — register dibatalkan.",
      );
      return false;
    }

    await _setupNotificationChannel();

    try {
      await BackgroundTask.registerTaskAsync(TASK_NAME, {
        minimumInterval: intervalMinutes * 60,
      });
      console.log(`✅ [BackgroundTask] Registered (${intervalMinutes} min).`);
      return true;
    } catch (e) {
      console.warn("[BackgroundTask] Registration error:", e);
      return false;
    }
  },

  async unregister(): Promise<void> {
    try {
      await BackgroundTask.unregisterTaskAsync(TASK_NAME);
      console.log("🛑 [BackgroundTask] Unregistered.");
    } catch (e: any) {
      const msg = e?.message ?? "";
      if (
        msg.includes("not registered") ||
        msg.includes("not found") ||
        e?.code === "ERR_TASK_NOT_REGISTERED"
      ) {
        console.log("[BackgroundTask] Task was not registered, skipping.");
      } else {
        console.error("[BackgroundTask] Unregister failed:", e);
      }
    }
  },

  async isRegistered(): Promise<boolean> {
    try {
      return await TaskManager.isTaskRegisteredAsync(TASK_NAME);
    } catch {
      return false;
    }
  },
};

// ── Internal Helpers ───────────────────────────────────────────

async function _checkConditions(): Promise<boolean> {
  // Logic: pastikan baterai aman, dll (jika diperlukan)
  return true;
}

async function _setupNotificationChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(NOTIF_CHANNEL, {
    name: "Pristine Library Sync",
    importance: Notifications.AndroidImportance.LOW,
    showBadge: false,
  });
}

async function _sendChangeNotification(
  newCount: number,
  deletedCount: number,
): Promise<void> {
  const body = [
    newCount > 0 ? `${newCount} lagu baru ditemukan` : null,
    deletedCount > 0 ? `${deletedCount} lagu dihapus` : null,
  ]
    .filter(Boolean)
    .join(", ");

  if (!body) return;

  await Notifications.scheduleNotificationAsync({
    content: {
      title: "Library Diperbarui",
      body: body,
    },
    trigger: null,
  });
}
