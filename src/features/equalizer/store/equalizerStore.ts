// src/features/equalizer/store/equalizerStore.ts

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
const Platform = require("react-native").Platform;
import { EqualizerStore, Preset, EqualizerBand } from "@/features/equalizer/types";
import { ALL_PRESETS, makeBands } from "../constants/presets";
import { NativeDSPModule } from "@/features/equalizer/api/nativeInterface";
import { useHrtfStore } from "@/features/hrtf/store/hrtfStore";
import {
  useConvolverStore,
  resetConvolverIrLoaded,
} from "@/features/convolver/store/convolverStore";
import { useCrossfadeStore } from "@/features/crossfade/store/crossfadeStore";
import { useGaplessStore } from "@/features/gapless/store/gaplessStore";
import { useHeadphoneStore } from "@/features/headphone/store/headphoneStore";
import { getEffectiveMasterGain, useReplayGainStore } from "@/features/replaygain/store/replayGainStore";
// [BRIDGE-PROBE] diagnostik sementara (logcat #8) — lihat bridgeProbe.ts.
import { noteBridgeProbeApply } from "@/features/player/api/bridgeProbe";
// [DRAG-DIAG] diagnostik sementara (logcat #8) — lihat dragDiag.ts.
import {
  noteThrottleTick,
  noteSetterStart,
  noteSetterEnd,
} from "@/features/equalizer/api/dragDiag";
// (logcat #9) throttle + fire-and-forget untuk tiga setter drag —
// lihat effectPusher.ts.
import { createEffectPusher } from "@/features/equalizer/api/effectPusher";
// EQ-1/EQ-13: satu util throttle untuk semua jalur drag.
import { createThrottledPusher } from "@/features/equalizer/api/throttledPusher";
import { setDspSessionId } from "@/features/equalizer/api/dspSession";

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

// (B14-M-H2, 2026-11-14): rentang gain band UI adalah ±10 dB sejak
// d413d438. Preset bawaan aman (maks ±6), tapi custom preset yang
// disimpan sebelumnya bisa membawa ±12 — dan native mengizinkan sampai
// ±24. Clamp di semua titik baca (applyPreset, rehydrate, pengiriman ke
// native) supaya preset lama tidak berbunyi ±12 sementara fader berskala
// ±10 (thumb bisa render di luar trek).
const BAND_GAIN_MIN = -10;
const BAND_GAIN_MAX = 10;
const clampBandGain = (g: number): number =>
  Math.min(
    BAND_GAIN_MAX,
    Math.max(BAND_GAIN_MIN, Number.isFinite(g) ? g : 0),
  );
const clampPresetBands = (bands: any[]): any[] =>
  bands.map((b) => ({ ...b, gain: clampBandGain(b?.gain ?? 0) }));

// Master gain sebagai preamp skala dB (2026-11-19): slider −12..+12 dB
// simetris (0 dB = netral, tengah slider), konvensi preamp umum
// (Poweramp ±12 dB). Prinsip csheva: "ear as judge, setelan flexible
// buat pro" — +12 dB di lagu keras akan memaksa limiter (ambang 0,98)
// kerja terus-menerus; itu diterima (telinga yang menilai). Lantai
// −12 dB = 0,25×, BUKAN senyap — slider kehilangan fungsi mute
// (mute lewat volume).
// Kontrak ke native TIDAK berubah: store + native tetap LINEAR —
// konversi dB↔linear hanya di batas UI (equalizer.tsx). Nilai linear
// dikirim ke native, dicatat di log [DSP] Applied (gain=), dan
// dipersist persis seperti sebelumnya. Dipilih DI DALAM clamp native
// AudioState (0..4, fallback 1.0). BUKAN bagian profil preset: preset
// menyimpan kurva + bass/widener/reverb (D1), tapi gain adalah level
// output global — preset tidak boleh menarik volume.
export const MASTER_GAIN_DB_MIN = -12;
export const MASTER_GAIN_DB_MAX = 12;
export const MASTER_GAIN_DB_DEFAULT = 0;
// Offset domain slider 0..24 -> dB −12..+12 (VerticalSlider hanya
// mendukung min 0; lihat equalizer.tsx).
export const MASTER_GAIN_DB_OFFSET = 12;
export const MASTER_GAIN_DB_RANGE = 24;

/** dB -> pengali linear (10^(dB/20)). */
export const dbToGain = (db: number): number => Math.pow(10, db / 20);

/** Pengali linear -> dB (20*log10(gain)). gain <= 0 -> -Infinity. */
export const gainToDb = (gain: number): number =>
  gain > 0 ? 20 * Math.log10(gain) : -Infinity;

/** Clamp dB ke rentang preamp; non-finite -> default 0 dB. */
export const clampMasterGainDb = (db: number): number =>
  Math.min(
    MASTER_GAIN_DB_MAX,
    Math.max(
      MASTER_GAIN_DB_MIN,
      Number.isFinite(db) ? db : MASTER_GAIN_DB_DEFAULT,
    ),
  );

/** Format dB buat slider: "0 dB", "+3.5 dB", "−12 dB" (satu desimal,
 *  tanpa desimal bila bulat; non-finite di-clamp ke rentang). */
export const formatMasterGainDb = (db: number): string => {
  const clamped = clampMasterGainDb(db);
  const rounded = Math.round(clamped * 10) / 10;
  if (rounded === 0) return "0 dB";
  const sign = rounded > 0 ? "+" : "−";
  const abs = Math.abs(rounded);
  const num = Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  return `${sign}${num} dB`;
};

const MASTER_GAIN_MIN = dbToGain(MASTER_GAIN_DB_MIN);
const MASTER_GAIN_MAX = dbToGain(MASTER_GAIN_DB_MAX);
const MASTER_GAIN_DEFAULT = 1.0;
const clampMasterGain = (g: number): number =>
  Math.min(
    MASTER_GAIN_MAX,
    Math.max(MASTER_GAIN_MIN, Number.isFinite(g) ? g : MASTER_GAIN_DEFAULT),
  );

// Stereo balance (2026-12-01): −1 = kiri penuh, 0 = tengah, +1 = kanan
// penuh. Rentang sama dengan clamp native AudioState (C-P2) — nilai di
// luar itu memberi gain kanal NEGATIF (inversi fasa), jadi clamp di sini
// bukan kosmetik. Bukan bagian profil preset (seperti master gain).
export const BALANCE_MIN = -1;
export const BALANCE_MAX = 1;
export const BALANCE_DEFAULT = 0;
export const clampBalance = (b: number): number =>
  Math.min(
    BALANCE_MAX,
    Math.max(BALANCE_MIN, Number.isFinite(b) ? b : BALANCE_DEFAULT),
  );

/** Format balance buat label slider: "Tengah", "Kiri 50", "Kanan 50". */
export const formatBalance = (b: number): string => {
  const clamped = clampBalance(b);
  if (clamped === 0) return "Tengah";
  const pct = Math.round(Math.abs(clamped) * 100);
  return `${clamped < 0 ? "Kiri" : "Kanan"} ${pct}`;
};

// Crossfeed (2026-12-01): 0 = mati, 1 = penuh. Rentang sama dengan
// clamp native AudioState — di luar itu tidak punya arti. Bukan bagian
// profil preset (seperti HRTF dan master gain).
export const CROSSFEED_MIN = 0;
export const CROSSFEED_MAX = 1;
export const CROSSFEED_DEFAULT = 0;
export const clampCrossfeedStrength = (s: number): number =>
  Math.min(
    CROSSFEED_MAX,
    Math.max(CROSSFEED_MIN, Number.isFinite(s) ? s : CROSSFEED_DEFAULT),
  );

/** Format crossfeed buat label slider: "Mati", "50%". */
export const formatCrossfeedStrength = (s: number): string => {
  const clamped = clampCrossfeedStrength(s);
  if (clamped === 0) return "Mati";
  return `${Math.round(clamped * 100)}%`;
};

// Filter HP/LP (2026-12-02): di luar preset, persist. HP 0 = mati,
// selain itu 20..500 Hz. LP 20000 = mati (ujung slider), selain itu
// 1000..20000 Hz. Q tetap 0,707 (Butterworth) di native.
export const HIGH_PASS_MIN_HZ = 0;
export const HIGH_PASS_MAX_HZ = 500;
export const clampHighPassHz = (hz: number): number => {
  if (!Number.isFinite(hz) || hz <= 0) return 0;
  return Math.min(HIGH_PASS_MAX_HZ, Math.max(20, hz));
};
export const LOW_PASS_MIN_HZ = 1000;
export const LOW_PASS_MAX_HZ = 20000;
export const clampLowPassHz = (hz: number): number =>
  Math.min(
    LOW_PASS_MAX_HZ,
    Math.max(LOW_PASS_MIN_HZ, Number.isFinite(hz) ? hz : LOW_PASS_MAX_HZ),
  );
export const formatHighPassHz = (hz: number): string =>
  clampHighPassHz(hz) === 0 ? "Mati" : `${Math.round(clampHighPassHz(hz))} Hz`;
export const formatLowPassHz = (hz: number): string =>
  clampLowPassHz(hz) >= LOW_PASS_MAX_HZ
    ? "Mati"
    : `${(clampLowPassHz(hz) / 1000).toFixed(1)} kHz`;

// Delay kanal (2026-12-02): 0..20 ms per kanal output, di luar preset.
export const CHANNEL_DELAY_MAX_MS = 20;
export const clampChannelDelayMs = (ms: number): number =>
  Math.min(
    CHANNEL_DELAY_MAX_MS,
    Math.max(0, Number.isFinite(ms) ? ms : 0),
  );
export const formatChannelDelayMs = (ms: number): string =>
  clampChannelDelayMs(ms) === 0
    ? "Mati"
    : `${clampChannelDelayMs(ms).toFixed(1)} ms`;

// Loudness compensation (2026-12-02): Fletcher-Munson mengikuti
// master gain efektif. Faktor 1 di -12 dB, 1/3 di 0 dB, 0 di >=+6 dB;
// shelf bass 100 Hz maks +8 dB, treble 8 kHz maks +5 dB (Q 0,707).
// Di luar preset, persist. Rumus ini cermin persis LoudnessNode.cpp.
export const clampLoudnessStrength = (s: number): number =>
  Math.min(1, Math.max(0, Number.isFinite(s) ? s : 0));
export const formatLoudnessStrength = (s: number): string =>
  clampLoudnessStrength(s) === 0
    ? "Mati"
    : `${Math.round(clampLoudnessStrength(s) * 100)}%`;
export const loudnessCompensationDb = (
  strength: number,
  masterGainDb: number,
): { bassDb: number; trebleDb: number } => {
  const factor = Math.min(
    1,
    Math.max(0, (6 - clampMasterGainDb(masterGainDb)) / 18),
  );
  const amount = clampLoudnessStrength(strength) * factor;
  return { bassDb: 8 * amount, trebleDb: 5 * amount };
};

// Kompresor (2026-12-02): stereo-linked, soft knee, di luar preset.
// Default threshold -18 dB, ratio 4:1, attack 10 ms, release 200 ms,
// knee 6 dB, makeup 0 dB. Helper gain reduction cermin CompressorNode.
const clampRange = (
  value: number,
  min: number,
  max: number,
  fallback: number,
): number =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : fallback));
export const clampCompressorThresholdDb = (v: number): number =>
  clampRange(v, -36, 0, -18);
