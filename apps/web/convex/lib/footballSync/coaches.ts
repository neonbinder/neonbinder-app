/**
 * NEO-771 (S4) — NFL head coaches from nflverse's games.csv, pure (D17, D18).
 *
 * The port of `lib/mlbSync/managers.ts` `pickManagers` (16-30): MLB picks a
 * season's managers from a staff roster by job code, interim (`NTRM`)
 * included, one entry per person. games.csv names only head coaches, so there
 * is no code filter: every coach named on a counted game is a head coach,
 * interim included, one entry per (coach, team, season).
 *
 *  - Only PLAYED games count, a score present (D18): the current season's file
 *    names a projected coach on its unplayed games, which would give a coach a
 *    season he never coached. Every game type counts (REG, WC, DIV, CON, SB).
 *  - Per (coach, team, season) the first and last played week are kept. The
 *    stint is `{S, S}` (stints are seasons); the weeks only show in a question.
 *  - A coach is read from whichever column (home or away) his team is in.
 *
 * Identity (D18), with no id in the file:
 *  1. the `nflverseCoach` slot holds the file's string: that one NB person. A
 *     second holder of one value is a `playerIdentity` question (`idHeldTwice`);
 *  2. otherwise NB football people whose name or alias equals the string: ANY
 *     candidate is a `playerIdentity` question listing them (plus "a new
 *     person"), never an automatic link, a lone candidate included. The
 *     production name adopt (MLB D8 / NEO-701) needs a birth year, which the
 *     file does not have;
 *  3. no candidate: create a football person holding the stint and the slot,
 *     as MLB creates a manager it cannot place.
 * The question is built by `nflIdentityDrafts` (production's `identityDrafts`),
 * with `source: "manager"` as an MLB manager's is. The stint itself is
 * production's `classifyStint` with `role: "manager"` (`planCoachStint`).
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { isNflverseCoachKey, type PlayerSourceSlot, type SyncSource } from "../sourceSlots";
import type { NflverseGame } from "./apiTypes";
import { nflIdentityDrafts, type IdentityDraft, type LinkPlan } from "./identity";
import { NFLVERSE_SOURCE } from "./people";
import { classifyStint, type StintClass, type StoredStint } from "./stints";

/** One head coach's games for one team in one season. */
export type CoachTeamSeason = {
  /** The coach's name exactly as games.csv writes it: the `nflverseCoach` key, never NB data. */
  coach: string;
  /** The nflverse team code. */
  team: string;
  season: number;
  firstWeek: number;
  lastWeek: number;
  /** Played games counted. */
  games: number;
};

/** A game counts once it has been played: a score is present (D18). */
export function isPlayedGame(g: Pick<NflverseGame, "homeScore" | "awayScore">): boolean {
  return g.homeScore !== undefined || g.awayScore !== undefined;
}

/**
 * Every (coach, team, season) the played games name, with the first and last
 * played week, sorted by season, team, first week, coach. `season` limits the
 * read to one season (the nightly); absent reads every season (the history).
 * `skipped` counts a played game's side whose coach is blank or is not a
 * storable `nflverseCoach` key.
 */
export function coachTeamSeasons(
  games: ReadonlyArray<NflverseGame>,
  opts: { season?: number } = {},
): { entries: CoachTeamSeason[]; gamesRead: number; skipped: number } {
  const byKey = new Map<string, CoachTeamSeason>();
  let gamesRead = 0;
  let skipped = 0;
  for (const g of games) {
    if (opts.season !== undefined && g.season !== opts.season) continue;
    if (!isPlayedGame(g)) continue;
    gamesRead += 1;
    for (const [team, coach] of [
      [g.homeTeam, g.homeCoach],
      [g.awayTeam, g.awayCoach],
    ] as const) {
      if (!isNflverseCoachKey(coach)) {
        skipped += 1;
        continue;
      }
      const key = JSON.stringify([g.season, team, coach]);
      const seen = byKey.get(key);
      if (!seen) {
        byKey.set(key, { coach, team, season: g.season, firstWeek: g.week, lastWeek: g.week, games: 1 });
      } else {
        seen.firstWeek = Math.min(seen.firstWeek, g.week);
        seen.lastWeek = Math.max(seen.lastWeek, g.week);
        seen.games += 1;
      }
    }
  }
  const entries = [...byKey.values()].sort(
    (a, b) =>
      a.season - b.season ||
      a.team.localeCompare(b.team) ||
      a.firstWeek - b.firstWeek ||
      a.coach.localeCompare(b.coach),
  );
  return { entries, gamesRead, skipped };
}

