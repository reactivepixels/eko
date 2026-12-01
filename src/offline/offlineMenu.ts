/**
 * Context-menu items for the offline cache.
 *
 * **Why this file exists at all.** Until this module, no user action could trigger
 * offline playback: `OfflinePanel.tsx`'s empty state told people to
 * "right-click any Navidrome track or album", and that interaction did not exist.
 * `cacheTrack` had one caller (a button component nothing rendered) and `cacheAlbum` had
 * none.
 *
 * **Why items and not components.** The three shared menu builders — `useQueue`'s
 * `rowMenuItems`, `useLibrary`'s `trackMenuItems` and `albumMenuItems` — all hand
 * `MenuItem[]` to `useContextMenu`. A React button does not fit that shape, so the offline
 * actions are contributed as *items*, spread into the arrays those builders already return.
 *
 * **Separators.** Each function contributes its own leading separator, so an empty return
 * can never leave a dangling divider behind.
 *
 * **The URL rule.** Both entry points read the track's **`downloadUrl`** — the Subsonic
 * `download` endpoint, original bytes. Never `streamSrcUrl`: that is the `stream` endpoint,
 * which the server may transcode, and substituting it would fill the cache with transcoded
 * audio while every track still downloaded, played and sounded correct. Nothing at runtime
 * can detect the difference, which is why `types.ts` brands the two apart — passing a
 * `StreamSrcUrl` to `cacheTrack`/`cacheAlbum` is a compile error, and that is the whole
 * safeguard. If a song carries no `downloadUrl`, the item is omitted; there is no fallback.
 *
 * Errors go to `console.error`, matching the rest of this feature. There is no app-wide
 * toast surface and this is not the change that should invent one.
 */

import { useOfflineStore, isOffline } from "./useOfflineStore";
import { getAlbum, type SubSong } from "../subsonic/nativeSubsonic";
import type { Track } from "../types";
import type { MenuItem } from "../player/ContextMenu";

/**
 * Short format label for the cache: `"flac"`, `"mp3"`, and so on. The Rust cache uses it as
 * the file extension and shows it in the offline list.
 *
 * This is the inverse of `mimeForSong` in `nativeSubsonic.ts`: a `Track` keeps only the
 * MIME type it derived, not the server's `suffix`. The label is a hint, not the truth:
 * playback reads the container, so a missing label cannot corrupt audio. When nothing says
 * what the file is, the label is empty and the cache stores it with a neutral `.audio`
 * extension rather than naming a format it cannot vouch for.
 */
const CODEC_BY_MIME: Record<string, string> = {
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/aiff": "aiff",
  "audio/x-aiff": "aiff",
  "audio/x-ms-wma": "wma",
  "audio/dsf": "dsf",
  "audio/x-dsf": "dsf",
};

/** Format label for a `Track`, from its MIME type. Empty when the MIME type is unknown. */
function codecForTrack(t: Track): string {
  return CODEC_BY_MIME[(t.mime ?? "").toLowerCase()] ?? "";
}

/** Format label for a `SubSong`: the server's own `suffix` when it sent one, else its content type. */
function codecForSong(s: SubSong): string {
  const suffix = (s.suffix ?? "").toLowerCase();
  if (suffix) return suffix;
  return CODEC_BY_MIME[(s.contentType ?? "").toLowerCase()] ?? "";
}

// ── Track ─────────────────────────────────────────────────────────────────────

/**
 * Offline items for one track: "Make available offline", or "Remove download" once cached.
 *
 * Returns `[]` — no item at all — when there is nothing honest to offer:
 *
 *   - **Local files.** A local track has no `subsonicId` (that field is what distinguishes
 *     the two sources; see `Track` in `types.ts`) and nothing to download. It is already on
 *     disk, so an offline copy is meaningless, not merely unavailable.
 *   - **No `downloadUrl`.** Without a pre-signed `download` URL there is no way to fetch the
 *     original bytes, and caching the stream instead is not an acceptable fallback.
 *
 * While a download is in flight the item is present but disabled, so the row does not
 * silently lose an entry mid-download.
 */
