// src/features/crossfeed/crossfeedGate.ts
//
// Gate crossfeed: efek ini hanya bermakna di headphone — bocoran
// antar kanal meniru dengar speaker, yang butuh dua telinga
// terisolasi. Di speaker, crosstalk di udara sudah terjadi sendiri
// (crossfeed hanya menyempitkan stereo tanpa manfaat) — keputusan
// yang sama dengan HRTF (2026-11-19, langkah 6) dan alasan yang
// sama dengan gate HRTF (lihat hrtfGate.ts).
//
// FUNGSI MURNI — tanpa React Native / store / native. Diuji di
// src/__tests__/features/crossfeed/crossfeedGate.test.ts.
//
// Perangkat yang diizinkan:
//   headset, usb  -> ya (jack / DAC USB — IEM & headphone kabel)
//   bluetooth     -> ya, DENGAN CATATAN yang sama dengan HRTF: bridge
//                    tidak bisa membedakan TWS dari speaker Bluetooth
//                    (keduanya melapor "bluetooth"). Crossfeed di
//                    speaker BT hanya menyempitkan stereo, tapi tidak
//                    merusak apa pun — v1 menerima ini.
//   speaker, earpiece, hdmi, line_out, unknown -> tidak.
//   line_out sengaja TIDAK: jack line-out masuk mixer/amplifier ->
//   speaker, bukan headphone (fail closed, sama seperti HRTF).
//
// Aturan yang sama dengan HRTF: TIDAK auto-ON saat headphone kembali
// (user yang menyalakan lagi). Observasi pertama yang SUDAH berisi
// tipe non-headphone tetap diperiksa (EQ-24); yang dilewati hanya
// bila perangkat belum diketahui (next null, EQ-25) — jangan matikan
// crossfeed yang dipersist ON hanya karena poll pertama belum kembali.

export type AudioDeviceTypeName =
  | "usb"
  | "speaker"
  | "headset"
  | "bluetooth"
  | "hdmi"
  | "earpiece"
  | "line_out"
  | "unknown";

/** Perangkat output tempat crossfeed diizinkan. */
export const CROSSFEED_DEVICE_TYPES: ReadonlySet<string> = new Set([
  "headset",
  "usb",
  "bluetooth",
]);

/**
 * Apakah crossfeed diizinkan di perangkat ini — untuk keadaan slider
 * di UI. null/undefined (belum diketahui) -> true: jangan kunci
 * slider karena poll pertama belum kembali; gate hook yang mematikan
 * crossfeed sendiri begitu perangkat diketahui bukan headphone.
 */
export function isCrossfeedAllowedDevice(
  deviceType: string | null | undefined,
): boolean {
  if (deviceType == null) return true;
  return CROSSFEED_DEVICE_TYPES.has(deviceType);
}

/**
 * Haruskah crossfeed dimatikan otomatis saat rute berpindah?
 * @param prevDeviceType tipe sebelumnya; null = observasi pertama
 *   (dipertahankan di signature untuk kompatibilitas — tidak lagi
 *   memengaruhi keputusan sejak EQ-24)
 * @param nextDeviceType tipe sekarang; null = perangkat belum diketahui
 * @param crossfeedStrength strength crossfeed sekarang (0 = sudah mati)
 */
export function shouldAutoDisableCrossfeed(
  prevDeviceType: string | null,
  nextDeviceType: string | null,
  crossfeedStrength: number,
): boolean {
  void prevDeviceType;
  if (!(crossfeedStrength > 0)) return false;
  // EQ-24: observasi pertama yang SUDAH berisi tipe non-headphone
  // (mis. speaker) tetap diperiksa — dulu `prev === null` membuat
  // observasi itu lolos dan efek ON bertahan di speaker.
  // EQ-25: lewati HANYA bila perangkat belum diketahui (next null).
  if (nextDeviceType === null) return false;
  return !CROSSFEED_DEVICE_TYPES.has(nextDeviceType);
}
