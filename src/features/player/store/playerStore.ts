// src/features/player/store/playerStore.ts

import { create } from "zustand";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { audioEngine } from "@/features/player/api/engine";
import { Song } from "@/shared/types/audio";
import { LibraryScanner } from "@/features/library/api/scanner";
import {
  songLyricsToLines,
  loadLyricsForSong,
} from "@/features/library/services/lyricsSource";
import { db } from "@/shared/lib/sqlite";
import {
  flushListenedSeconds,
  notePlaybackPosition,
} from "@/features/stats/api/statsService";
import NativePlaybackService from "@/specs/NativePlaybackService";
import NativeDSPModule from "@/features/equalizer/api/nativeInterface";
// EQ-1/EQ-13: satu util throttle untuk semua jalur drag (Solfeggio).
import { createThrottledPusher } from "@/features/equalizer/api/throttledPusher";
import { applyReplayGainForSong } from "@/features/replaygain/apply";
import { visualizerService } from "@/features/visualizer/services/VisualizerService";
import { clampTuningCents } from "@/features/player/utils/tuning";
import { parseRepeatShuffleEvent } from "@/features/player/utils/repeatShuffle";
// [EVENT-LAG] diagnostik sementara (logcat #8) — lihat eventLag.ts.
import {
  noteNativeEventHandled,
  notePositionTick,
  notePositionTickSkipped,
  noteModeSwitch,
} from "@/features/player/api/eventLag";
import {
  DEFAULT_SOLFEGEGGIO_FREQ,
  DEFAULT_SOLFEGEGGIO_TEMPLATE_ID,
  OFF_TEMPLATE_ID,
  activeSolfeggioTemplateId,
  clampSolfeggioFreq,
  getSolfeggioTemplate,
} from "@/features/equalizer/api/solfeggioTemplates";
import {
  DEFAULT_BRAINWAVE_FREQ,
  DEFAULT_BRAINWAVE_INTENSITY,
  clampBrainwaveFreq,
  clampBrainwaveIntensity,
} from "@/features/equalizer/api/brainwaveBands";
import {
  findSongByUri,
  isPlayingFromStatus,
  shouldCorrectDuration,
  shouldRestartInsteadOfPrevious,
  uriMatches,
  validateQueueIndex,
} from "@/shared/utils/queueNavigation";
import { isHiRes } from "@/shared/utils/audioQuality";

export interface LyricLine {
  time: number;
  text: string;
}

export type RepeatMode = "off" | "all" | "track";

/**
 * Mode pemrosesan audio. Tiga mode, sesuai prinsip desain app.
 *
 * - `bit-perfect` : DSP dilewati sepenuhnya. bit-perfect HANYA tercapai kalau
 *                   syarat jalurnya terpenuhi (device langsung/exclusive,
 *                   dan laju file didukung). Kalau tidak, audio TETAP jalan -
 *                   hanya melewati mixer (status dilaporkan, tidak diblokir).
 * - `dsp`         : DSP chain aktif (EQ, bass boost, limiter, stereo width).
 * - `immersive`   : DSP + rantai immersive (solfeggio, harmonic, spatial,
 *                   brainwave).
 *
 * Pilihan mode TIDAK memblokir pemutaran: apa pun mode-nya, audio selalu
 * berbunyi. Mode hanya menentukan pemrosesan.
 */
export type AudioMode = "bit-perfect" | "dsp" | "immersive";

// AsyncStorage keys
const KEYS = {
  SPEED: "playback_speed",
  TUNING_CENTS: "tuning_cents",
  RESONANCE_INTENSITY: "resonance_intensity",
  SOLFEGGIO_FREQ: "solfeggio_freq",
  SOLFEGGIO_TEMPLATE: "solfeggio_template",
  BRAINWAVE_FREQ: "brainwave_freq",
  BRAINWAVE_INTENSITY: "brainwave_intensity",
  SOLFEGGIO_ENABLED: "solfeggio_enabled",
  MODE: "audio_mode_preference",
  LAST_SONG_ID: "last_song_id",
  LAST_QUEUE_IDS: "last_queue_ids",
  LAST_POSITION: "last_position",
} as const;

let _positionSaveTimer: ReturnType<typeof setTimeout> | null = null;
let _latestPos = 0;

// PS-1: satu token request playSong (latest-wins) menggantikan 3 lapis
// dedupe lama (Set in-flight + timer backstop 20 dtk + re-tap <1 dtk).
// Tiap panggilan mengambil token baru; panggilan lama yang kembali dari
// await memeriksa tokennya dan berhenti tanpa menyentuh state — jadi
// tap cepat / tap lagu lain di tengah setQueue tidak lagi menimpa state
// panggilan terbaru. Panggilan yang disalip mengembalikan `true`
// (seperti dedupe lama) supaya pemanggil tetap menavigasi ke Player.
let _playRequestToken = 0;

// JSLag setQueue (2026-12-04): antrean 4.000 item x 8 array menyeberang
// bridge tiap tap lagu, walau antreannya sama persis dengan tap
// sebelumnya (library yang sama) — [JSLag] 6.261 ms bertepatan
// setQueue(4000). Penanda ini mengingat referensi antrean terakhir
// yang BENAR-BENAR terkirim ke native; tap berikutnya pada antrean
// yang sama (shuffle mati, ukuran native cocok) cukup jumpTo indeks
// lagu, tanpa mengirim ulang 32 ribu string. Shuffle menyala tetap
// setQueue penuh: indeks jumpTo adalah posisi antrean AKTIF
// (teracak), bukan posisi asli lagu yang di-tap.
let _lastNativeQueueRef: Song[] | null = null;
let _lastNativeQueueSize = 0;
// Antrean terakhir yang id-nya sudah dipersist ke LAST_QUEUE_IDS —
// JSON.stringify ribuan id tidak perlu diulang untuk antrean sama.
let _lastPersistedQueueRef: Song[] | null = null;

// Payload setQueue dalam SATU pass: dulu filter + 7x map + findIndex
// (9x jalan atas antrean 4.000). Metadata/laju dipasangkan dengan
// uris yang sama sesudah filter lagu tanpa URI, supaya indeks tidak
// bergeser (B17-headless/B17-P-b).
function buildQueuePayload(queue: Song[], songId: string) {
  const uris: string[] = [];
  const queueRates: number[] = [];
  const queueTitles: string[] = [];
  const queueArtists: string[] = [];
  const queueAlbums: string[] = [];
  const queueArtworks: string[] = [];
  const queueDurationsMs: number[] = [];
  let tapIndex = 0;
  let tapFound = false;
  for (const song of queue) {
    if (!song.uri) continue;
    if (!tapFound && song.id === songId) {
      tapIndex = uris.length;
      tapFound = true;
    }
    uris.push(song.uri);
    queueRates.push(song.sampleRate ?? 0);
    queueTitles.push(song.title ?? "");
    queueArtists.push(song.artist ?? "");
    queueAlbums.push(song.album ?? "");
    queueArtworks.push(song.artwork ?? "");
    queueDurationsMs.push(Math.round((song.duration ?? 0) * 1000));
  }
  return {
    uris,
    queueRates,
    queueTitles,
    queueArtists,
    queueAlbums,
    queueArtworks,
    queueDurationsMs,
    tapIndex,
  };
}

// J1-3 fix 2 (Batch JS-1): coalesce sync pergantian trek. Satu navigasi
// bisa memicu handleTrackChanged dua kali berurutan — auto-advance native
// meng-emit onPlaybackTrackEnded DAN onPlaybackTrackChanged untuk advance
// yang sama (lihat onNativeTrackEnded di NativePlaybackModule.kt) — dan
// tanpa guard dua syncFromNative berjalan bersamaan (4 bridge call +
// updateMetadata masing-masing). Flag in-flight + pending memastikan
// paling banyak satu sync berjalan; pemicu yang datang saat sync berjalan
// tidak hilang, tapi dijalankan sekali setelahnya (bukan ditumpuk).
let _trackChangedSyncInFlight = false;
let _trackChangedSyncPending: string | null = null;
const savePositionThrottled = (position: number) => {
  _latestPos = position; // simpan nilai TERBARU, bukan yang pertama
  if (_positionSaveTimer) return;
  _positionSaveTimer = setTimeout(() => {
    AsyncStorage.setItem(KEYS.LAST_POSITION, _latestPos.toString()).catch(
      () => {},
    );
    _positionSaveTimer = null;
  }, 5000);
};

// ─────────────────────────────────────────────
// 🔥 PERF TELEMETRY HELPER
// Detect apakah native call sync/async + timing
// ─────────────────────────────────────────────
async function timedCall<T>(
  label: string,
  fn: () => T | Promise<T>,
): Promise<T> {
  const t0 = Date.now();
  try {
    const result = fn();
    const isPromise = result && typeof (result as any).then === "function";
    const final = isPromise ? await (result as Promise<T>) : (result as T);
    const ms = Date.now() - t0;
    console.log(`[PERF] ${label}: ${ms}ms (async=${!!isPromise})`);
    return final;
  } catch (e) {
    const ms = Date.now() - t0;
    console.error(`[PERF] ${label}: FAILED in ${ms}ms`, e);
    throw e;
  }
}

// ─────────────────────────────────────────────
// 🔥 SAFE FIRE-AND-FORGET
// Handle both sync (void) and async (Promise) native methods.
// ─────────────────────────────────────────────
function safeFireAndForget(fn: () => any, label: string): void {
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      (result as Promise<any>).catch((e: any) =>
        console.warn(`[Player] ${label} failed:`, e),
      );
    }
  } catch (e) {
    console.warn(`[Player] ${label} threw:`, e);
  }
}

export interface PlayerState {
  currentSong: Song | null;
  queue: Song[];
  isPlaying: boolean;
  position: number;
  duration: number;
  // Indeks trek aktif menurut NATIVE (posisi di queue AKTIF, sudah
  // memperhitungkan shuffle). -1 kalau belum diketahui.
  // Dipakai untuk indicator "sedang diputar" supaya cocok dengan urutan
  // yang benar-benar diputar native saat shuffle menyala.
  currentIndex: number;
  shuffle: boolean;
  repeat: RepeatMode;
  playbackSpeed: number;
  tuningCents: number;
  // Intensitas resonansi Solfeggio (0..1, default 0.5 = default native
  // ImmersiveStage). Satu nilai untuk resonansi + exciter + spatial.
  resonanceIntensity: number;
  // Off template: false mematikan resonator + harmonic exciter +
  // kedalaman spatial. Lebar stereo dan binaural tetap independen.
  solfeggioEnabled: boolean;
  // Frekuensi resonator Solfeggio (Hz, default 528 = default native).
  // Template yang dipilih user ("fokus", "tenang", …) atau "kustom" kalau
  // frekuensi/intensitas tidak lagi cocok dengan template mana pun.
  solfeggioFreq: number;
  solfeggioTemplateId: string;
  // Frekuensi denyut binaural (Hz, 0..40, default 0 = mati = default
  // native). 0 = tidak ada denyut; >0 = denyut aktif di mode Immersive
  // saja (tahap Brainwave di akhir rantai ImmersiveStage).
  brainwaveFreq: number;
  // Volume denyut binaural sendiri (0..1), terpisah dari resonansi.
  brainwaveIntensity: number;
  audioMode: AudioMode;
  lyrics: LyricLine[];
  sleepTimerEnd: number | null;
  playError: string | null;
  isMainPlayerOpen: boolean;
  isVisualizerOpen: boolean;
  isDrawerOpen: boolean;
  audioSessionId: number | null;

