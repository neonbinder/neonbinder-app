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
 *
 * Where it runs (P7): (a) for a player held by his slot, before
 * `classifyStint` (`planCollegeStint`); (b) for a player the loader adopted in
 * the same chunk, on his fresh career (`planUndatedFill` then
 * `applyUndatedFill`).
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import {
  classifyStint,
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

/**
 * The undated stint a CFBD season dates (D16). `role` is the stint's role
 * (absent for a playing stint, `"manager"` for a head coach). Only a stint
 * with neither year counts as undated; exactly one of them is filled, two or
 * more are left alone, and none is `null`.
 */
export function planUndatedFill(
  career: ReadonlyArray<StoredStint>,
  where: { teamId: Id<"teams">; season: number; role?: "manager" },
): UndatedFill | null {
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
  return { kind: "fill", index: undated[0], fromYear: where.season, toYear: where.season };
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
): StintClass | UndatedFill {
  const fill = planUndatedFill(career, { teamId, season });
  if (fill) return fill;
  return classifyStint(career, { teamId, season });
}
