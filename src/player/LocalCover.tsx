import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Bounded LRU cache for decoded local cover data URIs (avoids unbounded memory on huge libraries). */
const MAX_COVER_CACHE = 400;
const MAX_CONCURRENT_COVERS = 6;

const cache = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | null>>();
const pendingQueue: Array<() => void> = [];
let activeCount = 0;

function cacheGet(path: string): string | null | undefined {
  if (!cache.has(path)) return undefined;
  const val = cache.get(path)!;
  // Refresh LRU order.
  cache.delete(path);
  cache.set(path, val);
  return val;
}

function cacheSet(path: string, value: string | null) {
  if (cache.has(path)) cache.delete(path);
  cache.set(path, value);
  if (cache.size > MAX_COVER_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function drainQueue() {
  while (activeCount < MAX_CONCURRENT_COVERS && pendingQueue.length > 0) {
    const next = pendingQueue.shift();
    next?.();
  }
}

function loadCover(path: string): Promise<string | null> {
  const existing = inFlight.get(path);
  if (existing) return existing;

  const p = new Promise<string | null>((resolve) => {
    const start = () => {
      activeCount++;
      invoke<string | null>("read_cover", { path })
        .then((d) => {
          const val = d ?? null;
          cacheSet(path, val);
          resolve(val);
        })
        .catch(() => {
          cacheSet(path, null);
          resolve(null);
        })
        .finally(() => {
          activeCount--;
          inFlight.delete(path);
          drainQueue();
        });
    };
    pendingQueue.push(start);
    drainQueue();
  });

  inFlight.set(path, p);
  return p;
}

/** Renders the embedded cover art for a local file (or nothing if it has none). */
export function LocalCover({ path, className }: { path?: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(() => (path ? (cacheGet(path) ?? null) : null));

  useEffect(() => {
    if (!path) {
      setSrc(null);
      return;
    }
    const hit = cacheGet(path);
    if (hit !== undefined) {
      setSrc(hit);
      return;
    }
    let alive = true;
    void loadCover(path).then((d) => {
      if (alive) setSrc(d);
    });
    return () => {
      alive = false;
    };
  }, [path]);

  return src ? (
    <img src={src} className={className} alt="" loading="lazy" decoding="async" />
  ) : null;
}
