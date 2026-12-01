import { useState } from "react";
import { useSmartPlaylistStore } from "./useSmartPlaylistStore";
import { SmartPlaylistBuilder } from "./SmartPlaylistBuilder";
import type { SmartPlaylistDef } from "./smartPlaylist";

// ---- List item --------------------------------------------------------------

function PlaylistItem({
  def,
  onPlay,
  onEdit,
  onDelete,
  loading,
  error,
}: {
  def: SmartPlaylistDef;
  onPlay: () => void;
  onEdit: () => void;
  onDelete: () => void;
  loading: boolean;
  error: string | null;
}) {
  return (
    <div className="sp-item">
      <div className="sp-item__main" onClick={onPlay}>
        <div className="sp-item__icon">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 6h16M4 12h10M4 18h6" />
            <circle cx="19" cy="17" r="3" />
            <path d="M19 14v3" />
            <path d="M19 20v0" />
          </svg>
        </div>
        <div className="sp-item__info">
          <div className="sp-item__name">{def.name}</div>
          <div className="sp-item__meta">
            {def.rules.length} {def.rules.length === 1 ? "rule" : "rules"} · limit {def.limit} ·{" "}
            {def.combiner}
          </div>
          {error && <div className="sp-item__error">{error}</div>}
        </div>
        {loading && <div className="sp-item__spinner" />}
      </div>
      <div className="sp-item__actions">
        <button
          className="sp-icon-btn"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          title="Edit"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
          </svg>
        </button>
        <button
          className="sp-icon-btn sp-icon-btn--danger"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          title="Delete"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14H6L5 6" />
            <path d="M10 11v6M14 11v6" />
            <path d="M9 6V4h6v2" />
          </svg>
        </button>
      </div>
    </div>
  );
}

// ---- Main view --------------------------------------------------------------

export function SmartPlaylistsView() {
  const {
    defs,
    editing,
    loading,
    error,
    play,
    openForEdit,
    deleteDef,
    createDef,
    saveEditing,
    cancelEditing,
  } = useSmartPlaylistStore();
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  if (editing) {
    return <SmartPlaylistBuilder def={editing} onSave={saveEditing} onCancel={cancelEditing} />;
  }

  return (
    <div className="view sp-view">
      {/* Header row */}
      <div className="sp-header">
        <div className="lib-head">
          <h2 className="lib-title">Smart Playlists</h2>
          <span className="lib-count">{defs.length}</span>
        </div>
        <button className="btn sp-new-btn" onClick={createDef}>
          + New
        </button>
      </div>

      {defs.length === 0 && (
        <div className="empty">No smart playlists yet. Create one with the + New button above.</div>
      )}

      {defs.length > 0 && (
        <div className="sp-list">
          {defs.map((def) => (
            <PlaylistItem
              key={def.id}
              def={def}
              onPlay={() => void play(def.id)}
              onEdit={() => openForEdit(def.id)}
              onDelete={() => setConfirmDelete(def.id)}
              loading={!!loading[def.id]}
              error={error[def.id] ?? null}
            />
          ))}
        </div>
      )}

      {/* Confirm delete dialog */}
      {confirmDelete && (
        <div className="sp-confirm-overlay">
          <div className="sp-confirm-card">
            <div className="sp-confirm-title">Delete playlist?</div>
            <div className="sp-confirm-sub">This cannot be undone.</div>
            <div className="sp-confirm-actions">
              <button
                className="btn btn--danger"
                onClick={() => {
                  deleteDef(confirmDelete);
                  setConfirmDelete(null);
                }}
              >
                Delete
              </button>
              <button className="btn ghost" onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