  initStore: () => Promise<void>;
  playSong: (song: Song, newQueue?: Song[]) => Promise<boolean>;
  skipToIndex: (index: number) => Promise<void>;
  playNext: () => Promise<void>;
  playPrevious: () => Promise<void>;
  // Baca ulang keadaan dari native: track aktif, indeks, status, posisi.
  // Dipakai setelah perintah navigasi supaya UI menampilkan apa yang
  // benar-benar dimuat native - termasuk perubahan dari tombol notification.
  syncFromNative: () => Promise<void>;
  // J1-3 fix 2: SATU corong penanganan pergantian trek dari semua jalur
  // (in-app next/prev/skip, event native track-changed, auto-advance
  // track-ended). Setiap jalur memanggil ini — bukan syncFromNative
  // langsung — supaya tidak ada jalur yang diam dan supaya pemicu ganda
  // untuk satu navigasi di-coalesce (lihat flag _trackChangedSync*).
  // syncFromNative sendiri tetap dipakai jalur lain (sync-on-wake,
  // playback-state) dan tetap idempotent (playCount dijaga guard id).
  handleTrackChanged: (source: string) => Promise<void>;
  setIsPlaying: (isPlaying: boolean) => Promise<void>;
  togglePlay: () => Promise<void>;
  seek: (pos: number) => Promise<void>;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  setPlaybackSpeed: (speed: number) => Promise<void>;
  setTuningCents: (cents: number) => Promise<void>;
  setResonanceIntensity: (intensity: number) => Promise<void>;
  setSolfeggioFreq: (freq: number) => Promise<void>;
  setSolfeggioTemplate: (id: string) => Promise<void>;
  setBrainwaveFreq: (freq: number) => Promise<void>;
  setBrainwaveIntensity: (intensity: number) => Promise<void>;
  setSolfeggioEnabled: (enabled: boolean) => Promise<void>;
  setAudioMode: (mode: AudioMode) => Promise<void>;
  setSleepTimer: (minutes: number | null) => void;
  setCurrentSong: (song: Song | null) => void;
  setQueue: (songs: Song[]) => void;
  setPosition: (position: number) => void;
  setDuration: (duration: number) => void;
  setLyrics: (lyrics: LyricLine[]) => void;
  clearPlayError: () => void;
  setMainPlayerOpen: (open: boolean) => void;
  setVisualizerOpen: (open: boolean) => void;
  setDrawerOpen: (open: boolean) => void;
  toggleMainPlayer: () => void;
  resetFloatingPlayerVisibility: () => void;
  setAudioSessionId: (id: number | null) => void;
  /** Tulis nilai Solfeggio yang tertunda ke AsyncStorage — dipanggil saat
      drag slider selesai (onSlidingComplete) dan sesudah pilih template. */
  persistSolfeggioNow: () => Promise<void>;
}

// P2 audit BitPerfect/Solfeggio 2026-11-20: slider Solfeggio dulu tanpa
// throttle + tulis AsyncStorage per tick drag — kelas masalah yang sama
// dengan setMasterGain (P1-9 clean-cozy). Pola yang sama: dorong native
// di-throttle 100 ms (leading + trailing, nilai akhir selalu terkirim),
// tulis storage ditunda sampai drag selesai (onSlidingComplete) atau
// sampai trailing fire.
//
// EQ-1/EQ-13: throttle ini kini instans `createThrottledPusher` (satu
// util untuk semua jalur drag) — tanpa gate (setter native sync void,
// tidak ada janji in-flight), merge PATCH per-field.
const SOLFEGGIO_NATIVE_THROTTLE_MS = 100;
// Nilai terakhir yang belum didorong ke native (per field).
type SolfeggioPush = {
  freq?: number;
  intensity?: number;
  brainwave?: number;
  brainwaveIntensity?: number;
  solfeggioEnabled?: boolean;
};
// Nilai terakhir yang belum ditulis ke AsyncStorage (per key).
let _solfeggioPendingPersist: {
  freq?: number;
  intensity?: number;
  templateId?: string;
  brainwave?: number;
  brainwaveIntensity?: number;
  solfeggioEnabled?: boolean;
} = {};

const flushSolfeggioPersist = async (): Promise<void> => {
  const pending = _solfeggioPendingPersist;
  _solfeggioPendingPersist = {};
  try {
    if (pending.freq !== undefined) {
      await AsyncStorage.setItem(KEYS.SOLFEGGIO_FREQ, pending.freq.toString());
    }
    if (pending.intensity !== undefined) {
      await AsyncStorage.setItem(
        KEYS.RESONANCE_INTENSITY,
        pending.intensity.toString(),
      );
    }
    if (pending.templateId !== undefined) {
      await AsyncStorage.setItem(KEYS.SOLFEGGIO_TEMPLATE, pending.templateId);
    }
    if (pending.brainwave !== undefined) {
      await AsyncStorage.setItem(
        KEYS.BRAINWAVE_FREQ,
        pending.brainwave.toString(),
      );
    }
    if (pending.brainwaveIntensity !== undefined) {
      await AsyncStorage.setItem(
        KEYS.BRAINWAVE_INTENSITY,
        pending.brainwaveIntensity.toString(),
      );
    }
    if (pending.solfeggioEnabled !== undefined) {
      await AsyncStorage.setItem(
        KEYS.SOLFEGGIO_ENABLED,
        pending.solfeggioEnabled ? "1" : "0",
      );
    }
  } catch (error) {
    console.error("[Player] flushSolfeggioPersist failed:", error);
  }
};

const solfeggioPusher = createThrottledPusher<SolfeggioPush, SolfeggioPush>({
  throttleMs: SOLFEGGIO_NATIVE_THROTTLE_MS,
  // Setter sync void — tidak ada janji in-flight, jadi gate Opsi 3
  // tidak pernah terpicu; matikan eksplisit supaya jelas.
  isGated: () => false,
  merge: (prev, next) => ({ ...prev, ...next }),
  send: (pending, source) => {
    // Sync void — rantai JNI lengkap; tidak ada Promise yang ditunggu.
    if (pending.freq !== undefined) {
      NativeDSPModule?.setSolfeggioFreq?.(pending.freq);
    }
    if (pending.intensity !== undefined) {
      NativeDSPModule?.setResonanceIntensity?.(pending.intensity);
    }
    if (pending.brainwave !== undefined) {
      NativeDSPModule?.setBrainwaveFreq?.(pending.brainwave);
    }
    if (pending.brainwaveIntensity !== undefined) {
      NativeDSPModule?.setBrainwaveIntensity?.(pending.brainwaveIntensity);
    }
    if (pending.solfeggioEnabled !== undefined) {
      NativeDSPModule?.setSolfeggioEnabled?.(pending.solfeggioEnabled);
    }
    // Trailing fire = drag sudah berhenti — tulis juga storage yang
    // tertunda, supaya nilai akhir tersimpan walau onSlidingComplete
    // tidak terpanggil (mis. pemanggil programatik). Leading fire tidak
    // menulis storage: storage hanya ditulis saat drag selesai.
    // (flush ikut persist — sama seperti trailing.)
    if (source === "trailing" || source === "flush") {
      // Idempotent dengan flush eksplisit — keduanya menulis nilai akhir
      // yang sama; yang kedua tidak menulis apa-apa (pending kosong).
      void flushSolfeggioPersist();
    }
  },
});

