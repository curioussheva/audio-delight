import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// =====================================================
// CATATAN: cerminan method-per-method dari
// android/app/src/main/java/com/pristineaudio/audio/NativePlaybackModule.kt
// (17 @ReactMethod). Spec ini JS-only — migrasi Kotlin-nya (implementasi
// generated spec) adalah langkah native terpisah.
//
// Yang SENGAJA tidak ada di sini (bukan @ReactMethod, jadi bukan bagian
// dari permukaan JS modul ini):
//   - setQueue — DIHAPUS (Opsi B, 2026-11-13); JS memakai
//     NativePlaybackService.setQueue. Yang live hanya setQueueFromService
//     (Kotlin-only).
//   - onNativeTrackEnded — callback JNI dari C++ (decoder EOF), bukan
//     React method; event-nya mengalir lewat PlaybackNativeBridge (di bawah).
//   - Semua *FromService (playFromService, pauseFromService, ...,
//     getCurrentTrackInfoFromService) — Kotlin-only, dipanggil service /
//     notifikasi / headset, bukan JS.
//   - getCurrentTrackInfo (array 5 string [title, artist, album,
//     artworkUri, durationMs]) — HANYA ada sebagai
//     getCurrentTrackInfoFromService (Kotlin-only); TIDAK terekspos ke JS
//     dari modul ini maupun dari NativePlaybackService. Butuh keputusan
//     di langkah migrasi bila JS membutuhkannya.
//
// Event native→JS (BUKAN bagian spec ini): PlaybackNativeBridge meng-emit
// lewat RCTDeviceEventEmitter global — onPlaybackTrackEnded (uri: string),
// onPlaybackTrackChanged ({uri, index}), onPlaybackStateChanged
// (isPlaying: boolean), onPlaybackRepeatShuffleChanged
// ({repeatMode: "off"|"track"|"all", shuffle}). JS mendengarkan lewat SATU
// NativeEventEmitter bersama di NativePlaybackService (playerStore.ts),
// BUKAN lewat modul ini — jadi spec ini sengaja TIDAK mendeklarasikan
// addListener/removeListeners (Kotlin modul ini juga tidak memilikinya;
// polanya ada di NativePlaybackService.kt:479-482 bila nanti dibutuhkan).
//
// Aturan tipe codegen (lihat NativeDSPModule.ts): signature hanya primitif
// (number/boolean/string), array primitif, dan Promise/objek sederhana.
// JANGAN pakai indexed-access, conditional, mapped, atau template literal
// type — tsc lolos tapi build gagal di
// `:app:generateCodegenSchemaFromJavaScript`.
// `./scripts/check_codegen_spec.py` memeriksa ini secara lokal.

export interface Spec extends TurboModule {
  // Transport — Promise<void> sesuai Kotlin (resolve null / reject kode).
  // play(): resolve bila nativePlay() true; reject "PLAY_FAILED" bila
  // false, "NATIVE_UNAVAILABLE" bila engine belum termuat.
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  // seek(): posisi ms (Double di Kotlin; native konversi toLong).
  seek(positionMs: number): void;
  next(): void;
  previous(): void;
  setShuffle(enabled: boolean): void;
  // setRepeatMode(): int native 0=off, 1=track, 2=all (string di event).
  setRepeatMode(mode: number): void;
  // 🔥 FIX (2026-11-10, P-M9): laju playback 0.5–2.0 (WSOLA time-stretch).
  // Double di Kotlin, native konversi toFloat.
  setPlaybackRate(rate: number): void;
  // 🔥 FASE R (2026-11-11): retune — rasio pitch 0.5–2.0 (phase vocoder).
  // 1.0 = A=440, 432/440 = A=432. Double di Kotlin, native konversi toFloat.
  setPitchRatio(ratio: number): void;

  // Query sinkron (isBlockingSynchronousMethod = true di Kotlin).
  getPosition(): number;
  // getStatus(): 1=PLAYING, 2=PAUSED, 0=IDLE/STOPPED.
  getStatus(): number;
  getQueue(): string[];
  getCurrentTrack(): string;
  // getCurrentIndex(): -1 kalau queue kosong.
  getCurrentIndex(): number;
  getQueueSize(): number;

  // jumpTo(): Promise karena memuat trek (menyentuh disk) dan bisa gagal;
  // reject "JUMP_FAILED" / "NATIVE_UNAVAILABLE".
  jumpTo(index: number): Promise<void>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativePlaybackModule');
