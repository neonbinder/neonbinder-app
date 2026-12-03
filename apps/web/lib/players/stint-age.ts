/**
 * NEO-725 — a player cannot be on a team before he is old enough to play.
 *
 * Jason, 2026-12-03, verbatim: "if the year of their birth is not at last 15
 * years before the stint then it cannot be that player and if that leaves
 * nobody in NB as a possible match then automatically create a new player".
 *
 * So a candidate born fewer than `MIN_AGE_AT_STINT` years before a stint's
 * season is ruled out of the match. Only a DATED birth year can rule anyone
 * out; an undated candidate is never ruled out (unknown is not a claim).
 *
 * Pure and env-free: the Convex loaders and any client preview import it.
 */

/** The fewest years a player's birth may precede a stint. */
export const MIN_AGE_AT_STINT = 15;

/**
 * True when a player born in `birthYear` cannot be the player of a stint in
 * `season`: the birth is not at least `MIN_AGE_AT_STINT` years before it
 * (born 1973 vs a 1988 stint stays; born 1974 is ruled out).
 */
export function ruledOutAtSeason(
  birthYear: number | undefined,
  season: number,
): boolean {
  return birthYear !== undefined && birthYear > season - MIN_AGE_AT_STINT;
}

/**
 * The earliest dated stint season: the smallest `fromYear`. Undefined when no
 * stint is dated, so the caller filters nothing.
 */
export function earliestStintSeason(
  stints: ReadonlyArray<{ fromYear?: number }>,
): number | undefined {
  let earliest: number | undefined;
  for (const stint of stints) {
    if (stint.fromYear === undefined) continue;
    if (earliest === undefined || stint.fromYear < earliest) earliest = stint.fromYear;
  }
  return earliest;
}
