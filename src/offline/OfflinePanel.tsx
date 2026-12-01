/**
 * Offline playback UI.
 *
 * Exports:
 *   - `OfflineBadge`: cloud/tick icon on a track that is cached.
 *   - `OfflineView`: the "Offline" library section: cached list + cache cap.
 *   - `OfflinePanel`: sidebar summary card.
 *   - `DownloadProgressBar`: floating per-track download progress.
 *
 * The *actions* that fill this cache are context-menu items, not components. See
 * `offlineMenu.ts`. An `OfflineAction` button used to live here; it had no call site, and
 * `MenuItem` (the shape the three shared menu builders consume) is not a component, so it
 * could never have served the right-click interaction its own docs described.
 *
 */

import { useEffect, useState } from "react";
import { useOfflineStore, useIsDownloading, isOffline } from "./useOfflineStore";

// ── OfflineBadge ─────────────────────────────────────────────────────────────

/** Small icon shown on a cached track row. */
export function OfflineBadge({
  trackId,
  className = "",
}: {
  trackId?: string;
  className?: string;
}) {
  const entries = useOfflineStore((s) => s.entries);
  const downloading = useIsDownloading(trackId);
  const cached = isOffline(entries, trackId);

  if (!trackId) return null;
  if (downloading) {
    return (
      <span className={`offline-badge offline-badge--loading ${className}`} title="Downloading…">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" strokeDasharray="31.4" strokeDashoffset="10">
            <animateTransform
              attributeName="transform"
              type="rotate"
              from="0 12 12"
              to="360 12 12"
              dur="1s"
              repeatCount="indefinite"
            />
          </circle>
        </svg>
      </span>
    );
  }
  if (cached) {
    return (
      <span
        className={`offline-badge offline-badge--cached ${className}`}
        title="Available offline"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M5 12.5l4.5 4.5L19 7" />
        </svg>
      </span>
    );
  }
  return null;
}

// ── OfflineView (library section) ─────────────────────────────────────────────

/** Full "Offline" section: lists cached tracks + allows removal. */
export function OfflineView() {
  const entries = useOfflineStore((s) => s.entries);
  const stats = useOfflineStore((s) => s.stats);
  const { load, removeOffline, setCacheLimit } = useOfflineStore();
  const [capInput, setCapInput] = useState("");
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  // Load on mount.
  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: string) => {
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      await removeOffline(id);
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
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
            <div key={e.trackId} className="trow offline-trow">
              <span className="tt">{e.trackId}</span>
              <span className="du">
                {e.codec.toUpperCase()} · {formatBytes(e.bytes)}
              </span>
              <button
                className="offline-remove-btn"
                onClick={() => void remove(e.trackId)}
                disabled={!!busy[e.trackId]}
                title="Remove offline copy"
              >
                {busy[e.trackId] ? "…" : "✕"}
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

// ── DownloadProgress (floating indicator) ────────────────────────────────────

/** Shows per-track download progress when downloads are active. */
export function DownloadProgressBar() {
  const progress = useOfflineStore((s) => s.progress);
  const active = Object.values(progress).filter((p) => p.status === "downloading");
  if (active.length === 0) return null;

  return (
    <div className="download-progress-bar">
      {active.map((p) => {
        const pct = p.bytesTotal > 0 ? Math.round((p.bytesDownloaded / p.bytesTotal) * 100) : null;
        return (
          <div key={p.trackId} className="download-progress-bar__item">
            <span className="download-progress-bar__label">
              {pct != null ? `${pct}%` : "Downloading…"}
            </span>
            {pct != null && (
              <div className="download-progress-bar__track">
                <div className="download-progress-bar__fill" style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
        );
      })}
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
