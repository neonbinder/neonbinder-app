import { storedNameMatchesTyped } from "../entities/name-search";
import { entityNameCompareReadings, entityNameQueryReadings } from "../entities/normalize-name";
import { teamFilterReadings, teamMatchesFilter, teamSearchReadings } from "../teams/team-filter";

/**
 * NEO-700 — the Needs review list, narrowed by the screen's own search box and
 * Sport / League filter.
 *
 * No matching rule lives here that the screens do not already have: Players
 * reads a typed name as `PlayerManagement` does (under two characters
 * a lower-cased substring of the name; from two, `storedNameMatchesTyped` on the
 * stored key, with no alias leg, as `players.search` applies it), and Teams
 * reads it as `TeamManagement` does (`teamMatchesFilter`, aliases included).
 * The view rows carry what each rule reads, so there is no read per row.
 */

/** `PlayerManagement`'s `SEARCH_MIN_CHARS`: from here the stored-name rule applies. */
const SEARCH_MIN_CHARS = 2;

/** The screen's "all" value for the League filter. */
const ALL_LEAGUES = "all";

/** The fields of a `mlbSyncSuggestions` view row the filter reads. */
export interface ReviewFilterRow {
  targetName: string;
  targetNameNormalized: string;
  /** Players: the home sport first, then the additional sports. */
  targetSportIds?: readonly string[];
  /** Teams. */
  targetLeagueId?: string;
  targetAliases?: readonly string[];
}

export interface ReviewFilter {
  /** The search box's text, untrimmed. */
  text: string;
  screen: "players" | "teams";
  /** Players: the Sport filter's id; absent for "All sports". */
  sportId?: string;
  /** Teams: the League filter's value: a league id, "none" for "No league", "all" or absent for every league. */
  leagueFilter?: string;
}

export function filterReviewRows<T extends ReviewFilterRow>(
  rows: readonly T[],
  { text, screen, sportId, leagueFilter }: ReviewFilter,
): T[] {
  if (screen === "players") {
    const typed = text.trim();
    const readings = typed.length >= SEARCH_MIN_CHARS ? entityNameCompareReadings(typed) : [];
    const storedReadings = typed.length >= SEARCH_MIN_CHARS ? entityNameQueryReadings(typed) : [];
    return rows.filter((row) => {
      if (sportId && !(row.targetSportIds ?? []).includes(sportId)) return false;
      if (!typed) return true;
      return typed.length >= SEARCH_MIN_CHARS
        ? storedNameMatchesTyped(row.targetNameNormalized, readings, storedReadings)
        : row.targetName.toLowerCase().includes(typed.toLowerCase());
    });
  }
  const readings = teamFilterReadings(text);
  const storedReadings = teamSearchReadings(text);
  const league = leagueFilter === undefined || leagueFilter === ALL_LEAGUES ? undefined : leagueFilter;
  return rows.filter((row) => {
    if (league === "none" ? row.targetLeagueId !== undefined : league !== undefined && row.targetLeagueId !== league) {
      return false;
    }
    return teamMatchesFilter(
      { nameNormalized: row.targetNameNormalized, aliases: row.targetAliases },
      readings,
      storedReadings,
    );
  });
}
