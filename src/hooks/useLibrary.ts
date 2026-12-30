import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useUiStore, type LibSort } from "../store/useUiStore";
import { useSubsonic } from "../subsonic/useSubsonic";
import { useLocal } from "../local/useLocal";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSmartPlaylistStore } from "../smartPlaylists/useSmartPlaylistStore";
import { offlineTrackMenuItems, offlineAlbumMenuItems } from "../offline/offlineMenu";
import { coverAt, type SubAlbum } from "../subsonic/nativeSubsonic";
import { trackLabel } from "../lib/format";
import type { Track } from "../types";
import type { MenuItem } from "../player/ContextMenu";

/** One collator for every sort, so all lists agree. Gives the same order as `localeCompare`. */
const collator = new Intl.Collator();

/** Per-`cards` sort cache so toggling between Artist / Title / Year is O(1) on repeat clicks. */
const sortCache = new WeakMap<LibraryCard[], Partial<Record<LibSort, LibraryCard[]>>>();

export function compareLibraryCards(a: LibraryCard, b: LibraryCard, sort: LibSort): number {
  if (sort === "name") return collator.compare(a.name, b.name);
  if (sort === "year") return (b.year ?? 0) - (a.year ?? 0) || collator.compare(a.artist, b.artist);
  return (
    collator.compare(a.artist, b.artist) ||
    (a.year ?? 0) - (b.year ?? 0) ||
    collator.compare(a.name, b.name)
  );
}

/**
 * Headless library logic — the shared "brain" for any theme's library surface
 * (Phase 1 of docs/skin-architecture.md). ALL `source === "server" | "local"` branching,
 * source-normalisation (server fetch vs local lookup, the server's `coverUrl` vs a local path), the
 * per-source capability flags, master/detail navigation state, and the play/queue menu
 * actions live HERE, once. A theme component consumes this and renders pixels only — it
 * never imports `useSubsonic` / `useLocal` (Gate 2).
 */

export interface LibraryCard {
  id: string;
  name: string;
  artist: string;
  sub: string;
  cover: string | null;
  localPath?: string;
  year?: number;
  /** Pre-lowercased fields for allocation-free instant filtering. */
  nameLower?: string;
  artistLower?: string;
}
export interface LibraryDetail {
  name: string;
  artist: string;
  cover: string | null;
  coverPath?: string;
  tracks: Track[];
  /** True while server tracks are being fetched after an optimistic open. */
  loading?: boolean;
  /** Set when the tracks failed to load and there is nothing to show; loads them again. */
  retry?: () => void;
  from?: string;
}
export interface LibraryFolder {
  path: string;
  name: string;
  tracks: Track[];
}
export interface LibraryArtist {
  name: string;
  n: number;
}
/** What the current source can actually show — a theme can't silently lose a feature. */
export interface LibraryCapabilities {
  tracksIndex: boolean; // a flat all-tracks list (local always; server once indexed)
  folders: boolean; // browse by containing folder (local only)
  playlists: boolean; // server playlists (server only)
}

/** A server album as a detail page. Without `tracks` it is only a header, still loading. */
function albumDetail(album: SubAlbum | undefined, from: string, tracks?: Track[]): LibraryDetail {
  return {
    name: album?.name ?? "Album",
    artist: album?.artist ?? "Unknown Artist",
    cover: coverAt(album?.coverUrl, 600),
    tracks: tracks ?? [],
    loading: !tracks,
    from,
  };
}

/** As `albumDetail`, for a server playlist. */
function playlistDetail(name = "Playlist", tracks?: Track[]): LibraryDetail {
  return {
    name,
    artist: "Playlist",
    cover: null,
    tracks: tracks ?? [],
    loading: !tracks,
    from: "Playlists",
  };
}

/**
 * Show `first` at once, then replace it with the server's answer.
 *
 * `first` is either the last loaded copy or a header that is still loading. If the request
 * fails, a loaded copy stays as it is, while a bare header gets a `retry` so the failure can't
 * pass for an empty album. `isCurrent` turns false once the user has moved on, and a late
 * answer is then dropped.
 */
