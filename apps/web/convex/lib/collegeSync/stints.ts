/**
 * NEO-772 (C3) — the college pass's stint rules, pure (D3, D16; P7).
 *
 * Each roster row means "on that team in S", so the night writes a closed
 * `{S, S}` stint or extends one. That is production's `classifyStint` and
 * `applyBackOrBridge` (`lib/mlbSync/stints.ts` 52-157), imported through
 * `lib/footballSync/stints.ts`, not copied: a playing stint extends only from
 * a playing one, a manager stint only from a manager one, and nothing here
 * closes a stint.
 *
 * D16 (Jason: fill where a stint has none; never change years already set):
 * NEO-285 loaded undated college stints from nflverse's college string, and
 * the shared `stintAlreadyPresent` (`bulkLoad.ts` 2977-2990) counts an
 * undated stint as present, so the loader adds nothing for such a player. The
 * college pass therefore has one step of its own. `planUndatedFill` finds
 * exactly one stint of the team and role with neither `fromYear` nor `toYear`
 * and dates it `{S, S}`. A stint with any year set is never touched; with two
 * undated stints of that team and role, neither is filled (exactly-one
 * guard), and `classifyStint` then says `present`, so nothing is added.
 * A fill is also skipped when a dated stint of that team and role already
 * covers S: the season is already on the career, and dating the undated stint
 * would duplicate it (coordinator reading of D16, NEO-772 Status).
 *
 * Where it runs (P7): (a) for a player held by his slot, before
 * `classifyStint` (`planCollegeStint`); (b) for a player the loader adopted in
 * the same chunk, on his fresh career (`planUndatedFill` then
 * `applyUndatedFill`).
 *
 * NEO-835: every rule here takes the season's `span` (absent = 0, football's
 * `{S, S}`); 1 is college basketball's `{S-1, S}` (`seasonSpan.ts`).
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { classifySeasonSpan, type SeasonSpan } from "./seasonSpan";
import {
  type StintClass,
  type StoredStint,
} from "../footballSync/stints";

export {
  applyBackOrBridge,
  classifyStint,
  type StintClass,
  type StoredStint,
} from "../footballSync/stints";

/** D16: the one undated stint of the team and role, and the years it gets. */
export type UndatedFill = { kind: "fill"; index: number; fromYear: number; toYear: number };

/** A dated stint of the team and role that already covers every year of `season` (an open stint runs on). */
function datedStintCovers(
  career: ReadonlyArray<StoredStint>,
  where: { teamId: Id<"teams">; season: number; role?: "manager"; span?: SeasonSpan },
): boolean {
  return career.some((s) => {
    if (s.teamId !== where.teamId || s.role !== where.role) return false;
    if (s.fromYear === undefined && s.toYear === undefined) return false;
    const from = s.fromYear ?? (s.toYear as number);
    return from <= where.season - (where.span ?? 0) && (s.toYear === undefined || s.toYear >= where.season);
  });
}

/**
 * The undated stint a CFBD season dates (D16). `role` is the stint's role
 * (absent for a playing stint, `"manager"` for a head coach). Only a stint
 * with neither year counts as undated; exactly one of them is filled, two or
 * more are left alone, and none is `null`. A dated stint of that team and role
 * already covering the season also gives `null`.
 */
export function planUndatedFill(
  career: ReadonlyArray<StoredStint>,
  where: { teamId: Id<"teams">; season: number; role?: "manager"; span?: SeasonSpan },
): UndatedFill | null {
  if (datedStintCovers(career, where)) return null;
  const undated: number[] = [];
  career.forEach((s, i) => {
    if (
      s.teamId === where.teamId &&
      s.role === where.role &&
      s.fromYear === undefined &&
      s.toYear === undefined
    ) {
      undated.push(i);
    }
  });
  if (undated.length !== 1) return null;
  return { kind: "fill", index: undated[0], fromYear: where.season - (where.span ?? 0), toYear: where.season };
}

/**
 * The career after a fill, never a mutation of `career`. `null` when the stint
 * at `fill.index` is no longer an undated stint of that team and role (a
 * stale index): the caller then writes nothing.
 */
export function applyUndatedFill(
  career: ReadonlyArray<StoredStint>,
  fill: UndatedFill,
  where: { teamId: Id<"teams">; role?: "manager" },
): StoredStint[] | null {
  const at = career[fill.index];
  if (
    !at ||
    at.teamId !== where.teamId ||
    at.role !== where.role ||
    at.fromYear !== undefined ||
    at.toYear !== undefined
  ) {
    return null;
  }
  const next = career.map((s) => ({ ...s }));
  next[fill.index] = { ...at, fromYear: fill.fromYear, toYear: fill.toYear };
  return next;
}

/**
 * What a roster row does to a player NB holds by his slot (P7a): the D16 fill
 * first; when nothing is filled, production's `classifyStint` for a playing
 * stint (`present`, `extend`, `extend-back`, `bridge`, `new`).
 */
export function planCollegeStint(
  career: ReadonlyArray<StoredStint>,
  teamId: Id<"teams">,
  season: number,
  span: SeasonSpan = 0,
): StintClass | UndatedFill {
  const fill = planUndatedFill(career, { teamId, season, span });
  if (fill) return fill;
  return classifySeasonSpan(career, { teamId, label: season, span });
}
