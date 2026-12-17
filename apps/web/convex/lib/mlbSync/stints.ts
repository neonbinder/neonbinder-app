/**
 * NEO-677 — the nightly roster pass's stint rules, pure: what one roster
 * entry does to a player's career, and what a release does to an open stint.
 *
 * Nightly writes closed one-season stints `{S, S}` (D1). Whether a stint is
 * "the same" is production's own `stintAlreadyPresent` (convex/bulkLoad.ts),
 * imported rather than copied: same team and role, and either side undated or
 * the years overlap. NOTE: that lives in a server module, so importing this
 * file loads `bulkLoad.ts`.
 *
 * Release (D2, P4, BC2): a `REL` transaction ends a stint ONLY on positive
 * evidence, and only an OPEN stint of that player on that team. It ends at the
 * last season he was on that team's roster: S if he is in that team's
 * fullSeason S, else S-1 (never below the stint's `fromYear`). A missing
 * roster entry never closes anything.
 *
 * Rehab (D3, P3): MLB has no rehab transaction code. A rehab assignment is
 * `typeCode "ASG"` whose description says "rehab assignment" (never a bare
 * "rehab": three injured-list status changes use the word). A candidate stint
 * is skipped when every transaction that sent the person to that team in the
 * window is a rehab assignment.
 */
import type { Id } from "../../_generated/dataModel";
import { stintAlreadyPresent } from "../../bulkLoad";
import type { MlbTransaction } from "./apiTypes";
import type { StintRole } from "../../../lib/players/stint-role";

/** A stint as `players.teamYears` stores it. */
export type StoredStint = {
  teamId: Id<"teams">;
  fromYear?: number;
  toYear?: number;
  role?: StintRole;
};

export type StintClass =
  | { kind: "present" }
  | { kind: "extend"; index: number; toYear: number }
  | { kind: "extend-back"; index: number; fromYear: number }
  /**
   * NEO-679: a stint ends S-1 AND another of the same team and role starts S+1.
   * The two become one, `index` (the earlier) taking the later's `toYear`
   * (`toYear` absent when the later is open), and the later one (`laterIndex`)
   * going: what the nightly would have built had the history loaded first.
   */
  | { kind: "bridge"; index: number; laterIndex: number; toYear?: number }
  | {
      kind: "new";
      stint: { teamId: Id<"teams">; fromYear: number; toYear: number; role?: StintRole };
    }
  | { kind: "skipped-rehab" };

/**
 * What a roster entry for `teamId` in `season` does to `career`. Order matters:
 * an existing stint is never undone, so `present` is asked first; then the
 * rehab skip, so a rehab visit neither extends nor adds a stint; then a stint
 * of the same team that ended the season before is extended, unless another of
 * that team starts the season after, when the two merge into one (NEO-679
 * bridge); then one that starts the season after is extended back (NEO-679: a
 * history season read after the nightly wrote a later one); else a new one.
 *
 * `rehabOnly` is `isRehabOnly(...)` for this person and the team's MLB id.
 *
 * NEO-678: `role` is the stint's role ("manager", NEO-858 "coach"), absent for a playing stint.
 * A stint is "the same" and extends only when its role matches, so a playing and
 * a manager stint on one team-year stay two stints. With no `role` this is the
 * playing-stint rule exactly as before.
 */
export function classifyStint(
  career: ReadonlyArray<StoredStint>,
  candidate: {
    teamId: Id<"teams">;
    season: number;
    role?: StintRole;
    rehabOnly?: boolean;
  },
): StintClass {
  const { teamId, season, role } = candidate;
  if (
    stintAlreadyPresent(career, {
      teamId,
      fromYear: season,
      toYear: season,
      ...(role !== undefined ? { role } : {}),
    })
  ) {
    return { kind: "present" };
  }
  if (candidate.rehabOnly) return { kind: "skipped-rehab" };
  const index = career.findIndex(
    (s) =>
      s.teamId === teamId &&
      s.role === role &&
      s.fromYear !== undefined &&
      s.toYear === season - 1,
  );
  const back = career.findIndex(
    (s) => s.teamId === teamId && s.role === role && s.fromYear === season + 1,
  );
  if (index >= 0 && back >= 0 && back !== index) {
    const later = career[back];
    return {
      kind: "bridge",
      index,
      laterIndex: back,
      ...(later.toYear !== undefined ? { toYear: later.toYear } : {}),
    };
  }
  if (index >= 0) return { kind: "extend", index, toYear: season };
  if (back >= 0) return { kind: "extend-back", index: back, fromYear: season };
  return {
    kind: "new",
    stint: { teamId, fromYear: season, toYear: season, ...(role !== undefined ? { role } : {}) },
  };
}