export const clampCompressorRatio = (v: number): number =>
  clampRange(v, 1, 20, 4);
export const clampCompressorAttackMs = (v: number): number =>
  clampRange(v, 1, 100, 10);
export const clampCompressorReleaseMs = (v: number): number =>
  clampRange(v, 50, 1000, 200);
export const clampCompressorKneeDb = (v: number): number =>
  clampRange(v, 0, 24, 6);
export const clampCompressorMakeupDb = (v: number): number =>
  clampRange(v, 0, 12, 0);
export const compressorGainReductionDb = (
  levelDb: number,
  thresholdDb: number,
  ratio: number,
  kneeDb: number,
): number => {
  const over = levelDb - clampCompressorThresholdDb(thresholdDb);
  const slope = 1 - 1 / clampCompressorRatio(ratio);
  const knee = clampCompressorKneeDb(kneeDb);
  if (knee <= 0) return over > 0 ? over * slope : 0;
  if (over <= -knee / 2) return 0;
  if (over >= knee / 2) return over * slope;
  const x = over + knee / 2;
  return (slope * x * x) / (2 * knee);
};

// Wet/mix convolver (2026-12-02, opsi b): 0..1, default 1 =
// perilaku lama (100% wet). Di luar preset, persist.
export const clampConvolverWetMix = (v: number): number =>
  Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1));
export const formatConvolverWetMix = (v: number): string =>
  `${Math.round(clampConvolverWetMix(v) * 100)}%`;

const getCurrentSessionId = async (): Promise<number> => {
  try {
    if (!NativeDSPModule?.createAudioSession) {
      console.warn("[EQ Store] createAudioSession not available");
      return -1;
    }
    const result = await NativeDSPModule.createAudioSession();
    const sessionId = result?.sessionId ?? -1;
    if (sessionId > 0) {
      console.log(`[EQ Store] Got Session ID from native: ${sessionId}`);
      return sessionId;
    }
    return -1;
  } catch (error) {
    console.warn("[EQ Store] getCurrentSessionId failed:", error);
    return -1;
  }
};

