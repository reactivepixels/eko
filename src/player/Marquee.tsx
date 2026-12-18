import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

/**
 * Scrolls its text horizontally when it overflows. By default it scrolls on its own; with
 * `hover`, it stays idle until its ancestor `.card` is hovered, measuring overflow lazily on
 * pointer entry so large album grids pay zero layout-reflow or ResizeObserver cost on mount.
 */
export function Marquee({
  text,
  className,
  hover,
}: {
  text: string;
  className?: string;
  hover?: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [dist, setDist] = useState(0);

  const measure = useCallback(() => {
    const w = wrap.current,
      i = inner.current;
    if (!w || !i) return;
    const over = i.scrollWidth - w.clientWidth;
    setDist(over > 4 ? over : 0);
  }, []);

  // Always-on marquees (deck/transport/mini player — 1-2 instances) measure eagerly and
  // track resizes. Hover marquees (thousands of album cards) skip eager measurement.
  useLayoutEffect(() => {
    if (hover) {
      setDist((prev) => (prev === 0 ? prev : 0));
      return;
    }
    measure();
  }, [hover, text, measure]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    if (hover) {
      const target = el.closest(".card") ?? el;
      target.addEventListener("mouseenter", measure);
      return () => target.removeEventListener("mouseenter", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hover, measure]);

  const dur = Math.max(7, dist / 28 + 5); // ~28px/s plus end pauses
  const style: CSSProperties | undefined =
    dist > 0
      ? ({ ["--mqdist" as string]: `${dist}px`, ["--mqdur" as string]: `${dur}s` } as CSSProperties)
      : undefined;

  const wrapClass = ["marquee", hover ? "mq-hover" : "", dist > 0 ? "mq-over" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div ref={wrap} className={wrapClass}>
      <span
        ref={inner}
        className={dist > 0 ? "marquee-inner scroll" : "marquee-inner"}
        style={style}
      >
        {text}
      </span>
    </div>
  );
}
