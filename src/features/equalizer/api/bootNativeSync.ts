// EQ-10/LY-6/LIB-14 — sinkronisasi boot EQ + efek ke native.
//
// Dipanggil `performInitialization` di `app/_layout.tsx` sesudah izin +
// `audioEngine.initialize()` + `initStore()`, SEBELUM `setAudioMode`.
// Urutan itu penting:
// - hydrate dulu: `equalizerStore.initialize()` membaca state tersimpan
//   (band, `isEQEnabled`, crossfade, gapless, koreksi headphone,
//   convolver, HRTF, ReplayGain). Dulu initialize dipicu timer 1 dtk
//   module-scope yang balapan dengan rehydrate persist — bila rehydrate
//   >1 dtk, EQ tersimpan tidak diterapkan (EQ-10).
// - engine dulu: `initialize()` meminta sesi audio ke native. Dulu
//   timer bisa jalan sebelum engine siap → sesi -1 → applyAll dilewati
//   dan `catch` mengunci `isInitialized=true` tanpa retry (LY-6).
//   `initialize()` kini TIDAK mengunci `isInitialized` bila sesi belum
//   ada, jadi percobaan di bawah bisa retry sekali sesudah jeda singkat.
// - sebelum setAudioMode: mode switch sendiri mendorong pengaturan DSP;
//   sinkronisasi di sini memastikan nilai tersimpan yang mendarat duluan
//   bukan nilai default.
//
// `initialize()` sendiri yang mendorong semuanya: bila EQ menyala,
// `applyAllEffectsToNative` mengirim EQ/bass/widener/reverb/HRTF/
// convolver/master gain (termasuk faktor RG); crossfade, gapless, dan
// koreksi headphone dipulihkan DI LUAR gate EQ (hidup di luar rantai
// 10-band). Bila EQ mati, tidak ada yang perlu didorong dari rantai DSP.
//
// Gagal sinkronisasi TIDAK boleh menggagalkan boot (dulu initialize
// jalan fire-and-forget dari timer) — galat hanya dicatat, boot lanjut.
import { whenHydrated } from "@/shared/utils/whenHydrated";
import { useEqualizerStore } from "../store/equalizerStore";
import { useLibraryStore } from "@/features/library/store/libraryStore";
import { useCrossfadeStore } from "@/features/crossfade/store/crossfadeStore";
import { useGaplessStore } from "@/features/gapless/store/gaplessStore";
import { useConvolverStore } from "@/features/convolver/store/convolverStore";
import { useHrtfStore } from "@/features/hrtf/store/hrtfStore";
import { useReplayGainStore } from "@/features/replaygain/store/replayGainStore";
import { useHeadphoneStore } from "@/features/headphone/store/headphoneStore";

/** Jeda sebelum retry `initialize()` bila sesi audio belum ada (LY-6). */
export const BOOT_NATIVE_SYNC_RETRY_DELAY_MS = 1000;

export async function bootNativeSync(): Promise<void> {
  try {
    // Hydrate: semua store yang dibaca initialize()/applyAll — tanpa
    // ini nilai yang didorong ke native adalah default store, bukan
    // yang tersimpan. Library ikut ditunggu: flag scan-nya dibaca
    // initial scan sesudah boot.
    await whenHydrated([
      useEqualizerStore,
      useLibraryStore,
      useCrossfadeStore,
      useGaplessStore,
      useConvolverStore,
      useHrtfStore,
      useReplayGainStore,
      useHeadphoneStore,
    ]);

    await useEqualizerStore.getState().initialize();

    // LY-6: initialize() tidak mengunci isInitialized bila sesi belum
    // ada — coba sekali lagi sesudah jeda singkat (engine mungkin baru
    // selesai sesaat sesudah percobaan pertama).
    if (!useEqualizerStore.getState().isInitialized) {
      console.warn(
        "[bootNativeSync] EQ belum ter-initialize (tanpa audio session) — retry sekali",
      );
      await new Promise((resolve) =>
        setTimeout(resolve, BOOT_NATIVE_SYNC_RETRY_DELAY_MS),
      );
      await useEqualizerStore.getState().initialize();
    }
  } catch (error) {
    // Non-fatal: EQ/efek tidak tersinkron boot ini, tapi app tetap boot.
    console.warn("[bootNativeSync] Sinkronisasi boot gagal:", error);
  }
}
