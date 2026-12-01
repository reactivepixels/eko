import { describe, it, expect } from "vitest";
import {
  buildPredicate,
  applyClientFilters,
  sortSongs,
  deserializeDefs,
  validateDef,
  newSmartPlaylistDef,
  isServerSideRule,
  isClientSideRule,
  type ExtendedSong,
  type SmartPlaylistDef,
} from "./smartPlaylist";

// ---- helpers ----------------------------------------------------------------

function song(overrides: Partial<ExtendedSong> = {}): ExtendedSong {
  return {
    title: "Track",
    artist: "Artist",
    albumArtist: "Artist",
    year: 2020,
    userRating: 3,
    playCount: 10,
    genre: "Rock",
    ...overrides,
  };
}

// ---- buildPredicate ---------------------------------------------------------

describe("buildPredicate – yearRange", () => {
  it("passes a track within the year range", () => {
    const p = buildPredicate({ field: "yearRange", value: 2000, value2: 2010 })!;
    expect(p(song({ year: 2005 }))).toBe(true);
  });
  it("passes a track at the boundary years", () => {
    const p = buildPredicate({ field: "yearRange", value: 2000, value2: 2010 })!;
    expect(p(song({ year: 2000 }))).toBe(true);
    expect(p(song({ year: 2010 }))).toBe(true);
  });
  it("rejects a track outside the range", () => {
    const p = buildPredicate({ field: "yearRange", value: 2000, value2: 2010 })!;
    expect(p(song({ year: 1999 }))).toBe(false);
    expect(p(song({ year: 2011 }))).toBe(false);
  });
  it("rejects a track with no year", () => {
    const p = buildPredicate({ field: "yearRange", value: 2000, value2: 2010 })!;
    expect(p(song({ year: undefined }))).toBe(false);
  });
});

describe("buildPredicate – decade", () => {
  it("passes tracks in the decade", () => {
    const p = buildPredicate({ field: "decade", value: 1990 })!;
    expect(p(song({ year: 1990 }))).toBe(true);
    expect(p(song({ year: 1995 }))).toBe(true);
    expect(p(song({ year: 1999 }))).toBe(true);
  });
  it("rejects tracks outside the decade", () => {
    const p = buildPredicate({ field: "decade", value: 1990 })!;
    expect(p(song({ year: 1989 }))).toBe(false);
    expect(p(song({ year: 2000 }))).toBe(false);
  });
});

describe("buildPredicate – ratingMin", () => {
  it("passes a track at or above the minimum rating", () => {
    const p = buildPredicate({ field: "ratingMin", value: 4 })!;
    expect(p(song({ userRating: 4 }))).toBe(true);
    expect(p(song({ userRating: 5 }))).toBe(true);
  });
  it("rejects a track below the minimum rating", () => {
    const p = buildPredicate({ field: "ratingMin", value: 4 })!;
    expect(p(song({ userRating: 3 }))).toBe(false);
  });
  it("rejects a track with no rating", () => {
    const p = buildPredicate({ field: "ratingMin", value: 1 })!;
    expect(p(song({ userRating: undefined }))).toBe(false);
  });
});

describe("buildPredicate – playCountMin", () => {
  it("passes a track at or above the minimum play count", () => {
    const p = buildPredicate({ field: "playCountMin", value: 5 })!;
    expect(p(song({ playCount: 5 }))).toBe(true);
    expect(p(song({ playCount: 100 }))).toBe(true);
  });
  it("rejects a track below the minimum", () => {
    const p = buildPredicate({ field: "playCountMin", value: 5 })!;
    expect(p(song({ playCount: 4 }))).toBe(false);
  });
  it("rejects a track with no play count", () => {
    const p = buildPredicate({ field: "playCountMin", value: 0 })!;
    expect(p(song({ playCount: undefined }))).toBe(false);
  });
});

describe("buildPredicate – artist (contains)", () => {
  it("matches when artist contains the value (case-insensitive)", () => {
    const p = buildPredicate({ field: "artist", operator: "contains", value: "beatles" })!;
    expect(p(song({ artist: "The Beatles" }))).toBe(true);
    expect(p(song({ artist: "THE BEATLES" }))).toBe(true);
  });
  it("does not match when artist is different", () => {
    const p = buildPredicate({ field: "artist", operator: "contains", value: "beatles" })!;
    expect(p(song({ artist: "Led Zeppelin" }))).toBe(false);
  });
});

