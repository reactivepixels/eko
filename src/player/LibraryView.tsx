import type { MouseEvent, ReactNode } from "react";
import { formatTime, trackLabel } from "../lib/format";
import { LocalCover } from "./LocalCover";
import { Marquee } from "./Marquee";
import { useContextMenu } from "./ContextMenu";
import {
  useLibrary,
  type LibraryArtist,
  type LibraryCard,
  type LibraryFolder,
} from "../hooks/useLibrary";
import { useVirtualGrid, useVirtualList } from "../hooks/useVirtualWindow";
import { OfflineView } from "../offline/OfflinePanel";
import { SmartPlaylistsView } from "../smartPlaylists/SmartPlaylistsView";
import type { Track } from "../types";

const TRACK_ROW_HEIGHT = 36;

function VirtualAlbumGrid({
  items,
  onOpenAlbum,
  onContextMenu,
}: {
  items: LibraryCard[];
  onOpenAlbum: (id: string) => void;
  onContextMenu: (c: LibraryCard) => (e: MouseEvent) => void;
}) {
  const { containerRef, cols, startIndex, endIndex, offsetTop, totalHeight } = useVirtualGrid({
    count: items.length,
  });
  const slice = items.slice(startIndex, endIndex);
  return (
    <div ref={containerRef} className="grid grid-virtual">
      <div style={{ height: totalHeight, position: "relative" }}>
        <div
          className="grid-slice"
          style={{
            transform: `translateY(${offsetTop}px)`,
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          }}
        >
          {slice.map((c) => (
            <div
              key={c.id}
              className="card"
              onClick={() => onOpenAlbum(c.id)}
              onContextMenu={onContextMenu(c)}
            >
              <div className="cover">
                {c.cover ? (
                  <img src={c.cover} alt="" loading="lazy" decoding="async" />
                ) : c.localPath ? (
                  <LocalCover path={c.localPath} />
                ) : null}
              </div>
              <Marquee className="ct" text={c.name} hover />
              <div className="ca">{c.artist}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function VirtualTrackList({
  tracks,
  curId,
  numbered,
  onPlay,
  onContextMenu,
}: {
  tracks: Track[];
  curId: string | undefined;
  numbered?: boolean;
  onPlay: (tracks: Track[], i: number) => void;
  onContextMenu: (tracks: Track[], i: number) => (e: MouseEvent) => void;
}) {
  const { containerRef, startIndex, endIndex, offsetTop, totalHeight } = useVirtualList({
    count: tracks.length,
    rowHeight: TRACK_ROW_HEIGHT,
  });
  const slice = tracks.slice(startIndex, endIndex);
  return (
    <div ref={containerRef} className="tracklist">
      <div style={{ height: totalHeight, position: "relative" }}>
        <div style={{ transform: `translateY(${offsetTop}px)` }}>
          {slice.map((t, offset) => {
            const i = startIndex + offset;
            return (
              <div
                key={t.id}
                className={`trow${t.id === curId ? " playing" : ""}`}
                onClick={() => onPlay(tracks, i)}
                onContextMenu={onContextMenu(tracks, i)}
              >
                {numbered && <span className="n">{String(i + 1).padStart(2, "0")}</span>}
                <span className="tt">{trackLabel(t)}</span>
                <span className="du">{formatTime(t.duration)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function VirtualSimpleList<T>({
  items,
  getKey,
  renderRow,
}: {
  items: T[];
  getKey: (item: T) => string;
  renderRow: (item: T) => ReactNode;
}) {
  const { containerRef, startIndex, endIndex, offsetTop, totalHeight } = useVirtualList({
    count: items.length,
    rowHeight: TRACK_ROW_HEIGHT,
  });
  const slice = items.slice(startIndex, endIndex);
  return (
    <div ref={containerRef} className="tracklist">
      <div style={{ height: totalHeight, position: "relative" }}>
        <div style={{ transform: `translateY(${offsetTop}px)` }}>
          {slice.map((item) => (
            <div key={getKey(item)}>{renderRow(item)}</div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Porcelain library surface: pure presentation over the shared `useLibrary()` brain.
 * All source/normalisation/nav/menu logic lives in the hook; this file renders pixels and
 * never touches `useSubsonic` / `useLocal` directly (Phase 1 / Gate 2 of the theming plan).
 */
export function LibraryView() {
  const lib = useLibrary();
  const { open: openMenu, menu } = useContextMenu();

  const albumMenu = (c: LibraryCard) => openMenu(lib.albumMenuItems(c));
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
    serverSearchActive,
    songsLoading,
    songsLoaded,
    cards,
    folders,
    playlists,
    artists,
    tracksIndex,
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
              <img src={detail.cover} alt="" decoding="async" />
            ) : detail.coverPath ? (
              <LocalCover path={detail.coverPath} />
            ) : null}
          </div>
          <div>
            <h2>{detail.name}</h2>
            <div className="meta">
              {detail.artist} · {detail.tracks.length} tracks ·{" "}
              {formatTime(detail.tracks.reduce((a, t) => a + (t.duration || 0), 0))}
            </div>
            <div className="detail-actions">
              <div
                className="btn"
                onClick={() => lib.playDetail(0)}
                role="button"
                tabIndex={0}
                aria-label="Play all tracks"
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
        <VirtualTrackList
          tracks={detail.tracks}
          curId={curId}
          numbered
          onPlay={lib.playFrom}
          onContextMenu={trackMenu}
        />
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

  const albumGrid = (list: LibraryCard[]) =>
    list.length === 0 ? (
      <div className="empty">{query ? "No matches." : "No albums found."}</div>
    ) : (
      <>
        <VirtualAlbumGrid
          items={lib.sortCards(list)}
          onOpenAlbum={(id) => void lib.openAlbum(id)}
          onContextMenu={albumMenu}
        />
        {menu}
      </>
    );

  // ---- ARTISTS ----
  if (section === "artists") {
    if (artist) {
      const list = cards.filter((c) => c.artist === artist);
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
              {list.length} {list.length === 1 ? "album" : "albums"}
            </span>
          </div>
          {albumGrid(list)}
        </div>
      );
    }
    const list = query ? artists.filter((a) => a.name.toLowerCase().includes(query)) : artists;
    return (
      <div className="view">
        {list.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No artists found."}</div>
        ) : (
          <VirtualSimpleList
            items={list}
            getKey={(a: LibraryArtist) => a.name}
            renderRow={(a) => (
              <div className="trow" onClick={() => lib.openArtist(a.name)}>
                <span className="tt">{a.name}</span>
                <span className="du">
                  {a.n} {a.n === 1 ? "album" : "albums"}
                </span>
              </div>
            )}
          />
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
    // Server results are already filtered by `search3`; only filter a local index here.
    const tracks =
      query && !serverSearchActive
        ? tracksIndex.filter((t) => trackLabel(t).toLowerCase().includes(query))
        : tracksIndex;
    return (
      <div className="view">
        {searching && tracks.length === 0 ? (
          <div className="empty">Searching…</div>
        ) : songsLoading && tracks.length === 0 ? (
          // The walk streams pages in, so this only shows before page 1 lands.
          <div className="empty">Building the track index…</div>
        ) : tracks.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No tracks."}</div>
        ) : (
          <>
            <VirtualTrackList
              tracks={tracks}
              curId={curId}
              onPlay={lib.playFrom}
              onContextMenu={trackMenu}
            />
            {menu}
          </>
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
    const list = query ? folders.filter((f) => f.name.toLowerCase().includes(query)) : folders;
    return (
      <div className="view">
        {list.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No folders."}</div>
        ) : (
          <VirtualSimpleList
            items={list}
            getKey={(f: LibraryFolder) => f.path}
            renderRow={(f) => (
              <div className="trow" onClick={() => lib.openFolder(f)}>
                <span className="tt">{f.name}</span>
                <span className="du">{f.tracks.length} tracks</span>
              </div>
            )}
          />
        )}
      </div>
    );
  }

  // ---- PLAYLISTS ----
  if (section === "playlists") {
    if (!capabilities.playlists)
      return <div className="empty">Playlists for local files are coming soon.</div>;
    const list = query ? playlists.filter((p) => p.name.toLowerCase().includes(query)) : playlists;
    return (
      <div className="view">
        {list.length === 0 ? (
          <div className="empty">{query ? "No matches." : "No playlists on your server."}</div>
        ) : (
          <VirtualSimpleList
            items={list}
            getKey={(p) => p.id}
            renderRow={(p) => (
              <div className="trow" onClick={() => void lib.openPlaylist(p.id)}>
                <span className="tt">{p.name}</span>
                <span className="du">
                  {p.songCount ?? ""} {p.songCount ? "tracks" : ""}
                </span>
              </div>
            )}
          />
        )}
      </div>
    );
  }

  // ---- ALBUMS (default) ----
  const list = query ? cards.filter(lib.matchesQuery) : cards;
  return (
    <div className="view">
      {cards.length > 1 && sortBar}
      {searching && list.length === 0 ? <div className="empty">Searching…</div> : albumGrid(list)}
      {/* Large libraries stream in page by page: say so, so a partial grid doesn't read as
          "these are all my albums". */}
      {albumsLoading && !query && (
        <div className="loading-more">Loading more albums… ({cards.length} so far)</div>
      )}
    </div>
  );
}
