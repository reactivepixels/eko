import { memo, useCallback, type MouseEvent } from "react";
import { formatTime, trackLabel } from "../lib/format";
import { LocalCover } from "./LocalCover";
import { Marquee } from "./Marquee";
import { useContextMenu } from "./ContextMenu";
import { useLibrary, type LibraryCard } from "../hooks/useLibrary";
import { OfflineView } from "../offline/OfflinePanel";
import { SmartPlaylistsView } from "../smartPlaylists/SmartPlaylistsView";

/**
 * Memoized album grid so unrelated `LibraryView` state changes (context-menu open/close,
 * `currentTrackId` advancing during playback) never re-render thousands of album cards.
 */
const AlbumGrid = memo(function AlbumGrid({
  list,
  query,
  onOpenAlbum,
  onContextMenu,
}: {
  list: LibraryCard[];
  query: string;
  onOpenAlbum: (id: string) => void;
  onContextMenu: (c: LibraryCard, e: MouseEvent) => void;
}) {
  if (list.length === 0) {
    return <div className="empty">{query ? "No matches." : "No albums found."}</div>;
  }
  return (
    <div className="grid">
      {list.map((c) => (
        <div
          key={c.id}
          className="card"
          onClick={() => onOpenAlbum(c.id)}
          onContextMenu={(e) => onContextMenu(c, e)}
        >
          <div className="cover">
            {c.cover ? (
              <img src={c.cover} alt="" />
            ) : c.localPath ? (
              <LocalCover path={c.localPath} />
            ) : null}
          </div>
          <Marquee className="ct" text={c.name} hover />
          <div className="ca">{c.artist}</div>
        </div>
      ))}
    </div>
  );
});

/**
 * Porcelain library surface: pure presentation over the shared `useLibrary()` brain.
 * All source/normalisation/nav/menu logic lives in the hook; this file renders pixels and
 * never touches `useSubsonic` / `useLocal` directly (Phase 1 / Gate 2 of the theming plan).
 */
