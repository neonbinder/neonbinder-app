/**
 * NEO-701 / NEO-699 — what "Undo link" takes back from a player who holds an
 * MLB id, pure.
 *
 * Nothing is stored about what a link added and MLB is not fetched, so the undo
 * is a rule over the player's own rows. The link (the nightly sync, or an
 * operator answering "Who is this?") wrote three things this module names:
 *  - the birth date, and the birth year that came with it;
 *  - a closed one-season stint `{S, S}` on a team that carries an MLB club id,
 *    where `S` is the current calendar year (the season `stampSeason` falls
 *    back to in `convex/mlbSync.ts`);
 *  - (kept, not undone) an alias for MLB's name.
 *
 * The rule:
 *  1. the birth date goes;
 *  2. the birth year goes only when it equals the birth date's year (a year
 *     that disagrees with the date is the operator's own and stays);
 *  3. every PLAYING stint with `fromYear === toYear === S` whose team has an MLB
 *     club id goes; every other stint stays (a stint a link extended over
 *     several years, a manager stint, a team with no MLB id).
 *
 * NEO-835: a college basketball season labelled `L` is stored as `{L-1, L}`. A
 * caller undoing such a link passes `span: 1`, and rule 3 reads `{S-1, S}` in
 * place of `{S, S}`, with `S` the season's ending-year label. Everything else
 * is the same.
 *
 * NEO-956: ESPN's soccer leagues do not share a season label, so one link has no
 * single `S`. `planUndoLinkBySeason` is the same rule with `S` given per team.
 *
 * Pure: no `ctx`, no server module. Takes only types from `_generated`.
 */
import type { Id } from "../../_generated/dataModel";
import type { StintRole } from "../../../lib/players/stint-role";
import type { SeasonSpan } from "../collegeSync/seasonSpan";

/** A stint as `players.teamYears` stores it. */
export type UndoStint = {
  teamId: Id<"teams">;
  fromYear?: number;
  toYear?: number;
  role?: StintRole;
};

export type UndoPlayer = {
  birthDate?: string;
  birthYear?: number;
  teamYears?: ReadonlyArray<UndoStint>;
};

export type UndoLinkPlan = {
  /** The player's birth date goes. */
  clearBirthDate: boolean;
  /** The player's birth year goes too (it equals the birth date's year). */
  clearBirthYear: boolean;
  /** Indexes into `player.teamYears`, ascending. */
  removeStintIndexes: number[];
  /** The stints at those indexes, in the same order. */
  removedStints: UndoStint[];
};

/** The calendar year of a stored `YYYY-MM-DD` date, or `undefined` when it has none. */
const yearOfDate = (birthDate: string): number | undefined => {
  const year = Number(birthDate.slice(0, 4));
  return Number.isInteger(year) ? year : undefined;
};

/** Rules 1 and 2: the birth date goes, and the birth year when it is the date's. */
const birthTakeBack = (
  player: UndoPlayer,
): Pick<UndoLinkPlan, "clearBirthDate" | "clearBirthYear"> => ({
  clearBirthDate: player.birthDate !== undefined,
  clearBirthYear:
    player.birthDate !== undefined &&
    player.birthYear !== undefined &&
    player.birthYear === yearOfDate(player.birthDate),
});

/**
 * The stints a link may have added: playing, one season, that season `S`
 * (`{S, S}`, or `{S-1, S}` for a source whose season has `span` 1).
 * Whether their team carries an MLB club id is the caller's read (`mlbTeamIds`
 * in `planUndoLink`).
 */
export function isLinkSeasonStint(
  stint: UndoStint,
  season: number,
  span: SeasonSpan = 0,
): boolean {
  return stint.role === undefined && stint.fromYear === season - span && stint.toYear === season;
}

/**
 * What undoing the link takes from `player`. `mlbTeamIds` is the set of the
 * team ids (of the player's stints) that carry an MLB club id. `span` is the
 * source's season span, 0 when absent.
 */
export function planUndoLink(input: {
  player: UndoPlayer;
  season: number;
  mlbTeamIds: ReadonlySet<Id<"teams">>;
  span?: SeasonSpan;
}): UndoLinkPlan {
  const { player, season, mlbTeamIds, span } = input;
  const removeStintIndexes: number[] = [];
  const removedStints: UndoStint[] = [];
  (player.teamYears ?? []).forEach((stint, index) => {
    if (isLinkSeasonStint(stint, season, span) && mlbTeamIds.has(stint.teamId)) {
      removeStintIndexes.push(index);
      removedStints.push(stint);
    }
  });
  return { ...birthTakeBack(player), removeStintIndexes, removedStints };
}

/**
 * NEO-956: `planUndoLink` with one season per team. `seasonOfTeam` holds the
 * teams that carry the source's club id, each with the stint year the source
 * last read it under. A team that is not in it keeps its stints.
 */
export function planUndoLinkBySeason(input: {
  player: UndoPlayer;
  seasonOfTeam: ReadonlyMap<Id<"teams">, number>;
}): UndoLinkPlan {
  const { player, seasonOfTeam } = input;
  const removeStintIndexes: number[] = [];
  const removedStints: UndoStint[] = [];
  (player.teamYears ?? []).forEach((stint, index) => {
    const season = seasonOfTeam.get(stint.teamId);
    if (season !== undefined && isLinkSeasonStint(stint, season)) {
      removeStintIndexes.push(index);
      removedStints.push(stint);
    }
  });
  return { ...birthTakeBack(player), removeStintIndexes, removedStints };
}