/**
 * The career after an `extend-back` or a `bridge` (NEO-679), never a mutation of
 * `career`. `null` when the class is neither, or no longer holds against
 * `career` (a stale index): the caller then writes nothing. A bridge drops the
 * later stint's entry; its years are inside the earlier one, so nothing is lost.
 */
export function applyBackOrBridge(
  career: ReadonlyArray<StoredStint>,
  cls: StintClass,
  where: { teamId: Id<"teams">; season: number; role?: StintRole },
): StoredStint[] | null {
  const { teamId, season, role } = where;
  if (cls.kind === "extend-back") {
    const at = career[cls.index];
    if (!at || at.teamId !== teamId || at.role !== role || at.fromYear !== season + 1) return null;
    const next = career.map((s) => ({ ...s }));
    next[cls.index] = { ...at, fromYear: cls.fromYear };
    return next;
  }
  if (cls.kind === "bridge") {
    const at = career[cls.index];
    const later = career[cls.laterIndex];
    if (
      !at ||
      !later ||
      at.teamId !== teamId ||
      at.role !== role ||
      at.toYear !== season - 1 ||
      later.teamId !== teamId ||
      later.role !== role ||
      later.fromYear !== season + 1
    )
      return null;
    const merged: StoredStint = { ...at };
    if (later.toYear !== undefined) merged.toYear = later.toYear;
    else delete merged.toYear;
    const next = career.map((s) => ({ ...s }));
    next[cls.index] = merged;
    return next.filter((_, i) => i !== cls.laterIndex);
  }
  return null;
}

/** A rehab assignment: `ASG` whose description says "rehab assignment". */
export function isRehabAssignment(t: MlbTransaction): boolean {
  return t.typeCode === "ASG" && /rehab assignment/i.test(t.description ?? "");
}

const pairKey = (personId: number, teamMlbId: number): string => `${personId}:${teamMlbId}`;

/**
 * Index of the window's transactions into a team: `isRehabOnly(person, team)`
 * is true when the person has at least one transaction INTO that team in the
 * window and every one of them is a rehab assignment. A person with no
 * transaction into the team in the window is not rehab-only (nothing says
 * rehab). Rows without a person or a destination (a trade's cash leg) are
 * ignored. The same rehab row repeats on later days, so this is a set, not a
 * count.
 */
export function rehabIndex(transactions: ReadonlyArray<MlbTransaction>): {
  isRehabOnly: (personId: number, teamMlbId: number) => boolean;
  /** At least one transaction INTO that team that is not a rehab assignment. */
  hasNonRehabInto: (personId: number, teamMlbId: number) => boolean;
} {
  const state = new Map<string, { rehab: boolean; other: boolean }>();
  for (const t of transactions) {
    if (t.personId === undefined || t.toTeamId === undefined) continue;
    const key = pairKey(t.personId, t.toTeamId);
    const s = state.get(key) ?? { rehab: false, other: false };
    if (isRehabAssignment(t)) s.rehab = true;
    else s.other = true;
    state.set(key, s);
  }
  return {
    isRehabOnly: (personId, teamMlbId) => {
      const s = state.get(pairKey(personId, teamMlbId));
      return s !== undefined && s.rehab && !s.other;
    },
    hasNonRehabInto: (personId, teamMlbId) =>
      state.get(pairKey(personId, teamMlbId))?.other === true,
  };
}