export async function loadDetail(
  first: LibraryDetail,
  fetchDetail: () => Promise<LibraryDetail>,
  isCurrent: () => boolean,
  show: (detail: LibraryDetail) => void,
): Promise<void> {
  show(first);
  let next: LibraryDetail;
  try {
    next = await fetchDetail();
  } catch {
    if (!first.loading) return;
    next = {
      ...first,
      loading: false,
      retry: () => void loadDetail(first, fetchDetail, isCurrent, show),
    };
  }
  if (isCurrent()) show(next);
}

/** Replace the queue with `tracks` and start at `i` (shared by rows + menus). */
function playFrom(tracks: Track[], i: number) {
  // Nothing to play yet (still loading, or the load failed): leave the current queue alone.
  if (tracks.length === 0) return;
  const p = usePlayerStore.getState();
  p.setQueue(tracks, false);
  void p.playAt(i);
}

export function useLibrary() {
  const source = useUiStore((s) => s.source);
  const section = useUiStore((s) => s.libSection);
  const sort = useUiStore((s) => s.librarySort);
  const setSort = useUiStore((s) => s.setLibrarySort);
  const rawQuery = useUiStore((s) => s.query);
  // Defer library filtering so the search <input> paints each keystroke on the next frame
  // without waiting for large-list reconciliation.
  const deferredRawQuery = useDeferredValue(rawQuery);
  const query = deferredRawQuery.trim().toLowerCase();
  const immediateQuery = rawQuery.trim().toLowerCase();

  const subAlbums = useSubsonic((s) => s.albums);
  const playlists = useSubsonic((s) => s.playlists);
  // Background checks should leave a populated list on screen, even during an outage.
  const playlistStatus = useSubsonic((s) =>
    source === "server" && s.playlists.length === 0 ? s.playlistStatus : "idle",
  );
  const refreshPlaylists = useSubsonic((s) => s.refreshPlaylists);
  const connected = useSubsonic((s) => s.connected);
  const albumsLoading = useSubsonic((s) => s.albumsLoading);
  const searchResults = useSubsonic((s) => s.searchResults);
  const searching = useSubsonic((s) => s.searching);
  const serverSongs = useSubsonic((s) => s.songs);
  const songsLoading = useSubsonic((s) => s.songsLoading);
  const songsLoaded = useSubsonic((s) => s.songsLoaded);
  // Every connect stores a new `config` object, so this also changes on a reconnect: search
  // results, album ids and playlist ids from the previous connection mean nothing to the next.
  const connection = useSubsonic((s) => (source === "server" ? s.config : null));

  /**
   * Debounced server-side search. Local libraries filter in memory (instant, no request), but a
   * server library can be far larger than what's loaded, and only `search3` can match song
   * titles at all.
   *
   * 350ms debounce so we don't fire a request per keystroke: Navidrome's search is genuinely
   * slow on large libraries, and un-debounced typing would queue a dozen expensive queries and
   * hammer the server. The store discards superseded responses, so late arrivals can't clobber
   * newer results.
   */
  useEffect(() => {
    if (source !== "server" || !connected) return;
    const { runSearch, clearSearch } = useSubsonic.getState();
    if (!immediateQuery) {
      clearSearch();
      return;
    }
    const t = setTimeout(() => void runSearch(immediateQuery), 350);
    return () => clearTimeout(t);
  }, [immediateQuery, source, connected, connection]);

  /**
   * Build the server's track index the first time Tracks is opened — not on connect.
   *
   * The walk is one request for a small library but ~200 for a very large one, and most
   * sessions never open this section, so paying for it up front would tax everyone for a
   * feature few use. `loadSongs` is itself idempotent, so re-entering the section (or a
   * re-render) costs nothing.
   */
  useEffect(() => {
    if (source !== "server" || !connected) return;
    if (section === "tracks") void useSubsonic.getState().loadSongs();
    if (section === "playlists") void refreshPlaylists();
  }, [source, connected, section, refreshPlaylists]);

  /**
   * True only when `searchResults` was produced for the CURRENT query. While a new query is
   * debouncing or in flight, this falls back to `false` so loaded albums/tracks still filter
   * instantaneously in memory instead of appearing frozen until `search3` returns.
   */
  const serverSearchActive =
    source === "server" && !!query && searchResults !== null && searchResults.query === query;
  // Covers the debounce as well as the request, so a list that is empty until the answer
  // arrives reads as "Searching…" and not as "No matches."
  const searchPending = connected && source === "server" && !!query && !serverSearchActive;
  const localAlbums = useLocal((s) => s.albums);
  const localStatus = useLocal((s) => s.status);
  const localRoot = useLocal((s) => s.rootName);

  // Single primitive selector: unrelated queue edits (add/reorder) don't re-render the library.
  const currentTrackId = usePlayerStore((s) =>
    s.currentIndex !== null ? s.tracks[s.currentIndex]?.id : undefined,
  );

  // Master/detail navigation lifts out of the renderer into this layer.
  const [detail, setDetail] = useState<LibraryDetail | null>(null);
  const [artist, setArtist] = useState<string | null>(null);
  const detailGenRef = useRef(0);
  useEffect(() => {
    detailGenRef.current++;
    setDetail(null);
    setArtist(null);
  }, [source, section, connection]);

  const cards: LibraryCard[] = useMemo(() => {
    if (source === "server") {
      // While searching, show the server's matches instead of the (possibly partial) browse list.
      const list = serverSearchActive ? searchResults!.albums : subAlbums;
      return list.map((a) => ({
        id: a.id,
        name: a.name,
        artist: a.artist,
        year: a.year,
        sub: `${a.year ? a.year + " · " : ""}${a.songCount ?? ""} ${a.songCount ? "tracks" : ""}`.trim(),
        cover: coverAt(a.coverUrl, 300),
        nameLower: a.name.toLowerCase(),
        artistLower: a.artist.toLowerCase(),
      }));
    }
    return localAlbums.map((a) => ({
      id: a.id,
      name: a.name,
      artist: a.artist,
      sub: `${a.songCount} tracks`,
      cover: null,
      localPath: a.tracks[0]?.path,
      nameLower: a.name.toLowerCase(),
      artistLower: a.artist.toLowerCase(),
    }));
  }, [source, subAlbums, localAlbums, serverSearchActive, searchResults]);

  // Local tracks grouped by their containing folder.
  const folders: LibraryFolder[] = useMemo(() => {
    if (source !== "local") return [];
    const m = new Map<string, Track[]>();
    for (const a of localAlbums)
      for (const t of a.tracks) {
        const dir = t.path.slice(0, t.path.lastIndexOf("/"));
        const arr = m.get(dir) ?? [];
        arr.push(t);
        m.set(dir, arr);
      }
    return [...m.entries()]
      .map(([path, tracks]) => ({
        path,
        name: path.slice(path.lastIndexOf("/") + 1) || path,
        tracks,
      }))
      .sort((a, b) => collator.compare(a.name, b.name));
  }, [source, localAlbums]);

  /**
   * Flat track index. Local = every scanned track. Server = the full index walked from
   * `search3` with an empty query (see `useSubsonic.loadSongs`), or the search hits while a
   * search is active — search wins because the server has already filtered, and it can match
   * titles beyond whatever the index holds.
   */
  const tracksIndex: Track[] = useMemo(() => {
    if (source === "local") return localAlbums.flatMap((a) => a.tracks);
    if (serverSearchActive) return searchResults!.tracks;
    return serverSongs;
  }, [source, localAlbums, serverSearchActive, searchResults, serverSongs]);

  // Artists derived from the album cards.
  const artists: LibraryArtist[] = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of cards) counts.set(c.artist, (counts.get(c.artist) ?? 0) + 1);
    return [...counts.entries()]
      .map(([name, n]) => ({ name, n }))
      .sort((a, b) => collator.compare(a.name, b.name));
  }, [cards]);

  // Pre-sorted album list: cached per `cards` array & sort mode so repeat sort toggles are O(1).
  const sortedCards: LibraryCard[] = useMemo(() => {
    let bucket = sortCache.get(cards);
    if (!bucket) {
      bucket = {};
      sortCache.set(cards, bucket);
    }
    let cached = bucket[sort];
    if (!cached) {
      cached = [...cards].sort((a, b) => compareLibraryCards(a, b, sort));
      bucket[sort] = cached;
    }
    return cached;
  }, [cards, sort]);

  // Filtered + sorted albums for the main Albums grid.
  const visibleCards: LibraryCard[] = useMemo(() => {
    if (!query || serverSearchActive) return sortedCards;
    return sortedCards.filter(
      (c) =>
        (c.nameLower ?? c.name.toLowerCase()).includes(query) ||
        (c.artistLower ?? c.artist.toLowerCase()).includes(query),
    );
  }, [sortedCards, query, serverSearchActive]);

  // Filtered + sorted albums when drilling into a single Artist.
  const artistCards: LibraryCard[] = useMemo(
    () => (artist ? sortedCards.filter((c) => c.artist === artist) : []),
    [sortedCards, artist],
  );

  const visibleArtists: LibraryArtist[] = useMemo(
    () => (query ? artists.filter((a) => a.name.toLowerCase().includes(query)) : artists),
    [artists, query],
  );

  const visibleTracks: Track[] = useMemo(
    () =>
      query && !serverSearchActive
        ? tracksIndex.filter((t) => trackLabel(t).toLowerCase().includes(query))
        : tracksIndex,
    [tracksIndex, query, serverSearchActive],
  );

  const visibleFolders: LibraryFolder[] = useMemo(
    () => (query ? folders.filter((f) => f.name.toLowerCase().includes(query)) : folders),
    [folders, query],
  );

  const visiblePlaylists = useMemo(
    () => (query ? playlists.filter((p) => p.name.toLowerCase().includes(query)) : playlists),
    [playlists, query],
  );

  const capabilities: LibraryCapabilities = {
    // Local always has one. A server has one once the walk finds anything, and always while a
    // search is active. It stays FALSE for a server whose walk came back empty — that server
    // doesn't support the empty-query trick, and Tracks explains itself instead of pretending.
    tracksIndex: source === "local" || serverSearchActive || songsLoading || serverSongs.length > 0,
    folders: source === "local",
    playlists: source === "server",
  };

  // ---- navigation ----
  /** Start a new detail load. The returned check is true until anything supersedes it. */
  const claimDetail = useCallback(() => {
    const gen = ++detailGenRef.current;
    const { config } = useSubsonic.getState();
    return () => gen === detailGenRef.current && config === useSubsonic.getState().config;
  }, []);

  const openAlbum = useCallback(
    async (id: string) => {
      const isCurrent = claimDetail();
      const from = artist ?? "Albums";
      if (source === "server") {
        const sub = useSubsonic.getState();
        const cached = sub.getCachedAlbum(id);
        const known =
          cached?.album ??
          sub.albums.find((a) => a.id === id) ??
          sub.searchResults?.albums.find((a) => a.id === id);
        await loadDetail(
          albumDetail(known, from, cached?.tracks),
          async () => {
            const { album, tracks } = await sub.openAlbum(id);
            // Every answer signs its cover URL afresh. Keep the one already on screen unless
            // the art itself changed, or each open would download the same image twice.
            const { coverUrl } = known && known.coverArt === album.coverArt ? known : album;
            return albumDetail({ ...album, coverUrl }, from, tracks);
          },
          isCurrent,
          setDetail,
        );
      } else {
        const a = useLocal.getState().openAlbum(id);
        if (a)
          setDetail({
            name: a.name,
            artist: a.artist,
            cover: null,
            coverPath: a.tracks[0]?.path,
            tracks: a.tracks,
            loading: false,
            from,
          });
      }
    },
    [source, artist, claimDetail],
  );

  const openPlaylist = useCallback(
    async (id: string) => {
      const isCurrent = claimDetail();
      const sub = useSubsonic.getState();
      const cached = sub.getCachedPlaylist(id);
      await loadDetail(
        playlistDetail(
          cached?.name ?? sub.playlists.find((p) => p.id === id)?.name,
          cached?.tracks,
        ),
        async () => {
          const { name, tracks } = await sub.openPlaylist(id);
          return playlistDetail(name, tracks);
        },
        isCurrent,
        setDetail,
      );
    },
    [claimDetail],
  );

  const openFolder = useCallback((folder: LibraryFolder) => {
    detailGenRef.current++;
    setDetail({
      name: folder.name,
      artist: "Folder",
      cover: null,
      coverPath: folder.tracks[0]?.path,
      tracks: folder.tracks,
      loading: false,
      from: "Folders",
    });
  }, []);
  const openArtist = useCallback((name: string) => setArtist(name), []);
  const closeDetail = useCallback(() => {
    detailGenRef.current++;
    setDetail(null);
  }, []);
  const closeArtist = useCallback(() => setArtist(null), []);
  /** Choose a local music folder (empty-state action). */
  const pickFolder = useCallback(() => void useLocal.getState().pickFolder(), []);

  // ---- play / queue actions + context-menu item builders ----
  const tracksForCard = useCallback(
    async (c: LibraryCard): Promise<Track[]> => {
      if (source === "server") return (await useSubsonic.getState().openAlbum(c.id)).tracks;
      return useLocal.getState().openAlbum(c.id)?.tracks ?? [];
    },
    [source],
  );
  const albumMenuItems = useCallback(
    (c: LibraryCard): MenuItem[] => {
      const items: MenuItem[] = [
        { label: "Play album", onSelect: () => void tracksForCard(c).then((t) => playFrom(t, 0)) },
        {
          label: "Play next",
          onSelect: () => void tracksForCard(c).then((t) => usePlayerStore.getState().playNext(t)),
        },
        {
          label: "Add to queue",
          onSelect: () =>
            void tracksForCard(c).then((t) => usePlayerStore.getState().addToQueue(t)),
        },
      ];
      // Instant Mix from album: server source only.
      if (source === "server") {
        items.push({ separator: true });
        items.push({
          label: "Instant Mix from album",
          onSelect: () =>
            void tracksForCard(c).then((tracks) => {
              const seed = tracks[0];
              if (seed?.subsonicId) {
                void useSmartPlaylistStore
                  .getState()
                  .instantMixFromTrack(seed.subsonicId, undefined);
              }
            }),
        });
      }
      // Offline caching.
      //
      // Server albums only, and that gate belongs here rather than in the helper: a local
      // album's card id addresses the local scan, so `getAlbum` (which the helper uses to
      // find the album's tracks and their download URLs) has nothing to look up. Same
      // distinction Instant Mix draws just above.
      if (source === "server") {
        items.push(...offlineAlbumMenuItems(c.id));
      }
      return items;
    },
    [source, tracksForCard],
  );
  const trackMenuItems = (tracks: Track[], i: number): MenuItem[] => {
    const track = tracks[i];
    const items: MenuItem[] = [
      { label: "Play", onSelect: () => playFrom(tracks, i) },
      { label: "Play next", onSelect: () => usePlayerStore.getState().playNext([tracks[i]]) },
      { label: "Add to queue", onSelect: () => usePlayerStore.getState().addToQueue([tracks[i]]) },
    ];
    // Instant Mix: server tracks only (needs subsonicId).
    if (source === "server" && track.subsonicId) {
      items.push({ separator: true });
      items.push({
        label: "Instant Mix from this track",
        onSelect: () =>
          void useSmartPlaylistStore.getState().instantMixFromTrack(track.subsonicId!, undefined),
      });
    }
    // Offline caching. No source check needed: the helper omits the item for anything
    // without a `subsonicId`, which is exactly what a local file is.
    items.push(...offlineTrackMenuItems(track));
    return items;
  };

  const playDetail = (i: number) => detail && playFrom(detail.tracks, i);
  const playDetailNext = () => detail && usePlayerStore.getState().playNext(detail.tracks);
  const addDetailToQueue = () => detail && usePlayerStore.getState().addToQueue(detail.tracks);

  return {
    // state
    source,
    section,
    sort,
    setSort,
    query,
    connected,
    localRoot,
    localStatus,
    capabilities,
    currentTrackId,
    /** More album pages are still streaming in from the server. */
    albumsLoading,
    playlistStatus,
    refreshPlaylists,
    /** The server's answer to the current query is still to come. */
    searching: searching || searchPending,
    /** The visible server list came from `search3`, not the browse list. */
    serverSearchActive,
    /** True while the server's track index is still being walked. */
    songsLoading,
    /** True once the index walk has settled — an empty index is a final answer. */
    songsLoaded,
    // data
    cards,
    visibleCards,
    artistCards,
    folders,
    visibleFolders,
    playlists,
    visiblePlaylists,
    artists,
    visibleArtists,
    tracksIndex,
    visibleTracks,
    // nav
    detail,
    artist,
    openAlbum,
    openArtist,
    openPlaylist,
    openFolder,
    closeDetail,
    closeArtist,
    pickFolder,
    // actions / menus
    playFrom,
    albumMenuItems,
    trackMenuItems,
    playDetail,
    playDetailNext,
    addDetailToQueue,
  };
}