export const usePlayerStore = create<PlayerState>((set, get) => ({
  currentSong: null,
  queue: [],
  isPlaying: false,
  position: 0,
  duration: 0,
  currentIndex: -1,
  shuffle: false,
  repeat: "off",
  playbackSpeed: 1.0,
  tuningCents: 0,
  resonanceIntensity: 0.5,
  solfeggioEnabled: true,
  solfeggioFreq: DEFAULT_SOLFEGEGGIO_FREQ,
  solfeggioTemplateId: DEFAULT_SOLFEGEGGIO_TEMPLATE_ID,
  brainwaveFreq: DEFAULT_BRAINWAVE_FREQ,
  brainwaveIntensity: DEFAULT_BRAINWAVE_INTENSITY,
  audioMode: "dsp",
  lyrics: [],
  sleepTimerEnd: null,
  playError: null,
  isMainPlayerOpen: false,
  isVisualizerOpen: false,
  isDrawerOpen: false,
  audioSessionId: null,

  // ── Initialization ───────────────────────────────────────────────────────
  initStore: async () => {
    try {
      const [
        speed,
        tuningCents,
        resonanceIntensity,
        solfeggioFreqRaw,
        solfeggioTemplateRaw,
        brainwaveFreqRaw,
        brainwaveIntensityRaw,
        solfeggioEnabledRaw,
        mode,
        lastSongId,
        lastQueueIdsRaw,
        lastPositionRaw,
      ] = await Promise.all([
          AsyncStorage.getItem(KEYS.SPEED),
          AsyncStorage.getItem(KEYS.TUNING_CENTS),
          AsyncStorage.getItem(KEYS.RESONANCE_INTENSITY),
          AsyncStorage.getItem(KEYS.SOLFEGGIO_FREQ),
          AsyncStorage.getItem(KEYS.SOLFEGGIO_TEMPLATE),
          AsyncStorage.getItem(KEYS.BRAINWAVE_FREQ),
          AsyncStorage.getItem(KEYS.BRAINWAVE_INTENSITY),
          AsyncStorage.getItem(KEYS.SOLFEGGIO_ENABLED),
          AsyncStorage.getItem(KEYS.MODE),
          AsyncStorage.getItem(KEYS.LAST_SONG_ID),
          AsyncStorage.getItem(KEYS.LAST_QUEUE_IDS),
          AsyncStorage.getItem(KEYS.LAST_POSITION),
        ]);

      // Frekuensi + template Solfeggio tersimpan. Template tersimpan
      // dipakai hanya kalau masih cocok dengan frekuensi/intensitas
      // tersimpan; kalau tidak, diturunkan dari pasangan nilainya
      // (bisa jadi "kustom").
      const restoredIntensity = resonanceIntensity
        ? Math.min(1, Math.max(0, parseFloat(resonanceIntensity)))
        : 0.5;
      const restoredFreq = solfeggioFreqRaw
        ? clampSolfeggioFreq(parseFloat(solfeggioFreqRaw))
        : DEFAULT_SOLFEGEGGIO_FREQ;
      const restoredEnabled =
        solfeggioEnabledRaw !== null
          ? solfeggioEnabledRaw === "1"
          : solfeggioTemplateRaw !== OFF_TEMPLATE_ID;
      const restoredTemplate = !restoredEnabled
        ? OFF_TEMPLATE_ID
        : solfeggioTemplateRaw &&
            getSolfeggioTemplate(solfeggioTemplateRaw)?.freq === restoredFreq &&
            getSolfeggioTemplate(solfeggioTemplateRaw)?.intensity ===
              restoredIntensity
          ? solfeggioTemplateRaw
          : activeSolfeggioTemplateId(restoredFreq, restoredIntensity);
      // Denyut binaural tersimpan (0 = mati = default engine).
      const restoredBrainwave = brainwaveFreqRaw
        ? clampBrainwaveFreq(parseFloat(brainwaveFreqRaw))
        : DEFAULT_BRAINWAVE_FREQ;
      // Migrasi: sebelum slider terpisah, volume binaural mengikuti
      // resonanceIntensity. Kunci baru belum ada -> mulai dari nilai lama.
      const restoredBrainwaveIntensity = brainwaveIntensityRaw
        ? clampBrainwaveIntensity(parseFloat(brainwaveIntensityRaw))
        : restoredIntensity;

      set({
        ...(speed ? { playbackSpeed: parseFloat(speed) } : {}),
        ...(tuningCents ? { tuningCents: parseFloat(tuningCents) } : {}),
        ...(resonanceIntensity
          ? {
              resonanceIntensity: restoredIntensity,
            }
          : {}),
        ...(solfeggioFreqRaw ? { solfeggioFreq: restoredFreq } : {}),
        ...(solfeggioFreqRaw || solfeggioTemplateRaw
          ? { solfeggioTemplateId: restoredTemplate }
          : {}),
        ...(brainwaveFreqRaw ? { brainwaveFreq: restoredBrainwave } : {}),
        brainwaveIntensity: restoredBrainwaveIntensity,
        solfeggioEnabled: restoredEnabled,
        ...(mode ? { audioMode: mode as AudioMode } : {}),
      });

      const queueIds: string[] = lastQueueIdsRaw
        ? JSON.parse(lastQueueIdsRaw)
        : [];
      const lastPosition = lastPositionRaw ? parseFloat(lastPositionRaw) : 0;

      if (queueIds.length > 0 && lastSongId) {
        const restoredQueue = getSongsByIds(queueIds);
        if (restoredQueue.length > 0) {
          const currentSong =
            restoredQueue.find((s) => s.id === lastSongId) ?? restoredQueue[0];

          // 🟢 Restore state di React/Zustand.
          // Native queue TIDAK di-restore di sini (mahal + permission leak).
          // Akan di-restore lazy saat user tap play.
          set({
            queue: restoredQueue,
            currentSong,
            position: lastPosition,
            isPlaying: false,   // 🔥 Explicit: native tidak playing
          });

          console.log(
            `[Player] 🔄 Restored state: "${currentSong.title}", queue=${restoredQueue.length}, pos=${lastPosition}s`
          );
          console.log("[Player] ⚠️  Native queue empty — re-sync on play");
        }
      }
    } catch (e) {
      console.error("[Player] Failed to init PlayerStore:", e);
    }

    // 🔥 FIX #4: event native→JS untuk track-ended.
    //
    // Sebelumnya JS menebak-nebak: __trackEndWatcher polling tiap 1 detik,
    // deteksi "posisi stuck 3 detik" atau "pos >= dur - 500". Ini fragile:
    // kalau JS thread busy, deteksi telat; kalau duration salah, deteksi gagal.
    //
    // Sekarang C++ yang kasih tahu (DecoderWorker EOF callback →
    // NativePlaybackModule.onNativeTrackEnded → DeviceEventEmitter).
    // Polling __trackEndWatcher dihapus.

    // J1-6 (Batch JS-1): SATU NativeEventEmitter bersama untuk semua event
    // native→JS (dulu 4 emitter, satu per event — redundan, hanya boros
    // objek). Emitter dibuat sekali dan disimpan di globalThis; tiap
    // listener di bawah tetap dijaga guard singleton-nya sendiri supaya
    // initStore yang dipanggil ulang tidak double-subscribe. Perilaku
    // emit/listen tidak berubah — hanya konsolidasi emitter.
    if (!(globalThis as any).__nativePlayerEmitter) {
      const { NativeEventEmitter } = require("react-native");
      (globalThis as any).__nativePlayerEmitter = new NativeEventEmitter(
        NativePlaybackService,
      );
    }
    const nativeEmitter = (globalThis as any).__nativePlayerEmitter;

    if (!(globalThis as any).__nativeTrackEndListener) {
      const subscription = nativeEmitter.addListener(
        "onPlaybackTrackEnded",
          async (uri: string) => {
          // [EVENT-LAG] diagnostik sementara (logcat #8): t0 = saat event
          // TIBA di JS; finally mencatat kapan penanganannya selesai.
          const t0 = performance.now();
          try {
          console.log(`[Player] 🎵 native track-ended event: ${uri}`);
          const s = get();
          if (!s.currentSong) return;

          // Kalau URI yang berakhir = lagu yang sedang diputar JS, lanjut next.
          // Cek ini karena event bisa datang terlambat (user sudah skip manual).
          //
          // ⚠️ URI native bisa berbeda BENTUK dari currentSong.uri JS:
          // - JS mengirim content:// ke setQueue
          // - Kotlin me-resolve 5 trek pertama ke path cache
          //   (/data/.../cache/audio_<hash>.flac) sebelum kasih ke native
          // - trek deferred tetap content://
          // Jadi perbandingan string mentah gagal untuk trek yang sudah
          // di-resolve — padahal itu trek yang sedang diputar! Akibatnya
          // auto-advance UI tidak pernah jalan (audio native sudah next,
          // currentSong JS masih yang lama).
          const matches = uriMatches(s.currentSong.uri, uri);
          if (uri && s.currentSong.uri && !matches) {
            console.log(
              `[Player] 🎵 skip: uri event (${uri}) ≠ currentSong.uri (${s.currentSong.uri})`,
            );

            // 🔥 FIX (2026-10-06): jangan cuma skip — TETAP syncFromNative.
            //
            // Kenapa: kalau native sudah advance (auto-advance atau lock
            // screen next) tapi event sampai setelah JS update, atau kalau
            // native main trek yang berbeda (bug shuffle lama / queue
            // berubah), currentSong JS jadi TIDAK SAMA dengan yang sedang
            // dimainkan. UI nunjukin trek lama, speaker main trek baru —
            // itulah desync yang dikeluhkan.
            //
            // syncFromNative membaca current track native dan mengupdate
            // currentSong JS ke trek yang BENAR-BENAR diputar sekarang.
            // Kalau ternyata sama, tidak ada yang berubah (no-op). Kalau
            // beda, UI jadi benar. Idempoten dan aman dipanggil berulang.
            await get().handleTrackChanged("track-ended");
            return;
          }

          // 🔥 C++ sudah advance queue di EOF callback (TrackQueue::advance).
          // Jadi kita hanya perlu sync dari native — JANGAN panggil
          // NativePlaybackService.next() lagi (double-advance).
          await get().handleTrackChanged("track-ended");
          } finally {
            noteNativeEventHandled("track-ended", t0);
          }
        },
      );
      (globalThis as any).__nativeTrackEndListener = subscription;
      console.log("[Player] 🎵 Native track-ended listener registered");
    }

    // 🔥 FIX (2026-10-10): event native→JS untuk play/pause/seek/stop yang
    // dipicu dari notification / lock screen / bluetooth / media button.
    // Sebelumnya UI React hanya tahu lewat polling 500ms, jadi tombol UI
    // ketinggalan vs notifikasi.
    if (!(globalThis as any).__nativePlaybackStateListener) {
      const subscription = nativeEmitter.addListener(
        "onPlaybackStateChanged",
        async (isPlaying: boolean) => {
          // [EVENT-LAG] diagnostik sementara (logcat #8) — lihat listener
          // track-ended di atas: t0 = tiba, finally = selesai ditangani.
          const t0 = performance.now();
          try {
          console.log("[Player] ▶️ native playback-state event:", isPlaying);
          set({ isPlaying });

          // Sinkronkan juga posisi + trek supaya slider dan judul benar —
          // kalau seek dari notif, posisi UI harus ikut.
          await get().syncFromNative();
          } finally {
            noteNativeEventHandled("playback-state", t0);
          }
        },
      );
      (globalThis as any).__nativePlaybackStateListener = subscription;
      console.log("[Player] ▶️ Native playback-state listener registered");
    }

    // 🔥 FIX #4: event native→JS kalau user pencet next/prev di lock screen.
    // Native sudah ganti trek (PlaybackNativeBridge.next()), JS tinggal sync.
    if (!(globalThis as any).__nativeTrackChangedListener) {
      const subscription = nativeEmitter.addListener(
        "onPlaybackTrackChanged",
        async (payload: { uri: string; index: number }) => {
          // [EVENT-LAG] diagnostik sementara (logcat #8) — lihat listener
          // track-ended di atas: t0 = tiba, finally = selesai ditangani.
          const t0 = performance.now();
          try {
          // Payload selalu WritableMap {uri, index} dari
          // PlaybackNativeBridge.emitTrackChanged (B15-K-b); dulu
          // androidx Pair yang ditolak Arguments.fromJavaArgs.
          console.log("[Player] 🔀 native track-changed event:", payload);
          await get().handleTrackChanged("track-changed");
          } finally {
            noteNativeEventHandled("track-changed", t0);
          }
        },
      );
      (globalThis as any).__nativeTrackChangedListener = subscription;
      console.log("[Player] 🔀 Native track-changed listener registered");
    }

    // 🔥 FIX (Cleanup-4, 2026-11-15): event native→JS untuk repeat/shuffle
    // yang diubah dari lock screen / Android Auto (MediaSession callback
    // onSetRepeatMode/onSetShuffleMode → MediaSessionManager.update* →
    // PlaybackNativeBridge.emitRepeatShuffleChanged). Sebelumnya UI hanya
    // tahu lewat sync berikutnya — toggle di lock screen tidak tercermin
    // sampai track berganti. Listener HANYA set state (tanpa panggil balik
    // ke native), jadi tidak ada loop dengan jalur JS→native.
    if (!(globalThis as any).__nativeRepeatShuffleListener) {
      const subscription = nativeEmitter.addListener(
        "onPlaybackRepeatShuffleChanged",
        (payload: { repeatMode: string; shuffle: boolean }) => {
          // [EVENT-LAG] diagnostik sementara (logcat #8) — lihat listener
          // track-ended di atas: t0 = tiba, finally = selesai ditangani.
          const t0 = performance.now();
          try {
          // Payload selalu WritableMap {repeatMode, shuffle} dari
          // PlaybackNativeBridge.emitRepeatShuffleChanged; repeatMode
          // string "off"|"all"|"track" sesuai RepeatMode store.
          const parsed = parseRepeatShuffleEvent(payload);
          if (!parsed) {
            console.warn(
              "[Player] 🔁 native repeat/shuffle event tak valid, diabaikan:",
              payload,
            );
            return;
          }
          console.log("[Player] 🔁 native repeat/shuffle event:", parsed);
          set({ repeat: parsed.repeat, shuffle: parsed.shuffle });
          } finally {
            noteNativeEventHandled("repeat-shuffle", t0);
          }
        },
      );
      (globalThis as any).__nativeRepeatShuffleListener = subscription;
      console.log("[Player] 🔁 Native repeat/shuffle listener registered");
    }

    // J1-3 fix 1 (Batch JS-1): sync-on-wake. Jalur next() in-app dan
    // notifikasi tidak emit track-changed, jadi saat JS tidur/beku atau app
    // kembali dari background, UI bisa menampilkan lagu lama. Saat app kembali
    // aktif, baca ulang keadaan native (track, indeks, status, posisi) lewat
    // syncFromNative yang sudah ada — murah (hanya saat transisi foreground,
    // bukan polling).
    if (!(globalThis as any).__appStateSyncListener) {
      const { AppState } = require("react-native");
      const subscription = AppState.addEventListener(
        "change",
        (state: string) => {
          if (state === "active") {
            void get().syncFromNative();
          }
        },
      );
      (globalThis as any).__appStateSyncListener = subscription;
    }

    // 🔥 FIX: position+duration polling terpusat (bukan di hook useAudioPlayer)
    // Supaya slider progress bergerak walaupun hook unmount.
    if (!(globalThis as any).__positionWatcher) {
      let _posInFlight = false;
      let lastEmittedPos = -1; // 🔥 throttle untuk MediaSession sync
      // [EVENT-LAG] diagnostik sementara (logcat #8): tick terakhir —
      // celah antar tick = interval yang kelaparan (JS tidak sempat jalan).
      let _posLastTickAt = 0;
      (globalThis as any).__positionWatcher = setInterval(async () => {
        const tickStart = performance.now();
        const gapMs =
          _posLastTickAt === 0 ? 500 : tickStart - _posLastTickAt;
        _posLastTickAt = tickStart;
        if (_posInFlight) {
          notePositionTickSkipped(tickStart);
          return;
        }
        const s = get();
        if (!s.currentSong) return;

        // PS-6: watcher hanya bekerja saat bermain. Saat pause, lewati
        // getPosition/MediaSession/posisi — TAPI tetap perbarui jangkar
        // wall-clock statistik (delta 0 → tidak terakumulasi). Guard
        // mentah `if (!isPlaying) return;` sebelum notePlaybackPosition
        // akan membekukan jangkar: tick pertama pasca-resume melihat
        // wallDelta sebesar durasi pause, dan pause pendek (<2 dtk)
        // bocor over-count sampai ~2 dtk per siklus pause-resume.
        // (Save posisi + flush statistik + sync MediaSession saat pause
        // sudah ditangani setIsPlaying(false) — bukan tugas tick ini.)
        if (!s.isPlaying) {
          notePlaybackPosition(s.currentSong.id, get().position, get().duration);
          return;
        }

        _posInFlight = true;
        // -1 = getPosition gagal (catch diam-diam di bawah) — tetap dicatat.
        let awaitMs = -1;
        try {
          const awaitT0 = performance.now();
          const posMs = await NativePlaybackService.getPosition();
          awaitMs = performance.now() - awaitT0;
          const newPos = posMs / 1000;

          // Statistik (item 10): catat posisi untuk akumulasi detik
          // didengarkan (daily_listening) + penghitung putaran STAT-2
          // (ambang dengar min(30 dtk, 50% durasi)). Murah (beberapa
          // perbandingan per tick; tulis DB hanya tiap ≥30 dtk / saat
          // ambang tercapai) dan tidak pernah melempar — lihat
          // notePlaybackPosition.
          notePlaybackPosition(s.currentSong?.id ?? null, newPos, get().duration);

          // Sync posisi ke Zustand (throttle: hanya update kalau berubah >0.1s)
          if (Math.abs(newPos - get().position) > 0.1) {
            set({ position: newPos });
            savePositionThrottled(newPos);
          }

          // 🔥 FIX #2: sync posisi ke MediaSession supaya slider lock screen
          // ikut jalan. Throttle: hanya tiap ~1 detik (Math.floor) supaya
          // tidak spam bridge setiap 500ms dengan nilai yang berubah tipis.
          if (Math.floor(newPos) !== Math.floor(lastEmittedPos)) {
            lastEmittedPos = newPos;
            safeFireAndForget(
              () =>
                NativePlaybackService.updatePlaybackState(
                  get().isPlaying,
                  newPos * 1000,
                ),
              "updatePlaybackState(poll)",
            );
          }

          // Sync duration dari currentSong, TAPI koreksi kalau nilainya tidak
          // masuk akal. Sebelumnya hanya di-set kalau masih 0 (`curDur <= 0`),
          // jadi duration yang salah dari database (mis. hasil scan yang
          // gagal baca header) bertahan selamanya - progress bar mati dan
          // seek ke tengah lagu jadi tidak mungkin.
          const songDur = s.currentSong.duration ?? 0;
          if (shouldCorrectDuration(get().duration, songDur)) {
            set({ duration: songDur });
          }
        } catch {
          // silent
        } finally {
          _posInFlight = false;
          // [EVENT-LAG] diagnostik sementara (logcat #8): durasi await
          // getPosition + celah tick — lihat eventLag.ts.
          notePositionTick(awaitMs, gapMs);
        }
      }, 500);
      console.log("[Player] 📊 Position watcher started (500ms)");
    }

    // FIX B1 (2026-11-10): tulis audioSessionId ke store saat startup.
    //
    // Sebelumnya tidak ada yang pernah menulis field ini (setter ada tapi
    // nol pemanggil): satu-satunya penulis session ID,
    // useAudioPlayer.syncAudioSession, menulis ke EQUALIZER store — dan itu
    // pun hanya jalan 800 ms setelah play dari Search. Akibatnya
    // visualizer.tsx + SpectrumAnalyzer selalu membaca null dan service
    // tidak pernah di-start.
    //
    // ID-nya sudah dibuat di audioEngine.initialize() (jalan sebelum
    // initStore di _layout performInitialization), jadi di sini tinggal
    // diambil lewat getter — tanpa membuat session baru dan tanpa menyentuh
    // jalur FX equalizer.
    const bootSessionId = audioEngine.getSessionId();
    if (bootSessionId && bootSessionId > 0) {
      get().setAudioSessionId(bootSessionId);
    }
  },

  // ── Core Playback ────────────────────────────────────────────────────────
  playSong: async (song: Song, newQueue?: Song[]): Promise<boolean> => {
    const t0 = Date.now();

    if (!song?.id) {
      console.error("[Player] playSong: invalid song");
      set({ playError: "Invalid song" });
      return false;
    }

    // PS-1: ambil token request — panggilan terbaru menang (latest-wins).
    // Tidak ada lagi skip diam-diam untuk tap ganda: tap kedua untuk lagu
    // yang sama mengambil alih (token lebih baru); panggilan pertama
    // berhenti di cek token sesudah await. Tap ulang sesudah gagal pun
    // langsung jalan — tidak ada catatan 1 dtk yang harus dibersihkan.
    const myToken = ++_playRequestToken;
    const isStale = () => myToken !== _playRequestToken;

    // PS-1: tidak ada lagi finally pelepas dedupe — token yang
    // kedaluwarsa cukup membuat panggilan lama berhenti sendiri di cek
    // token; tidak ada state modul yang harus dibersihkan.
    const state = get();
    if (state.currentSong?.id === song.id && state.isPlaying) {
      console.log("[PERF] playSong: already playing same track, skip");
      return true;
    }

    let playableSong: Song = song.uri ? { ...song } : await recoverUri(song);

    // PS-1: panggilan lama yang disalip tap baru berhenti di sini —
    // jangan lanjut setQueue/play untuk lagu yang sudah ditinggal.
    if (isStale()) {
      console.log(
        `[Player] playSong superseded (after recoverUri): ${song.id}`,
      );
      return true;
    }

    console.log(`▶️ [Player] playSong: "${playableSong.title}"`);

    // B17-P-b (2026-11-15): rotasi DIHAPUS — antrean dikirim ASLI (urutan
    // file/library) + tapIndex sebagai startIndex ke native. Dulu queue
    // di-rotate supaya lagu yang di-tap selalu index 0 karena native
    // selalu reset ke 0; sekarang TrackQueue::setTracks(startIndex)
    // yang menaruh lagu yang di-tap di posisi aktif. LAST_QUEUE_IDS
    // di bawah otomatis tersimpan dalam urutan ASLI, dan restore
    // (initStore) + resume path mengandalkan itu.
    const targetQueue = newQueue ?? state.queue;
    if (targetQueue.length === 0) {
      set({ playError: "Queue is empty" });
      return false;
    }

    try {
      // ── 1. Payload antrean (satu pass) ─────────────────
      const tFilter0 = Date.now();
      const {
        uris,
        queueRates,
        queueTitles,
        queueArtists,
        queueAlbums,
        queueArtworks,
        queueDurationsMs,
        tapIndex,
      } = buildQueuePayload(targetQueue, playableSong.id);
      if (uris.length === 0) {
        set({ playError: "No valid URIs" });
        return false;
      }
      const tFilter = Date.now() - tFilter0;
      console.log(
        `[PERF] filter URIs: ${tFilter}ms (${uris.length}/${targetQueue.length} valid)`,
      );

      // ── 2. setQueue (dengan await!) ────────────────────
      // B17-P-b: tapIndex dari antrean yang sudah difilter (sama
      // dengan uris yang dikirim), supaya lagu tanpa URI tidak
      // menggeser indeks. Antrean yang sama persis dengan yang
      // terakhir terkirim + shuffle mati + ukuran native cocok =
      // cukup jumpTo (lihat _lastNativeQueueRef); jumpTo gagal ->
      // jatuh ke setQueue penuh, perilaku lama utuh.
      let reusedNativeQueue = false;
      if (
        !state.shuffle &&
        _lastNativeQueueRef === targetQueue &&
        _lastNativeQueueSize === uris.length
      ) {
        try {
          if (NativePlaybackService.getQueueSize() === uris.length) {
            await timedCall("jumpTo(sameQueue)", () =>
              NativePlaybackService.jumpTo(tapIndex),
            );
            reusedNativeQueue = true;
          }
        } catch (jumpErr) {
          console.warn(
            "[Player] jumpTo antrean sama gagal, setQueue penuh:",
            jumpErr,
          );
        }
      }
      if (!reusedNativeQueue) {
        await timedCall("setQueue", () =>
          NativePlaybackService.setQueue(
            uris,
            queueRates,
            tapIndex,
            queueTitles,
            queueArtists,
            queueAlbums,
            queueArtworks,
            queueDurationsMs,
          ),
        );
        _lastNativeQueueRef = targetQueue;
        _lastNativeQueueSize = uris.length;
      }

      // PS-1: disalip selama setQueue — antrean native sudah dikirim,
      // tapi jangan lanjut play()/state; panggilan baru akan setQueue
      // ulang dengan antreannya sendiri.
      if (isStale()) {
        console.log(
          `[Player] playSong superseded (after setQueue): ${song.id}`,
        );
        return true;
      }

      // Native me-reject kalau dekoder gagal membuka track (mis. content://
      // yang belum di-resolve). Kalau hasilnya diabaikan, UI menampilkan lagu
      // "sedang diputar" tanpa suara - ini pernah terjadi pada logcat
      // 2026-10-04 12:22, tiga kali berturut-turut.
      try {
        await timedCall("play", () => NativePlaybackService.play());
      } catch (playErr) {
        console.error(
          `[Player] playSong: native play() GAGAL untuk "${playableSong.title}"`,
          playErr,
        );
        // PS-1: error play() panggilan lama tidak boleh menimpa state
        // milik panggilan baru dengan lagu yang sudah ditinggal.
        if (isStale()) {
          console.log(
            `[Player] playSong superseded (play failed): ${song.id}`,
          );
          return true;
        }
        set({
          currentSong: playableSong,
          queue: targetQueue,
          isPlaying: false,
          position: 0,
          playError: "Gagal memutar lagu ini. Coba lagu lain.",
        });
        return false;
      }

      // PS-1: disalip selama play() — play() native sudah jalan untuk
      // lagu ini, tapi state/UI milik panggilan baru; berhenti di sini.
      if (isStale()) {
        console.log(
          `[Player] playSong superseded (after play): ${song.id}`,
        );
        return true;
      }

      // Visualizer arm (2026-11-20): persenjatai visualizer dari jalur
      // audio — session di-arm begitu native play() sukses, supaya
      // visualizer siap jalan bareng audio tanpa menunggu Player screen
      // mount + efek start (dugaan "missing start" csheva). Fire-and-
      // forget via safeFireAndForget: jangan blokir playback.
      // start() tanpa subscriber hanya mengantre session (pendingSessionId
      // di service); polling jalan begitu subscriber pertama mendaftar.
      // Sumber session id = store dulu (nilai yang sama dipakai komponen
      // UI untuk start — service dedupe session yang sama), fallback ke
      // engine untuk race init (store belum ditulis). Guard id invalid
      // di sini; dedupe sudah diurus service, jangan tambah guard ganda.
      safeFireAndForget(() => {
        const sessionId =
          get().audioSessionId ?? audioEngine.getSessionId();
        if (sessionId && sessionId > 0) {
          return visualizerService.start(sessionId);
        }
        return undefined;
      }, "armVisualizer");

      // ── 4. State update ────────────────────────────────
      // 🔥 RESTORE POSITION: kalau resume after restart
      const isResumeAfterRestart =
        state.currentSong?.id === playableSong.id && state.position > 0;

      const resumePosition = isResumeAfterRestart ? state.position : 0;

      // Statistik (item 10): tutup sesi dengar lagu lama sebelum
      // ganti — detiknya ditulis ke daily_listening, bukan hilang.
      // Lagu yang sama (resume after restart) tidak di-flush: itu
      // satu sesi yang sama, posisinya sudah tercatat.
      if (
        state.currentSong &&
        state.currentSong.id !== playableSong.id
      ) {
        flushListenedSeconds();
      }

      set({
        currentSong: playableSong,
        queue: targetQueue,
        isPlaying: true,
        position: resumePosition,
        playError: null,
        // L1: lirik dari DB bila ada (synced diutamakan, lalu polos);
        // kosong → FullLyricsView menampilkan "Instrumental or No
        // Lyrics Found" sampai lazy-load di bawah menemukan .lrc.
        lyrics: songLyricsToLines(playableSong),
      });

      // L1: bila DB belum punya lirik, coba .lrc berdampingan (lazy
      // backfill untuk library lama) — jangan blokir playback; hanya
      // terapkan bila lagu ini masih yang sedang diputar.
      safeFireAndForget(async () => {
        const loaded = await loadLyricsForSong(playableSong);
        if (loaded && get().currentSong?.id === playableSong.id) {
          get().setLyrics(loaded.lines);
        }
      }, "loadLyrics");

      // ReplayGain (2026-11-20): selesaikan tag lagu (DB -> cache ->
      // baca file, sekali per lagu). Dorongan gain efektif ke native
      // diurus langganan RG di equalizerStore (yang bereaksi pada
      // perubahan tag aktif) — playerStore tidak mendorong gain
      // sendiri. Fire-and-forget seperti lirik di atas — jangan blokir
      // playback. Bila RG mati, applyForSong tidak melakukan I/O apa pun.
      safeFireAndForget(async () => {
        await applyReplayGainForSong(playableSong);
      }, "replayGain");

      // 🔥 Seek ke restored position (setelah decoder siap)
      if (resumePosition > 0) {
        console.log(`[Player] 🔄 Resume from position: ${resumePosition}s`);
        setTimeout(async () => {
          // PS-1: seek restore milik panggilan lama — lagu sudah ganti,
          // jangan seek posisi lagu lama ke lagu baru.
          if (isStale()) return;
          // PS-2 langkah 1: posisi restore milik lagu ini — bila lagu
          // sudah ganti lewat jalur TANPA playSong (mis. Next/prev via
          // skipToIndex yang pindah indeks native langsung), token di
          // atas tidak kedaluwarsa, jadi cek id lagu yang sedang
          // diputar; beda id → jangan seek posisi lagu lama ke lagu baru.
          if (get().currentSong?.id !== playableSong.id) return;
          try {
            await NativePlaybackService.seek(resumePosition * 1000);
            console.log(`[Player] ✅ Seek to ${resumePosition}s done`);
          } catch (e) {
            console.warn("[Player] Restore seek failed:", e);
          }
        }, 500); // delay 500ms biar decoder siap
      }

      // 🔥 FIX: safe fire-and-forget (support sync & async native method)
      safeFireAndForget(
        () =>
          NativePlaybackService.updateMetadata(
            playableSong.title ?? "Unknown Title",
            playableSong.artist ?? "Unknown Artist",
            playableSong.album ?? "",
            (playableSong.duration ?? 0) * 1000,
            playableSong.artwork ?? null,
          ),
        "updateMetadata",
      );

      safeFireAndForget(
        () => NativePlaybackService.updatePlaybackState(true, 0),
        "updatePlaybackState",
      );

      // 🔥 MediaSession shuffle/repeat sync: kirim state awal supaya lock
      // screen langsung benar, tidak menunggu user toggle pertama.
      safeFireAndForget(
        () => NativePlaybackService.updateShuffleMode(get().shuffle),
        "updateShuffleMode(init)",
      );
      safeFireAndForget(
        () =>
          NativePlaybackService.updateRepeatMode(
            get().repeat === "off" ? 0 : get().repeat === "all" ? 2 : 1,
          ),
        "updateRepeatMode(init)",
      );

      AsyncStorage.setItem(KEYS.LAST_SONG_ID, playableSong.id).catch(
        () => {},
      );
      if (_lastPersistedQueueRef !== targetQueue) {
        _lastPersistedQueueRef = targetQueue;
        AsyncStorage.setItem(
          KEYS.LAST_QUEUE_IDS,
          JSON.stringify(targetQueue.map((s) => s.id)),
        ).catch(() => {});
      }
      AsyncStorage.setItem(KEYS.LAST_POSITION, "0").catch(() => {});

      // STAT-2: playCount + recent_plays TIDAK dicatat di sini lagi —
      // pencatatan pindah ke statsService (ambang dengar lewat watcher).

      const totalMs = Date.now() - t0;
      console.log(`[PERF] playSong TOTAL: ${totalMs}ms`);

      return true;
    } catch (error: any) {
      const totalMs = Date.now() - t0;
      console.error(`❌ [Player] playSong failed (${totalMs}ms):`, error);
      // PS-1: error panggilan lama tidak boleh menimpa playError/state
      // panggilan baru.
      if (isStale()) {
        console.log(`[Player] playSong superseded (error path): ${song.id}`);
        return true;
      }
      set({ playError: error?.message ?? "Playback failed" });
      return false;
    }
  },
 
  skipToIndex: async (index: number) => {
    // Pindah ke indeks NATIVE. Sebelumnya fungsi ini memanggil playSong(song)
    // yang menimpa queue native lewat setQueue - itu membuang indeks dan
    // urutan shuffle yang sudah dihitung native, dan membuat next/prev
    // berperilaku berbeda dari tombol di notification.
    // N26: getQueueSize() sync bisa melempar kalau bridge belum siap —
    // dulu di luar try, jadi lemparan itu keluar dari catch playNext
    // (fallback repeat-all) sebagai rejection tak tertangani (pemanggil:
    // swipe FloatingPlayer via runOnJS(playNext)()). Pola yang sama
    // dengan probe di setIsPlaying: tangkap di sini, tolak dengan
    // playError, jangan lempar.
    let queueSize: number;
    try {
      queueSize = NativePlaybackService.getQueueSize();
    } catch (e) {
      console.warn("[Player] skipToIndex: getQueueSize gagal:", e);
      set({ playError: "Tidak bisa pindah lagu." });
      return;
    }
    const valid = validateQueueIndex(index, queueSize);
    if (valid === null) {
      console.warn(
        `[Player] skipToIndex(${index}) ditolak: di luar jangkauan (queue=${queueSize})`,
      );
      return;
    }

    try {
      await NativePlaybackService.jumpTo(valid);
      await get().handleTrackChanged("skip-to-index");
    } catch (e) {
      console.error(`[Player] skipToIndex(${valid}) gagal:`, e);
      set({ playError: "Tidak bisa pindah lagu." });
    }
  },

  // J1-3 fix 2 (Batch JS-1): satu corong untuk SEMUA jalur pergantian
  // trek — in-app next/prev/skip, event native onPlaybackTrackChanged
  // (MediaSession), dan onPlaybackTrackEnded (auto-advance). Sebelumnya
  // tiap jalur memanggil syncFromNative langsung (atau tidak sama sekali —
  // silent-next: native next() in-app TIDAK meng-emit track-changed,
  // hanya onSkipToNext MediaSession dan auto-advance yang emit; lihat
  // NativePlaybackModule.next() vs MediaSessionManager.onSkipToNext).
  // Sekarang semua jalur navigasi memanggil fungsi ini, jadi tidak ada
  // lagi jalur yang diam.
  //
  // Cegah emit/sync ganda: native TIDAK meng-emit untuk next/prev in-app
  // (verifikasi di Kotlin), jadi jalur in-app tidak bisa double dengan
  // event native. Satu-satunya double yang nyata adalah auto-advance —
  // native meng-emit trackEnded DAN trackChanged untuk advance yang sama —
  // dan itu di-coalesce di sini: kalau sync sedang berjalan, pemicu kedua
  // hanya menandai pending dan dijalankan sekali setelahnya. syncFromNative
  // sendiri idempotent (playCount dijaga guard pergantian id), jadi
  // kalaupun dua sync tetap terjadi berurutan, tidak ada efek ganda.
  handleTrackChanged: async (source: string) => {
    if (_trackChangedSyncInFlight) {
      _trackChangedSyncPending = source;
      return;
    }
    _trackChangedSyncInFlight = true;
    try {
      await get().syncFromNative();
    } finally {
      _trackChangedSyncInFlight = false;
      if (_trackChangedSyncPending) {
        const pending = _trackChangedSyncPending;
        _trackChangedSyncPending = null;
        await get().handleTrackChanged(pending);
      }
    }
  },

  // Baca ulang keadaan sebenarnya dari native (track aktif, indeks, status).
  // Dipanggil setelah setiap perintah navigasi supaya UI menampilkan apa yang
  // benar-benar dimuat native - termasuk kalau yang mengubah adalah tombol
  // di notification / lock screen, yang tidak lewat store.
  syncFromNative: async () => {
    try {
      // Lagu sebelum sync — dipakai untuk mendeteksi pergantian trek
      // (lihat pencatatan playCount di bawah).
      const prevSong = get().currentSong;
      const [uri, index, status, posMs] = await Promise.all([
        NativePlaybackService.getCurrentTrack(),
        Promise.resolve(NativePlaybackService.getCurrentIndex()),
        NativePlaybackService.getStatus(),
        NativePlaybackService.getPosition(),
      ]);

      const patch: Partial<PlayerState> = {
        // Hanya PLAYING yang dianggap true. Memakai `status !== 0` membuat
        // PAUSED ikut dianggap playing - tombol jadi menampilkan "pause"
        // padahal audio berhenti.
        isPlaying: isPlayingFromStatus(status),
        position: posMs / 1000,
      };

      // Cocokkan track native dengan song di queue store lewat URI, bukan
      // indeks: saat shuffle aktif, indeks di store tidak sama dengan indeks
      // native, jadi mencocokkan lewat indeks menampilkan lagu yang salah.
      const song = findSongByUri(get().queue, uri);
      if (song) {
        patch.currentSong = song;
      } else if (uri) {
        // N13: native memutar trek yang TIDAK ADA di queue JS (mis. queue
        // diganti / library di-rescan) — jangan biarkan currentSong lama
        // dipakai untuk updateMetadata notifikasi + guard playCount di
        // bawah. Uri kosong sengaja TIDAK dibersihkan: native yang belum
        // siap mengembalikan "" (bukan bukti trek basi), dan membersihkan
        // saat itu akan menghapus lagu hasil restore.
        console.warn(
          "[Player] syncFromNative: trek native tidak ada di queue, bersihkan currentSong basi:",
          uri,
        );
        patch.currentSong = null;
      }

      // Indeks native juga disimpan supaya indicator "sedang diputar" di
      // daftar bisa mengikuti urutan native saat shuffle aktif. Native
      // sekarang melaporkan indeks di queue AKTIF (bukan urutan file).
      if (index >= 0) patch.currentIndex = index;

      set(patch);

      // Judul di notification harus ikut berubah setelah next/prev, kalau
      // tidak lock screen tetap menampilkan lagu lama.
      const cur = get().currentSong;

      // Trek berganti (auto-advance / next / prev dari notifikasi /
      // lock screen). STAT-2: playCount + recent_plays TIDAK lagi
      // dicatat di sini — pencatatan pindah ke statsService, dihitung
      // setelah ambang dengar lewat watcher posisi; di sini hanya tutup
      // sesi dengar lagu lama (jam), simpan LAST_SONG_ID, dan terapkan
      // ReplayGain lagu baru. Guard id berbeda mencegah kerja ganda
      // dari sync berulang lagu sama.
      if (cur && prevSong && cur.id !== prevSong.id) {
        // Statistik (item 10): tutup sesi dengar lagu lama (auto-advance
        // / next / prev dari notifikasi).
        flushListenedSeconds();
        AsyncStorage.setItem(KEYS.LAST_SONG_ID, cur.id).catch(() => {});
        // ReplayGain (2026-11-20): auto-advance / next / prev dari
        // notifikasi juga ganti lagu — terapkan tag lagu baru seperti di
        // playSong. Guard id di atas memastikan ini hanya jalan saat lagu
        // benar-benar berganti.
        safeFireAndForget(async () => {
          await applyReplayGainForSong(cur);
        }, "replayGain(sync)");
      }
      if (cur) {
        safeFireAndForget(
          () =>
            NativePlaybackService.updateMetadata(
              cur.title ?? "Unknown Title",
              cur.artist ?? "Unknown Artist",
              cur.album ?? "",
              (cur.duration ?? 0) * 1000,
              cur.artwork ?? null,
            ),
          "updateMetadata(sync)",
        );
      }
    } catch (e) {
      // Tidak fatal: polling berkala akan menyusulkan state berikutnya.
      console.warn("[Player] syncFromNative gagal:", e);
    }
  },

  playNext: async () => {
    const { queue, currentSong, repeat } = get();
    if (!queue.length || !currentSong) return;

    // Native sudah punya queue lengkap. Perintahkan native maju, lalu
    // sinkronkan UI dari native - jangan hitung indeks di sini.
    //
    // Bedanya penting saat shuffle/repeat aktif: urutan sebenarnya hanya
    // diketahui native, jadi menghitung indeks di JS (pola lama) bisa memuat
    // lagu yang berbeda dari yang ditampilkan.
    try {
      await NativePlaybackService.next();
      await get().handleTrackChanged("in-app-next");
    } catch (e) {
      console.error("[Player] playNext gagal:", e);
      // Fallback: hanya kalau native menolak (mis. akhir queue dengan
      // repeat=off) dan JS masih bisa menentukan berikutnya.
      if (repeat === "all") await get().skipToIndex(0);
    }
  },

  playPrevious: async () => {
    const { queue, currentSong, position } = get();
    if (!queue.length || !currentSong) return;

    // Perilaku standar player: kalau sudah lewat ambang, "previous" berarti
    // ulang lagu ini, bukan pindah ke lagu sebelumnya.
    if (shouldRestartInsteadOfPrevious(position)) {
      await get().seek(0);
      return;
    }

    try {
      await NativePlaybackService.previous();
      await get().handleTrackChanged("in-app-previous");
    } catch (e) {
      console.error("[Player] playPrevious gagal:", e);
    }
  },

  setIsPlaying: async (isPlaying: boolean) => {
    try {
      if (isPlaying) {
        // 🔥 FIX: setelah app restart, native queue KOSONG (restore dilakukan
        // lazy — lihat initStore baris ~199). Kalau user tap play sebelum
        // memutar trek apapun, native menolak: "queue_->current() null".
        //
        // Sebelumnya: play() gagal 212ms, UI reset ke isPlaying=false, user
        // harus tap dua kali. Sekarang: kalau native queue kosong tapi JS punya
        // currentSong, lakukan re-sync seperti playSong() — setQueue (URI
        // mentah langsung ke native; fd+AVIO, tanpa copy — opsi B
        // 2026-11-13) baru play.
        try {
          const nativeSize = NativePlaybackService.getQueueSize();
          if (nativeSize === 0) {
            const s = get();
            const song = s.currentSong;
            if (song?.uri) {
              console.log(
                "[Player] 🔁 Native queue kosong — re-sync sebelum play()",
              );
              const target = s.queue.length > 0 ? s.queue : [song];
              // Satu pass, metadata sejajar uris sesudah filter —
              // lihat buildQueuePayload. tapIndex = posisi lagu
              // resume di antrean terfilter (B17-P-b, tanpa rotasi).
              const payload = buildQueuePayload(target, song.id);
              const { uris, tapIndex: resumeIndex } = payload;
              if (uris.length > 0) {
                await timedCall("setQueue(resume)", () =>
                  NativePlaybackService.setQueue(
                    uris,
                    payload.queueRates,
                    resumeIndex,
                    payload.queueTitles,
                    payload.queueArtists,
                    payload.queueAlbums,
                    payload.queueArtworks,
                    payload.queueDurationsMs,
                  ),
                );
                _lastNativeQueueRef = target;
                _lastNativeQueueSize = uris.length;
                if (s.position > 0) {
                  // posisi restore: biarkan decoder siap dulu, baru seek
                  setTimeout(async () => {
                    // PS-2 langkah 1: posisi restore milik lagu yang
                    // di-resume — bila lagu sudah ganti dalam 500 ms
                    // (mis. Next/prev atau tap lagu lain), jangan seek
                    // posisi lagu lama ke lagu baru.
                    if (get().currentSong?.id !== song.id) return;
                    try {
                      await NativePlaybackService.seek(s.position * 1000);
                      console.log(
                        `[Player] ✅ resume seek ke ${s.position}s setelah re-sync`,
                      );
                    } catch (e) {
                      console.warn("[Player] resume seek gagal:", e);
                    }
                  }, 500);
                }
              }
            }
          }
        } catch (probeErr) {
          // getQueueSize sync bisa melempar kalau bridge belum siap — bukan
          // fatal, lanjut ke play() biasa.
          console.warn("[Player] probe queue size gagal:", probeErr);
        }

        // 🔥 FIX (2026-11-10, P-M9): terapkan kecepatan tersimpan ke native
        // sebelum play. initStore hanya me-restore speed ke Zustand; native
        // default 1.0 setelah app restart. Tanpa ini, speed 1.5x dari sesi
        // lalu tidak berlaku sampai user mengubahnya lagi di UI. Idempotent
        // (native mengabaikan laju yang sama) dan dibungkus try/catch supaya
        // kegagalan rate tidak menggagalkan play.
        try {
          const speed = get().playbackSpeed;
          if (speed && speed !== 1.0) {
            await audioEngine.setPlaybackRate(speed);
          }
        } catch (rateErr) {
          console.warn("[Player] terapkan playbackSpeed gagal:", rateErr);
        }

        // 🔥 FASE R (2026-11-11): terapkan tuning tersimpan ke native
        // sebelum play (pola yang sama dengan speed di atas).
        try {
          const cents = get().tuningCents;
          if (cents && cents !== 0) {
            await audioEngine.setPitchRatio(Math.pow(2, cents / 1200));
          }
        } catch (tuneErr) {
          console.warn("[Player] terapkan tuningCents gagal:", tuneErr);
        }

        // Intensitas resonansi Solfeggio tersimpan — terapkan sebelum play,
        // pola yang sama dengan tuning di atas (native default 0.5
        // setelah app restart).
        try {
          const intensity = get().resonanceIntensity;
          if (intensity !== 0.5) {
            NativeDSPModule?.setResonanceIntensity?.(intensity);
          }
        } catch (intensityErr) {
          console.warn(
            "[Player] terapkan resonanceIntensity gagal:",
            intensityErr,
          );
        }

        // Frekuensi resonator Solfeggio tersimpan — terapkan sebelum play,
        // pola yang sama (native default 528 Hz setelah app restart).
        try {
          const freq = get().solfeggioFreq;
          if (freq !== DEFAULT_SOLFEGEGGIO_FREQ) {
            NativeDSPModule?.setSolfeggioFreq?.(freq);
          }
        } catch (freqErr) {
          console.warn("[Player] terapkan solfeggioFreq gagal:", freqErr);
        }

        // Denyut binaural tersimpan — terapkan sebelum play, pola yang
        // sama (native default 0 = mati setelah app restart).
        try {
          const beat = get().brainwaveFreq;
          if (beat !== 0) {
            NativeDSPModule?.setBrainwaveFreq?.(beat);
          }
          const beatIntensity = get().brainwaveIntensity;
          if (beatIntensity !== DEFAULT_BRAINWAVE_INTENSITY) {
            NativeDSPModule?.setBrainwaveIntensity?.(beatIntensity);
          }
          if (!get().solfeggioEnabled) {
            NativeDSPModule?.setSolfeggioEnabled?.(false);
          }
        } catch (beatErr) {
          console.warn("[Player] terapkan brainwaveFreq gagal:", beatErr);
        }

        // Kalau native menolak (dekoder gagal), jangan tandai playing.
        try {
          await timedCall("play", () => NativePlaybackService.play());
        } catch (playErr) {
          console.error("[Player] setIsPlaying(true): native play() GAGAL", playErr);
          set({ isPlaying: false });
          return;
        }
      } else {
        await timedCall("pause", () => NativePlaybackService.pause());
      }
      set({ isPlaying });

      // Statistik (item 10): pause → tulis detik yang sudah didengarkan
      // (kalau tidak, detik sejak flush terakhir hilang saat app
      // dimatikan sebelum lagu berganti).
      if (!isPlaying) {
        flushListenedSeconds();
        // PS-3: simpan posisi saat pause supaya resume pasca-restart
        // tidak kembali ke 0 / posisi basi.
        AsyncStorage.setItem(KEYS.LAST_POSITION, String(get().position)).catch(
          () => {},
        );
      }

      // 🔥 FIX: sync playback state ke MediaSession (safe)
      const pos = get().position;
      safeFireAndForget(
        () => NativePlaybackService.updatePlaybackState(isPlaying, pos * 1000),
        "updatePlaybackState",
      );
    } catch (error) {
      console.error("[Player] setIsPlaying failed:", error);
    }
  },
 
  togglePlay: async () => get().setIsPlaying(!get().isPlaying),

  seek: async (pos: number) => {
    try {
      // Posisi optimistis: tampilkan posisi target SEBELUM native seek
      // selesai. Sebelumnya posisi baru di-set sesudah `await`, jadi
      // slider snap-back ke posisi lama selama seek berjalan (seek pernah
      // terukur ~3 detik di device) — itulah "slider terlambat".
      // Kalau seek native gagal, watcher 500ms mengoreksi dari posisi
      // native; kalau seek mendarat di keyframe, watcher juga mengoreksi.
      set({ position: pos });
      await timedCall("seek", () => NativePlaybackService.seek(pos * 1000));

      // 🔥 FIX #2: setelah seek, MediaSession harus tahu posisi baru.
      // Sebelumnya slider lock screen masih nunjukkin posisi lama sampai
      // user play/pause berikutnya.
      safeFireAndForget(
        () => NativePlaybackService.updatePlaybackState(get().isPlaying, pos * 1000),
        "updatePlaybackState(seek)",
      );
    } catch (error) {
      console.error("[Player] Seek failed:", error);
    }
  },

  toggleShuffle: () => {
    const next = !get().shuffle;
    set({ shuffle: next });
    // 🔥 FIX: kirim ke native (sebelumnya cuma update Zustand)
    safeFireAndForget(
      () => NativePlaybackService.setShuffle(next),
      "setShuffle",
    );
    // 🔥 FIX #3: sync ke MediaSession supaya lock screen ikut.
    safeFireAndForget(
      () => NativePlaybackService.updateShuffleMode(next),
      "updateShuffleMode",
    );
    console.log(`[Player] shuffle=${next} → native`);
  },

  toggleRepeat: () => {
    const map: Record<RepeatMode, RepeatMode> = {
      off: "all",
      all: "track",
      track: "off",
    };
    const next = map[get().repeat];
    set({ repeat: next });
    // 🔥 FIX: kirim ke native (0=off, 1=track, 2=all — enum C++
    // PlaybackTypes.h: Off 0, One 1, All 2; sama dengan konstanta Android).
    // KOREKSI 2026-11-11 (J-M1): peta lama (1=all, 2=track) TERBALIK.
    const nativeMode = next === "off" ? 0 : next === "all" ? 2 : 1;
    safeFireAndForget(
      () => NativePlaybackService.setRepeatMode(nativeMode),
      "setRepeatMode",
    );
    // 🔥 FIX #3: sync ke MediaSession supaya lock screen ikut.
    safeFireAndForget(
      () => NativePlaybackService.updateRepeatMode(nativeMode),
      "updateRepeatMode",
    );
    console.log(`[Player] repeat=${next} (native=${nativeMode})`);
  },

  setPlaybackSpeed: async (speed: number) => {
    try {
      set({ playbackSpeed: speed });
      await AsyncStorage.setItem(KEYS.SPEED, speed.toString());
      // 🔥 FIX (2026-11-10, P-M9): kecepatan sekarang benar-benar diteruskan
      // ke native (WSOLA time-stretch). Sebelumnya hanya disimpan — placebo.
      await audioEngine.setPlaybackRate(speed);
    } catch (error) {
      console.error("[Player] setPlaybackSpeed failed:", error);
    }
  },

  setTuningCents: async (cents: number) => {
    try {
      // ±100 sen = rasio 0.944–1.059 (jauh di dalam rentang native 0.5–2.0).
      const clamped = clampTuningCents(cents);
      set({ tuningCents: clamped });
      await AsyncStorage.setItem(KEYS.TUNING_CENTS, clamped.toString());
      // 🔥 FASE R (2026-11-11): retune — sen diubah ke rasio (2^(sen/1200))
      // dan diteruskan ke native (phase vocoder). 0 sen = A=440 standar;
      // -31.77 sen = A=432 (Verdi).
      await audioEngine.setPitchRatio(Math.pow(2, clamped / 1200));
    } catch (error) {
      console.error("[Player] setTuningCents failed:", error);
    }
  },

  // Intensitas resonansi Solfeggio (0..1). State store di-update langsung
  // tiap tick (UI responsif); dorong native di-throttle 100 ms dan tulis
  // AsyncStorage ditunda sampai drag selesai (P2 audit, pola
  // pushMasterGainThrottled) — dulu tiap tick = 2× setItem + 1× JNI.
  setResonanceIntensity: async (intensity: number) => {
    try {
      const clamped = Math.min(1, Math.max(0, intensity));
      set({ resonanceIntensity: clamped });
      // Intensitas berubah -> template aktif bisa jadi "kustom".
      // Saat Off, menggeser intensitas hanya menyiapkan nilai berikutnya;
      // tidak diam-diam menghidupkan resonansi.
      const templateId = get().solfeggioEnabled
        ? activeSolfeggioTemplateId(get().solfeggioFreq, clamped)
        : OFF_TEMPLATE_ID;
      set({ solfeggioTemplateId: templateId });
      _solfeggioPendingPersist.intensity = clamped;
      _solfeggioPendingPersist.templateId = templateId;
      solfeggioPusher.push({ intensity: clamped });
    } catch (error) {
      console.error("[Player] setResonanceIntensity failed:", error);
    }
  },

  // Frekuensi resonator Solfeggio (Hz). Pola setResonanceIntensity di
  // atas: state langsung, native di-throttle, storage tertunda.
  setSolfeggioFreq: async (freq: number) => {
    try {
      const clamped = clampSolfeggioFreq(freq);
      // Frekuensi manual adalah pilihan eksplisit untuk memakai
      // resonansi lagi, jadi keluar dari Off.
      set({ solfeggioFreq: clamped, solfeggioEnabled: true });
      const templateId = activeSolfeggioTemplateId(
        clamped,
        get().resonanceIntensity,
      );
      set({ solfeggioTemplateId: templateId });
      _solfeggioPendingPersist.freq = clamped;
      _solfeggioPendingPersist.templateId = templateId;
      _solfeggioPendingPersist.solfeggioEnabled = true;
      solfeggioPusher.push({ freq: clamped, solfeggioEnabled: true });
    } catch (error) {
      console.error("[Player] setSolfeggioFreq failed:", error);
    }
  },

  // Frekuensi denyut binaural (Hz, 0..40, 0 = mati). Pola
  // setResonanceIntensity: state langsung, native di-throttle — tapi ini
  // aksi ketuk diskrit (chip), bukan drag: tulis storage langsung seperti
  // setSolfeggioTemplate. Native menerima Hz denyut dan memetakan ke pita
  // (<4 Delta, <8 Theta, <13 Alpha, <30 Beta, sisanya Gamma); yang
  // dimainkan selalu salah satu dari 2.5/6/10/18/40 Hz, carrier tetap
  // 200 Hz, volume slider binaural sendiri.
  setBrainwaveFreq: async (freq: number) => {
    try {
      const clamped = clampBrainwaveFreq(freq);
      set({ brainwaveFreq: clamped });
      _solfeggioPendingPersist.brainwave = clamped;
      solfeggioPusher.push({ brainwave: clamped });
      // Aksi ketuk diskrit — tulis storage langsung, jangan tunggu drag
      // selesai (trailing fire idempotent: pending sudah kosong).
      await get().persistSolfeggioNow();
    } catch (error) {
      console.error("[Player] setBrainwaveFreq failed:", error);
    }
  },

  setBrainwaveIntensity: async (intensity: number) => {
    try {
      const clamped = clampBrainwaveIntensity(intensity);
      set({ brainwaveIntensity: clamped });
      _solfeggioPendingPersist.brainwaveIntensity = clamped;
      solfeggioPusher.push({ brainwaveIntensity: clamped });
    } catch (error) {
      console.error("[Player] setBrainwaveIntensity failed:", error);
    }
  },

  setSolfeggioEnabled: async (enabled: boolean) => {
    try {
      const templateId = enabled
        ? activeSolfeggioTemplateId(
            get().solfeggioFreq,
            get().resonanceIntensity,
          )
        : OFF_TEMPLATE_ID;
      set({ solfeggioEnabled: enabled, solfeggioTemplateId: templateId });
      _solfeggioPendingPersist.solfeggioEnabled = enabled;
      _solfeggioPendingPersist.templateId = templateId;
      solfeggioPusher.push({ solfeggioEnabled: enabled });
      await get().persistSolfeggioNow();
    } catch (error) {
      console.error("[Player] setSolfeggioEnabled failed:", error);
    }
  },

  // Tulis nilai Solfeggio yang tertunda ke AsyncStorage — dipanggil saat
  // drag slider selesai (onSlidingComplete) dan sesudah pilih template.
  persistSolfeggioNow: async () => {
    await flushSolfeggioPersist();
  },

  // Pilih template Solfeggio: atur frekuensi + intensitas template, live
  // ke native (lewat setSolfeggioFreq / setResonanceIntensity), lalu
  // simpan id template-nya. Template hanya titik awal — mengubah slider
  // atau frekuensi sesudahnya membuat template aktif jadi "kustom".
  setSolfeggioTemplate: async (id: string) => {
    try {
      if (id === OFF_TEMPLATE_ID) {
        await get().setSolfeggioEnabled(false);
        return;
      }
      const template = getSolfeggioTemplate(id);
      if (!template) {
        console.warn("[Player] setSolfeggioTemplate: id tak dikenal:", id);
        return;
      }
      await get().setSolfeggioFreq(template.freq);
      await get().setResonanceIntensity(template.intensity);
      set({ solfeggioEnabled: true, solfeggioTemplateId: template.id });
      _solfeggioPendingPersist.solfeggioEnabled = true;
      // Pilih template = aksi diskrit (ketuk), bukan drag — tulis
      // storage langsung, jangan tunggu drag selesai.
      _solfeggioPendingPersist.templateId = template.id;
      await get().persistSolfeggioNow();
    } catch (error) {
      console.error("[Player] setSolfeggioTemplate failed:", error);
    }
  },

  /**
   * Ganti mode pemrosesan.
   *
   * Dua jalur yang berbeda sifatnya — jangan samakan:
   *  - `setProcessingMode` (DSP <-> Immersive): LIVE, berlaku pada buffer
   *    berikutnya, tanpa restart stream.
   *  - `toggleExclusiveMode` (keluar/masuk bit-perfect): REOPEN stream
   *    (stop + start ulang) + reload track, jadi ada jeda — bukan live.
   *
   * Dua hal yang dikirim ke native, dan keduanya terpisah:
   *
   *  1. `setProcessingMode` - mode PEMROSESAN (bit-perfect/dsp/immersive).
   *     Dibaca per-buffer dari atomic, jadi efeknya pada frame berikutnya.
   *
   *  2. `toggleExclusiveMode` - hanya untuk bit-perfect. Ini syarat JALUR
   *     (bypass mixer), bukan pemrosesan. Gagal di sini TIDAK memblokir audio:
   *     stream tetap jalan lewat shared mode dan statusnya dilaporkan UI.
   *
   * Mode immersive/dsp tidak menyentuh exclusive - membiarkannya menyala saat
   * pindah dari bit-perfect akan salah, dan mematikan paksa akan membuang
   * pilihan user tanpa alasan.
   */
  setAudioMode: async (mode: AudioMode) => {
    const previous = get().audioMode;

    set({ audioMode: mode });
    await AsyncStorage.setItem(KEYS.MODE, mode);

    // Pemrosesan: berlaku untuk ketiga mode.
    audioEngine.setProcessingMode(mode);

    // Denyut binaural hanya hidup di rantai Immersive — tapi nilai
    // native-nya (AudioState) bertahan melewati ganti mode. Keluar dari
    // immersive: reset native ke 0 supaya tidak ada denyut basi yang
    // tertinggal; preferensi tersimpan di store tetap dipertahankan.
    // Masuk immersive: dorong lagi nilai tersimpan supaya denyut lanjut.
    if (previous === "immersive" && mode !== "immersive") {
      NativeDSPModule?.setBrainwaveFreq?.(0);
    } else if (mode === "immersive" && previous !== "immersive") {
      const beat = get().brainwaveFreq;
      if (beat !== 0) {
        NativeDSPModule?.setBrainwaveFreq?.(beat);
      }
      NativeDSPModule?.setBrainwaveIntensity?.(get().brainwaveIntensity);
      NativeDSPModule?.setSolfeggioEnabled?.(get().solfeggioEnabled);
    }

    // Jalur: hanya relevan untuk bit-perfect.
    //
    // Menyalakan exclusive saat MASUK bit-perfect, dan mematikannya saat
    // KELUAR - membiarkannya menyala saat pindah ke DSP/Immersive akan
    // membuang kesempatan memakai mixer (yang justru aman untuk DSP), dan
    // membiarkannya mati tidak apa-apa. Tapi kalau sebelumnya bukan
    // bit-perfect, tidak ada yang perlu dimatikan.
    if (mode === "bit-perfect") {
      await audioEngine.toggleExclusiveMode(true);
    } else if (previous === "bit-perfect") {
      await audioEngine.toggleExclusiveMode(false);
    }

    // [DIAG] mode-switch — DIAGNOSTIK SEMENTARA (bug 01:24, 2026-11-20):
    // satu baris per ganti mode (tes penentu yang disetujui csheva).
    // toggleExclusiveMode stop+start stream, jadi restartExpected =
    // exclusiveToggled. Restart yang BENAR-BENAR terjadi dibaca dari
    // `AudioStreamController open:`; mode yang diterapkan pipeline dari
    // `[MODE-DIAG] noteMode` (AudioPipeline.cpp).
    noteModeSwitch(
      previous,
      mode,
      mode === "bit-perfect" || previous === "bit-perfect",
    );
  },

  setSleepTimer: (minutes: number | null) => {
    if (minutes === null) {
      set({ sleepTimerEnd: null });
      return;
    }
    const endTime = Date.now() + minutes * 60_000;
    set({ sleepTimerEnd: endTime });

    setTimeout(() => {
      if (get().sleepTimerEnd === endTime) {
        get().setIsPlaying(false);
        set({ sleepTimerEnd: null });
      }
    }, minutes * 60_000);
  },

  setCurrentSong: (song) => set({ currentSong: song }),
  setQueue: (songs) => set({ queue: songs }),
  setPosition: (position) => {
    set({ position });
    savePositionThrottled(position);
  },
  setDuration: (duration) => set({ duration }),
  setLyrics: (lyrics) => set({ lyrics }),
  clearPlayError: () => set({ playError: null }),
  setMainPlayerOpen: (open) => set({ isMainPlayerOpen: open }),
  setVisualizerOpen: (open) => set({ isVisualizerOpen: open }),
  setDrawerOpen: (open) => set({ isDrawerOpen: open }),
  toggleMainPlayer: () => set((s) => ({ isMainPlayerOpen: !s.isMainPlayerOpen })),
  resetFloatingPlayerVisibility: () =>
    set({
      isMainPlayerOpen: false,
      isVisualizerOpen: false,
      isDrawerOpen: false,
    }),

  setAudioSessionId: (id: number | null) => {
    set({ audioSessionId: id });
    console.log(`[PlayerStore] Audio Session ID updated → ${id}`);
  },
}));