/** What the writer read for one coach string. */
export type CoachIdentityFacts = {
  /** Live players holding `nflverseCoach` = the string (`playerIdsBySourceId`, two is enough for a verdict). */
  slotHolders: ReadonlyArray<Id<"players">>;
  /** NB football people whose name or an alias equals the string. */
  nameCandidates: ReadonlyArray<Id<"players">>;
  /** Of `nameCandidates`, those already holding a different `nflverseCoach` value. */
  holdsOtherCoachKey?: ReadonlySet<Id<"players">>;
};

export type CoachIdentity =
  | { kind: "linked"; playerId: Id<"players"> }
  | { kind: "ask"; draft: IdentityDraft }
  | { kind: "create" };

/**
 * What `decideCoachIdentity` reads of one coach. `coach` is the person's source
 * key (nflverse: the games.csv string, which is also his name; CFBD: the coach
 * id's decimal text). `name` is the name a question shows, defaulting to
 * `coach`. The weeks are optional: only a source that has them (nflverse)
 * shows them in the question (NEO-772, P8).
 */
export type CoachIdentityEntry = {
  coach: string;
  season: number;
  name?: string;
  firstWeek?: number;
  lastWeek?: number;
  team?: string;
  games?: number;
};

/** The slot a coach's key lives in and the sync that raises his question. nflverse unless a caller says otherwise. */
export type CoachIdentitySource = { slot: PlayerSourceSlot; syncSource: SyncSource };
const NFLVERSE_COACH_SOURCE: CoachIdentitySource = { slot: "nflverseCoach", syncSource: NFLVERSE_SOURCE };

/**
 * Who a coach is (D18 steps 1-3). `rosterTeamId` is the NB team the season's
 * games resolved to (shown in the question); the question carries the season
 * and, when the entry has them, the first and last played week. `source` names
 * the slot and the sync (NEO-772: CFBD's `cfbdCoachId` / "cfbd"); absent is
 * nflverse's, exactly as before.
 */
export function decideCoachIdentity(
  entry: CoachIdentityEntry,
  facts: CoachIdentityFacts,
  rosterTeamId?: Id<"teams">,
  source: CoachIdentitySource = NFLVERSE_COACH_SOURCE,
): CoachIdentity {
  if (facts.slotHolders.length === 1) return { kind: "linked", playerId: facts.slotHolders[0] };
  const candidates =
    facts.slotHolders.length >= 2 ? [...facts.slotHolders] : [...facts.nameCandidates];
  if (candidates.length === 0) return { kind: "create" };
  const key = entry.coach;
  const plan: LinkPlan = {
    send: [],
    shared: [],
    noMatch: [],
    ambiguous: [{ key, candidates }],
    targets: [],
  };
  const drafts = nflIdentityDrafts(
    plan,
    new Map([
      [
        key,
        {
          sourceId: { slot: source.slot, value: entry.coach },
          mlbName: entry.name ?? entry.coach,
          source: "manager",
          ...(entry.firstWeek !== undefined && entry.lastWeek !== undefined
            ? { weeks: { first: entry.firstWeek, last: entry.lastWeek } }
            : {}),
          ...(rosterTeamId !== undefined ? { rosterTeamId } : {}),
        },
      ],
    ]),
    entry.season,
    {
      holders: new Map([[key, [...facts.slotHolders]]]),
      ...(facts.holdsOtherCoachKey
        ? { holdsOtherId: new Map([[key, facts.holdsOtherCoachKey]]) }
        : {}),
    },
    source.syncSource,
  );
  const draft = drafts.find((d): d is IdentityDraft => d.kind === "playerIdentity");
  // Unreachable: one group with candidates and no lone holder always yields a draft.
  if (!draft) throw new Error("coach identity: no question was built");
  return { kind: "ask", draft };
}

/** The coach stint a season adds: production's `classifyStint` with the manager role (D17). */
export function planCoachStint(
  career: ReadonlyArray<StoredStint>,
  teamId: Id<"teams">,
  season: number,
): StintClass {
  return classifyStint(career, { teamId, season, role: "manager" });
}
