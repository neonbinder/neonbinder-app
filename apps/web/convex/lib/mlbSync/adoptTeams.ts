/**
 * NEO-701 — the team test on an MLB-person-to-NB-player link by name.
 *
 * Jason, 2026-11-30: "Same name (or alias), birth year, any existing team
 * stints in NB need to match teams (we do not have to trust NB years and we
 * should not assume NB has all of the stints on record), and there is only one
 * possible answer that matches all of those, then automatically link. If there
 * are more than one player that matches or NB says they played for a team that
 * MLB does not have then we should put it up for review."
 *
 * Three pure functions, env-free:
 *  - `isMlbWorldTeam`: is a stint's team one MLB's own data could name?
 *  - `stintsFitCareer`: do the MLB-world stints an NB player holds all sit in
 *    the clubs MLB lists for the person?
 *  - `pickByTeams`: of the candidates the birth year left, the one that fits,
 *    when exactly one does.
 *
 * Years are never read: NB's stint years are not trusted, and NB may be missing
 * stints. A team outside MLB's world (college, independent, overseas, another
 * sport) neither blocks nor confirms.
 */

/** What the rule needs of a stint's team, read once by the caller. */
export type StintTeamFacts = {
  /** The team is in the sport being synced. */
  inSport: boolean;
  /** The team's league level, when it has a league that has one. */
  leagueLevel?: "major" | "minor" | "college" | "highSchool" | "international" | "independent" | "other";
  /** The team lists at least one parent club. */
  hasParentClub: boolean;
  /** The team's MLB club id, when linked. */
  mlbamId?: number;
};

/**
 * MLB's world: a team in the synced sport whose league level is major or minor,
 * or which lists a parent club. An MLB id alone does not qualify a team: winter
 * and independent clubs carry one. A team that no longer exists (`null`) is not
 * in it.
 */
export function isMlbWorldTeam(t: StintTeamFacts | null): boolean {
  if (!t) return false;
  if (!t.inSport) return false;
  return t.leagueLevel === "major" || t.leagueLevel === "minor" || t.hasParentClub;
}

/**
 * True when every stint in MLB's world matches the person: the team's MLB club
 * id is one of the clubs MLB lists for him. A stint outside MLB's world, and a
 * team row that no longer exists (`null`), are ignored. An MLB-world team with
 * no MLB id (never linked) cannot match, so it fails. No stints passes.
 */
export function stintsFitCareer(
  teams: ReadonlyArray<StintTeamFacts | null>,
  career: ReadonlySet<number>,
): boolean {
  for (const t of teams) {
    if (t === null || !isMlbWorldTeam(t)) continue;
    if (t.mlbamId === undefined || !career.has(t.mlbamId)) return false;
  }
  return true;
}

/** The one eligible candidate that fits; null when none, or more than one, does. */
export function pickByTeams<C>(
  eligible: ReadonlyArray<C>,
  fits: (c: C) => boolean,
): C | null {
  const fitting = eligible.filter(fits);
  return fitting.length === 1 ? fitting[0] : null;
}

/** What the NPB-world rule needs of a stint's team, read once by the caller. */
export type NpbStintTeamFacts = {
  /** The team is in the sport being synced. */
  inSport: boolean;
  /** The team's npb.jp code, when linked (`teams.externalIds.npbTeamCode`). */
  npbTeamCode?: string;
  /** The team's league id, when it has one. */
  leagueId?: string;
};

/**
 * NEO-827 (Q-S1) — NEO-701's rule with "MLB world" read as "NPB world": a team
 * in the synced sport whose league is one of `worldLeagueIds`, the leagues of
 * the teams the person's npb codes resolve to. It keys on data shape, never on
 * a league name or level (NPB's level is shared with KBO and CPBL). A team that
 * no longer exists (`null`) is not in it.
 */
export function isNpbWorldTeam(
  t: NpbStintTeamFacts | null,
  worldLeagueIds: ReadonlySet<string>,
): boolean {
  if (!t) return false;
  if (!t.inSport) return false;
  return t.leagueId !== undefined && worldLeagueIds.has(t.leagueId);
}

/**
 * True when every NPB-world stint matches the person: the team's npb code is
 * one of the codes npb.jp lists for him. A stint outside the NPB world, and a
 * team row that no longer exists (`null`), are ignored. An NPB-world team with
 * no code (never linked) cannot match, so it fails. No stints passes.
 */
export function npbStintsFitCareer(
  teams: ReadonlyArray<NpbStintTeamFacts | null>,
  career: ReadonlySet<string>,
  worldLeagueIds: ReadonlySet<string>,
): boolean {
  for (const t of teams) {
    if (t === null || !isNpbWorldTeam(t, worldLeagueIds)) continue;
    if (t.npbTeamCode === undefined || !career.has(t.npbTeamCode)) return false;
  }
  return true;
}

/** What the CFL-world rule needs of a stint's team: NPB's facts plus the cfl.ca id. */
export type CflStintTeamFacts = NpbStintTeamFacts & {
  /** The team's cfl.ca id, when linked (`teams.externalIds.cflTeamId`). */
  cflTeamId?: string;
};

/**
 * NEO-1033 — `npbStintsFitCareer` in cfl.ca's slot: the same rule reading the
 * team's `cflTeamId`, with `worldLeagueIds` the leagues of the teams the
 * career's cfl.ca ids resolve to. It keys on data shape, never on a league name
 * or level.
 */
export function cflStintsFitCareer(
  teams: ReadonlyArray<CflStintTeamFacts | null>,
  career: ReadonlySet<string>,
  worldLeagueIds: ReadonlySet<string>,
): boolean {
  for (const t of teams) {
    if (t === null || !isNpbWorldTeam(t, worldLeagueIds)) continue;
    if (t.cflTeamId === undefined || !career.has(t.cflTeamId)) return false;
  }
  return true;
}
