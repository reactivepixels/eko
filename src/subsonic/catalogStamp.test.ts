import { describe, it, expect } from "vitest";
import { scanStampMatches } from "./useSubsonic";
import type { CatalogStamp, ScanStatus } from "./nativeSubsonic";

const baseStamp: CatalogStamp = {
  lastScan: "2026-04-01T12:00:00Z",
  trackCount: 25000,
  albumCount: 2180,
  songCount: 25000,
  updatedAt: 1_700_000_000,
};

describe("scanStampMatches", () => {
  it("matches when server is idle and lastScan + count agree", () => {
    const scan: ScanStatus = {
      scanning: false,
      lastScan: "2026-04-01T12:00:00Z",
      count: 25000,
    };
    expect(scanStampMatches(baseStamp, scan)).toBe(true);
  });

  it("rejects when server is actively scanning", () => {
    const scan: ScanStatus = {
      scanning: true,
      lastScan: "2026-04-01T12:00:00Z",
      count: 25000,
    };
    expect(scanStampMatches(baseStamp, scan)).toBe(false);
  });

  it("rejects when lastScan or track count changed", () => {
    expect(
      scanStampMatches(baseStamp, {
        scanning: false,
        lastScan: "2026-04-02T12:00:00Z",
        count: 25000,
      }),
    ).toBe(false);
    expect(
      scanStampMatches(baseStamp, {
        scanning: false,
        lastScan: "2026-04-01T12:00:00Z",
        count: 25012,
      }),
    ).toBe(false);
  });

  it("rejects when server omits both lastScan and count (no change signal)", () => {
    const emptyStamp: CatalogStamp = { ...baseStamp, lastScan: null, trackCount: null };
    expect(scanStampMatches(emptyStamp, { scanning: false })).toBe(false);
    expect(scanStampMatches(null, { scanning: false, count: 25000 })).toBe(false);
    expect(scanStampMatches(baseStamp, null)).toBe(false);
  });
});
