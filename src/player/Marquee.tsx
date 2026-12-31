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
 * `hover`, it stays still (ellipsis, CSS only) and only scrolls when an ancestor `.card` is
 * hovered. Overflow is measured on pointer entry, so large album grids pay no layout or
 * ResizeObserver cost on mount.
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
    if (hover) {
      // Any overflow, even a fraction of a pixel, puts characters behind the ellipsis, so
      // hovering has to reveal it. scrollWidth rounds, and is 0 for the inline idle text.
      setDist(Math.max(0, i.getBoundingClientRect().width - w.getBoundingClientRect().width));
      return;
    }
    const over = i.scrollWidth - w.clientWidth;
    setDist(over > 4 ? over : 0);
  }, [hover]);

  // Always-on marquees (deck/transport/mini player — 1-2 instances) measure eagerly and
  // track resizes. Hover marquees (thousands of album cards) skip eager measurement.
  useLayoutEffect(() => {
    if (hover) {
      setDist(0); // drop the previous text's distance; the next hover measures again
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

  const wrapClass = ["marquee", hover ? "mq-hover" : "", className ?? ""].filter(Boolean).join(" ");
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