export function LibraryView() {
  const lib = useLibrary();
  const { open: openMenu, menu } = useContextMenu();

  const { openAlbum, albumMenuItems } = lib;
  const handleOpenAlbum = useCallback((id: string) => void openAlbum(id), [openAlbum]);
  const handleAlbumContextMenu = useCallback(
    (c: LibraryCard, e: MouseEvent) => openMenu(albumMenuItems(c))(e),
    [openMenu, albumMenuItems],
  );
  const trackMenu = (tracks: Parameters<typeof lib.trackMenuItems>[0], i: number) =>
    openMenu(lib.trackMenuItems(tracks, i));

  const {
    source,
    section,
    sort,
    setSort,
    query,
    connected,
    localRoot,
    localStatus,
    capabilities,
    currentTrackId: curId,
    albumsLoading,
    searching,
    songsLoading,
    songsLoaded,
    cards,
    visibleCards,
    artistCards,
    visibleFolders,
    visiblePlaylists,
    visibleArtists,
    visibleTracks,
    detail,
    artist,
  } = lib;

  // ---- offline section ----
  if (section === "offline") return <OfflineView />;

  // ---- smart playlists section ----
  if (section === "smart-playlists") return <SmartPlaylistsView />;

  // ---- empty states ----
  if (source === "server" && !connected)
    return <div className="empty">Connect to your Navidrome server to browse your library.</div>;
  if (source === "local" && !localRoot) {
    return (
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
            <path d="M3 7l2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7z" />
            <path d="M11 18v-4.5l4-1V17" />
            <circle cx="9.6" cy="18" r="1.4" />
            <circle cx="13.6" cy="17" r="1.4" />
          </svg>
        </div>
        <div className="es-title">No local folder yet</div>
        <div className="es-sub">
          Point Eko at a folder of music on your Mac or an external drive. It'll scan the tags and
          build your library.
        </div>
        <div
          className="btn"
          onClick={lib.pickFolder}
          role="button"
          tabIndex={0}
          aria-label="Choose music folder"
          onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? lib.pickFolder() : undefined)}
        >
          Choose music folder…
        </div>
      </div>
    );
  }
  if (source === "local" && localStatus === "scanning")
    return <div className="empty">Scanning {localRoot}…</div>;

  // ---- album detail ----
  if (detail) {
    return (
      <div className="view detail">
        <div
          className="back"
          onClick={lib.closeDetail}
          role="button"
          tabIndex={0}
          aria-label={`Back to ${detail.from ?? "Albums"}`}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? lib.closeDetail() : undefined)}
        >
          ‹ {detail.from ?? "Albums"}
        </div>
        <div className="detail-head">
          <div className="art">
            {detail.cover ? (
              <img src={detail.cover} alt="" />
            ) : detail.coverPath ? (
              <LocalCover path={detail.coverPath} />
            ) : null}
          </div>
          <div>
            <h2>{detail.name}</h2>
            <div className="meta">
              {detail.artist}
              {detail.loading && " · Loading tracks…"}
              {!detail.loading &&
                !detail.retry &&
                ` · ${detail.tracks.length} tracks · ${formatTime(detail.tracks.reduce((a, t) => a + (t.duration || 0), 0))}`}
            </div>
            <div className="detail-actions">
              <div
                className="btn"
                onClick={() => lib.playDetail(0)}
                role="button"
                tabIndex={0}
                aria-label="Play all tracks"
                aria-disabled={detail.tracks.length === 0}
                onKeyDown={(e) =>
                  e.key === "Enter" || e.key === " " ? lib.playDetail(0) : undefined
                }
              >
                ▸ Play all
              </div>
              <div
                className="btn ghost"
                onClick={lib.playDetailNext}
                role="button"
                tabIndex={0}
                aria-label="Play next"
                aria-disabled={detail.tracks.length === 0}
                title="Play after the current track"
                onKeyDown={(e) =>
                  e.key === "Enter" || e.key === " " ? lib.playDetailNext() : undefined
                }
              >
                Play Next
              </div>
              <div
                className="btn ghost"
                onClick={lib.addDetailToQueue}
                role="button"
                tabIndex={0}
                aria-label="Add to queue"
                aria-disabled={detail.tracks.length === 0}
                title="Add to the end of the queue"
                onKeyDown={(e) =>
                  e.key === "Enter" || e.key === " " ? lib.addDetailToQueue() : undefined
                }
              >
                + Queue
              </div>
            </div>
          </div>
        </div>
        <div className="tracklist">
          {detail.loading ? (
            <div className="empty">Loading tracks…</div>
          ) : detail.retry ? (
            <div className="empty">
              <div>
                Couldn't load tracks.{" "}
                <button
                  className="pillbtn"
                  onKeyDown={(e) => e.stopPropagation()}
                  onClick={detail.retry}
                >
                  Retry
                </button>
              </div>
            </div>
          ) : (
            // Keyed by position: a playlist can hold the same song twice, and with repeated
            // keys React leaves old rows behind when the refetched tracks replace these.
            detail.tracks.map((t, i) => (
              <div
                key={i}
                className={`trow${t.id === curId ? " playing" : ""}`}
                onClick={() => lib.playFrom(detail.tracks, i)}
                onContextMenu={trackMenu(detail.tracks, i)}
              >
                <span className="n">{String(i + 1).padStart(2, "0")}</span>
                <span className="tt">{trackLabel(t)}</span>
                <span className="du">{formatTime(t.duration)}</span>
              </div>
            ))
          )}
        </div>
        {menu}
      </div>
    );
  }

  const sortBar = (
    <div className="lib-bar">
      <span className="lib-sort-lbl">SORT</span>
      {(
        [
          ["artist", "Artist"],
          ["name", "Title"],
          ["year", "Year"],
        ] as const
      ).map(([k, label]) => (
        <button key={k} className={`seg-btn${sort === k ? " on" : ""}`} onClick={() => setSort(k)}>
          {label}
        </button>
      ))}
    </div>
  );

  const albumGrid = (list: LibraryCard[]) => (
    <>
      <AlbumGrid
        list={list}
        query={query}
        onOpenAlbum={handleOpenAlbum}
        onContextMenu={handleAlbumContextMenu}
      />
      {menu}
    </>
  );

  // ---- ARTISTS ----
  if (section === "artists") {
    if (artist) {
      return (
        <div className="view">
          <div
            className="back"
            onClick={lib.closeArtist}
            role="button"
            tabIndex={0}
            aria-label="Back to Artists"
            onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? lib.closeArtist() : undefined)}
          >
            ‹ Artists
          </div>
          <div className="lib-head">
            <h2 className="lib-title">{artist}</h2>
            <span className="lib-count">
              {artistCards.length} {artistCards.length === 1 ? "album" : "albums"}
            </span>
          </div>
          {albumGrid(artistCards)}
        </div>
      );
    }
    return (
      <div className="view">
        {visibleArtists.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No artists found."}</div>
        ) : (
          <div className="tracklist">
            {visibleArtists.map((a) => (
              <div key={a.name} className="trow" onClick={() => lib.openArtist(a.name)}>
                <span className="tt">{a.name}</span>
                <span className="du">
                  {a.n} {a.n === 1 ? "album" : "albums"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- TRACKS ----
  if (section === "tracks") {
    // Server-only branch: a local library always has an index. Three distinct states, because
    // "not yet walked" and "walked, and this server can't do it" are not the same thing: the
    // old copy collapsed them into one message that read as a fault in the user's server.
    if (!capabilities.tracksIndex)
      return (
        <div className="empty">
          {searching
            ? "Searching…"
            : !songsLoaded
              ? "Building the track index…"
              : "Your server doesn't serve a full track list: browse via Albums or Artists, or search to find tracks by title."}
        </div>
      );
    return (
      <div className="view">
        {searching && visibleTracks.length === 0 ? (
          <div className="empty">Searching…</div>
        ) : songsLoading && visibleTracks.length === 0 ? (
          // The walk streams pages in, so this only shows before page 1 lands.
          <div className="empty">Building the track index…</div>
        ) : visibleTracks.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No tracks."}</div>
        ) : (
          <div className="tracklist">
            {visibleTracks.map((t, i) => (
              <div
                key={t.id}
                className={`trow${t.id === curId ? " playing" : ""}`}
                onClick={() => lib.playFrom(visibleTracks, i)}
                onContextMenu={trackMenu(visibleTracks, i)}
              >
                <span className="tt">{trackLabel(t)}</span>
                <span className="du">{formatTime(t.duration)}</span>
              </div>
            ))}
            {menu}
          </div>
        )}
      </div>
    );
  }

  // ---- FOLDERS ----
  if (section === "folders") {
    if (!capabilities.folders)
      return (
        <div className="empty">
          Your server organises music by tags: browse via Albums or Artists.
        </div>
      );
    return (
      <div className="view">
        {visibleFolders.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No folders."}</div>
        ) : (
          <div className="tracklist">
            {visibleFolders.map((f) => (
              <div key={f.path} className="trow" onClick={() => lib.openFolder(f)}>
                <span className="tt">{f.name}</span>
                <span className="du">{f.tracks.length} tracks</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- PLAYLISTS ----
  if (section === "playlists") {
    if (lib.playlistStatus === "error")
      return (
        <div className="empty">
          <div>
            Couldn't load playlists.{" "}
            <button
              className="pillbtn"
              onKeyDown={(e) => e.stopPropagation()}
              onClick={() => void lib.refreshPlaylists()}
            >
              Retry
            </button>
          </div>
        </div>
      );
    if (lib.playlistStatus === "loading") return <div className="empty">Loading playlists…</div>;
    if (!capabilities.playlists)
      return <div className="empty">Playlists for local files are coming soon.</div>;
    return (
      <div className="view">
        {visiblePlaylists.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No playlists on your server."}</div>
        ) : (
          <div className="tracklist">
            {visiblePlaylists.map((p) => (
              <div key={p.id} className="trow" onClick={() => void lib.openPlaylist(p.id)}>
                <span className="tt">{p.name}</span>
                <span className="du">
                  {p.songCount ?? ""} {p.songCount ? "tracks" : ""}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- ALBUMS (default) ----
  return (
    <div className="view">
      {cards.length > 1 && sortBar}
      {searching && visibleCards.length === 0 ? (
        <div className="empty">Searching…</div>
      ) : (
        albumGrid(visibleCards)
      )}
      {/* Large libraries stream in page by page: say so, so a partial grid doesn't read as
          "these are all my albums". */}
      {albumsLoading && !query && (
        <div className="loading-more">Loading more albums… ({cards.length} so far)</div>
      )}
    </div>
  );
}