// Helper untuk apply semua efek ke native dengan individual try-catch
// N4: fungsi ini bernama "AllEffects" tapi dulu HANYA mengirim gain 10
// band — matikan EQ lalu nyalakan lagi (atau ganti session): store masih
// menyimpan bassStrength/virtualizerLevel/reverbPreset > 0 dan UI
// menampilkannya aktif, tapi native tidak pernah menerima ketiganya.
// Sekarang kelima efek dikirim (EQ + bass + virtualizer + reverb + HRTF),
// masing-masing try/catch sendiri supaya satu efek yang gagal tidak
// membatalkan yang lain. Nilai 0 dikirim bila sakelar efeknya OFF.
// HRTF (2026-11-19): di luar preset — flag dibaca dari hrtfStore
// (kunci persist sendiri) supaya pemulihan saat app start / ganti
// session / EQ dinyalakan tidak kehilangan HRTF yang dipersist ON.
// (service.ts lama yang berisi applyAllSettings SUDAH DIHAPUS atas
// putusan csheva — logika restore-nya ditulis ulang di sini, file itu
// tidak dikembalikan. Jeda 300 ms dari applyAllSettings lama TIDAK
// ikut dibawa: jalur live ini tidak pernah memilikinya.)
// `trigger` dicetak di log "[DSP] Applied" supaya tes N4 bisa dibuktikan
// dari logcat (follow-up logcat 06:25/06:52/08:06: "[DSP] Applied" muncul
// 2×/5×/4× tanpa pemicu yang diketahui). Murni log — tanpa trigger pun
// perilakunya sama.
const applyAllEffectsToNative = async (state: any, trigger = "unknown") => {
  const {
    bands,
    isEQEnabled,
    isBassEnabled,
    isVirtualizerEnabled,
    isReverbEnabled,
    bassStrength,
    virtualizerLevel,
    reverbPreset,
    masterGain,
    balance,
    audioSessionId,
    activePresetId,
    highPassHz,
    lowPassHz,
    monoEnabled,
    swapChannelsEnabled,
    invertLeftEnabled,
    invertRightEnabled,
    leftDelayMs,
    rightDelayMs,
    ditherEnabled,
    loudnessStrength,
    compressorEnabled,
    compressorThresholdDb,
    compressorRatio,
    compressorAttackMs,
    compressorReleaseMs,
    compressorKneeDb,
    compressorMakeupDb,
    convolverWetMix,
    crossfeedStrength,
  } = state;

  // N24 (skalar, 2026-11-20, bagian 3): baca snapshot PENDING bila ada
  // — drag yang masih dalam jendela throttle store belum flush ke
  // `state`, tapi apply harus mengirim nilai terbaru, bukan nilai store
  // yang basi (pola yang sama dengan pending bands untuk kurva di
  // eqApplyPusher). Tanpa ini, preset yang diketuk <100 ms
  // sesudah tick drag mengirim nilai drag lama ke native, lalu trailing
  // flush hanya memperbaiki store tanpa apply ulang.
  const scalarPending = scalarPusher.peekPending();
  const effBassStrength = scalarPending?.bassStrength ?? bassStrength;
  const effVirtualizerLevel =
    scalarPending?.virtualizerLevel ?? virtualizerLevel;
  const effReverbPreset = scalarPending?.reverbPreset ?? reverbPreset;
  const effMasterGain = scalarPending?.masterGain ?? masterGain;
  const effBalance = scalarPending?.balance ?? balance;
  const effCrossfeedStrength =
    scalarPending?.crossfeedStrength ?? crossfeedStrength;

  if (!NativeDSPModule || !isEQEnabled) return false;

  // Gunakan ID yang sudah ada di state (yang dikirim dari playback.ts)
  // Jangan panggil TrackPlayer.getAudioSessionId() karena tidak tersedia
  let finalSessionId = audioSessionId;

  if (finalSessionId <= 0) {
    // Fallback terakhir: minta ke NativeModule kita untuk cari ID yang aktif.
    // EQ-8 langkah 1: guard sesi di pemanggil sudah dihapus, jadi jalur
    // ini kini bisa ditempuh dari apply fire-and-forget — rejection di
    // sini harus ditangkap di tempat, bukan jadi unhandled rejection.
    try {
      const sessionResult = await NativeDSPModule.createAudioSession();
      finalSessionId = sessionResult?.sessionId ?? 0;
    } catch {
      finalSessionId = 0;
    }
  }

  if (finalSessionId <= 0) return false;

  // Ingat: Di Java, gains ini harus dikali 100
  // (B14-M-H2): clamp di corong ke native — state seharusnya sudah
  // ter-clamp (applyPreset/migrate), ini pertahanan terakhir supaya
  // tidak ada jalur yang mengirim gain di luar ±10.
  const gains = bands.map((b: any) => clampBandGain(b.gain));
  // Clamp efek juga di corong (state lama bisa membawa nilai di luar
  // rentang setter): bass/virtualizer 0..1000, reverb 0..6.
  const bass = isBassEnabled
    ? Math.min(1000, Math.max(0, effBassStrength ?? 0))
    : 0;
  const virtualizer = isVirtualizerEnabled
    ? Math.min(1000, Math.max(0, effVirtualizerLevel ?? 0))
    : 0;
  const reverb = isReverbEnabled
    ? Math.min(6, Math.max(0, effReverbPreset ?? 0))
    : 0;
  // HRTF: flag dari store sendiri (bukan dari state EQ — di luar preset).
  const hrtf = useHrtfStore.getState().isHrtfEnabled;
  // Crossfade (2026-11-20): durasi dari store sendiri (di luar preset,
  // sama seperti HRTF). Hidup di PlaybackController, bukan rantai DSP —
  // tapi dipulihkan di sini juga supaya satu apply menutup semua efek.
  const crossfade = useCrossfadeStore.getState().crossfadeSeconds;
  // Gapless (2026-12-02): ikut batch supaya applyAll mandiri penuh.
  // Restore initialize() di luar gate tetap jalan seperti sebelumnya.
  const gaplessEnabled = useGaplessStore.getState().gaplessEnabled;
  // Convolver (2026-11-20): IR + toggle dari store sendiri (di luar
  // preset, sama seperti HRTF). Dipulihkan lewat restoreToNative di
  // entri efek di bawah — BUKAN di sini, karena restore harus
  // berurutan (load IR dulu, baru toggle).
  const convolver = useConvolverStore.getState();
  // Master gain: nilai linear 0.251..3.98 (−12..+12 dB, 1.0 netral).
  // TIDAK digate sakelar efek — gain bukan efek yang bisa OFF; lantai
  // −12 dB = 0,25× (bukan senyap). Yang di-gate hanya pengiriman ke
  // native (isEQEnabled di atas): rantai DSP yang membawa GainNode
  // hanya hidup di mode DSP saat EQ menyala.
  // ReplayGain (2026-11-20): yang dikirim adalah gain EFEKTIF
  // (user × faktor RG lagu aktif) — satu-satunya tempat nilai master
  // gain dihitung untuk native, jadi restore / preset / mode switch
  // tidak bisa menimpa RG diam-diam. RG mati / tanpa tag = gain user.
  const gain = getEffectiveMasterGain(
    clampMasterGain(effMasterGain ?? MASTER_GAIN_DEFAULT),
  );
  // Stereo balance (2026-12-01): −1..+1, 0 = tengah. TIDAK digate
  // sakelar efek — balance bukan efek yang bisa OFF (seperti master
  // gain); yang di-gate hanya pengiriman ke native (isEQEnabled di
  // atas): rantai DSP yang membawa balance hanya hidup di mode DSP
  // saat EQ menyala, jadi di bit-perfect balance tidak berpengaruh
  // (sama seperti master gain).
  const balanceValue = clampBalance(effBalance ?? BALANCE_DEFAULT);
  // Crossfeed (2026-12-01): 0..1, 0 = mati. TIDAK digate sakelar
  // efek — crossfeed bukan efek yang bisa OFF (seperti balance);
  // yang di-gate hanya pengiriman ke native (isEQEnabled di atas):
  // rantai DSP yang membawa crossfeed hanya hidup di mode DSP saat
  // EQ menyala, jadi di bit-perfect crossfeed tidak berpengaruh
  // (sama seperti balance). Gate headphone terpisah: useCrossfeedGate
  // mematikan strength saat perangkat bukan headphone.
  const crossfeedValue = clampCrossfeedStrength(
    effCrossfeedStrength ?? CROSSFEED_DEFAULT,
  );

  const highPassHzValue = clampHighPassHz(scalarPending?.highPassHz ?? highPassHz ?? 0);
  const lowPassHzValue = clampLowPassHz(scalarPending?.lowPassHz ?? lowPassHz ?? 20000);
  const monoEnabledValue = monoEnabled ?? false;
  const swapChannelsEnabledValue = swapChannelsEnabled ?? false;
  const invertLeftEnabledValue = invertLeftEnabled ?? false;
  const invertRightEnabledValue = invertRightEnabled ?? false;
  const leftDelayMsValue = clampChannelDelayMs(scalarPending?.leftDelayMs ?? leftDelayMs ?? 0);
  const rightDelayMsValue = clampChannelDelayMs(scalarPending?.rightDelayMs ?? rightDelayMs ?? 0);
  const ditherEnabledValue = ditherEnabled ?? false;
  const loudnessStrengthValue = clampLoudnessStrength(scalarPending?.loudnessStrength ?? loudnessStrength ?? 0);
  const compressorEnabledValue = compressorEnabled ?? false;
  const compressorThresholdDbValue = clampCompressorThresholdDb(scalarPending?.compressorThresholdDb ?? compressorThresholdDb ?? -18);
  const compressorRatioValue = clampCompressorRatio(scalarPending?.compressorRatio ?? compressorRatio ?? 4);
  const compressorAttackMsValue = clampCompressorAttackMs(scalarPending?.compressorAttackMs ?? compressorAttackMs ?? 10);
  const compressorReleaseMsValue = clampCompressorReleaseMs(scalarPending?.compressorReleaseMs ?? compressorReleaseMs ?? 200);
  const compressorKneeDbValue = clampCompressorKneeDb(scalarPending?.compressorKneeDb ?? compressorKneeDb ?? 6);
  const compressorMakeupDbValue = clampCompressorMakeupDb(scalarPending?.compressorMakeupDb ?? compressorMakeupDb ?? 0);
  const convolverWetMixValue = clampConvolverWetMix(scalarPending?.convolverWetMix ?? convolverWetMix ?? 1);
  // Nilai efek yang dicetak di log "[DSP] Applied" (follow-up logcat
  // 14:47, 2026-11-19): nilai TERKIRIM ke native (sudah di-clamp;
  // 0 bila sakelar efeknya OFF) + activePresetId — jadi logcat
  // berikutnya menjawab N4 langsung.
  const valueDetailFor = (conv: {
    isConvolverEnabled: boolean;
    ir?: { name: string } | null;
  }) =>
    `preset=${activePresetId ?? "?"} bass=${bass} widener=${virtualizer} reverb=${reverb} hrtf=${hrtf ? 1 : 0} conv=${conv.isConvolverEnabled ? 1 : 0}(${conv.ir?.name ?? "-"}) xf=${crossfade}s gapless=${gaplessEnabled ? 1 : 0} xfeed=${crossfeedValue.toFixed(2)} gain=${gain.toFixed(2)} bal=${balanceValue.toFixed(2)} highPassHz=${highPassHzValue} lowPassHz=${lowPassHzValue} monoEnabled=${monoEnabledValue} swapChannelsEnabled=${swapChannelsEnabledValue} invertLeftEnabled=${invertLeftEnabledValue} invertRightEnabled=${invertRightEnabledValue} leftDelayMs=${leftDelayMsValue} rightDelayMs=${rightDelayMsValue} ditherEnabled=${ditherEnabledValue} loudnessStrength=${loudnessStrengthValue} compressorEnabled=${compressorEnabledValue} compressorThresholdDb=${compressorThresholdDbValue} compressorRatio=${compressorRatioValue} compressorAttackMs=${compressorAttackMsValue} compressorReleaseMs=${compressorReleaseMsValue} compressorKneeDb=${compressorKneeDbValue} compressorMakeupDb=${compressorMakeupDbValue} convolverWetMix=${convolverWetMixValue} gains=[${gains.join(",")}]`;

  // (2026-11-20, fix logcat #9) — JALUR BATCH: satu panggilan native
  // `applyDspEffects` untuk seluruh apply, pengganti Promise.all 8
  // setter di bawah. Round-trip idle median ~1,2 dtk membuat 8
  // round-trip per apply mahal; satu batch = satu round-trip.
  // Kompatibilitas: APK lama (Dev run 44677261596, HEAD 83d1b488d)
  // TIDAK punya metode ini — `typeof` check di bawah mengarahkan ke
  // jalur legacy, jadi JS ini tetap jalan via Metro reload SEBELUM
  // Dev build apa pun. Bila batch MELEMPAR (mis. metode ternyata
  // tidak ada di proxy), fallback yang sama berjalan — nilai yang sama
  // diterapkan ulang (idempotent), jadi tidak ada efek yang hilang
  // walau batch sempat menerapkan sebagian sebelum melempar. Hanya
  // `false` (engine menolak) yang TIDAK di-fallback — setter individual
  // akan gagal dengan cara yang sama.
  if (typeof NativeDSPModule.applyDspEffects === "function") {
    const batchStartedAt = performance.now();
    try {
      // IR convolver dimuat dulu bila ada (toggle-nya ikut batch) —
      // urutan wajib karena native melupakan IR saat engine mati.
      await useConvolverStore.getState().preloadConvolverIr();
      const conv = useConvolverStore.getState();
      const ok = await NativeDSPModule.applyDspEffects(
        gains,
        bass,
        virtualizer,
        reverb,
        hrtf,
        crossfade,
        conv.isConvolverEnabled,
        gain,
        balanceValue,
        crossfeedValue,
        highPassHzValue,
        lowPassHzValue,
        monoEnabledValue,
        swapChannelsEnabledValue,
        invertLeftEnabledValue,
        invertRightEnabledValue,
        leftDelayMsValue,
        rightDelayMsValue,
        ditherEnabledValue,
        loudnessStrengthValue,
        compressorEnabledValue,
        compressorThresholdDbValue,
        compressorRatioValue,
        compressorAttackMsValue,
        compressorReleaseMsValue,
        compressorKneeDbValue,
        compressorMakeupDbValue,
        convolverWetMixValue,
        gaplessEnabled,
        finalSessionId,
      );
      const batchMs = performance.now() - batchStartedAt;
      const detail = `(trigger: ${trigger}) in ${Math.round(batchMs)}ms (batch:${Math.round(batchMs)}ms) ${valueDetailFor(conv)}`;
      if (ok) {
        console.log(`[DSP] Applied to Session: ${finalSessionId} ${detail}`);
      } else {
        // Jujur: jangan klaim "Applied" kalau native menolak.
        console.log(
          `[DSP] Apply GAGAL SEBAGIAN to Session: ${finalSessionId} ${detail} — gagal: batch`,
        );
      }
      // [BRIDGE-PROBE] (diagnostik SEMENTARA, logcat #8): satu sampel
      // konteks "apply" per apply — durasi batch. Hapus baris ini saat
      // probe dicabut.
      noteBridgeProbeApply(batchMs);
      return ok;
    } catch (e) {
      console.warn(
        "[EQ Store] applyDspEffects gagal, fallback ke setter individual:",
        e,
      );
      // Jatuh ke jalur legacy di bawah.
    }
  }

  const effects: Array<[string, () => Promise<unknown>]> = [
    ["setFullEqualizer", () => NativeDSPModule.setFullEqualizer(gains, finalSessionId)],
    ["setBassBoost", () => NativeDSPModule.setBassBoost(bass, finalSessionId)],
    ["setVirtualizer", () => {
      // DIAGNOSTIK SEMENTARA — bisa dicabut (audit setVirtualizer 2026-11-19, opsi B).
      console.log(`[EQ-DIAG] setVirtualizer via applyAllEffectsToNative strength=${virtualizer}`);
      return NativeDSPModule.setVirtualizer(virtualizer, finalSessionId);
    }],
    // Reverb (2026-11-19): engine beneran ada di C++ (ReverbNode
    // Freeverb) — restore ini benar-benar mengubah suara. Preset 0 =
    // tanpa reverb.
    ["setReverbPreset", () => NativeDSPModule.setReverbPreset(reverb, finalSessionId)],
    // HRTF (2026-11-19): flag dari hrtfStore — di luar preset.
    ["setHrtfEnabled", () => NativeDSPModule.setHrtfEnabled(hrtf, finalSessionId)],
    // Crossfade (2026-11-20): durasi dari crossfadeStore — di luar
    // preset. restoreToNative mendorong nilai tersimpan (0 = mati =
    // perilaku lama). Bukan lewat NativeDSPModule langsung di sini
    // supaya logika push (createAudioSession + clamp) satu tempat.
    ["setCrossfadeSeconds", () => useCrossfadeStore.getState().restoreToNative()],
    // Gapless (2026-11-20): flag dari gaplessStore — di luar preset.
    // restoreToNative mendorong nilai tersimpan (default ON = pre-roll
    // + trim). Bukan lewat NativeDSPModule langsung di sini supaya
    // logika push (createAudioSession) satu tempat.
    ["setGaplessEnabled", () => useGaplessStore.getState().restoreToNative()],
    // Convolver (2026-11-20): IR + toggle dari convolverStore — di
    // luar preset. SATU entri gabungan (bukan dua entri Promise.all):
    // load IR dulu, baru toggle — urutan wajib karena native
    // melupakan IR saat engine mati. restoreToNative resolve
    // undefined = berhasil (wrapper di bawah menilai r !== false).
    // Tanpa IR tersimpan, restore hanya mendorong toggle (mati).
    ["convolver", () => useConvolverStore.getState().restoreToNative()],
    // Master gain: Promise<boolean> sejak P1-9 (2026-11-19) — tanpa
    // sessionId (engine global, F7). Dibungkus supaya masuk Promise.all
    // yang sama + hasil false tercatat sebagai gagal oleh wrapper di
    // bawah. `?.()` supaya JS lama tetap jalan lawan modul native yang
    // belum punya metode ini (mirip guard `?.setFullEqualizer` di
    // eqApplyPusher); tanpa itu TypeError membuat apply gagal total.
    ["setMasterGain", async () => NativeDSPModule?.setMasterGain?.(gain)],
    // Stereo balance (2026-12-01): setter void tanpa sessionId
    // (engine global, seperti master gain) — undefined = berhasil
    // menurut wrapper di bawah.
    ["setBalance", async () => NativeDSPModule?.setBalance?.(balanceValue)],
    // Crossfeed (2026-12-01): setter void tanpa sessionId (engine
    // global, seperti balance) — undefined = berhasil menurut wrapper
    // di bawah.
    ["setCrossfeedStrength", async () => NativeDSPModule?.setCrossfeedStrength?.(crossfeedValue)],
    ["setConvolverWetMix", async () => NativeDSPModule?.setConvolverWetMix?.(convolverWetMixValue)],
    ["setCompressorMakeupDb", async () => NativeDSPModule?.setCompressorMakeupDb?.(compressorMakeupDbValue)],
    ["setCompressorKneeDb", async () => NativeDSPModule?.setCompressorKneeDb?.(compressorKneeDbValue)],
    ["setCompressorReleaseMs", async () => NativeDSPModule?.setCompressorReleaseMs?.(compressorReleaseMsValue)],
    ["setCompressorAttackMs", async () => NativeDSPModule?.setCompressorAttackMs?.(compressorAttackMsValue)],
    ["setCompressorRatio", async () => NativeDSPModule?.setCompressorRatio?.(compressorRatioValue)],
    ["setCompressorThresholdDb", async () => NativeDSPModule?.setCompressorThresholdDb?.(compressorThresholdDbValue)],
    ["setCompressorEnabled", async () => NativeDSPModule?.setCompressorEnabled?.(compressorEnabledValue)],
    ["setLoudnessStrength", async () => NativeDSPModule?.setLoudnessStrength?.(loudnessStrengthValue)],
    ["setDitherEnabled", async () => NativeDSPModule?.setDitherEnabled?.(ditherEnabledValue)],
    ["setRightDelayMs", async () => NativeDSPModule?.setRightDelayMs?.(rightDelayMsValue)],
    ["setLeftDelayMs", async () => NativeDSPModule?.setLeftDelayMs?.(leftDelayMsValue)],
    ["setInvertRightEnabled", async () => NativeDSPModule?.setInvertRightEnabled?.(invertRightEnabledValue)],
    ["setInvertLeftEnabled", async () => NativeDSPModule?.setInvertLeftEnabled?.(invertLeftEnabledValue)],
    ["setSwapChannelsEnabled", async () => NativeDSPModule?.setSwapChannelsEnabled?.(swapChannelsEnabledValue)],
    ["setMonoEnabled", async () => NativeDSPModule?.setMonoEnabled?.(monoEnabledValue)],
    ["setLowPassHz", async () => NativeDSPModule?.setLowPassHz?.(lowPassHzValue)],
    ["setHighPassHz", async () => NativeDSPModule?.setHighPassHz?.(highPassHzValue)],
  ];
  // Diagnostik (verifikasi 2nd opinion, 2026-11-19): ukur durasi apply —
  // timing log membuktikan/membantah dugaan "apply DSP lambat/berat" dari
  // logcat berikutnya. Murni log; urutan/perilaku tidak berubah, tanpa
  // debounce (debounce TIDAK diputuskan).
  const applyStartedAt = performance.now();
  const results = await Promise.all(
    effects.map(async ([name, apply]) => {
      const startedAt = performance.now();
      try {
        // Hasil apply ikut dinilai: setter lama mengembalikan void
        // (undefined = berhasil), setter baru mengembalikan boolean —
        // `false` berarti native menolak dan harus tercatat sebagai gagal.
        const r: unknown = await apply();
        return { ok: r !== false, name, ms: performance.now() - startedAt };
      } catch (e) {
        console.error(`[EQ Store] Failed to apply ${name}:`, e);
        return { ok: false, name, ms: performance.now() - startedAt };
      }
    }),
  );
  const totalMs = performance.now() - applyStartedAt;
  const perEffect = results
    .map((r) => `${r.name}:${Math.round(r.ms)}ms`)
    .join(" ");
  const detail = `(trigger: ${trigger}) in ${Math.round(totalMs)}ms (${perEffect}) ${valueDetailFor(convolver)}`;
  if (results.every((r) => r.ok)) {
    console.log(`[DSP] Applied to Session: ${finalSessionId} ${detail}`);
  } else {
    // Jujur: jangan klaim "Applied" kalau sebagian efek gagal — log
    // menyebut yang gagal supaya logcat berikutnya bisa membuktikannya.
    const failed = results
      .filter((r) => !r.ok)
      .map((r) => r.name)
      .join(", ");
    console.log(
      `[DSP] Apply GAGAL SEBAGIAN to Session: ${finalSessionId} ${detail} — gagal: ${failed}`,
    );
  }
  // [BRIDGE-PROBE] (diagnostik SEMENTARA, logcat #8): satu sampel konteks
  // "apply" per apply — setter terlambat yang sudah terukur di atas, TANPA
  // panggilan native tambahan. Hapus baris ini saat probe dicabut.
  noteBridgeProbeApply(
    results.length > 0 ? Math.max(...results.map((r) => r.ms)) : 0,
  );
  return results.every((r) => r.ok);
};

