import { describe, it, expect } from "vitest";
import { computeGridLayout, computeVisibleRange } from "./useVirtualWindow";

describe("computeVisibleRange", () => {
  it("returns an empty range for zero items", () => {
    expect(computeVisibleRange(0, 600, 0, 36, 4)).toEqual({
      startRow: 0,
      endRow: 0,
      offsetTop: 0,
      totalHeight: 0,
    });
  });

  it("renders all items when the list fits inside the viewport", () => {
    const r = computeVisibleRange(0, 600, 5, 36, 4);
    expect(r).toEqual({
      startRow: 0,
      endRow: 5,
      offsetTop: 0,
      totalHeight: 180,
    });
  });

  it("windows a 25,000-row list around scrollTop with overscan", () => {
    // 100 rows down (scrollTop = 3600), viewport = 720 (20 rows), overscan = 5
    const r = computeVisibleRange(3600, 720, 25_000, 36, 5);
    expect(r.startRow).toBe(95);
    expect(r.endRow).toBe(125);
    expect(r.offsetTop).toBe(95 * 36);
    expect(r.totalHeight).toBe(25_000 * 36);
  });

  it("clamps cleanly when scrolled past the bottom after the list shrinks", () => {
    // User was scrolled to y = 50_000, then search narrowed the list to 10 rows.
    const r = computeVisibleRange(50_000, 600, 10, 36, 4);
    expect(r.startRow).toBe(0);
    expect(r.endRow).toBe(10);
    expect(r.offsetTop).toBe(0);
    expect(r.totalHeight).toBe(360);
  });

  it("uses a fallback viewport height before initial ResizeObserver measurement", () => {
    const r = computeVisibleRange(0, 0, 2500, 200, 2);
    expect(r.startRow).toBe(0);
    expect(r.endRow).toBeGreaterThan(0);
    expect(r.endRow).toBeLessThan(20);
  });
});

describe("computeGridLayout", () => {
  it("matches CSS repeat(auto-fill, minmax(160px, 1fr)) column counts", () => {
    // 160*5 + 22*4 = 888px -> 5 columns
    expect(computeGridLayout(888, 2500, 160, 22, 46).cols).toBe(5);
    // 887px -> 4 columns
    expect(computeGridLayout(887, 2500, 160, 22, 46).cols).toBe(4);
    // Very narrow container -> at least 1 column
    expect(computeGridLayout(120, 10, 160, 22, 46).cols).toBe(1);
  });

  it("computes row height from square cover width + text height + gap", () => {
    const layout = computeGridLayout(888, 2500, 160, 22, 46);
    expect(layout.colWidth).toBe(160);
    expect(layout.rowHeight).toBe(160 + 46 + 22);
    expect(layout.rowCount).toBe(500);
  });
});
