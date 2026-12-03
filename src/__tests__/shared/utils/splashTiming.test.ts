// Penjaga durasi splash: diperpanjang atas permintaan csheva
// (2026-12-03) dari hold 700 ms + interstitial 900 ms menjadi
// 900 ms + 1.200 ms, tapi tetap terikat supaya cold start tidak
// diam-diam jadi 5 detik.
import {
  SPLASH_EXTRA_MS,
  SPLASH_HOLD_MS,
  SPLASH_IMAGE_MS,
  SPLASH_READY_DELAY_MS,
} from "@/shared/utils/splashTiming";

describe("splashTiming", () => {
  it("menahan splash native 900 ms (batas 900–1100 ms)", () => {
    expect(SPLASH_HOLD_MS).toBe(900);
    expect(SPLASH_HOLD_MS).toBeGreaterThanOrEqual(900);
    expect(SPLASH_HOLD_MS).toBeLessThanOrEqual(1100);
  });

  it("interstitial splash.png tampil 1.200 ms (batas 1.100–1.400 ms)", () => {
    expect(SPLASH_IMAGE_MS).toBe(1200);
    expect(SPLASH_IMAGE_MS).toBeGreaterThanOrEqual(1100);
    expect(SPLASH_IMAGE_MS).toBeLessThanOrEqual(1400);
  });

  it("total tambahan first-run 2.100 ms, tidak lebih dari 2,3 detik", () => {
    expect(SPLASH_EXTRA_MS).toBe(SPLASH_HOLD_MS + SPLASH_IMAGE_MS);
    expect(SPLASH_EXTRA_MS).toBe(2100);
    expect(SPLASH_EXTRA_MS).toBeLessThanOrEqual(2300);
  });

  it("jeda lama sebelum ready tidak berubah (200 ms)", () => {
    expect(SPLASH_READY_DELAY_MS).toBe(200);
  });
});
