/**
 * NEO-677 — which MLB sports the sync reads, what level and class each is, and
 * which leagues fold into NB's one MLB league. Ported from the one-time pass
 * (NEO-676 `build.mjs`), same values: that pass is how the rows NB holds were
 * built, so the nightly sync must read a team the way it did.
 *
 * Pure and env-free.
 */
import type { MinorLeagueClass } from "../leagueClass";

export type MlbSportInfo = {
  level: "major" | "minor" | "independent" | "international";
  cls?: MinorLeagueClass;
};

/**
 * sportId -> NB level and (minor only) the class. Verified against `/sports`
 * 2026-11-25: 11 Triple-A, 12 Double-A, 13 High-A, 14 Single-A, 16 Rookie,
 * 17 Winter, 23 Independent; 15 (Class A Short Season) and 5442 (Rookie
 * Advanced) are inactive ids that still answer for old seasons.
 */
export const MLB_SPORTS: Readonly<Record<number, MlbSportInfo>> = {
  1: { level: "major" },
  11: { level: "minor", cls: "aaa" },
  12: { level: "minor", cls: "aa" },
  13: { level: "minor", cls: "high-a" },
  14: { level: "minor", cls: "single-a" },
  15: { level: "minor", cls: "short-season-a" },
  5442: { level: "minor", cls: "rookie-advanced" },
  16: { level: "minor", cls: "rookie" },
  17: { level: "independent" },
  23: { level: "independent" },
  51: { level: "international" },
};

/** The sports the nightly teams call asks for (one `/teams?sportIds=` call). */
export const MLB_SYNC_SPORT_IDS = [1, 11, 12, 13, 14, 16, 17, 23] as const;

/** American and National League: both fold into NB's one MLB league row. */
export const MLB_LEAGUE_IDS: ReadonlySet<number> = new Set([103, 104]);

export const MLB_LEAGUE_NAME = "Major League Baseball";

/**
 * NEO-679 — sportId 51 (International). Only the World Baseball Classic (160)
 * and its qualifiers (159) are read from it; exhibition, collegiate and the
 * other leagues listed there are excluded. Both fold into NB's one existing
 * "World Baseball Classic" league, the way AL/NL fold into the MLB one.
 */
export const WBC_LEAGUE_IDS: ReadonlySet<number> = new Set([159, 160]);

export const WBC_LEAGUE_NAME = "World Baseball Classic";

/**
 * NEO-679 — the one-time history backfill's sports, each with the first season
 * the API has rosters for (probe 2026-12-02). MLB (sportId 1) is not walked
 * (Jason, 2026-12-02): Lahman holds those careers. Kept apart from
 * `MLB_SYNC_SPORT_IDS`, which is the nightly's list and does not change.
 */
export const MLB_HISTORY_SPORTS: ReadonlyArray<{ sportId: number; firstSeason: number }> = [
  { sportId: 11, firstSeason: 1988 },
  { sportId: 12, firstSeason: 1988 },
  { sportId: 13, firstSeason: 1988 },
  { sportId: 14, firstSeason: 1988 },
  { sportId: 15, firstSeason: 1988 },
  { sportId: 5442, firstSeason: 2019 },
  { sportId: 16, firstSeason: 1988 },
  { sportId: 17, firstSeason: 1994 },
  { sportId: 23, firstSeason: 1994 },
  { sportId: 51, firstSeason: 2006 },
];

/** The last season the history run walks; the current one stays the nightly's. */
export const MLB_HISTORY_LAST_SEASON = 2025;

/**
 * sportId 1 also lists the Negro Leagues (licence: excluded). Rather than match
 * names, only these known major leagues are accepted from sportId 1; anything
 * else there is excluded.
 */
export const MAJOR_LEAGUE_IDS: ReadonlySet<number> = new Set([100, 101, 103, 104, 105, 106]);

export const NEGRO_LEAGUE_RE = /negro|seamheads|colored/i;

/**
 * NB league name for an API league: AL/NL fold into the one MLB row, and the
 * WBC and its qualifiers into the one WBC row. A record with no league maps to
 * `undefined`.
 */
export function nbLeagueName(league: { id?: number; name?: string } | undefined): string | undefined {
  if (!league?.id) return undefined;
  if (WBC_LEAGUE_IDS.has(league.id)) return WBC_LEAGUE_NAME;
  return MLB_LEAGUE_IDS.has(league.id) ? MLB_LEAGUE_NAME : league.name;
}
