/**
 * NEO-771 (S4) — the football roster pass's stint rules, pure (D3, D4).
 *
 * D3: each `roster_{S}.csv` row means "on that team in S", whatever its
 * status (MLB P2), so the night writes a closed `{S, S}` stint or extends one.
 * That is production's `classifyStint` and `applyBackOrBridge`
 * (`lib/mlbSync/stints.ts` 52-157), re-exported here, not copied: football has
 * no rehab assignment, so a caller never passes `rehabOnly`.
 *
 * D4: a `CUT` row is the positive evidence in place of MLB's `REL`. It ends an
 * OPEN playing stint of that player on that team, by production's
 * `planRelease` (`lib/mlbSync/stints.ts` 284-308) and its BC2 season rule
 * `releaseToYear` (270-282): the CUT row is itself a row of that team's season
 * S roster, so the stint ends at S. A missing row never closes anything (MLB
 * D2), and nothing here closes a coach stint.
 *
 * NOTE: `lib/mlbSync/stints.ts` imports `stintAlreadyPresent` from
 * `convex/bulkLoad.ts`, so importing this file loads that server module.
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { planRelease, type StoredStint } from "../mlbSync/stints";
import type { NflverseRosterRow } from "./apiTypes";

export {
  applyBackOrBridge,
  classifyStint,
  type StintClass,
  type StoredStint,
} from "../mlbSync/stints";

/** The roster status that closes an open stint (D4). Every other status only adds or extends. */
export const CUT_STATUS = "CUT";

/** One cut: the player (gsis id) and the team code whose roster row says `CUT`. */
export type Cut = { gsisId: string; team: string };

/**
 * The cuts in a season roster: `CUT` rows, one entry per (player, team).
 * Port of `releasesFrom` (`lib/mlbSync/stints.ts` 207-229) over the roster
 * file; the file has no date, so none is kept.
 */
export function cutsFrom(rows: ReadonlyArray<Pick<NflverseRosterRow, "status" | "gsisId" | "team">>): Cut[] {
  const byPair = new Map<string, Cut>();
  for (const r of rows) {
    if (r.status !== CUT_STATUS) continue;
    const key = `${r.gsisId}:${r.team}`;
    if (!byPair.has(key)) byPair.set(key, { gsisId: r.gsisId, team: r.team });
  }
  return [...byPair.values()];
}

/**
 * The stints a cut on `teamId` in `season` closes: this team's OPEN playing
 * stints, each ended at S (`planRelease` with the player on the season's
 * roster, which a CUT row is). Closed stints, coach stints and other teams are
 * untouched.
 */
export function planCut(
  career: ReadonlyArray<StoredStint>,
  args: { teamId: Id<"teams">; season: number },
): Array<{ index: number; toYear: number }> {
  return planRelease(career, { teamId: args.teamId, season: args.season, onRosterThisSeason: true });
}