// ─────────────────────────────────────────────
// Store Implementation
// ─────────────────────────────────────────────

// EQ-1/EQ-13: throttle apply EQ ke native (J1-2) kini lewat satu util
// `createThrottledPusher` (lihat throttledPusher.ts) — instans
// `eqApplyPusher` di bawah (mode flag: snapshot bands dibaca ulang saat
// fire, via peekPending() bandsPusher). Gate Opsi 3 + perbaikan EQ-13
// hidup di util, bukan di sini lagi.
const EQ_APPLY_THROTTLE_MS = 100;

// EQ-1/EQ-13: throttle update STORE di setBandGain (Fix G), throttle
// set() skalar, dan throttle dorongan setMasterGain (P1-9) kini lewat
// satu util `createThrottledPusher` — instans `bandsPusher`,
// `scalarPusher`, `masterGainPusher` di bawah. Gate Opsi 3 + perbaikan
// EQ-13 hidup di util, bukan di sini lagi.
const EQ_STORE_THROTTLE_MS = 100;
const MASTER_GAIN_NATIVE_THROTTLE_MS = 100;

// (2026-11-20, fix logcat #9, bagian 3) — SATU jendela + SATU timer
// bersama untuk kelima slider drag (bass/widener/reverb/master
// gain/balance): satu set() sudah membawa semua field, jadi drag dua
// slider dalam satu jendela tetap satu flush. Thumb TIDAK bergantung pada store ini
// (Reanimated shared value di UI thread mengikuti jari), jadi yang
// di-throttle hanya re-render layar + teks nilai — keduanya mengejar
// nilai akhir via trailing flush. Yang TIDAK di-throttle: dorongan ke
// native (pusher bagian 1 punya throttle sendiri dan dipanggil tiap tick
// dengan nilai terbaru) — suara tetap mengikuti jari, hanya UI yang
// mengejar ≤100 ms. Kategori [DRAG-DIAG] "store" yang sama dengan Fix G.
type ScalarPatch = Partial<{
  bassStrength: number;
  virtualizerLevel: number;
  reverbPreset: number;
  masterGain: number;
  balance: number;
  highPassHz: number;
  lowPassHz: number;
  leftDelayMs: number;
  rightDelayMs: number;
  loudnessStrength: number;
  compressorThresholdDb: number;
  compressorRatio: number;
  compressorAttackMs: number;
  compressorReleaseMs: number;
  compressorKneeDb: number;
  compressorMakeupDb: number;
  convolverWetMix: number;
  crossfeedStrength: number;
}>;

// EQ-1/EQ-13 — keempat pusher throttle store, semuanya instans
// `createThrottledPusher` (satu util, satu semantik gate Opsi 3).
// Dibuat di module-scope (bukan closure creator) supaya helper
// module-level juga bisa memakainya: `applyAllEffectsToNative` membaca
// pending skalar (N24) dan `cancelPendingStoreUpdate` membatalkan
// pending — keduanya di luar creator. `send`/`merge` membaca store
// lewat `useEqualizerStore.getState()/setState()` (hanya dievaluasi
// saat fire, sesudah modul selesai di-load).
//
// - bandsPusher: throttle set() setBandGain (Fix G) — PATCH {index, gain}
//   digabung ke snapshot bands penuh; base = pending ?? bands store
//   saat itu (perubahan band lain dalam jendela tidak hilang).
// - scalarPusher: throttle set() keempat slider efek — PATCH digabung.
// - eqApplyPusher: throttle apply ke native (J1-2) — mode FLAG
//   (payload void; snapshot dibaca ulang saat fire, pending dulu).
// - masterGainPusher: throttle dorongan setMasterGain (P1-9).
// - balancePusher: throttle dorongan setBalance (2026-12-01) —
//   pola sama seperti masterGainPusher (leading + trailing, 100 ms,
//   tanpa sessionId, tanpa ReplayGain).
// Store-set tidak di-gate (isGated () => false); dorongan native
// memakai gate default (isDragActive).
const bandsPusher = createThrottledPusher<
  { index: number; gain: number },
  EqualizerBand[]
>({
  throttleMs: EQ_STORE_THROTTLE_MS,
  onTick: (kind) => noteThrottleTick("store", kind),
  isGated: () => false,
  merge: (prev, patch) => {
    const base = prev ?? useEqualizerStore.getState().bands;
    return base.map((b, i) =>
      i === patch.index ? { ...b, gain: patch.gain } : b,
    );
  },
  send: (bands) => {
    useEqualizerStore.setState({ bands, activePresetId: "custom" });
  },
});

const scalarPusher = createThrottledPusher<ScalarPatch, ScalarPatch>({
  throttleMs: EQ_STORE_THROTTLE_MS,
  onTick: (kind) => noteThrottleTick("store", kind),
  isGated: () => false,
  merge: (prev, next) => ({ ...prev, ...next }),
  send: (patch) => {
    useEqualizerStore.setState(patch);
  },
});

const eqApplyPusher = createThrottledPusher<void, void>({
  throttleMs: EQ_APPLY_THROTTLE_MS,
  onTick: (kind) => noteThrottleTick("bands", kind),
  send: () => {
    // N24: apply membaca snapshot PENDING store bila ada, bukan hanya
    // getState().bands. Dua throttle (store + apply, masing-masing
    // ~100 ms) dihitung dari lastAt yang berbeda dan bisa meleset
    // beberapa ms — bila timer apply menang dari timer flush store,
    // getState().bands masih berisi bands pra-drag dan tidak ada apply
    // susulan (apply hanya dipicu tick drag). Pending adalah snapshot
    // bands TERBARU dari setBandGain, jadi nilai akhir selalu terkirim
    // walau flush store belum jalan. (Flush store yang datang
    // sesudahnya menulis bands yang sama persis, jadi tidak ada apply
    // yang hilang.)
    const { bands: storedBands, isEQEnabled, audioSessionId } =
      useEqualizerStore.getState();
    const bands = bandsPusher.peekPending() ?? storedBands;
    // EQ-8 langkah 1: guard sesi dihapus — sessionId DIABAIKAN native
    // (F7: satu stream global; setter Kotlin hanya cek engineAvailable),
    // jadi -1 hanya berarti "belum ada sesi", bukan alasan menahan apply.
    // applyAllEffectsToNative punya fallback createAudioSession sendiri.
    if (!isEQEnabled || !NativeDSPModule?.setFullEqualizer) {
      // [DRAG-DIAG] fire yang tidak mengirim apa-apa (guard di atas).
      noteThrottleTick("bands", "skipped");
      return undefined;
    }
    const gains = bands.map((b) => clampBandGain(b.gain));
    // Janji dikembalikan supaya util melacaknya sebagai in-flight
    // (gate Opsi 3) — settle-nya yang melepas snapshot tertahan.
    return NativeDSPModule.setFullEqualizer(gains, audioSessionId);
  },
});

const masterGainPusher = createThrottledPusher<number, number>({
  throttleMs: MASTER_GAIN_NATIVE_THROTTLE_MS,
  onTick: (kind) => noteThrottleTick("gain", kind),
  send: (gain) => {
    // ReplayGain (2026-11-20): `gain` di sini masih gain USER (slider);
    // yang dikirim ke native adalah gain EFEKTIF (user × faktor RG lagu
    // aktif). Konversi di sini (bukan di pemanggil) supaya SEMUA pemanggil
    // — slider, restore, toggle RG — otomatis konsisten, dan nilai
    // terakhir selalu terkirim (trailing) dengan faktor RG terbaru.
    const effective = getEffectiveMasterGain(gain);
    // setMasterGain kini Promise<boolean> (P1-9): false = native menolak.
    // Fire-and-forget (N23) tapi rejection dicatat — jangan jadi unhandled.
    // IIFE dikembalikan supaya util melacaknya sebagai in-flight.
    return (async () => {
      try {
        const ok = await NativeDSPModule?.setMasterGain?.(effective);
        if (ok === false) {
          console.warn("[EQ Store] setMasterGain ditolak native");
        }
      } catch (e) {
        console.error("[EQ Store] setMasterGain gagal:", e);
      }
    })();
  },
});