// ─────────────────────────────────────────────
// Helper Functions
// ─────────────────────────────────────────────
const getSongsByIds = (ids: string[]): Song[] => {
  if (!ids.length) return [];
  try {
    // PS-4: SQLite tidak menjamin urutan baris `WHERE id IN (...)` sama
    // dengan urutan `ids` — antrean restore jadi acak setelah restart.
    // Kembalikan urutan `ids` via Map, dan chunk 500 id per query supaya
    // antrean besar tidak meledakkan jumlah placeholder sekali jalan.
    const CHUNK_SIZE = 500;
    const rows: any[] = [];
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const part = ids.slice(i, i + CHUNK_SIZE);
      const placeholders = part.map(() => "?").join(", ");
      const result = db.execute(
        `SELECT * FROM songs WHERE id IN (${placeholders})`,
        part,
      );
      rows.push(...(result.rows?._array ?? []));
    }
    const byId = new Map<string, any>(
      rows.map((row: any) => [String(row.id), row]),
    );
    const orderedRows = ids
      .map((id) => byId.get(id))
      .filter((row): row is any => row !== undefined);

    return orderedRows.map(
      (row: any) =>
        ({
          id: String(row.id || ""),
          uri: row.uri || "",
          title: row.title || "Unknown Title",
          artist: row.artist || "Unknown Artist",
          album: row.album || "Unknown Album",
          duration: Number(row.duration || 0),
          artwork: row.artwork || undefined,
          genre: row.genre,
          folder: row.folder,
          filename: row.filename,
          codec: row.codec || undefined,
          sampleRate: Number(row.sampleRate) || undefined,
          bitDepth: Number(row.bitDepth) || undefined,
          bitrate: Number(row.bitrate) || undefined,
          isHiRes: isHiRes(row),
          // ReplayGain (2026-11-20): restore antrean ikut membawa tag.
          replaygainTrackGainDb:
            row.replaygain_track_gain ?? undefined,
          replaygainAlbumGainDb:
            row.replaygain_album_gain ?? undefined,
          replaygainTrackPeak: row.replaygain_track_peak ?? undefined,
          replaygainAlbumPeak: row.replaygain_album_peak ?? undefined,
        }) as Song,
    );
  } catch (e) {
    console.warn("[Player] getSongsByIds failed:", e);
    return [];
  }
};

const recoverUri = async (song: Song): Promise<Song> => {
  try {
    const freshSong = await LibraryScanner.getSongById(song.id);
    if (freshSong?.uri) return { ...freshSong };
  } catch (e) {
    console.error("[Player] URI recovery failed:", e);
  }
  return { ...song, uri: `content://media/external/audio/media/${song.id}` };
}; 