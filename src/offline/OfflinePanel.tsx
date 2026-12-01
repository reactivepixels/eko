/**
 * Offline playback UI.
 *
 * Exports:
 *   - `OfflineView`: the "Offline" library section: cached list + cache cap.
 *   - `OfflinePanel`: sidebar summary card.
 *
 * The *actions* that fill this cache are context-menu items, not components. See
 * `offlineMenu.ts`. An `OfflineAction` button used to live here; it had no call site, and
 * `MenuItem` (the shape the three shared menu builders consume) is not a component, so it
 * could never have served the right-click interaction its own docs described.
 *
 */

import { useEffect, useState } from "react";
import { useOfflineStore, entryKey, type CacheEntry } from "./useOfflineStore";

// ── OfflineView (library section) ─────────────────────────────────────────────

/** Full "Offline" section: lists cached tracks + allows removal. */
export function OfflineView() {
  const allEntries = useOfflineStore((s) => s.entries);
  // A download still in flight has a placeholder row with no bytes: not a cached track yet.
  const entries = allEntries.filter((e) => !e.partial);
  const stats = useOfflineStore((s) => s.stats);
  const { load, removeOffline, setCacheLimit } = useOfflineStore();
  const [capInput, setCapInput] = useState("");
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  // Load on mount.
  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (e: CacheEntry) => {
    const key = entryKey(e);
    setBusy((b) => ({ ...b, [key]: true }));
    try {
      await removeOffline(e.trackId, e.server ?? null);
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  const pct =
    stats && stats.capBytes > 0 ? Math.round((stats.usedBytes / stats.capBytes) * 100) : 0;

  return (
    <div className="view offline-view">
      {/* ── Settings card ── */}
      {stats && (
        <div className="offline-settings">
          <div className="offline-settings__row">
            <span className="offline-settings__label">Storage used</span>
            <span className="offline-settings__val">
              {formatBytes(stats.usedBytes)} / {formatBytes(stats.capBytes)} ({pct}%)
            </span>
          </div>
          <div className="offline-usage-bar">
            <div className="offline-usage-bar__fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="offline-settings__row">
            <span className="offline-settings__label">Cache limit (GiB)</span>
            <input
              className="offline-cap-input"
              type="number"
              min="1"
              max="500"
              placeholder={String(Math.round(stats.capBytes / 1024 ** 3))}
              value={capInput}
              onChange={(e) => setCapInput(e.target.value)}
              onBlur={() => {
                const n = parseFloat(capInput);
                if (!isNaN(n) && n > 0) {
                  void setCacheLimit(Math.round(n * 1024 ** 3));
                  setCapInput("");
                }
              }}
            />
          </div>
          {/*
            A "Space-saving mode" toggle used to sit here, offering to cache a transcoded
            lower-bitrate copy. It was removed because it never did anything: `transcoded`
            is hardcoded `false` at every construction site in the Rust offline cache, no
            `maxBitRate` is ever sent, and the flag was only persisted and echoed back in
            `CacheStats`. It advertised a quality trade-off the cache could not make.

            Implementing it honestly is a designed feature, not a wiring fix: the signal-path
            seal would have to downgrade for a cached-transcoded track, and the offline list
            would have to mark degraded files, otherwise the seal claims bit-perfect for a
            track that is not. Until that exists, the disk-pressure answer is the cache cap
            above (`cap_bytes`) with its LRU eviction, which does work.
          */}
        </div>
      )}

      {/* ── Empty state ── */}
      {entries.length === 0 && (
        <div className="empty-state">
          <div className="es-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 2a10 10 0 0 1 10 10H12V2z" />
              <path d="M12 12H2A10 10 0 0 0 12 22" />
              <path d="M12 12v10a10 10 0 0 0 10-10" />
            </svg>
          </div>
          <div className="es-title">No offline tracks yet</div>
          <div className="es-sub">
            Right-click a server track and choose "Make available offline", or an album and choose
            "Make album available offline".
          </div>
        </div>
      )}

      {/* ── Track list ── */}
      {entries.length > 0 && (
        <div className="tracklist">
          {entries.map((e) => (
            <div key={entryKey(e)} className="trow offline-trow">
              <span className="tt">{e.trackId}</span>
              <span className="du">
                {e.codec ? e.codec.toUpperCase() : "Audio"} · {formatBytes(e.bytes)}
              </span>
              <button
                className="offline-remove-btn"
                onClick={() => void remove(e)}
                disabled={!!busy[entryKey(e)]}
                title="Remove offline copy"
              >
                {busy[entryKey(e)] ? "…" : "✕"}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── OfflinePanel (sidebar card) ───────────────────────────────────────────────

/** Sidebar summary card for the offline cache. */
export function OfflinePanel() {
  const stats = useOfflineStore((s) => s.stats);

  if (!stats) return null;

  const pct = stats.capBytes > 0 ? Math.round((stats.usedBytes / stats.capBytes) * 100) : 0;

  return (
    <div className="dac-card offline-panel">
      <div className="t">OFFLINE</div>
      <div className="n">
        {stats.trackCount} {stats.trackCount === 1 ? "track" : "tracks"} cached
      </div>
      <div className="s">
        {formatBytes(stats.usedBytes)} / {formatBytes(stats.capBytes)} ({pct}%)
      </div>
      <div className="offline-usage-bar">
        <div className="offline-usage-bar__fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// ── Helpers used in this file only ────────────────────────────────────────────

function formatBytes(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GiB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(0)} MiB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KiB`;
  return `${b} B`;
}