// Stereo balance (2026-12-01): throttle dorongan setBalance — pola
// sama seperti masterGainPusher di atas (leading + trailing, 100 ms,
// satu util `createThrottledPusher`). Setter void (bukan Promise):
// tidak ada nilai balik yang dinilai, rejection hanya dicatat.
const balancePusher = createThrottledPusher<number, number>({
  throttleMs: MASTER_GAIN_NATIVE_THROTTLE_MS,
  onTick: (kind) => noteThrottleTick("balance", kind),
  send: (balance) => {
    // Fire-and-forget (N23) tapi rejection dicatat — jangan jadi
    // unhandled. IIFE dikembalikan supaya util melacaknya sebagai
    // in-flight (gate Opsi 3).
    return (async () => {
      try {
        NativeDSPModule?.setBalance?.(balance);
      } catch (e) {
        console.error("[EQ Store] setBalance gagal:", e);
      }
    })();
  },
});

// Crossfeed (2026-12-01): throttle dorongan setCrossfeedStrength —
// pola sama seperti balancePusher di atas (leading + trailing,
// 100 ms, satu util `createThrottledPusher`). Setter void (bukan
// Promise): tidak ada nilai balik yang dinilai, rejection hanya
// dicatat.
const crossfeedPusher = createThrottledPusher<number, number>({
  throttleMs: MASTER_GAIN_NATIVE_THROTTLE_MS,
  onTick: (kind) => noteThrottleTick("crossfeed", kind),
  send: (strength) => {
    // Fire-and-forget (N23) tapi rejection dicatat — jangan jadi
    // unhandled. IIFE dikembalikan supaya util melacaknya sebagai
    // in-flight (gate Opsi 3).
    return (async () => {
      try {
        NativeDSPModule?.setCrossfeedStrength?.(strength);
      } catch (e) {
        console.error("[EQ Store] setCrossfeedStrength gagal:", e);
      }
    })();
  },
});

// Utilitas DSP (2026-12-02): satu factory pusher untuk slider
// filter/kanal/dinamika/wet — pola balance/crossfeed (leading +
// trailing 100 ms, setter void, gate isEQEnabled di aksi store).
// Registry dipakai flushUtilityDrag + resetToDefault.
const utilityPushers: Array<{
  flush: () => void;
  cancelPending: () => void;
}> = [];
const createUtilityPusher = (setterName: string) => {
  const pusher = createThrottledPusher<number, number>({
    throttleMs: MASTER_GAIN_NATIVE_THROTTLE_MS,
    onTick: (kind) => noteThrottleTick("utility", kind),
    send: (value) => {
      return (async () => {
        try {
          const native = NativeDSPModule as unknown as Record<
            string,
            ((v: number) => void) | undefined
          >;
          native?.[setterName]?.(value);
        } catch (e) {
          console.error(`[EQ Store] ${setterName} gagal:`, e);
        }
      })();
    },
  });
  utilityPushers.push(pusher);
  return pusher;
};

const highPassHzPusher = createUtilityPusher("setHighPassHz");
const lowPassHzPusher = createUtilityPusher("setLowPassHz");
const leftDelayMsPusher = createUtilityPusher("setLeftDelayMs");
const rightDelayMsPusher = createUtilityPusher("setRightDelayMs");
const loudnessStrengthPusher = createUtilityPusher("setLoudnessStrength");
const compressorThresholdDbPusher = createUtilityPusher("setCompressorThresholdDb");
const compressorRatioPusher = createUtilityPusher("setCompressorRatio");
const compressorAttackMsPusher = createUtilityPusher("setCompressorAttackMs");
const compressorReleaseMsPusher = createUtilityPusher("setCompressorReleaseMs");
const compressorKneeDbPusher = createUtilityPusher("setCompressorKneeDb");
const compressorMakeupDbPusher = createUtilityPusher("setCompressorMakeupDb");
const convolverWetMixPusher = createUtilityPusher("setConvolverWetMix");
// (logcat #9) — throttle + fire-and-forget untuk tiga setter drag yang
// dulu TANPA throttle (`setBassBoost` / `setVirtualizer` / `setReverb`:
// tiap tick langsung `await` native → 41 janji tak ter-resolve, overlap
// depth 2 → 41). Pola sama seperti `masterGainPusher` di atas
// (leading + trailing, 100 ms, satu util `createThrottledPusher`):
// nilai terakhir selalu terkirim via trailing; panggilan native TIDAK
// PERNAH di-await — `send` menelan rejection di dalam (pola N23),
// pusher memasang .catch pengaman.
//
// CATATAN gate: aksi di bawah memeriksa `isEQEnabled` / sakelar efek /
// session SEBELUM push. Trailing fire yang jatuh sesudah master
// dimatikan tetap terkirim (satu panggilan sia-sia — engine sudah
// bypass, nilainya tidak terdengar; apply berikutnya mengirim ulang
// semua) — itu diterima supaya pusher tetap logika murni tanpa `get()`.
// Store `set()` TIDAK lagi langsung per tick (bagian 3):
// `scalarPusher` men-throttle-nya (leading + trailing, 100 ms,
// pola Fix G) — pusher tetap dipanggil tiap tick dengan nilai
// terbaru, jadi suara mengikuti jari sementara re-render layar mengejar
// ≤100 ms.
const EFFECT_PUSH_THROTTLE_MS = 100;

const pushBassBoostThrottled = createEffectPusher({
  throttleName: "bass",
  throttleMs: EFFECT_PUSH_THROTTLE_MS,
  send: (value, sessionId) => {
    // Opsi 3 (log #15): KEMBALIKAN janji IIFE ini (dulu `void`) supaya
    // pusher bisa melacak in-flight dan menahan nilai tengah selama
    // drag. IIFE menelan error di dalam, jadi janji selalu resolve —
    // pusher tetap fire-and-forget, hanya kini ia tahu kapan satu
    // panggilan selesai.
    return (async () => {
      const h = noteSetterStart("setBassBoost");
      try {
        await NativeDSPModule.setBassBoost(value, sessionId);
      } catch (e) {
        console.error("[EQ Store] setBassBoost gagal:", e);
      } finally {
        noteSetterEnd(h);
      }
    })();
  },
});

const pushVirtualizerThrottled = createEffectPusher({
  throttleName: "widener",
  throttleMs: EFFECT_PUSH_THROTTLE_MS,
  send: (value, sessionId) => {
    // Opsi 3 (log #15): kembalikan janji — lihat pushBassBoostThrottled.
    return (async () => {
      const h = noteSetterStart("setVirtualizer");
      try {
        // DIAGNOSTIK SEMENTARA — bisa dicabut (audit setVirtualizer 2026-11-19, opsi B).
        console.log(`[EQ-DIAG] setVirtualizer via setVirtualizer strength=${value}`);
        await NativeDSPModule.setVirtualizer(value, sessionId);
      } catch (e) {
        console.error("[EQ Store] setVirtualizer gagal:", e);
      } finally {
        noteSetterEnd(h);
      }
    })();
  },
});

const pushReverbThrottled = createEffectPusher({
  throttleName: "reverb",
  throttleMs: EFFECT_PUSH_THROTTLE_MS,
  send: (value, sessionId) => {
    // Opsi 3 (log #15): kembalikan janji — lihat pushBassBoostThrottled.
    return (async () => {
      const h = noteSetterStart("setReverb");
      try {
        await NativeDSPModule.setReverbPreset(value, sessionId);
      } catch (e) {
        console.error("[EQ Store] setReverbPreset gagal:", e);
      } finally {
        noteSetterEnd(h);
      }
    })();
  },
});

/** Batalkan trailing fire ketiga pusher di atas (lihat resetToDefault). */
const cancelPendingEffectPushes = () => {
  pushBassBoostThrottled.cancelPending();
  pushVirtualizerThrottled.cancelPending();
  pushReverbThrottled.cancelPending();
};

// N29: counter penambah keunikan id preset custom (lihat saveCustomPreset).
let _customPresetSeq = 0;

// Batalkan update store yang masih tertunda (pending trailing flush).
// Dipanggil aksi yang mengganti bands secara wholesale (preset, reset,
// setBandsGain) supaya flush basi tidak menimpa bands baru mereka.
// (2026-11-20, bagian 3): mencakup juga flush skalar tertunda
// (bass/widener/reverb/gain) — alasan yang sama.
const cancelPendingStoreUpdate = () => {
  bandsPusher.cancelPending();
  scalarPusher.cancelPending();
};