export function offlineTrackMenuItems(track: Track | undefined): MenuItem[] {
  const subsonicId = track?.subsonicId;
  if (!track || !subsonicId) return [];

  const { entries, progress, cacheTrack, removeOffline, server } = useOfflineStore.getState();

  if (isOffline(entries, subsonicId, server)) {
    return [
      { separator: true },
      {
        label: "Remove download",
        danger: true,
        onSelect: () => {
          void removeOffline(subsonicId).catch((err: unknown) => {
            console.error("remove_offline error:", err);
          });
        },
      },
    ];
  }

  if (progress[subsonicId]?.status === "downloading") {
    return [{ separator: true }, { label: "Downloading…", disabled: true, onSelect: () => {} }];
  }

  // Branded `DownloadUrl`. Read straight off the track — see the URL rule in the module docs.
  const downloadUrl = track.downloadUrl;
  if (!downloadUrl) return [];

  return [
    { separator: true },
    {
      label: "Make available offline",
      onSelect: () => {
        void cacheTrack(subsonicId, downloadUrl, codecForTrack(track)).catch((err: unknown) => {
          console.error("cache_track error:", err);
        });
      },
    },
  ];
}

// ── Album ─────────────────────────────────────────────────────────────────────

/**
 * Offline items for one album card: "Make album available offline".
 *
 * An album card is a `LibraryCard` — an id, a name, an artist and a cover. It carries no
 * tracks, so the handler has to fetch them, which makes it async: `getAlbum` returns the
 * `SubSong`s with their pre-signed `downloadUrl`s and `suffix`es, exactly as
 * `useLibrary`'s own `tracksForCard` fetches an album's tracks for "Play album".
 *
 * The caller is responsible for only offering this on a **server** album — a local album's
 * card id addresses the local scan, not the server, and `getAlbum` would fail on it. That
 * check is `source === "server"`, already how `useLibrary.ts` gates Instant Mix.
 *
 * Disabled while **any** download is in flight, mirroring the track helper. The gate is
 * deliberately coarse — an album card knows only its id, so there is no per-track progress to
 * consult until `getAlbum` has run, by which point a second click has already landed. Album
 * feedback is thin (no album-level indicator, just per-track progress), which makes an
 * impatient double-click likely, so the item goes flat rather than firing a second bulk fetch.
 */
export function offlineAlbumMenuItems(albumId: string): MenuItem[] {
  const downloading = Object.values(useOfflineStore.getState().progress).some(
    (p) => p.status === "downloading",
  );
  if (downloading) {
    return [{ separator: true }, { label: "Downloading…", disabled: true, onSelect: () => {} }];
  }

  return [
    { separator: true },
    { label: "Make album available offline", onSelect: () => void cacheAlbum(albumId) },
  ];
}

/**
 * Fetch an album and queue its uncached tracks for download.
 *
 * Tracks that are already cached, or already in flight, are filtered out — `useOfflineStore`'s
 * `cacheAlbum` optimistically marks every id it is handed as `"downloading"`, so submitting an
 * id that is already marked, or that Rust will skip, muddies that map for no gain.
 *
 * **This filter is a narrowing, not a guarantee.** It reads state at the moment `getAlbum`
 * returns, while Rust's own skip check runs per track on a background thread, sequentially —
 * potentially minutes later. A track can finish caching in that window (from a single-track
 * action, or from an earlier position in this same album) and be skipped anyway. The event that
 * actually closes the hole is on the Rust side: `download_one` emits a terminal `"done"` for a
 * skipped id rather than returning silently, so a stranded `"downloading"` mark always gets
 * cleared. See `a_skipped_already_cached_track_still_emits_a_terminal_event` in `offline.rs`.
 */
async function cacheAlbum(albumId: string): Promise<void> {
  try {
    const { songs } = await getAlbum(albumId);
    const { entries, progress, cacheAlbum: queue, server } = useOfflineStore.getState();

    const trackIds: string[] = [];
    const downloadUrls: NonNullable<SubSong["downloadUrl"]>[] = [];
    const codecs: string[] = [];
    for (const s of songs) {
      // No `download` URL → no original bytes. Skipped, never swapped for `streamSrcUrl`.
      if (!s.downloadUrl) continue;
      // Cached (predicate matches Rust's: present and not partial) or already in flight.
      if (isOffline(entries, s.id, server)) continue;
      if (progress[s.id]?.status === "downloading") continue;
      trackIds.push(s.id);
      downloadUrls.push(s.downloadUrl);
      codecs.push(codecForSong(s));
    }

    if (trackIds.length === 0) return;
    await queue(trackIds, downloadUrls, codecs);
  } catch (err) {
    console.error("cache_album error:", err);
  }
}
