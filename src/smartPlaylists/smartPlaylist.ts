/**
 * Smart playlist rule types and evaluation logic.
 *
 * SERVER-SIDE rules (resolved via Subsonic endpoints, no client filtering needed):
 *   - "starred"         → getStarred2().song
 *   - "recentlyAdded"   → getAlbumList2("newest") then songs
 *   - "frequent"        → getAlbumList2("frequent") then songs
 *   - "genre"           → getRandomSongs(limit, genre) or getAlbumList2("byGenre") then songs
 *   - "random"          → getRandomSongs(limit)
 *
 * CLIENT-SIDE rules (applied as predicates over the fetched result set):
 *   - "yearRange"       → filter by track year (SubSong.year missing → use album year)
 *   - "ratingMin"       → filter by userRating >= value (field may be absent on many servers)
 *   - "artist"          → filter by artist name (exact or contains)
 *   - "albumArtist"     → filter by albumArtist name
 *   - "playCountMin"    → filter by playCount >= value (OpenSubsonic extension)
 *   - "decade"          → shorthand for yearRange over a decade
 *
 * Notes on server support:
 *   - "ratingMin" / "playCountMin" require the server to return those fields per-song
 *     (Navidrome does for `userRating` and `playCount` but the SubSong type doesn't carry
 *     them yet: they're in the raw JSON, filtered here from the extended payload).
 *   - All client-side predicates work over any song set returned for the rule, including
 *     those retrieved server-side.
 */

// ---- Rule definitions -------------------------------------------------------

export type RuleField =
  | "starred"
  | "recentlyAdded"
  | "frequent"
  | "genre"
  | "random"
  | "yearRange"
  | "decade"
  | "ratingMin"
  | "playCountMin"
  | "artist"
  | "albumArtist";

export type RuleOperator = "is" | "contains" | "gte" | "lte" | "between" | "in";

export interface SmartRule {
  field: RuleField;
  operator?: RuleOperator;
  /** Single value (genre name, artist name, min rating, etc.) */
  value?: string | number;
  /** Second bound for "between" (e.g. year range end) */
  value2?: string | number;
}

export type RuleCombiner = "AND" | "OR";

export interface SmartPlaylistDef {
  id: string;
  name: string;
  rules: SmartRule[];
  combiner: RuleCombiner;
  /** Max number of tracks to return (applied after all rules + client filtering). */
  limit: number;
  /** Sort order applied after evaluation. */
  sort: "random" | "title" | "artist" | "year" | "playCount";
}

// ---- Serialization helpers --------------------------------------------------

/** Validate a SmartPlaylistDef parsed from JSON. Returns the def or throws. */
export function validateDef(raw: unknown): SmartPlaylistDef {
  if (!raw || typeof raw !== "object") throw new Error("Invalid playlist definition");
  const d = raw as Record<string, unknown>;
  if (typeof d.id !== "string" || !d.id) throw new Error("Missing id");
  if (typeof d.name !== "string" || !d.name) throw new Error("Missing name");
  if (!Array.isArray(d.rules)) throw new Error("Missing rules array");
  if (d.combiner !== "AND" && d.combiner !== "OR") throw new Error("Invalid combiner");
  if (typeof d.limit !== "number" || d.limit < 1) throw new Error("Invalid limit");
  return d as unknown as SmartPlaylistDef;
}

/** Deserialize a list of persisted defs, silently dropping malformed entries. */
export function deserializeDefs(raw: string): SmartPlaylistDef[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SmartPlaylistDef[] = [];
    for (const item of parsed) {
      try {
        out.push(validateDef(item));
      } catch {
        // silently skip malformed entries
      }
    }
    return out;
  } catch {
    return [];
  }
}

// ---- Classification of rules -----------------------------------------------

/** Rules that can be satisfied entirely server-side (no client filtering needed). */
export const SERVER_SIDE_RULES = new Set<RuleField>([
  "starred",
  "recentlyAdded",
  "frequent",
  "genre",
  "random",
]);

/** Rules that are evaluated client-side as predicates over the track set. */
export const CLIENT_SIDE_RULES = new Set<RuleField>([
  "yearRange",
  "decade",
  "ratingMin",
  "playCountMin",
  "artist",
  "albumArtist",
]);

export function isServerSideRule(rule: SmartRule): boolean {
  return SERVER_SIDE_RULES.has(rule.field);
}

export function isClientSideRule(rule: SmartRule): boolean {
  return CLIENT_SIDE_RULES.has(rule.field);
}

// ---- Client-side predicates -------------------------------------------------

/**
 * Extended song shape that may carry fields Navidrome returns but our base
 * SubSong type doesn't declare. Used only in client-side predicates.
 * The index signature allows SubSong (and any superset) to be assignable here.
 */
export interface ExtendedSong {
  id?: string;
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  year?: number;
  userRating?: number; // 1-5 stars on Navidrome
  playCount?: number;
  genre?: string;
  // Allow any additional server-returned fields (e.g. raw JSON extras).
  [key: string]: unknown;
}

/**
 * Build a predicate for a single client-side rule.
 * Returns `null` if the rule is server-side or unknown (it should not be
 * applied as a client predicate).
 */
