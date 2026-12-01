// src/features/crossfeed/hooks/useCrossfeedGate.ts
//
// Gate crossfeed di level root playback (dipasang di ThemedStack,
// _layout.tsx, di samping useHrtfGate): crossfeed dimatikan otomatis
// (strength -> 0) begitu perangkat aktif bukan headphone
// (speaker/earpiece/hdmi/line_out/unknown, atau perangkat hilang).
// TIDAK auto-ON saat headphone kembali — user yang menyalakan lagi
// (aturan yang sama dengan HRTF dan auto-off koreksi headphone).
//
// Pola mengikuti useHrtfGate: hook idempotent, membaca store yang
// sama (equalizerStore), hidup selama app ready — bukan hanya saat
// layar EQ terbuka (pelajaran P1-7).

import { useEffect, useRef } from "react";

import { useAudioOutput } from "@/features/hardware/hooks/useAudioOutput";
import { useEqualizerStore } from "@/features/equalizer/store/equalizerStore";
import {
  isCrossfeedAllowedDevice,
  shouldAutoDisableCrossfeed,
} from "../crossfeedGate";

export interface UseCrossfeedGateReturn {
  /** Slider crossfeed boleh dipakai (perangkat aktif headphone / belum tahu). */
  crossfeedAllowed: boolean;
  /** Tipe perangkat aktif sekarang; null = belum diketahui. */
  currentDeviceType: string | null;
}

export const useCrossfeedGate = (): UseCrossfeedGateReturn => {
  const crossfeedStrength = useEqualizerStore((s) => s.crossfeedStrength);
  const setCrossfeedStrength = useEqualizerStore(
    (s) => s.setCrossfeedStrength,
  );
  const { currentDevice } = useAudioOutput();

  const currentDeviceType = currentDevice?.type ?? null;
  const prevTypeRef = useRef<string | null>(null);

  useEffect(() => {
    // EQ-25: null = perangkat belum diketahui (stream memilih sendiri /
    // belum dibuka) — BUKAN bukan-headphone. Jangan picu auto-off dan
    // jangan simpan ke prevTypeRef.
    if (currentDeviceType === null) return;
    const prev = prevTypeRef.current;
    if (
      shouldAutoDisableCrossfeed(
        prev,
        currentDeviceType,
        crossfeedStrength,
      )
    ) {
      console.log(
        `[Crossfeed] Perangkat bukan headphone (${prev} -> ${currentDeviceType ?? "null"}) — crossfeed dimatikan otomatis.`,
      );
      void setCrossfeedStrength(0);
    }
    prevTypeRef.current = currentDeviceType;
  }, [currentDeviceType, crossfeedStrength, setCrossfeedStrength]);

  return {
    crossfeedAllowed: isCrossfeedAllowedDevice(currentDeviceType),
    currentDeviceType,
  };
};
