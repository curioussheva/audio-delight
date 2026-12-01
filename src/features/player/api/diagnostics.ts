/**
 * Audio Diagnostics — Top-down telemetry from JS.
 * Semua data diambil via NativePlaybackService, no native log needed.
 */

import { NativeModules } from "react-native";
// (E5, 2026-12-01) Fallback dulu `NativeModules.NativePlaybackModule`
// (jalur legacy) — kini spec TurboModule
// (TurboModuleRegistry.getEnforcing); modul bermigrasi ke TurboModule
// dan tidak lagi terdaftar di package legacy.
import NativePlaybackModule from "@/specs/NativePlaybackModule";

const NativePlaybackService = NativeModules.NativePlaybackService;

function getService() {
  return NativePlaybackService || NativePlaybackModule || null;
}

// ─────────────────────────────────────────────
// Single-shot snapshot
// ─────────────────────────────────────────────

export interface AudioSnapshot {
  timestamp: number;
  status: number;
  statusLabel: string;
  positionMs: number;
  currentTrack: string;
}

export async function getAudioSnapshot(): Promise<AudioSnapshot | null> {
  const svc = getService();
  if (!svc) {
    console.warn("[DIAG] No NativePlaybackService");
    return null;
  }

  try {
    // Support berbagai signature (promise / sync)
    const status = await Promise.resolve(
      typeof svc.getStatus === "function"
        ? svc.getStatus.length > 0
          ? new Promise((res) => svc.getStatus(res))
          : svc.getStatus()
        : 0,
    );
    const position = await Promise.resolve(
      typeof svc.getPosition === "function"
        ? svc.getPosition.length > 0
          ? new Promise((res) => svc.getPosition(res))
          : svc.getPosition()
        : 0,
    );
    const track = await Promise.resolve(
      typeof svc.getCurrentTrack === "function"
        ? svc.getCurrentTrack.length > 0
          ? new Promise((res) => svc.getCurrentTrack(res))
          : svc.getCurrentTrack()
        : "",
    );

    return {
      timestamp: Date.now(),
      status,
      statusLabel: status === 0 ? "STOPPED" : status === 1 ? "PLAYING" : status === 2 ? "PAUSED" : `UNKNOWN(${status})`,
      positionMs: typeof position === "number" ? position : 0,
      currentTrack: typeof track === "string" ? track : String(track),
    };
  } catch (e) {
    console.warn("[DIAG] Snapshot error:", e);
    return null;
  }
}

// ─────────────────────────────────────────────
// Continuous monitor
// ─────────────────────────────────────────────

export interface DiagnosticEvent {
  type: "SLOW" | "FAST" | "STUCK" | "RESUMED" | "STATE_CHANGE";
  detail: string;
  timestamp: number;
}

export interface AudioDiagnosticsHandle {
  stop: () => void;
  getEvents: () => DiagnosticEvent[];
  getLastSnapshot: () => AudioSnapshot | null;
}

