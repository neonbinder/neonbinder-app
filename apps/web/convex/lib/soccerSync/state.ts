/**
 * NEO-956 - the soccer nightly's own ops state (`soccerSyncState`): one row per
 * pass, a sibling of `hockeySyncState`. The two passes are the men's clubs and
 * the women's clubs; `mensClubs` holds the run lease.
 *
 * ESPN's soccer leagues do not share a season label on one day (a European
 * league reads 2026 while another reads 2027), so the run has no single season
 * and `lastRun.season` stays absent. What each club was read under is kept in
 * `leagueSeasons`: NB's stint year is ESPN's label, the season's START year.
 *
 * Internal only, never shown to a collector, never drained by the set-builder
 * reset, and holding no NB-catalogue id (the club ids are ESPN's).
 *
 * `heldPeople` is who ESPN listed on two clubs at once (`twoClubs.ts`): what the
 * source said, not an operator's answer. A missing field means nobody is held.
 *
 * Pure: imported by `schema.ts`, so it may not import `_generated/server`.
 */
import { v, type Infer } from "convex/values";

/** What `soccerSyncState.pass` may hold. */
export const soccerSyncPassValidator = v.union(
  v.literal("mensClubs"), // carries the run lease (SOCCER_LEASE_PASS)
  v.literal("womensClubs"),
);
export type SoccerSyncPass = Infer<typeof soccerSyncPassValidator>;
export const SOCCER_NIGHT_PASSES = ["mensClubs", "womensClubs"] as const satisfies ReadonlyArray<SoccerSyncPass>;

/** The pass row holding the one lease. */
export const SOCCER_LEASE_PASS = "mensClubs" satisfies SoccerSyncPass;

/** The bounds of one pass's `heldPeople`, which keep the row well inside a document. */
export const SOCCER_HELD_MAX = 300;
export const SOCCER_HELD_CLUBS_MAX = 6;

/** A person held for being on two clubs: ESPN's athlete id and name, and those clubs. */
export const soccerHeldPersonValidator = v.object({
  athleteId: v.string(),
  name: v.string(),
  clubs: v.array(v.object({ teamId: v.string(), name: v.string() })),
});
export type SoccerHeldPerson = Infer<typeof soccerHeldPersonValidator>;

/** The clubs (ESPN team ids) of one league last read under one season label. */
export const soccerLeagueSeasonValidator = v.object({
  league: v.string(),
  season: v.number(),
  clubs: v.array(v.string()),
});
export type SoccerLeagueSeason = Infer<typeof soccerLeagueSeasonValidator>;

/**
 * The record after a night. A club is in one entry only.
 *  - `tonight` holds the clubs read tonight under a season that has started.
 *    A league in it replaces that league's stored entries, and a club in it
 *    leaves every other entry.
 *  - `listed` is every club a league list named tonight. A listed club that is
 *    not in `tonight` (its roster failed or was empty, or its season has not
 *    started) keeps what is stored for it, also when its league is replaced.
 *  - A league with nothing in `tonight` keeps its stored entries.
 */
export function mergeLeagueSeasons(
  stored: ReadonlyArray<SoccerLeagueSeason>,
  tonight: ReadonlyArray<SoccerLeagueSeason>,
  listed: ReadonlySet<string>,
): SoccerLeagueSeason[] {
  const recorded = new Set(tonight.flatMap((e) => e.clubs));
  const replaced = new Set(tonight.map((e) => e.league));
  const kept = stored.map((e) => ({
    ...e,
    clubs: e.clubs.filter((c) => !recorded.has(c) && (!replaced.has(e.league) || listed.has(c))),
  }));
  const out = new Map<string, SoccerLeagueSeason>();
  for (const entry of [...kept, ...tonight]) {
    if (entry.clubs.length === 0) continue;
    const key = `${entry.league}:${entry.season}`;
    const at = out.get(key);
    if (at) at.clubs.push(...entry.clubs.filter((c) => !at.clubs.includes(c)));
    else out.set(key, { league: entry.league, season: entry.season, clubs: [...entry.clubs] });
  }
  return [...out.values()];
}