/** One release: `REL`, the releasing team is the row's `toTeam` (it has no `fromTeam`). */
export type Release = {
  personId: number;
  teamMlbId: number;
  /** The latest date of this person's release by this team in the window. */
  date?: string;
};

/**
 * The releases in a window: `typeCode "REL"` rows with a person and a team.
 * `DFA` ("elected free agency"), `DES` and the rest are not releases. One entry
 * per (person, team).
 */
export function releasesFrom(transactions: ReadonlyArray<MlbTransaction>): Release[] {
  const byPair = new Map<string, Release>();
  for (const t of transactions) {
    if (t.typeCode !== "REL" || t.personId === undefined || t.toTeamId === undefined) continue;
    const key = pairKey(t.personId, t.toTeamId);
    const seen = byPair.get(key);
    if (!seen) {
      byPair.set(key, {
        personId: t.personId,
        teamMlbId: t.toTeamId,
        ...(t.date ? { date: t.date } : {}),
      });
    } else if (t.date && (seen.date === undefined || t.date > seen.date)) {
      seen.date = t.date;
    }
  }
  return [...byPair.values()];
}

/**
 * The night's transactions reduced as each window arrives (S2): a window's rows
 * are folded into a per-(person, team) rehab/other flag and the releases, then
 * dropped, so the whole span is never held at once. `result()` is what
 * `rehabIndex(allRows)` + `releasesFrom(allRows)` would have answered over the
 * concatenated windows: a pair is rehab-only only when NO window holds a
 * non-rehab transaction into that team.
 */
export function transactionAccumulator(): {
  add: (rows: ReadonlyArray<MlbTransaction>) => void;
  result: () => { releases: Release[]; rehabPairs: string[] };
} {
  const state = new Map<string, { rehab: boolean; other: boolean }>();
  const releases = new Map<string, Release>();
  return {
    add(rows) {
      for (const t of rows) {
        if (t.personId === undefined || t.toTeamId === undefined) continue;
        const key = pairKey(t.personId, t.toTeamId);
        const s = state.get(key) ?? { rehab: false, other: false };
        if (isRehabAssignment(t)) s.rehab = true;
        else s.other = true;
        state.set(key, s);
      }
      for (const r of releasesFrom(rows)) {
        const key = pairKey(r.personId, r.teamMlbId);
        const seen = releases.get(key);
        if (!seen) releases.set(key, { ...r });
        else if (r.date && (seen.date === undefined || r.date > seen.date)) seen.date = r.date;
      }
    },
    result() {
      const rehabPairs: string[] = [];
      for (const [key, s] of state) if (s.rehab && !s.other) rehabPairs.push(key);
      return { releases: [...releases.values()], rehabPairs };
    },
  };
}

/**
 * The season a release ends a stint at (BC2): the last season he was on the
 * team's roster, S if the team's fullSeason S lists him, else S-1; never below
 * the stint's `fromYear`.
 */
export function releaseToYear(args: {
  fromYear: number;
  season: number;
  onRosterThisSeason: boolean;
}): number {
  const last = args.onRosterThisSeason ? args.season : args.season - 1;
  return Math.max(args.fromYear, last);
}

/**
 * The stints a release closes: this team's OPEN playing stints (dated, no
 * `toYear`; an undated stint never carries a `toYear`). Closed stints and other
 * teams are untouched. `onRosterThisSeason` is whether the team's fullSeason
 * roster for `season` lists the person.
 */
export function planRelease(
  career: ReadonlyArray<StoredStint>,
  args: { teamId: Id<"teams">; season: number; onRosterThisSeason: boolean },
): Array<{ index: number; toYear: number }> {
  const out: Array<{ index: number; toYear: number }> = [];
  career.forEach((s, index) => {
    if (s.teamId !== args.teamId || s.role !== undefined) return;
    if (s.fromYear === undefined || s.toYear !== undefined) return;
    out.push({
      index,
      toYear: releaseToYear({
        fromYear: s.fromYear,
        season: args.season,
        onRosterThisSeason: args.onRosterThisSeason,
      }),
    });
  });
  return out;
}