export function startAudioDiagnostics(options?: {
  intervalMs?: number;
  speedLowThreshold?: number;
  speedHighThreshold?: number;
  verbose?: boolean;
}): AudioDiagnosticsHandle {
  const intervalMs = options?.intervalMs ?? 2000;
  const speedLow = options?.speedLowThreshold ?? 0.5;
  const speedHigh = options?.speedHighThreshold ?? 1.5;
  const verbose = options?.verbose ?? true;

  const events: DiagnosticEvent[] = [];
  let lastPosition = 0;
  let lastTime = Date.now();
  let lastStatus = -1;
  let lastSnapshot: AudioSnapshot | null = null;
  // 🔥 FIX: snapshot pertama tidak boleh dipakai hitung speed.
  //
  // Baseline (lastPosition=0, lastTime=now) di-set saat monitor dimulai, tapi
  // audio biasanya SUDAH bermain sebelum itu (user play → appState "ready"
  // → monitor mulai). Snapshot pertama melaporkan posisi yang sudah jalan
  // (mis. pos=2863ms), jadi deltaPos besar dan elapsed kecil → speed jadi
  // 2.69x padahal playback normal 1.00x.
  //
  // Gejala di log: "[DIAG] PLAYING pos=2863ms speed=2.69x" lalu snapshot
  // berikutnya semua 1.00x. Ini false positive yang menyesatkan diagnosa
  // masalah audio sungguhan.
  let isFirstSnapshot = true;

  // J1-4 (Batch JS-1): guard in-flight, pola _posInFlight playerStore.
  // getAudioSnapshot() menunggu bridge call; tanpa guard, tick berikut
  // tetap jalan kalau snapshot sebelumnya belum selesai dan panggilan
  // menumpuk. Monitor ini dev-only + interval orde detik, tapi guard
  // tetap murah dan konsisten dengan J1-1.
  let snapInFlight = false;

  const timer = setInterval(async () => {
    if (snapInFlight) return;
    snapInFlight = true;
    try {
      const snap = await getAudioSnapshot();
      if (!snap) return;
      lastSnapshot = snap;

      const now = snap.timestamp;
      const elapsed = (now - lastTime) / 1000;
      const deltaPos = (snap.positionMs - lastPosition) / 1000;

      // 🔥 FIX Bug #3: skip speed calc saat glitch-prone
      const MIN_ELAPSED_S = 0.3;
      const MAX_SPEED = 3.0;
      const MIN_SPEED = -0.5;

      const isStateChange = snap.status !== lastStatus;
      const suspiciousDrop = deltaPos < MIN_SPEED;
      const tooShortWindow = elapsed < MIN_ELAPSED_S;

      if (isStateChange) {
        events.push({
          type: "STATE_CHANGE",
          detail: `${lastStatus} → ${snap.status} (${snap.statusLabel})`,
          timestamp: now,
        });
        lastStatus = snap.status;
      }

      // Track change / seek / window pendek → reset baseline, skip speed
      if (suspiciousDrop || tooShortWindow) {
        lastPosition = snap.positionMs;
        lastTime = now;
        return;
      }

      // 🔥 FIX: snapshot pertama hanya untuk baseline, jangan hitung speed
      // (posisi yang dilaporkan sudah jalan sebelum monitor mulai).
      if (isFirstSnapshot) {
        isFirstSnapshot = false;
        lastPosition = snap.positionMs;
        lastTime = now;
        lastStatus = snap.status;
        return;
      }

      const speed = elapsed > 0 ? deltaPos / elapsed : 0;
      const speedInRange = speed >= MIN_SPEED && speed <= MAX_SPEED;

      // 🔥 FIX: status 1 = PLAYING (bukan 2)
      if (snap.status === 1 && speedInRange) {
        if (speed < speedLow && speed >= 0) {
          events.push({
            type: "SLOW",
            detail: `${speed.toFixed(2)}x (expected 1.0x)`,
            timestamp: now,
          });
        } else if (speed > speedHigh) {
          events.push({
            type: "FAST",
            detail: `${speed.toFixed(2)}x (expected 1.0x)`,
            timestamp: now,
          });
        }
      }

      const shouldLog =
        verbose &&
        speedInRange &&
        (snap.status === 1 || isStateChange ||
          (speed > 0 && Math.abs(speed - 1.0) > 0.5));

      if (shouldLog) {
        console.log(
          `[DIAG] ${snap.statusLabel} pos=${snap.positionMs}ms speed=${speed.toFixed(2)}x`,
        );
      }

      lastPosition = snap.positionMs;
      lastTime = now;
    } finally {
      snapInFlight = false;
    }
  }, intervalMs);

  return {
    stop: () => clearInterval(timer),
    getEvents: () => [...events],
    getLastSnapshot: () => lastSnapshot,
  };
}

// ─────────────────────────────────────────────
// Quick report
// ─────────────────────────────────────────────

export function printDiagnosticReport(handle: AudioDiagnosticsHandle) {
  const events = handle.getEvents();
  const snap = handle.getLastSnapshot();

  console.log("═══════════════════════════════════════════");
  console.log("  AUDIO DIAGNOSTIC REPORT");
  console.log("═══════════════════════════════════════════");
  console.log(`  Last snapshot: ${snap?.statusLabel ?? "N/A"} @ ${snap?.positionMs ?? 0}ms`);
  console.log(`  Total events:  ${events.length}`);

  const grouped = events.reduce((acc, e) => {
    acc[e.type] = (acc[e.type] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  for (const [type, count] of Object.entries(grouped)) {
    console.log(`  ${type}: ${count}x`);
  }

  console.log("═══════════════════════════════════════════");
}