// src/__tests__/features/crossfeed/crossfeedGate.test.ts
//
// Gate crossfeed (2026-12-01): crossfeed hanya di headphone — pola
// yang sama dengan HRTF (langkah 6, 2026-11-19). Murni — tanpa
// React Native / store.
//
// Beda kunci dari auto-off koreksi headphone: koreksi mati hanya saat
// rute PINDAH dari kabel ke bukan kabel; crossfeed mati kapan pun
// perangkat AKTIF bukan headphone (termasuk BT -> speaker dan
// speaker -> speaker).

import {
  isCrossfeedAllowedDevice,
  shouldAutoDisableCrossfeed,
} from "@/features/crossfeed/crossfeedGate";

describe("shouldAutoDisableCrossfeed", () => {
  it("headphone dicabut (headset/usb -> speaker) saat crossfeed aktif -> mati", () => {
    expect(shouldAutoDisableCrossfeed("headset", "speaker", 0.5)).toBe(true);
    expect(shouldAutoDisableCrossfeed("usb", "speaker", 0.5)).toBe(true);
  });

  it("headphone -> earpiece/hdmi/line_out/unknown saat aktif -> mati", () => {
    expect(shouldAutoDisableCrossfeed("headset", "earpiece", 0.5)).toBe(true);
    expect(shouldAutoDisableCrossfeed("headset", "hdmi", 0.5)).toBe(true);
    expect(shouldAutoDisableCrossfeed("headset", "line_out", 0.5)).toBe(true);
    expect(shouldAutoDisableCrossfeed("usb", "unknown", 0.5)).toBe(true);
  });

  it("perangkat belum diketahui (next null) -> tidak memicu (EQ-25: null = tak diketahui, bukan dicabut)", () => {
    expect(shouldAutoDisableCrossfeed("headset", null, 0.5)).toBe(false);
    expect(shouldAutoDisableCrossfeed("bluetooth", null, 0.5)).toBe(false);
    expect(shouldAutoDisableCrossfeed(null, null, 0.5)).toBe(false);
  });

  it("Bluetooth -> speaker JUGA mati (beda dari koreksi: crossfeed tidak punya lingkup kabel)", () => {
    expect(shouldAutoDisableCrossfeed("bluetooth", "speaker", 0.5)).toBe(true);
    expect(shouldAutoDisableCrossfeed("bluetooth", "line_out", 0.5)).toBe(true);
  });

  it("speaker -> speaker tetap mati kalau crossfeed somehow menyala", () => {
    expect(shouldAutoDisableCrossfeed("speaker", "speaker", 0.5)).toBe(true);
    expect(shouldAutoDisableCrossfeed("unknown", "speaker", 0.5)).toBe(true);
  });

  it("antar headphone tidak mati (ganti jack/DAC/TWS)", () => {
    expect(shouldAutoDisableCrossfeed("headset", "usb", 0.5)).toBe(false);
    expect(shouldAutoDisableCrossfeed("usb", "headset", 0.5)).toBe(false);
    expect(shouldAutoDisableCrossfeed("headset", "bluetooth", 0.5)).toBe(false);
    expect(shouldAutoDisableCrossfeed("bluetooth", "headset", 0.5)).toBe(false);
    expect(shouldAutoDisableCrossfeed("bluetooth", "bluetooth", 0.5)).toBe(false);
  });

  it("bukan headphone -> headphone tidak auto-ON (tetap mati, user yang menyalakan)", () => {
    expect(shouldAutoDisableCrossfeed("speaker", "headset", 0.5)).toBe(false);
    expect(shouldAutoDisableCrossfeed("speaker", "bluetooth", 0.5)).toBe(false);
  });

  it("crossfeed sudah mati (strength 0) -> tidak memicu", () => {
    expect(shouldAutoDisableCrossfeed("headset", "speaker", 0)).toBe(false);
    expect(shouldAutoDisableCrossfeed("usb", null, 0)).toBe(false);
  });

  it("observasi pertama yang sudah berisi tipe non-headphone TETAP diperiksa (EQ-24)", () => {
    // Dulu `prev === null` membuat observasi pertama apa pun lolos —
    // crossfeed ON bertahan di speaker bila poll pertama langsung speaker.
    expect(shouldAutoDisableCrossfeed(null, "speaker", 0.5)).toBe(true);
    expect(shouldAutoDisableCrossfeed(null, "earpiece", 0.5)).toBe(true);
    expect(shouldAutoDisableCrossfeed(null, "headset", 0.5)).toBe(false);
  });
});

describe("isCrossfeedAllowedDevice", () => {
  it("headset/usb/bluetooth diizinkan", () => {
    expect(isCrossfeedAllowedDevice("headset")).toBe(true);
    expect(isCrossfeedAllowedDevice("usb")).toBe(true);
    expect(isCrossfeedAllowedDevice("bluetooth")).toBe(true);
  });

  it("speaker/earpiece/hdmi/line_out/unknown tidak diizinkan", () => {
    expect(isCrossfeedAllowedDevice("speaker")).toBe(false);
    expect(isCrossfeedAllowedDevice("earpiece")).toBe(false);
    expect(isCrossfeedAllowedDevice("hdmi")).toBe(false);
    expect(isCrossfeedAllowedDevice("line_out")).toBe(false);
    expect(isCrossfeedAllowedDevice("unknown")).toBe(false);
  });

  it("belum diketahui (null/undefined) -> diizinkan sementara (jangan kunci slider sebelum poll pertama)", () => {
    expect(isCrossfeedAllowedDevice(null)).toBe(true);
    expect(isCrossfeedAllowedDevice(undefined)).toBe(true);
  });
});
