import { describe, it, expect } from "vitest";
import { computeRange, nextView, type VirtualView } from "./useVirtualWindow";

const list = (scrollTop: number, height: number, rowPitch = 33): VirtualView => ({
  scrollTop,
  height,
  cols: 1,
  rowPitch,
  rowGap: 0,
});

/** The album grid as CSS lays it out: 160px minimum columns, 22px gaps, 42px of text. */
const grid = (innerWidth: number, scrollTop: number, height = 700): VirtualView => {
  const rowGap = 22;
  const cols = Math.floor((innerWidth + rowGap) / (160 + rowGap));
  const cover = (innerWidth - rowGap * (cols - 1)) / cols;
  return { scrollTop, height, cols, rowPitch: cover + 42 + rowGap, rowGap };
};

describe("computeRange", () => {
  it("draws a single item until the rows have been measured", () => {
    expect(computeRange(null, 2500, 3)).toEqual({
      startIndex: 0,
      endIndex: 1,
      offsetTop: 0,
      totalHeight: 0,
    });
  });

  it("returns an empty range for zero items", () => {
    const empty = { startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight: 0 };
    expect(computeRange(list(0, 600), 0, 4)).toEqual(empty);
    expect(computeRange(null, 0, 4)).toEqual(empty);
  });

  it("renders all items when the list fits inside the viewport", () => {
    expect(computeRange(list(0, 600), 5, 4)).toEqual({
      startIndex: 0,
      endIndex: 5,
      offsetTop: 0,
      totalHeight: 165,
    });
  });

  it("windows a 25,000-row list around scrollTop with overscan", () => {
    // 100 rows down, 20 rows visible
    const r = computeRange(list(3300, 660), 25_000, 5);
    expect(r.startIndex).toBe(95);
    expect(r.endIndex).toBe(125);
    expect(r.offsetTop).toBe(95 * 33);
    expect(r.totalHeight).toBe(25_000 * 33);
  });

  it("clamps cleanly when scrolled past the bottom after the list shrinks", () => {
    // Scrolled to y = 50_000, then a search narrowed the list to 10 rows.
    expect(computeRange(list(50_000, 600), 10, 4)).toEqual({
      startIndex: 0,
      endIndex: 10,
      offsetTop: 0,
      totalHeight: 330,
    });
  });

  it("starts on a whole grid row and leaves no gap after the last one", () => {
    const view = grid(888, 40_000);
    expect(view.cols).toBe(5);
    const r = computeRange(view, 2500, 3);
    expect(r.startIndex % 5).toBe(0);
    expect(r.offsetTop).toBe((r.startIndex / 5) * 224);
    expect(r.totalHeight).toBe(500 * 224 - 22);
  });
});

describe("nextView", () => {
  it("keeps the same view while scrolling within a row", () => {
    const view = list(3300, 660);
    expect(nextView(view, list(3332, 660))).toBe(view);
    expect(nextView(view, list(3333, 660))).not.toBe(view);
  });

  it.each([
    ["wider", 888, 1250],
    ["narrower", 1250, 888],
  ])("still covers the viewport after a resize to %s while scrolled far down", (_, from, to) => {
    const scrollTop = 40_000;
    let view = nextView(null, grid(from, 0));
    view = nextView(view, grid(from, scrollTop));
    view = nextView(view, grid(to, scrollTop));

    const { startIndex, endIndex, offsetTop } = computeRange(view, 2500, 3);
    const rows = (endIndex - startIndex) / view.cols;
    expect(offsetTop).toBeLessThanOrEqual(scrollTop);
    expect(offsetTop + rows * view.rowPitch).toBeGreaterThanOrEqual(scrollTop + view.height);
  });
});
