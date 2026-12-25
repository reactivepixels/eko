import { useEffect, useRef, useState } from "react";

/** Fallback viewport dimensions before the first ResizeObserver measurement lands. */
const DEFAULT_VIEWPORT_HEIGHT = 800;
const DEFAULT_INNER_WIDTH = 920;

export interface VisibleRange {
  /** First visible row index (inclusive). */
  startRow: number;
  /** Last visible row index (exclusive). */
  endRow: number;
  /** Vertical offset (px) to position the rendered slice at `startRow`. */
  offsetTop: number;
  /** Total scrollable content height (px) for the spacer element. */
  totalHeight: number;
}

export interface GridLayout {
  /** Number of columns that fit in `innerWidth` (mirrors CSS `auto-fill minmax`). */
  cols: number;
  /** Width of each column in px (also the `.cover` height since covers are 1:1). */
  colWidth: number;
  /** Height of one grid row including vertical gap (px). */
  rowHeight: number;
  /** Total number of rows needed for `itemCount` items. */
  rowCount: number;
}

/**
 * Pure visible-row calculation for uniform-height virtualized lists and grids.
 *
 * Clamps `scrollTop` against the current content height so shrinking lists (e.g. while
 * typing a search query) never leave the rendered slice past the end of the data.
 */
export function computeVisibleRange(
  scrollTop: number,
  viewportHeight: number,
  rowCount: number,
  rowHeight: number,
  overscan: number,
): VisibleRange {
  if (rowCount <= 0 || rowHeight <= 0) {
    return { startRow: 0, endRow: 0, offsetTop: 0, totalHeight: 0 };
  }
  const vh = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
  const totalHeight = rowCount * rowHeight;
  const maxScroll = Math.max(0, totalHeight - vh);
  const clampedScroll = Math.min(Math.max(0, scrollTop), maxScroll);

  const firstVisible = Math.floor(clampedScroll / rowHeight);
  const visibleCount = Math.ceil(vh / rowHeight);
  const startRow = Math.max(0, firstVisible - overscan);
  const endRow = Math.min(rowCount, firstVisible + visibleCount + overscan);

  return {
    startRow,
    endRow,
    offsetTop: startRow * rowHeight,
    totalHeight,
  };
}

/**
 * Pure responsive grid layout math matching `grid-template-columns: repeat(auto-fill, minmax(minColWidth, 1fr))`.
 */
export function computeGridLayout(
  innerWidth: number,
  itemCount: number,
  minColWidth: number,
  gap: number,
  extraTextHeight: number,
): GridLayout {
  const width = innerWidth > 0 ? innerWidth : DEFAULT_INNER_WIDTH;
  const cols = Math.max(1, Math.floor((width + gap) / (minColWidth + gap)));
  const colWidth = Math.max(minColWidth, (width - gap * (cols - 1)) / cols);
  const rowHeight = colWidth + extraTextHeight + gap;
  const rowCount = itemCount > 0 ? Math.ceil(itemCount / cols) : 0;
  return { cols, colWidth, rowHeight, rowCount };
}

/**
 * Tracks a scroll container's viewport dimensions and current scrolled row index,
 * coalescing scroll events to at most one check per animation frame and skipping React
 * re-renders whenever the row index is unchanged.
 */
function useScrollWindow<T extends HTMLElement>(getRowHeight: (width: number) => number) {
  const containerRef = useRef<T | null>(null);
  const getRowHeightRef = useRef(getRowHeight);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scrollRow, setScrollRow] = useState(0);

  useEffect(() => {
    getRowHeightRef.current = getRowHeight;
  }, [getRowHeight]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const readSize = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      setSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    readSize();

    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const rh = getRowHeightRef.current(el.clientWidth);
        const nextRow = rh > 0 ? Math.floor(el.scrollTop / rh) : 0;
        setScrollRow((prev) => (prev === nextRow ? prev : nextRow));
      });
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(readSize);
    ro.observe(el);

    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return { containerRef, size, scrollRow };
}

/**
 * Virtualizes a fixed-row-height vertical list (`.tracklist`, `.queue-list`).
 *
 * Only triggers a React re-render when the visible `[startIndex, endIndex)` slice changes
 * (crossing a row boundary), so sub-row scrolling runs with zero React work.
 */
export function useVirtualList<T extends HTMLElement = HTMLDivElement>({
  count,
  rowHeight,
  overscan = 6,
}: {
  count: number;
  rowHeight: number;
  overscan?: number;
}) {
  const { containerRef, size, scrollRow } = useScrollWindow<T>(() => rowHeight);
  const range = computeVisibleRange(scrollRow * rowHeight, size.height, count, rowHeight, overscan);
  return {
    containerRef,
    startIndex: range.startRow,
    endIndex: range.endRow,
    offsetTop: range.offsetTop,
    totalHeight: range.totalHeight,
  };
}

/**
 * Virtualizes a responsive square-cover card grid (`.grid`).
 *
 * Computes column count and row height from the scroll container's width and only re-renders
 * when the scroll position crosses a grid row boundary.
 */
export function useVirtualGrid<T extends HTMLElement = HTMLDivElement>({
  count,
  minColWidth = 160,
  gap = 22,
  textHeight = 46,
  paddingX = 36,
  overscan = 3,
}: {
  count: number;
  minColWidth?: number;
  gap?: number;
  textHeight?: number;
  paddingX?: number;
  overscan?: number;
}) {
  const { containerRef, size, scrollRow } = useScrollWindow<T>((width) => {
    const inner = width > paddingX ? width - paddingX : 0;
    return computeGridLayout(inner, count, minColWidth, gap, textHeight).rowHeight;
  });

  const innerWidth = size.width > paddingX ? size.width - paddingX : 0;
  const layout = computeGridLayout(innerWidth, count, minColWidth, gap, textHeight);
  const range = computeVisibleRange(
    scrollRow * layout.rowHeight,
    size.height,
    layout.rowCount,
    layout.rowHeight,
    overscan,
  );
  // Subtract the trailing row gap from totalHeight so bottom padding matches the non-virtual grid.
  const totalHeight = Math.max(0, range.totalHeight - (layout.rowCount > 0 ? gap : 0));
  return {
    containerRef,
    cols: layout.cols,
    startIndex: range.startRow * layout.cols,
    endIndex: Math.min(count, range.endRow * layout.cols),
    offsetTop: range.offsetTop,
    totalHeight,
  };
}