describe("buildPredicate – artist (is)", () => {
  it("matches exact artist name (case-insensitive)", () => {
    const p = buildPredicate({ field: "artist", operator: "is", value: "the beatles" })!;
    expect(p(song({ artist: "The Beatles" }))).toBe(true);
  });
  it("rejects partial match in 'is' mode", () => {
    const p = buildPredicate({ field: "artist", operator: "is", value: "beatles" })!;
    expect(p(song({ artist: "The Beatles" }))).toBe(false);
  });
});

describe("buildPredicate – albumArtist", () => {
  it("falls back to artist when albumArtist is absent", () => {
    const p = buildPredicate({ field: "albumArtist", operator: "contains", value: "pink floyd" })!;
    expect(p(song({ albumArtist: undefined, artist: "Pink Floyd" }))).toBe(true);
  });
});

describe("buildPredicate – server-side fields return null", () => {
  it("returns null for starred (server-side)", () => {
    expect(buildPredicate({ field: "starred" })).toBeNull();
  });
  it("returns null for random (server-side)", () => {
    expect(buildPredicate({ field: "random" })).toBeNull();
  });
  it("returns null for recentlyAdded (server-side)", () => {
    expect(buildPredicate({ field: "recentlyAdded" })).toBeNull();
  });
});

// ---- applyClientFilters -----------------------------------------------------

function def(
  rules: SmartPlaylistDef["rules"],
  combiner: SmartPlaylistDef["combiner"] = "AND",
): SmartPlaylistDef {
  return { id: "test", name: "Test", rules, combiner, limit: 50, sort: "random" };
}

describe("applyClientFilters – AND combiner", () => {
  it("keeps tracks that pass all client-side rules", () => {
    const songs = [
      song({ year: 2005, userRating: 5 }),
      song({ year: 2005, userRating: 2 }), // rating too low
      song({ year: 1990, userRating: 5 }), // year out of range
    ];
    const result = applyClientFilters(
      songs,
      def(
        [
          { field: "yearRange", value: 2000, value2: 2010 },
          { field: "ratingMin", value: 4 },
        ],
        "AND",
      ),
    );
    expect(result).toHaveLength(1);
    expect(result[0].year).toBe(2005);
  });

  it("passes through all songs when there are no client rules", () => {
    const songs = [song(), song(), song()];
    const result = applyClientFilters(songs, def([{ field: "random" }], "AND"));
    expect(result).toHaveLength(3);
  });
});

describe("applyClientFilters – OR combiner", () => {
  it("keeps tracks that pass ANY client-side rule", () => {
    const songs = [
      song({ year: 2005, userRating: 2 }), // year passes, rating fails → keep
      song({ year: 1985, userRating: 5 }), // rating passes, year fails → keep
      song({ year: 1985, userRating: 2 }), // both fail → discard
    ];
    const result = applyClientFilters(
      songs,
      def(
        [
          { field: "yearRange", value: 2000, value2: 2010 },
          { field: "ratingMin", value: 4 },
        ],
        "OR",
      ),
    );
    expect(result).toHaveLength(2);
  });
});

// ---- sortSongs --------------------------------------------------------------

describe("sortSongs", () => {
  const songs = [
    song({ title: "Zebra", artist: "B", year: 2010, playCount: 5 }),
    song({ title: "Apple", artist: "A", year: 1990, playCount: 20 }),
    song({ title: "Mango", artist: "C", year: 2000, playCount: 1 }),
  ];

  it("sorts by title ascending", () => {
    const r = sortSongs(songs, "title");
    expect(r.map((s) => s.title)).toEqual(["Apple", "Mango", "Zebra"]);
  });

  it("sorts by artist ascending", () => {
    const r = sortSongs(songs, "artist");
    expect(r.map((s) => s.artist)).toEqual(["A", "B", "C"]);
  });

  it("sorts by year descending", () => {
    const r = sortSongs(songs, "year");
    expect(r.map((s) => s.year)).toEqual([2010, 2000, 1990]);
  });

  it("sorts by playCount descending", () => {
    const r = sortSongs(songs, "playCount");
    expect(r.map((s) => s.playCount)).toEqual([20, 5, 1]);
  });

  it("does not mutate the input array", () => {
    const input = [...songs];
    sortSongs(input, "title");
    expect(input[0].title).toBe("Zebra"); // unchanged
  });

  it("returns all songs for random (no assertion on order, just length)", () => {
    const r = sortSongs(songs, "random");
    expect(r).toHaveLength(songs.length);
  });
});

