import NativeDSPModule from "@/features/equalizer/api/nativeInterface";
import { visualizerService } from "@/features/visualizer/services/VisualizerService";
import NativePlaybackService from "@/specs/NativePlaybackService";
import { ProcessingModeValue as NativeDSPModuleValue } from "@/specs/NativeDSPModule";
import { setDspSessionId } from "@/features/equalizer/api/dspSession";

interface AudioEngineConfig {
  minBufferMs?: number;
  maxBufferMs?: number;
  playBufferMs?: number;
}

const DEFAULT_CONFIG: Required<AudioEngineConfig> = {
  minBufferMs: 60,
  maxBufferMs: 120,
  playBufferMs: 1,
};

type RepeatModeType = "off" | "all" | "track";

const REPEAT_MODE_MAP: Record<RepeatModeType, number> = {
  off: 0,
  // 🔥 KOREKSI (2026-11-11, J-M1): peta ini TERBALIK sejak awal.
  // Enum C++ (playback/PlaybackTypes.h:18-22) = Off 0, One 1, All 2
  // (sama dengan konstanta Android REPEAT_MODE_ONE=1, ALL=2); peta lama
  // (all:1, track:2) membuat UI "Repeat All" → native One dan sebaliknya,
  // jadi auto-advance EOF terbalik. P-M5 (tombol Next) tidak kena — Next
  // pakai advanceManual() yang mode-independent — tapi EOF kena.
  all: 2,
  track: 1,
};

export class AudioEngine {
  private isInitialized = false;
  private sessionId: number | null = null;
  private config: Required<AudioEngineConfig>;

  constructor(config: AudioEngineConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;

    try {
      NativePlaybackService.startService();
      await this.refreshSessionId();
      this.isInitialized = true;
      console.log("💎 [AudioEngine] Custom Oboe Engine Ready");
    } catch (error) {
      console.error("❌ [AudioEngine] Setup Failed:", error);
      throw error;
    }
  }

  /**
   * Session ID yang dibuat saat initialize() (FIX B1, 2026-11-10).
   *
   * Dipakai playerStore supaya visualizer tahu sesi audio valid — sebelumnya
   * tidak ada yang menulis audioSessionId ke player store, jadi
   * visualizer.tsx + SpectrumAnalyzer selalu membaca null dan service tidak
   * pernah di-start. ID yang sama dipakai ulang (tanpa membuat session
   * baru), supaya tidak menambah session Android yang tidak terpakai.
   */
  public getSessionId(): number | null {
    return this.sessionId;
  }

  /**
   * Kirim mode pemrosesan ke native. LIVE - berlaku pada buffer berikutnya.
   *
   * Terpisah dari toggleExclusiveMode() dengan sengaja: exclusive itu syarat
   * JALUR (bypass mixer), sedangkan ini PEMROSESAN. Bit-perfect gagal
   * exclusive tetap harus berbunyi; yang hilang hanya klaimnya, bukan audionya.
   */
  setProcessingMode(mode: string): void {
    const value =
      mode === "bit-perfect"
        ? NativeDSPModuleValue.BitPerfect
        : mode === "immersive"
          ? NativeDSPModuleValue.Immersive
          : NativeDSPModuleValue.DSP;

    try {
      NativeDSPModule?.setProcessingMode?.(value);
      console.log(`🎛️ [AudioEngine] Mode pemrosesan -> ${mode} (${value})`);
    } catch (e) {
      console.warn("[AudioEngine] setProcessingMode gagal:", e);
    }
  }

