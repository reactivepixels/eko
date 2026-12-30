import { useState } from "react";
import { LocalCover } from "./LocalCover";
import { useContextMenu } from "./ContextMenu";
import { useQueue } from "../hooks/useQueue";
import { useVirtualWindow } from "../hooks/useVirtualWindow";

/** Porcelain "Up Next" panel: pure presentation over `useQueue()`. Owns only the drag-state. */
export function QueuePanel() {
  const q = useQueue();
  if (!q.isOpen) return null;
  return <QueuePanelOpen q={q} />;
}

function QueuePanelOpen({ q }: { q: ReturnType<typeof useQueue> }) {
  const { open: openMenu, menu } = useContextMenu();

  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const { containerRef, sliceRef, startIndex, endIndex, offsetTop, totalHeight } = useVirtualWindow(
    q.tracks.length,
  );

  const drop = (to: number) => {
    if (drag != null && drag !== to) q.reorder(drag, to);
    setDrag(null);
    setOver(null);
  };

  const rows = Array.from({ length: endIndex - startIndex }, (_, n) => startIndex + n);
  // Browsers send `dragend` to the row the drag began on. Keep that row mounted (hidden, out of
  // the flow) when it scrolls out of the window, or the drag state would never be cleared.
  const parked = drag != null && drag < q.tracks.length && !rows.includes(drag);
  if (parked) {
    if (drag < startIndex) rows.unshift(drag);
    else rows.push(drag);
  }

  return (
    <>
      <div className="q-backdrop" onClick={q.close} />
      <aside className="queue">
        <div className="queue-head">
          <b>Up Next</b>
          <span className="q-count">
            {q.tracks.length} {q.tracks.length === 1 ? "track" : "tracks"}
          </span>
          {q.tracks.length > 0 && (
            <div
              className="q-clear"
              onClick={q.clear}
              title="Clear queue"
              role="button"
              tabIndex={0}
              aria-label="Clear queue"
              onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? q.clear() : undefined)}
            >
              Clear
            </div>
          )}
          <div
            className="q-close icon-btn"
            onClick={q.close}
            title="Close"
            role="button"
            tabIndex={0}
            aria-label="Close Up Next panel"
            onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? q.close() : undefined)}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </div>
        </div>
        <div ref={containerRef} className="queue-list">
          {q.tracks.length === 0 ? (
            <div className="empty">Nothing queued.</div>
          ) : (
            <div style={{ height: totalHeight, position: "relative" }}>
              <div ref={sliceRef} style={{ transform: `translateY(${offsetTop}px)` }}>
                {rows.map((i) => {
                  const t = q.tracks[i];
                  const cover = q.coverUrl(t, 80);
                  return (
                    <div
                      key={t.qid ?? t.id}
                      className={`qrow${i === q.currentIndex ? " playing" : ""}${over === i ? " drop-over" : ""}${drag === i ? " dragging" : ""}`}
                      style={
                        parked && drag === i
                          ? { position: "absolute", visibility: "hidden" }
                          : undefined
                      }
                      role="listitem"
                      tabIndex={0}
                      aria-label={`${t.title ?? "Unknown"} by ${t.artist ?? "Unknown"}${i === q.currentIndex ? ", now playing" : ""}`}
                      draggable
                      onDragStart={() => setDrag(i)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (over !== i) setOver(i);
                      }}
                      onDragEnd={() => {
                        setDrag(null);
                        setOver(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        drop(i);
                      }}
                      onClick={() => q.playAt(i)}
                      onKeyDown={(e) =>
                        e.key === "Enter" || e.key === " " ? q.playAt(i) : undefined
                      }
                      onContextMenu={openMenu(q.rowMenuItems(t.id, i))}
                    >
                      <div className="qart">
                        {cover ? (
                          <img src={cover} alt="" loading="lazy" decoding="async" />
                        ) : t.path && !t.subsonicId ? (
                          <LocalCover path={t.path} />
                        ) : null}
                      </div>
                      <div className="qmeta">
                        <div className="qtt">{t.title ?? "—"}</div>
                        <div className="qar">{t.artist ?? ""}</div>
                      </div>
                      <div
                        className="qrm"
                        onClick={(e) => {
                          e.stopPropagation();
                          q.remove(t.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.stopPropagation();
                            q.remove(t.id);
                          }
                        }}
                        title="Remove"
                        role="button"
                        tabIndex={0}
                        aria-label={`Remove ${t.title ?? "track"} from queue`}
                      >
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          aria-hidden="true"
                        >
                          <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        {menu}
      </aside>
    </>
  );
}