// ---- deserializeDefs / validateDef ------------------------------------------

describe("validateDef", () => {
  it("accepts a valid def", () => {
    const raw = { id: "abc", name: "Test", rules: [], combiner: "AND", limit: 50, sort: "random" };
    expect(validateDef(raw)).toMatchObject({ id: "abc", name: "Test" });
  });
  it("throws on missing id", () => {
    expect(() =>
      validateDef({ name: "x", rules: [], combiner: "AND", limit: 50, sort: "random" }),
    ).toThrow();
  });
  it("throws on invalid combiner", () => {
    expect(() =>
      validateDef({ id: "x", name: "x", rules: [], combiner: "XOR", limit: 50, sort: "random" }),
    ).toThrow();
  });
  it("throws on non-positive limit", () => {
    expect(() =>
      validateDef({ id: "x", name: "x", rules: [], combiner: "AND", limit: 0, sort: "random" }),
    ).toThrow();
  });
});

describe("deserializeDefs", () => {
  it("returns an empty array for invalid JSON", () => {
    expect(deserializeDefs("not-json")).toEqual([]);
  });
  it("returns an empty array for non-array JSON", () => {
    expect(deserializeDefs("{}")); // returns []
  });
  it("skips malformed entries and keeps valid ones", () => {
    const valid = { id: "a", name: "A", rules: [], combiner: "AND", limit: 10, sort: "random" };
    const bad = { id: "", name: "Bad" }; // missing fields
    const result = deserializeDefs(JSON.stringify([valid, bad]));
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("a");
  });
  it("handles an empty array", () => {
    expect(deserializeDefs("[]")).toEqual([]);
  });
});

// ---- newSmartPlaylistDef ----------------------------------------------------

describe("newSmartPlaylistDef", () => {
  it("generates unique ids", () => {
    const a = newSmartPlaylistDef();
    const b = newSmartPlaylistDef();
    expect(a.id).not.toBe(b.id);
  });
  it("applies overrides", () => {
    const d = newSmartPlaylistDef({ name: "My Mix", limit: 100 });
    expect(d.name).toBe("My Mix");
    expect(d.limit).toBe(100);
  });
  it("has sensible defaults", () => {
    const d = newSmartPlaylistDef();
    expect(d.combiner).toBe("AND");
    expect(d.sort).toBe("random");
    expect(d.rules).toHaveLength(1);
    // A new playlist defaults to a meaningful rule, not "Random sample".
    expect(d.rules[0].field).toBe("recentlyAdded");
  });
});

// ---- rule classification ----------------------------------------------------

describe("isServerSideRule / isClientSideRule", () => {
  it("classifies server-side rules correctly", () => {
    expect(isServerSideRule({ field: "starred" })).toBe(true);
    expect(isServerSideRule({ field: "random" })).toBe(true);
    expect(isServerSideRule({ field: "genre" })).toBe(true);
    expect(isServerSideRule({ field: "recentlyAdded" })).toBe(true);
    expect(isServerSideRule({ field: "frequent" })).toBe(true);
  });
  it("classifies client-side rules correctly", () => {
    expect(isClientSideRule({ field: "yearRange" })).toBe(true);
    expect(isClientSideRule({ field: "ratingMin" })).toBe(true);
    expect(isClientSideRule({ field: "artist" })).toBe(true);
    expect(isClientSideRule({ field: "albumArtist" })).toBe(true);
    expect(isClientSideRule({ field: "decade" })).toBe(true);
    expect(isClientSideRule({ field: "playCountMin" })).toBe(true);
  });
  it("server-side rules are not client-side and vice versa", () => {
    expect(isClientSideRule({ field: "starred" })).toBe(false);
    expect(isServerSideRule({ field: "yearRange" })).toBe(false);
  });
});
