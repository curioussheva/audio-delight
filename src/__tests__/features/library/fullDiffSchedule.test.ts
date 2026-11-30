/**
 * LIB-47: jadwal full diff berkala — helper murni `isFullDiffDue`.
 */
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { version: "1.0.37" } },
}));

import {
  FULL_DIFF_INTERVAL_MS,
  getAppVersion,
  isFullDiffDue,
} from "@/features/library/services/fullDiffSchedule";

const NOW = 1_800_000_000_000;

describe("isFullDiffDue — LIB-47", () => {
  it("belum pernah full diff (null) → jatuh tempo", () => {
    expect(isFullDiffDue(null, null, "1.0.37", NOW)).toBe(true);
    expect(isFullDiffDue(undefined, undefined, "1.0.37", NOW)).toBe(true);
  });

  it("dalam interval + versi sama → TIDAK jatuh tempo", () => {
    expect(
      isFullDiffDue(NOW - FULL_DIFF_INTERVAL_MS + 1000, "1.0.37", "1.0.37", NOW),
    ).toBe(false);
    expect(isFullDiffDue(NOW - 1000, "1.0.37", "1.0.37", NOW)).toBe(false);
  });

  it("lewat interval (>= 7 hari) → jatuh tempo", () => {
    expect(
      isFullDiffDue(NOW - FULL_DIFF_INTERVAL_MS, "1.0.37", "1.0.37", NOW),
    ).toBe(true);
    expect(
      isFullDiffDue(NOW - FULL_DIFF_INTERVAL_MS - 1, "1.0.37", "1.0.37", NOW),
    ).toBe(true);
  });

  it("versi app berubah → jatuh tempo walau baru kemarin", () => {
    expect(
      isFullDiffDue(NOW - 1000, "1.0.36", "1.0.37", NOW),
    ).toBe(true);
  });

  it("stempel di masa depan (jam mundur) → TIDAK jatuh tempo", () => {
    expect(
      isFullDiffDue(NOW + 60_000, "1.0.37", "1.0.37", NOW),
    ).toBe(false);
  });
});

describe("getAppVersion", () => {
  it("membaca expoConfig.version", () => {
    expect(getAppVersion()).toBe("1.0.37");
  });
});