  async toggleExclusiveMode(enabled: boolean): Promise<void> {
    // F3 (2026-11-16): log ini HANYA mencatat yang DIMINTA — AAudio bisa
    // menolak, dan kebenarannya ada di log verifikasi 💎 di bawah.
    // (Flag `isExclusive` dihapus di ronde yang sama: write-only, tidak
    // pernah dibaca.)
    console.log(`🚀 [AudioEngine] Exclusive Mode diminta: ${enabled ? "ON" : "OFF"}`);

    // 🔥 FIX (2026-10-06): nyalakan Oboe exclusive mode di native.
    //
    // Sebelumnya ini CUMA melepas DSP session Android (releaseAllFX). Itu
    // efek EQ/bass/virtualizer Android, TAPI stream Oboe tetap SharedMode —
    // sampel masih lewat AudioFlinger mixer yang menambah konversi + gain.
    // Bit-perfect tidak tercapai namanya saja.
    //
    // Chain native sudah lengkap dan teruji:
    //   NativeDSPModule.setExclusiveMode → JNI NativeDSPModule.cpp:166
    //   → EngineManager::setExclusiveMode() → stop stream
    //   → AudioEngine::start(exclusive=true) → AAudio Exclusive
    //
    // ⚠️ EngineManager::setExclusiveMode() stop+start stream. Kalau
    // dipanggil saat playback jalan ada jeda singkat. Panggil SEBELUM play
    // kalau bisa (dari setAudioMode, sebelum setQueue/play).
    //
    // ⚠️ AAudio bisa menolak exclusive (device / Android version). Oboe
    // otomatis fallback ke shared — gejala: bit-perfect "on" tapi mixer
    // tetap menyentuh sampel. Setelah panggil ini, cek
    // NativeDSPModule.isExclusiveModeActive() (→
    // AudioStreamController::isExclusive()) untuk tahu apakah benar-benar
    // exclusive. Rantai itu sudah lengkap sejak 2026-10-06 (WORKFLOW.md
    // Prioritas 2) dan dipakai log verifikasi di bawah.
    try {
      NativeDSPModule?.setExclusiveMode?.(enabled);
    } catch (e) {
      console.warn("[AudioEngine] setExclusiveMode gagal:", e);
    }

    // 🔥 VERIFIKASI: AAudio bisa menolak exclusive. Baca kembali status
    // aktual supaya log jujur — "ON" di UI tapi stream shared tidak ada
    // gunanya, user harus tahu bit-perfect tidak tercapai.
    try {
      const actuallyExclusive = NativeDSPModule?.isExclusiveModeActive?.();
      const rate = NativeDSPModule?.getActualSampleRate?.();
      console.log(
        `💎 [AudioEngine] Stream: exclusive=${actuallyExclusive ? "YA" : "TIDAK (fallback shared)"} rate=${rate}Hz`,
      );
    } catch (e) {
      console.warn("[AudioEngine] baca status stream gagal:", e);
    }

    if (enabled) {
      // VS-1/EQ-9: visualizer tidak bisa membaca data saat exclusive —
      // hentikan LEWAT SERVICE (suspend), bukan lewat bridge dari
      // engine. Dulu: releaseAllFX() + stopVisualizer() bridge di
      // belakang service — service tetap mengira native jalan
      // (isStarted=true, polling 20 Hz terus), dan start(sesiSama)
      // sesudahnya no-op sehingga visualizer mati sampai ganti sesi
      // (V-3). Keluar bit-perfect = resume otomatis via service.
      // releaseAllFX native (no-op) TIDAK lagi dipanggil dari JS;
      // penghapusannya di Kotlin dicatat sebagai siklus native
      // terpisah (bukan batch ini).
      visualizerService.suspend();
    } else {
      await visualizerService.resume();
    }
  }

  private async refreshSessionId(): Promise<number | null> {
    try {
      if (!NativeDSPModule?.createAudioSession) {
        console.warn("[AudioEngine] createAudioSession not available");
        return null;
      }
      const result = await NativeDSPModule.createAudioSession();
      const id = result?.sessionId ?? null;
      if (id && id > 0) {
        this.sessionId = id;
        // EQ-17: terbitkan token sesi untuk pushDsp — push efek kecil
        // tidak lagi mengalokasikan sesi sendiri per perubahan.
        setDspSessionId(id);
        return id;
      }
      return null;
    } catch (err) {
      console.warn("[AudioEngine] refreshSessionId failed:", err);
      return null;
    }
  }

  async seekTo(positionSeconds: number): Promise<void> {
    NativePlaybackService.seek(positionSeconds * 1000);
  }

  async setRepeatMode(mode: RepeatModeType): Promise<void> {
    const nativeMode = REPEAT_MODE_MAP[mode] ?? 0;
    NativePlaybackService.setRepeatMode(nativeMode);
  }

  async setPlaybackRate(rate: number): Promise<void> {
    // 🔥 FIX (2026-11-10, P-M9): kecepatan sekarang benar-benar diteruskan
    // ke native (WSOLA time-stretch di PlaybackController). Sebelumnya stub
    // console.log — UI 0.5x–2.0x adalah placebo.
    await NativePlaybackService.setPlaybackRate(rate);
  }

  async setPitchRatio(ratio: number): Promise<void> {
    // 🔥 FASE R (2026-11-11): retune — rasio pitch diteruskan ke native
    // (phase vocoder di PlaybackController). 1.0 = A=440 standar.
    await NativePlaybackService.setPitchRatio(ratio);
  }

  async getPlaybackState() {
    return {
      state: NativePlaybackService.getStatus(),
    };
  }

}

export const audioEngine = new AudioEngine();
 