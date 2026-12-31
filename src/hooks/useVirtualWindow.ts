import { useLayoutEffect, useRef, useState } from "react";

/** Last scroll offset per `scrollKey`, for lists that unmount while an item of theirs is open. */
const savedScroll = new Map<string, number>();

/** What decides which rows are drawn, read from the real elements so CSS owns every size. */
export interface VirtualView {
  scrollTop: number;
  /** Visible height of the scroll container (px). */
  height: number;
  cols: number;
  /** Distance from the top of one row to the top of the next, gap included (px). */
  rowPitch: number;
  rowGap: number;
}

export interface VirtualRange {
  /** First rendered item (inclusive). */
  startIndex: number;
  /** Last rendered item (exclusive). */
  endIndex: number;
  /** Where the rendered slice sits inside the spacer (px). */
  offsetTop: number;
  /** Height of the spacer, i.e. of all rows together (px). */
  totalHeight: number;
}

/**
 * The items to render for `view`, plus `overscan` rows on each side.
 *
 * Clamps `scrollTop` against the current content height so shrinking lists (e.g. while
 * typing a search query) never leave the rendered slice past the end of the data.
 */
export function computeRange(
  view: VirtualView | null,
  count: number,
  overscan: number,
): VirtualRange {
  // Nothing measured yet: draw a single item for the hook to measure.
  if (!view) return { startIndex: 0, endIndex: Math.min(count, 1), offsetTop: 0, totalHeight: 0 };

  const { height, cols, rowPitch, rowGap } = view;
  const rowCount = Math.ceil(count / cols);
  const totalHeight = Math.max(0, rowCount * rowPitch - rowGap);
  const scrollTop = Math.min(Math.max(0, view.scrollTop), Math.max(0, totalHeight - height));
  const startRow = Math.max(0, Math.floor(scrollTop / rowPitch) - overscan);
  const endRow = Math.ceil((scrollTop + height) / rowPitch) + overscan;
  return {
    startIndex: startRow * cols,
    endIndex: Math.min(count, endRow * cols),
    offsetTop: startRow * rowPitch,
    totalHeight,
  };
}

/**
 * Keeps `prev` while the same row is at the top and the layout is unchanged, so scrolling
 * within a row does no React work. The offset is stored in px, not as a row number, because
 * a row number means a different place once a resize changes the row height.
 */
export function nextView(prev: VirtualView | null, next: VirtualView): VirtualView {
  const unchanged =
    prev !== null &&
    prev.height === next.height &&
    prev.cols === next.cols &&
    prev.rowPitch === next.rowPitch &&
    prev.rowGap === next.rowGap &&
    Math.floor(prev.scrollTop / prev.rowPitch) === Math.floor(next.scrollTop / next.rowPitch);
  return unchanged ? prev : next;
}

function measure(container: HTMLElement, slice: HTMLElement): VirtualView | null {
  const rowHeight = slice.firstElementChild?.getBoundingClientRect().height;
  if (!rowHeight) return null; // no row, or hidden: measured again once it has a size
  const style = getComputedStyle(slice);
  const rowGap = parseFloat(style.rowGap) || 0; // "normal" when the slice is not a grid
  return {
    scrollTop: container.scrollTop,
    height: container.clientHeight,
    // The browser lists every column it made for a grid, and says "none" for a plain list.
    cols: style.gridTemplateColumns.split(" ").length,
    rowPitch: rowHeight + rowGap,
    rowGap,
  };
}

/**
 * Renders only the visible part of a long list or CSS grid whose rows all have one height.
 *
 * `containerRef` goes on the scrolling element and `sliceRef` on the direct parent of the
 * rendered items. Columns, gap and row height come from the slice's own CSS. A list given a
 * `scrollKey` reopens where it was left.
 */
export function useVirtualWindow(
  count: number,
  { overscan = 6, scrollKey }: { overscan?: number; scrollKey?: string } = {},
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sliceRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<VirtualView | null>(null);
  const isEmpty = count === 0;

  // A layout effect, so the first measurement lands before anything is painted.
  useLayoutEffect(() => {
    const container = containerRef.current;
    const slice = sliceRef.current;
    if (isEmpty || !container || !slice) return;

    const onResize = () => {
      const next = measure(container, slice);
      if (next) setView((prev) => nextView(prev, next));
    };
    onResize();

    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const { scrollTop } = container;
        if (scrollKey !== undefined) savedScroll.set(scrollKey, scrollTop);
        setView((prev) => prev && nextView(prev, { ...prev, scrollTop }));
      });
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

    return () => {
      container.removeEventListener("scroll", onScroll);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [isEmpty, scrollKey]);

  // The spacer has no height until the first measurement, so only now is there room to scroll.
  // Measure again as well: a scrollbar may have appeared and narrowed the columns.
  const measured = view !== null;
  useLayoutEffect(() => {
    const container = containerRef.current;
    const slice = sliceRef.current;
    if (!measured || !container || !slice || scrollKey === undefined) return;
    container.scrollTop = savedScroll.get(scrollKey) ?? 0;
    const next = measure(container, slice);
    if (next) setView((prev) => nextView(prev, next));
  }, [measured, scrollKey]);

  return { containerRef, sliceRef, ...computeRange(view, count, overscan) };
}
