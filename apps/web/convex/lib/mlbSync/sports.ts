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
  level: "major" | "minor" | "independent";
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
};

/** The sports the nightly teams call asks for (one `/teams?sportIds=` call). */
export const MLB_SYNC_SPORT_IDS = [1, 11, 12, 13, 14, 16, 17, 23] as const;

/** American and National League: both fold into NB's one MLB league row. */
export const MLB_LEAGUE_IDS: ReadonlySet<number> = new Set([103, 104]);

export const MLB_LEAGUE_NAME = "Major League Baseball";

/**
 * sportId 1 also lists the Negro Leagues (licence: excluded). Rather than match
 * names, only these known major leagues are accepted from sportId 1; anything
 * else there is excluded.
 */
export const MAJOR_LEAGUE_IDS: ReadonlySet<number> = new Set([100, 101, 103, 104, 105, 106]);

export const NEGRO_LEAGUE_RE = /negro|seamheads|colored/i;

/**
 * NB league name for an API league: AL/NL fold into the one MLB row. A record
 * with no league maps to `undefined`.
 */
export function nbLeagueName(league: { id?: number; name?: string } | undefined): string | undefined {
  if (!league?.id) return undefined;
  return MLB_LEAGUE_IDS.has(league.id) ? MLB_LEAGUE_NAME : league.name;
}