export function buildPredicate(rule: SmartRule): ((song: ExtendedSong) => boolean) | null {
  switch (rule.field) {
    case "yearRange": {
      const from = typeof rule.value === "number" ? rule.value : Number(rule.value ?? 0);
      const to =
        typeof rule.value2 === "number"
          ? rule.value2
          : Number(rule.value2 ?? new Date().getFullYear());
      return (s) => {
        const y = s.year;
        if (y == null) return false;
        return y >= from && y <= to;
      };
    }
    case "decade": {
      // value = decade start year (e.g. 1990 → 1990-1999)
      const start = typeof rule.value === "number" ? rule.value : Number(rule.value ?? 0);
      const end = start + 9;
      return (s) => {
        const y = s.year;
        if (y == null) return false;
        return y >= start && y <= end;
      };
    }
    case "ratingMin": {
      const min = typeof rule.value === "number" ? rule.value : Number(rule.value ?? 1);
      return (s) => {
        const r = s.userRating;
        if (r == null) return false;
        return r >= min;
      };
    }
    case "playCountMin": {
      const min = typeof rule.value === "number" ? rule.value : Number(rule.value ?? 0);
      return (s) => {
        const pc = s.playCount;
        if (pc == null) return false;
        return pc >= min;
      };
    }
    case "artist": {
      const val = String(rule.value ?? "").toLowerCase();
      const op = rule.operator ?? "contains";
      return (s) => {
        const a = (s.artist ?? "").toLowerCase();
        return op === "is" ? a === val : a.includes(val);
      };
    }
    case "albumArtist": {
      const val = String(rule.value ?? "").toLowerCase();
      const op = rule.operator ?? "contains";
      return (s) => {
        const a = (s.albumArtist ?? s.artist ?? "").toLowerCase();
        return op === "is" ? a === val : a.includes(val);
      };
    }
    default:
      return null;
  }
}

/**
 * Apply all client-side predicates from a playlist def to a song list.
 * Respects the combiner (AND = all must pass; OR = any must pass, but only
 * client-side rules participate; server-side rules already shaped the set).
 */
export function applyClientFilters(songs: ExtendedSong[], def: SmartPlaylistDef): ExtendedSong[] {
  const clientRules = def.rules.filter(isClientSideRule);
  if (clientRules.length === 0) return songs;

  const predicates = clientRules.map(buildPredicate).filter(Boolean) as ((
    s: ExtendedSong,
  ) => boolean)[];

  if (predicates.length === 0) return songs;

  return songs.filter((s) => {
    if (def.combiner === "AND") return predicates.every((p) => p(s));
    return predicates.some((p) => p(s));
  });
}

/**
 * Sort a song list according to the def's sort order.
 * Returns a new array (does not mutate the input).
 */
export function sortSongs<T extends ExtendedSong>(songs: T[], sort: SmartPlaylistDef["sort"]): T[] {
  const arr = [...songs];
  switch (sort) {
    case "random":
      // Fisher-Yates shuffle
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    case "title":
      return arr.sort((a, b) => (a.title ?? "").localeCompare(b.title ?? ""));
    case "artist":
      return arr.sort((a, b) => (a.artist ?? "").localeCompare(b.artist ?? ""));
    case "year":
      return arr.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    case "playCount":
      return arr.sort((a, b) => (b.playCount ?? 0) - (a.playCount ?? 0));
    default:
      return arr;
  }
}

// ---- Default def factory ----------------------------------------------------

export function newSmartPlaylistDef(overrides: Partial<SmartPlaylistDef> = {}): SmartPlaylistDef {
  return {
    id: `sp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: "New Smart Playlist",
    // Default to a meaningful, always-populated rule ("Recently Added", shuffled) rather
    // than "Random sample": a brand-new smart playlist should demonstrate that it's a
    // dynamic filter, not look like a dumb shuffle on first open.
    rules: [{ field: "recentlyAdded" }],
    combiner: "AND",
    limit: 50,
    sort: "random",
    ...overrides,
  };
}

// ---- Human-readable labels (for the builder UI) ----------------------------

export const RULE_FIELD_LABELS: Record<RuleField, string> = {
  starred: "Starred",
  recentlyAdded: "Recently Added",
  frequent: "Most Played Albums",
  genre: "Genre",
  random: "Random sample",
  yearRange: "Year range",
  decade: "Decade",
  ratingMin: "Rating ≥",
  playCountMin: "Play count ≥",
  artist: "Artist",
  albumArtist: "Album Artist",
};

export const SORT_LABELS: Record<SmartPlaylistDef["sort"], string> = {
  random: "Random",
  title: "Title",
  artist: "Artist",
  year: "Year",
  playCount: "Play Count",
};

/** Fields that require a text input value. */
export const FIELDS_WITH_TEXT_VALUE = new Set<RuleField>(["genre", "artist", "albumArtist"]);

/** Fields that require a number input value. */
export const FIELDS_WITH_NUMBER_VALUE = new Set<RuleField>([
  "yearRange",
  "decade",
  "ratingMin",
  "playCountMin",
  "random",
]);

/** Fields that require a second value (range). */
export const FIELDS_WITH_RANGE = new Set<RuleField>(["yearRange"]);

/** Fields that are boolean/toggle (no value needed). */
export const FIELDS_BOOLEAN = new Set<RuleField>(["starred", "recentlyAdded", "frequent"]);