export const useEqualizerStore = create<EqualizerStore>()(
  persist(
    (set, get) => ({
      // --- Initial State ---
      bands: makeBands([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      activePresetId: "flat",
      // Master EQ ON by default (2026-12-02): instalasi baru langsung
      // bisa memakai kontrol DSP; kurva tetap Flat 0 dB. Nilai persist
      // pengguna lama menang saat rehydrate, tidak berubah.
      isEQEnabled: true,
      isBassEnabled: true,
      isVirtualizerEnabled: true,
      isReverbEnabled: true,
      customPresets: [],
      bassStrength: 0,
      reverbPreset: 0,
      virtualizerLevel: 0,
      masterGain: MASTER_GAIN_DEFAULT,
      balance: BALANCE_DEFAULT,
      crossfeedStrength: CROSSFEED_DEFAULT,
      highPassHz: 0,
      lowPassHz: 20000,
      monoEnabled: false,
      swapChannelsEnabled: false,
      invertLeftEnabled: false,
      invertRightEnabled: false,
      leftDelayMs: 0,
      rightDelayMs: 0,
      ditherEnabled: false,
      loudnessStrength: 0,
      compressorEnabled: false,
      compressorThresholdDb: -18,
      compressorRatio: 4,
      compressorAttackMs: 10,
      compressorReleaseMs: 200,
      compressorKneeDb: 6,
      compressorMakeupDb: 0,
      convolverWetMix: 1,
      audioSessionId: -1,
      isInitialized: false,
      eqEnabledBeforeBitPerfect: null,

      // --- Actions ---

      setEqEnabledBeforeBitPerfect: (value: boolean | null) => {
        set({ eqEnabledBeforeBitPerfect: value });
      },

      initialize: async () => {
        if (get().isInitialized) return;
        console.log("[EQ Store] Initializing...");

        if (Platform.OS !== "android") {
          set({ isInitialized: true });
          return;
        }

        try {
          const sessionId = await getCurrentSessionId();
          // LY-6: tanpa sesi, applyAll di bawah tidak bisa mendorong
          // apa pun ke native (finalSessionId <= 0 → return false).
          // JANGAN kunci isInitialized=true di sini — biarkan
          // bootNativeSync mencoba lagi sekali. Dulu timer 1 dtk
          // memanggil initialize() sekali lalu catch mengunci
          // isInitialized, jadi EQ tersimpan tidak pernah diterapkan
          // bila sesi belum ada saat itu.
          if (sessionId <= 0) {
            console.warn(
              "[EQ Store] initialize: belum ada audio session — tunda (bootNativeSync akan retry)",
            );
            return;
          }
          set({ audioSessionId: sessionId, isInitialized: true });
          // EQ-17: terbitkan token sesi untuk pushDsp.
          setDspSessionId(sessionId);

          // P0: samakan flag native dengan isEQEnabled yang dipersist —
          // native default eqEnabled=true, jadi boot dengan EQ mati harus
          // mendorong false (kalau tidak, rantai memproses walau UI bilang
          // mati — walau dengan parameter default yang netral).
          try {
            await NativeDSPModule?.setEqEnabled?.(
              get().isEQEnabled,
              sessionId,
            );
          } catch (e) {
            console.error("[EQ Store] setEqEnabled gagal:", e);
          }

          if (get().isEQEnabled) {
            await applyAllEffectsToNative(get(), "initialize");
          }

          // Crossfade (2026-11-20): restore DI LUAR gate EQ — nilai
          // ini hidup di PlaybackController (fade track), bukan di
          // rantai DSP, jadi harus pulih walau EQ master mati (mode
          // DSP dengan EQ mati tetap mem-fade ekor lagu). applyAll
          // di atas juga mendorongnya bila EQ menyala; pemulihan di
          // sini menutup kasus EQ mati.
          try {
            await useCrossfadeStore.getState().restoreToNative();
          } catch (e) {
            console.error("[EQ Store] restore crossfade gagal:", e);
          }

          // Gapless (2026-11-20): restore DI LUAR gate EQ — sama
          // seperti crossfade (hidup di PlaybackController, bukan di
          // rantai DSP). applyAll di atas juga mendorongnya bila EQ
          // menyala; pemulihan di sini menutup kasus EQ mati.
          try {
            await useGaplessStore.getState().restoreToNative();
          } catch (e) {
            console.error("[EQ Store] restore gapless gagal:", e);
          }

          // Koreksi headphone (EQ-21, 2026-11-26): restore DI LUAR
          // gate EQ — koreksi hidup di luar rantai EQ 10-band dan
          // harus pulih walau EQ master mati. Native melupakan preset
          // saat proses mati; tanpa ini UI mengklaim "aktif" tapi
          // tidak ada koreksi sampai user men-tap ulang profilnya.
          try {
            await useHeadphoneStore.getState().restoreToNative();
          } catch (e) {
            console.error("[EQ Store] restore headphone gagal:", e);
          }
        } catch {
          set({ isInitialized: true });
        }
      },

      setAudioSessionId: (id: number) => {
        // EQ-20: sesi baru = engine/session dibuat ulang = native lupa
        // IR-nya. Reset penanda supaya apply berikut memuat ulang IR
        // (bukan skip karena mengira IR lama masih ada).
        if (id !== get().audioSessionId) {
          resetConvolverIrLoaded();
        }
        // EQ-17: terbitkan token sesi untuk pushDsp.
        setDspSessionId(id);
        set({ audioSessionId: id });
        if (get().isEQEnabled) {
          applyAllEffectsToNative(get(), "setAudioSessionId");
        }
      },

      toggleEQ: async () => {
        const newState = !get().isEQEnabled;
        await get().setEQEnabled(newState);
      },

      setEQEnabled: async (enabled: boolean) => {
        set({ isEQEnabled: enabled });
        const sessionId = get().audioSessionId;
        // P0 (2026-11-19): dorong flag eqEnabled ke native — inilah yang
        // benar-benar membypass rantai DSP saat OFF (DSPConfig.enabled).
        // releaseAllFX lama (no-op yang hanya resolve true) tidak lagi
        // dipanggil; flag ini satu-satunya mekanisme bypass. sessionId
        // diterima API tapi diabaikan native (F7: satu stream global).
        try {
          await NativeDSPModule?.setEqEnabled?.(enabled, sessionId);
        } catch (e) {
          console.error("[EQ Store] setEqEnabled gagal:", e);
        }
        if (enabled) {
          await applyAllEffectsToNative(get(), "setEQEnabled");
        }
      },

      // --- Individual Switch Actions ---

      // N23: panggilan native dibungkus try/catch — setter ini dipanggil
      // fire-and-forget dari useEqualizer/slider, jadi rejection bridge
      // (session belum siap, modul belum load) dulu jadi unhandled
      // rejection. State tetap disimpan (niat user); yang gagal hanya
      // dorongan ke native, dicatat di log.
      setBassEnabled: async (enabled: boolean) => {
        set({ isBassEnabled: enabled });
        const { isEQEnabled, audioSessionId, bassStrength } = get();
        if (isEQEnabled) {
          try {
            await NativeDSPModule.setBassBoost(
              enabled ? bassStrength : 0,
              audioSessionId,
            );
          } catch (e) {
            console.error("[EQ Store] setBassBoost gagal:", e);
          }
        }
      },

      setVirtualizerEnabled: async (enabled: boolean) => {
        set({ isVirtualizerEnabled: enabled });
        const { isEQEnabled, audioSessionId, virtualizerLevel } = get();
        if (isEQEnabled) {
          try {
            // DIAGNOSTIK SEMENTARA — bisa dicabut (audit setVirtualizer 2026-11-19, opsi B).
            console.log(`[EQ-DIAG] setVirtualizer via setVirtualizerEnabled strength=${enabled ? virtualizerLevel : 0}`);
            await NativeDSPModule.setVirtualizer(
              enabled ? virtualizerLevel : 0,
              audioSessionId,
            );
          } catch (e) {
            console.error("[EQ Store] setVirtualizer gagal:", e);
          }
        }
      },

      setReverbEnabled: async (enabled: boolean) => {
        set({ isReverbEnabled: enabled });
        const { isEQEnabled, audioSessionId, reverbPreset } = get();
        if (isEQEnabled) {
          try {
            await NativeDSPModule.setReverbPreset(
              enabled ? reverbPreset : 0,
              audioSessionId,
            );
          } catch (e) {
            console.error("[EQ Store] setReverbPreset gagal:", e);
          }
        }
      },

      // --- Value Adjustment Actions ---

      setBassBoost: async (strength: number) => {
        const clamped = Math.min(1000, Math.max(0, strength));
        // (logcat #9, bagian 3) store set() di-throttle (leading +
        // trailing, 100 ms) — layar + teks nilai mengejar ≤100 ms;
        // dorongan native di bawah tetap tiap tick via pusher.
        scalarPusher.push({ bassStrength: clamped });
        const { isEQEnabled, isBassEnabled, audioSessionId } = get();
        if (isEQEnabled && isBassEnabled) {
          // (logcat #9) throttle + fire-and-forget — JANGAN await native
          // per tick (dulu: 41 janji tak ter-resolve). Aksi kembali
          // segera; nilai terakhir dijamin trailing (lihat effectPusher).
          pushBassBoostThrottled.push(clamped, audioSessionId);
        }
      },

      setVirtualizer: async (level: number) => {
        const clamped = Math.min(1000, Math.max(0, level));
        // (logcat #9, bagian 3) store set() di-throttle — lihat setBassBoost.
        scalarPusher.push({ virtualizerLevel: clamped });
        const { isEQEnabled, isVirtualizerEnabled, audioSessionId } = get();
        if (isEQEnabled && isVirtualizerEnabled) {
          // (logcat #9) throttle + fire-and-forget — lihat setBassBoost.
          pushVirtualizerThrottled.push(clamped, audioSessionId);
        }
      },

      // Master gain (2026-11-19): mesin native-nya SUDAH lengkap sejak
      // lama (spec setMasterGain -> Kotlin -> JNI -> AudioEngine ->
      // AudioState clamp 0..4 -> GainNode di DSPChain), tapi NOL
      // pemanggil di src/ — slider ini yang pertama. Tanpa sessionId:
      // gain itu global engine (F7), bukan per-sesi, jadi yang di-gate
      // hanya isEQEnabled (mirip bass/widener, minus cek session).
      // State selalu disimpan (niat user); dorongan ke native yang gagal
      // hanya dicatat (pola N23). Tidak masuk profil preset (lihat
      // komentar MASTER_GAIN_* di atas).
      setMasterGain: async (gain: number) => {
        const clamped = clampMasterGain(gain);
        // (logcat #9, bagian 3) store set() di-throttle — lihat setBassBoost.
        scalarPusher.push({ masterGain: clamped });
        if (get().isEQEnabled) {
          masterGainPusher.push(clamped);
        }
      },

      // Stereo balance (2026-12-01): mesin native-nya SUDAH lengkap
      // sejak lama (spec setBalance -> Kotlin -> JNI -> AudioEngine ->
      // AudioState clamp [-1,1] -> AudioPipeline mDspConfig.balance di
      // ujung rantai), tapi NOL pemanggil di src/ — slider ini yang
      // pertama. Tanpa sessionId: balance itu global engine (seperti
      // master gain), jadi yang di-gate hanya isEQEnabled. State selalu
      // disimpan (niat user); dorongan ke native yang gagal hanya
      // dicatat (pola N23). Tidak masuk profil preset (lihat komentar
      // BALANCE_* di atas).
      setBalance: async (balance: number) => {
        const clamped = clampBalance(balance);
        // (logcat #9, bagian 3) store set() di-throttle — lihat setBassBoost.
        scalarPusher.push({ balance: clamped });
        if (get().isEQEnabled) {
          balancePusher.push(clamped);
        }
      },

      // Crossfeed (2026-12-01): pola setBalance di atas — mesin
      // native lengkap (spec setCrossfeedStrength -> Kotlin -> JNI
      // -> AudioEngine -> AudioState clamp [0,1] -> AudioPipeline
      // mDspConfig.crossfeedStrength -> CrossfeedProcessor di
      // DSPChain). Tanpa sessionId: crossfeed itu global engine
      // (seperti master gain), jadi yang di-gate hanya isEQEnabled.
      // State selalu disimpan (niat user); dorongan ke native yang
      // gagal hanya dicatat (pola N23). Tidak masuk profil preset
      // (lihat komentar CROSSFEED_* di atas). Gate headphone
      // terpisah: useCrossfeedGate memanggil setter ini dengan 0
      // saat perangkat bukan headphone.
      setCrossfeedStrength: async (strength: number) => {
        const clamped = clampCrossfeedStrength(strength);
        // (logcat #9, bagian 3) store set() di-throttle — lihat setBassBoost.
        scalarPusher.push({ crossfeedStrength: clamped });
        if (get().isEQEnabled) {
          crossfeedPusher.push(clamped);
        }
      },

      setHighPassHz: async (value: number) => {
        const clamped = clampHighPassHz(value);
        scalarPusher.push({ highPassHz: clamped });
        if (get().isEQEnabled) {
          highPassHzPusher.push(clamped);
        }
      },

      setLowPassHz: async (value: number) => {
        const clamped = clampLowPassHz(value);
        scalarPusher.push({ lowPassHz: clamped });
        if (get().isEQEnabled) {
          lowPassHzPusher.push(clamped);
        }
      },

      setMonoEnabled: async (value: boolean) => {
        set({ monoEnabled: value });
        if (get().isEQEnabled) {
          try {
            NativeDSPModule?.setMonoEnabled?.(value);
          } catch (e) {
            console.error("[EQ Store] setMonoEnabled gagal:", e);
          }
        }
      },

      setSwapChannelsEnabled: async (value: boolean) => {
        set({ swapChannelsEnabled: value });
        if (get().isEQEnabled) {
          try {
            NativeDSPModule?.setSwapChannelsEnabled?.(value);
          } catch (e) {
            console.error("[EQ Store] setSwapChannelsEnabled gagal:", e);
          }
        }
      },

      setInvertLeftEnabled: async (value: boolean) => {
        set({ invertLeftEnabled: value });
        if (get().isEQEnabled) {
          try {
            NativeDSPModule?.setInvertLeftEnabled?.(value);
          } catch (e) {
            console.error("[EQ Store] setInvertLeftEnabled gagal:", e);
          }
        }
      },

      setInvertRightEnabled: async (value: boolean) => {
        set({ invertRightEnabled: value });
        if (get().isEQEnabled) {
          try {
            NativeDSPModule?.setInvertRightEnabled?.(value);
          } catch (e) {
            console.error("[EQ Store] setInvertRightEnabled gagal:", e);
          }
        }
      },

      setLeftDelayMs: async (value: number) => {
        const clamped = clampChannelDelayMs(value);
        scalarPusher.push({ leftDelayMs: clamped });
        if (get().isEQEnabled) {
          leftDelayMsPusher.push(clamped);
        }
      },

      setRightDelayMs: async (value: number) => {
        const clamped = clampChannelDelayMs(value);
        scalarPusher.push({ rightDelayMs: clamped });
        if (get().isEQEnabled) {
          rightDelayMsPusher.push(clamped);
        }
      },

      setDitherEnabled: async (value: boolean) => {
        set({ ditherEnabled: value });
        if (get().isEQEnabled) {
          try {
            NativeDSPModule?.setDitherEnabled?.(value);
          } catch (e) {
            console.error("[EQ Store] setDitherEnabled gagal:", e);
          }
        }
      },

      setLoudnessStrength: async (value: number) => {
        const clamped = clampLoudnessStrength(value);
        scalarPusher.push({ loudnessStrength: clamped });
        if (get().isEQEnabled) {
          loudnessStrengthPusher.push(clamped);
        }
      },

      setCompressorEnabled: async (value: boolean) => {
        set({ compressorEnabled: value });
        if (get().isEQEnabled) {
          try {
            NativeDSPModule?.setCompressorEnabled?.(value);
          } catch (e) {
            console.error("[EQ Store] setCompressorEnabled gagal:", e);
          }
        }
      },

      setCompressorThresholdDb: async (value: number) => {
        const clamped = clampCompressorThresholdDb(value);
        scalarPusher.push({ compressorThresholdDb: clamped });
        if (get().isEQEnabled) {
          compressorThresholdDbPusher.push(clamped);
        }
      },

      setCompressorRatio: async (value: number) => {
        const clamped = clampCompressorRatio(value);
        scalarPusher.push({ compressorRatio: clamped });
        if (get().isEQEnabled) {
          compressorRatioPusher.push(clamped);
        }
      },

      setCompressorAttackMs: async (value: number) => {
        const clamped = clampCompressorAttackMs(value);
        scalarPusher.push({ compressorAttackMs: clamped });
        if (get().isEQEnabled) {
          compressorAttackMsPusher.push(clamped);
        }
      },

      setCompressorReleaseMs: async (value: number) => {
        const clamped = clampCompressorReleaseMs(value);
        scalarPusher.push({ compressorReleaseMs: clamped });
        if (get().isEQEnabled) {
          compressorReleaseMsPusher.push(clamped);
        }
      },

      setCompressorKneeDb: async (value: number) => {
        const clamped = clampCompressorKneeDb(value);
        scalarPusher.push({ compressorKneeDb: clamped });
        if (get().isEQEnabled) {
          compressorKneeDbPusher.push(clamped);
        }
      },

      setCompressorMakeupDb: async (value: number) => {
        const clamped = clampCompressorMakeupDb(value);
        scalarPusher.push({ compressorMakeupDb: clamped });
        if (get().isEQEnabled) {
          compressorMakeupDbPusher.push(clamped);
        }
      },

      setConvolverWetMix: async (value: number) => {
        const clamped = clampConvolverWetMix(value);
        scalarPusher.push({ convolverWetMix: clamped });
        if (get().isEQEnabled) {
          convolverWetMixPusher.push(clamped);
        }
      },

      setReverb: async (preset: number) => {
        const clamped = Math.min(6, Math.max(0, preset));
        // (logcat #9, bagian 3) store set() di-throttle — lihat setBassBoost.
        scalarPusher.push({ reverbPreset: clamped });
        const { isEQEnabled, isReverbEnabled, audioSessionId } = get();
        if (isEQEnabled && isReverbEnabled) {
          // (logcat #9) throttle + fire-and-forget — lihat setBassBoost.
          pushReverbThrottled.push(clamped, audioSessionId);
        }
      },

      setBandGain: (index: number, gain: number) => {
        const clampedGain = clampBandGain(gain);
        // EQ-1/EQ-13 (Fix G): jangan set() tiap tick drag — bandsPusher
        // men-throttle store (leading + trailing, 100 ms). Snapshot
        // dihitung dari pending bila ada (merge), supaya perubahan band
        // lain dalam jendela yang sama tidak tertimpa.
        bandsPusher.push({ index, gain: clampedGain });

        // J1-2: jangan kirim tiap tick drag ke native — throttle (leading +
        // trailing) via apply penuh. Dipanggil tiap tick seperti semula;
        // apply membaca snapshot PENDING store bila ada (N24), jadi nilai
        // akhir selalu terkirim walau flush store belum jalan saat timer
        // apply fire.
        eqApplyPusher.push(undefined);
      },

      // (Item 7) Trailing flush saat drag band / kurva dilepas: tulis
      // snapshot bands pending ke store SEKARANG, lalu kirim ke native
      // SEKARANG (bukan menunggu timer trailing ≤100 ms). Urutan dijaga:
      // store dulu, apply sesudahnya — apply membaca bands store yang
      // sudah final. Tanpa pending, keduanya no-op (tidak ada kiriman
      // ganda; tick terakhir sudah terkirim leading). Idempotent: flush
      // kedua berturut-turut tidak mengirim apa-apa.
      flushBandDrag: () => {
        bandsPusher.flush();
        eqApplyPusher.flush();
      },

      // (Item 7) Trailing flush saat slider bass dilepas: pusher bass
      // mengirim nilai pending SEKARANG + store skalar ikut di-flush
      // supaya teks nilai langsung menunjukkan nilai akhir. Tanpa
      // pending, no-op.
      flushBassBoostDrag: () => {
        pushBassBoostThrottled.flush();
        scalarPusher.flush();
      },

      // (Item 7) Sama seperti flushBassBoostDrag, untuk pelebar stereo.
      flushVirtualizerDrag: () => {
        pushVirtualizerThrottled.flush();
        scalarPusher.flush();
      },

      // (Item 7) Sama seperti flushBassBoostDrag, untuk master gain:
      // dorongan native pending dikirim SEKARANG (gain efektif, faktor
      // RG terbaru) + store skalar ikut di-flush.
      flushMasterGainDrag: () => {
        masterGainPusher.flush();
        scalarPusher.flush();
      },

      // (Item 7) Sama seperti flushMasterGainDrag, untuk balance:
      // dorongan native pending dikirim SEKARANG + store skalar ikut
      // di-flush.
      flushBalanceDrag: () => {
        balancePusher.flush();
        scalarPusher.flush();
      },

      // (Item 7) Sama seperti flushBalanceDrag, untuk crossfeed:
      // dorongan native pending dikirim SEKARANG + store skalar ikut
      // di-flush.
      flushCrossfeedDrag: () => {
        crossfeedPusher.flush();
        scalarPusher.flush();
      },

      flushUtilityDrag: () => {
        utilityPushers.forEach((p) => p.flush());
        scalarPusher.flush();
      },

      setBandsGain: async (gains: number[]) => {
        // Fix G: batalkan trailing flush setBandGain yang masih tertunda —
        // bands baru dari aksi ini yang berlaku, bukan snapshot drag basi.
        cancelPendingStoreUpdate();
        // Clamp dipakai untuk state DAN yang dikirim ke native (dulu
        // native menerima gains mentah tanpa clamp).
        const clampedGains = gains.map((g) => clampBandGain(g));
        const newBands = get().bands.map((b, i) => ({
          ...b,
          gain: clampedGains[i] ?? b.gain,
        }));
        set({ bands: newBands, activePresetId: "custom" });

        if (get().isEQEnabled && NativeDSPModule?.setFullEqualizer) {
          await NativeDSPModule.setFullEqualizer(clampedGains, get().audioSessionId);
        }
      },

      applyPreset: (presetId: string) => {
        const preset =
          ALL_PRESETS.find((p) => p.id === presetId) ||
          get().customPresets.find((p) => p.id === presetId);
        if (preset) {
          // Fix G: batalkan trailing flush setBandGain yang masih tertunda.
          cancelPendingStoreUpdate();
          // (B14-M-H2): jangan salin verbatim — preset lama (custom,
          // tersimpan sebelum ±10 dB) bisa membawa gain ±12.
          const newBands = clampPresetBands(preset.bands);
          set({ activePresetId: presetId, bands: newBands });
          // D1: preset adalah PROFIL penuh, bukan kurva saja — terapkan
          // efek bila preset mendefinisikannya. undefined = biarkan nilai
          // saat ini (preset bawaan yang EQ-only tidak me-reset efek).
          if (preset.bassBoost !== undefined)
            void get().setBassBoost(preset.bassBoost);
          if (preset.virtualizer !== undefined) {
            // DIAGNOSTIK SEMENTARA — bisa dicabut (audit setVirtualizer 2026-11-19, opsi B).
            console.log(`[EQ-DIAG] setVirtualizer via applyPreset preset=${presetId} virtualizer=${preset.virtualizer}`);
            void get().setVirtualizer(preset.virtualizer);
          }
          if (preset.reverb !== undefined)
            void get().setReverb(preset.reverb);
          // (logcat #9, bagian 3): flush skalar tertunda SEKARANG —
          // preset adalah aksi diskrit, store harus langsung menunjukkan
          // nilai preset (bukan nilai drag sebelumnya sampai trailing
          // flush jalan). Apply di bawah membaca state segar karenanya
          // (jaring pengaman N24 skalar tetap ada untuk jalur lain).
          scalarPusher.flush();
          if (get().isEQEnabled) {
            applyAllEffectsToNative(get(), "applyPreset");
          }
        }
      },

      saveCustomPreset: (name: string) => {
        // N29: id dulu `custom_${Date.now()}` — dua save dalam 1 ms
        // menghasilkan ID identik; deleteCustomPreset (filter by id)
        // menghapus keduanya sekaligus dan applyPreset menemukan yang
        // pertama saja. Tambah counter proses + cek tabrakan dengan id
        // yang sudah ada (pengaman bila jam mundur / id lama tersimpan).
        let id = `custom_${Date.now()}_${++_customPresetSeq}`;
        while (get().customPresets.some((p) => p.id === id)) {
          id = `custom_${Date.now()}_${++_customPresetSeq}`;
        }
        const newPreset: Preset = {
          id,
          name,
          isCustom: true,
          bands: JSON.parse(JSON.stringify(get().bands)),
          // D1: simpan racikan lengkap, bukan kurva saja.
          bassBoost: get().bassStrength,
          virtualizer: get().virtualizerLevel,
          reverb: get().reverbPreset,
        };
        set({
          customPresets: [...get().customPresets, newPreset],
          activePresetId: newPreset.id,
        });
      },

      deleteCustomPreset: (id: string) => {
        const filtered = get().customPresets.filter((p) => p.id !== id);
        set({ customPresets: filtered });
        if (get().activePresetId === id) get().applyPreset("flat");
      },

      resetToDefault: async () => {
        // Fix G: batalkan trailing flush setBandGain yang masih tertunda.
        cancelPendingStoreUpdate();
        // (logcat #9) batalkan juga trailing fire ketiga pusher efek —
        // nilai drag basi tidak boleh menimpa reset sesudahnya.
        cancelPendingEffectPushes();
        utilityPushers.forEach((p) => p.cancelPending());
        // Reset mencakup HRTF + convolver + koreksi headphone
        // (2026-11-19, ronde clean-cozy; convolver 2026-11-20):
        // "netral" berarti semua pemrosesan DSP kembali netral, bukan
        // hanya kurva + efek. HRTF dimatikan dulu supaya
        // applyAllEffectsToNative di bawah mengirim hrtf=0; convolver
        // dimatikan dengan cara yang sama (IR yang dimuat TETAP
        // tersimpan — reset hanya mematikan toggle, file tidak dihapus);
        // koreksi dimatikan lewat deactivate() (native + state
        // headphoneStore).
        void useHrtfStore.getState().setHrtfEnabled(false);
        void useConvolverStore.getState().setConvolverEnabled(false);
        await useHeadphoneStore.getState().deactivate();
        set({
          bands: makeBands([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
          activePresetId: "flat",
          bassStrength: 0,
          virtualizerLevel: 0,
          reverbPreset: 0,
          masterGain: MASTER_GAIN_DEFAULT,
          balance: BALANCE_DEFAULT,
          crossfeedStrength: CROSSFEED_DEFAULT,
          convolverWetMix: 1,
          compressorMakeupDb: 0,
          compressorKneeDb: 6,
          compressorReleaseMs: 200,
          compressorAttackMs: 10,
          compressorRatio: 4,
          compressorThresholdDb: -18,
          compressorEnabled: false,
          loudnessStrength: 0,
          ditherEnabled: false,
          rightDelayMs: 0,
          leftDelayMs: 0,
          invertRightEnabled: false,
          invertLeftEnabled: false,
          swapChannelsEnabled: false,
          monoEnabled: false,
          lowPassHz: 20000,
          highPassHz: 0,
        });
        if (get().isEQEnabled) {
          await applyAllEffectsToNative(get(), "resetToDefault");
        }
      },
    }),
    {
      name: "equalizer-storage",
      storage: createJSONStorage(() => AsyncStorage),
      // (B14-M-H2): version 1 = clamp gain band ke ±10 saat rehydrate.
      // State tersimpan lama (version 0 / tanpa version) bisa membawa
      // bands + customPresets ±12; migrate jalan sekali untuk state itu.
      // Preset bawaan maks ±6 — tidak berubah.
      // version 2 = master gain jadi preamp −12..+12 dB: nilai linear
      // lama di luar [0.251, 3.98] di-clamp saat dibaca (0 lama = mute
      // -> lantai −12 dB; 1.5 lama = +3.52 dB, tetap dalam rentang).
      version: 2,
      migrate: (persistedState: any, _version: number) => {
        if (!persistedState || typeof persistedState !== "object") {
          return persistedState;
        }
        const s = { ...persistedState };
        if (Array.isArray(s.bands)) {
          s.bands = clampPresetBands(s.bands);
        }
        if (Array.isArray(s.customPresets)) {
          s.customPresets = s.customPresets.map((p: any) => ({
            ...p,
            bands: Array.isArray(p?.bands)
              ? clampPresetBands(p.bands)
              : p?.bands,
          }));
        }
        if (s.masterGain !== undefined) {
          s.masterGain = clampMasterGain(s.masterGain);
        }
        if (s.balance !== undefined) {
          s.balance = clampBalance(s.balance);
        }
        if (s.crossfeedStrength !== undefined) {
          s.crossfeedStrength = clampCrossfeedStrength(s.crossfeedStrength);
        }
        if (s.highPassHz !== undefined) {
          s.highPassHz = clampHighPassHz(s.highPassHz);
        }
        if (s.lowPassHz !== undefined) {
          s.lowPassHz = clampLowPassHz(s.lowPassHz);
        }
        if (s.monoEnabled !== undefined) {
          s.monoEnabled = s.monoEnabled === true;
        }
        if (s.swapChannelsEnabled !== undefined) {
          s.swapChannelsEnabled = s.swapChannelsEnabled === true;
        }
        if (s.invertLeftEnabled !== undefined) {
          s.invertLeftEnabled = s.invertLeftEnabled === true;
        }
        if (s.invertRightEnabled !== undefined) {
          s.invertRightEnabled = s.invertRightEnabled === true;
        }
        if (s.leftDelayMs !== undefined) {
          s.leftDelayMs = clampChannelDelayMs(s.leftDelayMs);
        }
        if (s.rightDelayMs !== undefined) {
          s.rightDelayMs = clampChannelDelayMs(s.rightDelayMs);
        }
        if (s.ditherEnabled !== undefined) {
          s.ditherEnabled = s.ditherEnabled === true;
        }
        if (s.loudnessStrength !== undefined) {
          s.loudnessStrength = clampLoudnessStrength(s.loudnessStrength);
        }
        if (s.compressorEnabled !== undefined) {
          s.compressorEnabled = s.compressorEnabled === true;
        }
        if (s.compressorThresholdDb !== undefined) {
          s.compressorThresholdDb = clampCompressorThresholdDb(s.compressorThresholdDb);
        }
        if (s.compressorRatio !== undefined) {
          s.compressorRatio = clampCompressorRatio(s.compressorRatio);
        }
        if (s.compressorAttackMs !== undefined) {
          s.compressorAttackMs = clampCompressorAttackMs(s.compressorAttackMs);
        }
        if (s.compressorReleaseMs !== undefined) {
          s.compressorReleaseMs = clampCompressorReleaseMs(s.compressorReleaseMs);
        }
        if (s.compressorKneeDb !== undefined) {
          s.compressorKneeDb = clampCompressorKneeDb(s.compressorKneeDb);
        }
        if (s.compressorMakeupDb !== undefined) {
          s.compressorMakeupDb = clampCompressorMakeupDb(s.compressorMakeupDb);
        }
        if (s.convolverWetMix !== undefined) {
          s.convolverWetMix = clampConvolverWetMix(s.convolverWetMix);
        }
        return s;
      },
      partialize: (state) => ({
        bands: state.bands,
        activePresetId: state.activePresetId,
        customPresets: state.customPresets,
        bassStrength: state.bassStrength,
        virtualizerLevel: state.virtualizerLevel,
        reverbPreset: state.reverbPreset,
        masterGain: state.masterGain,
        balance: state.balance,
        crossfeedStrength: state.crossfeedStrength,
        convolverWetMix: state.convolverWetMix,
        compressorMakeupDb: state.compressorMakeupDb,
        compressorKneeDb: state.compressorKneeDb,
        compressorReleaseMs: state.compressorReleaseMs,
        compressorAttackMs: state.compressorAttackMs,
        compressorRatio: state.compressorRatio,
        compressorThresholdDb: state.compressorThresholdDb,
        compressorEnabled: state.compressorEnabled,
        loudnessStrength: state.loudnessStrength,
        ditherEnabled: state.ditherEnabled,
        rightDelayMs: state.rightDelayMs,
        leftDelayMs: state.leftDelayMs,
        invertRightEnabled: state.invertRightEnabled,
        invertLeftEnabled: state.invertLeftEnabled,
        swapChannelsEnabled: state.swapChannelsEnabled,
        monoEnabled: state.monoEnabled,
        lowPassHz: state.lowPassHz,
        highPassHz: state.highPassHz,
        isEQEnabled: state.isEQEnabled,
        isBassEnabled: state.isBassEnabled,
        isVirtualizerEnabled: state.isVirtualizerEnabled,
        isReverbEnabled: state.isReverbEnabled,
        // Penanda DSP Guard ikut dipersist: preferensi "EQ menyala di
        // mode DSP" harus tahan restart — kalau tidak, guard yang
        // mematikan EQ saat masuk bit-perfect tetap menghancurkan
        // preferensi itu setiap kali app di-restart di mode bit-perfect.
        eqEnabledBeforeBitPerfect: state.eqEnabledBeforeBitPerfect,
      }),
    },
  ),
);

// EQ-10/LY-6/LIB-14: initialize() TIDAK lagi dipicu timer 1 dtk di
// module-scope — timer itu balapan dengan rehydrate persist (EQ-10:
// EQ tersimpan tidak diterapkan bila rehydrate >1 dtk) dan dengan
// engine (LY-6: sesi -1 → applyAll dilewati, tanpa retry). Sekarang
// bootNativeSync() (dipanggil performInitialization di _layout sesudah
// izin + engine + hydrate, sebelum setAudioMode) yang memanggilnya.

// ReplayGain (2026-11-20): langganan perubahan state RG — SETIAP
// perubahan (toggle, ganti mode, tag lagu aktif) menghitung ulang gain
// efektif dan mendorongnya ke native bila berubah. Ini yang membuat
// toggle berlaku ke lagu yang sedang diputar tanpa restart, dan yang
// membuat playerStore/Settings tidak perlu mendorong gain sendiri
// (mereka hanya mengubah state RG / memanggil applyReplayGainForSong).
// Di-gate isEQEnabled seperti setMasterGain: di bit-perfect / EQ mati,
// GainNode memang tidak hidup, jadi tidak ada yang didorong. Nilai
// terakhir yang didorong dicatat supaya perubahan state RG yang tidak
// mengubah gain efektif tidak membanjiri bridge.
let _rgLastPushedEffective: number | null = null;
useReplayGainStore.subscribe((state, prev) => {
  // Abaikan perubahan no-op (mis. rehydrate persist yang menulis ulang
  // nilai yang sama persis): tanpanya, rehydrate saat boot ikut memanggil
  // masterGainPusher dan "memakan" jendela throttle 100 ms —
  // setMasterGain pertama sesudahnya jadi trailing, bukan leading.
  if (
    state.isReplayGainEnabled === prev.isReplayGainEnabled &&
    state.replayGainMode === prev.replayGainMode &&
    state.currentTags === prev.currentTags &&
    state.currentSongId === prev.currentSongId
  ) {
    return;
  }
  const { masterGain, isEQEnabled } = useEqualizerStore.getState();
  if (!isEQEnabled) return;
  const userGain = clampMasterGain(masterGain ?? MASTER_GAIN_DEFAULT);
  const effective = getEffectiveMasterGain(userGain);
  if (
    _rgLastPushedEffective !== null &&
    Math.abs(effective - _rgLastPushedEffective) < 1e-6
  ) {
    return;
  }
  _rgLastPushedEffective = effective;
  masterGainPusher.push(userGain);
});
