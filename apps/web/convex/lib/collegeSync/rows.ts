/**
 * NEO-772 (C3) — the college pass's row handling, pure: one row per CFBD id,
 * grouped by team and routed by the classification rule, the head-coach season
 * rows that count (D19), and the row the loader is sent.
 *
 *  - `collegeRosterByTeam` is `footballSync.rosterRowsByTeam`
 *    (`footballSync.ts` 326-346): one row per athlete id (the FIRST wins, so a
 *    repeated id never becomes two rows), names the roster loader would
 *    refuse dropped and counted (`rosterNameIsUsable`, `mlbSyncWrites.ts`
 *    718), the rest grouped by team. The grouping key is CFBD's team id, and
 *    each group is then routed by `routeTeam`.
 *  - `collegeCoachEntries` is `coaches.coachTeamSeasons`
 *    (`lib/footballSync/coaches.ts` 63-106) with CFBD's own counting rule: a
 *    season row counts only with `games > 0` (D19, P8; the port of D18's
 *    played-games rule), and one entry stands per (coach, team) for the
 *    season. The season is the query's `year`, never a field of a row.
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { rosterNameIsUsable } from "../../mlbSyncWrites";
import { normalizePlayerName } from "../../players";
import { isCfbdCoachId } from "../sourceSlots";
import { createsPeople, routeTeam, type CollegeTeamRoute } from "./classification";
import type { CollegeCoachRow, CollegeRosterRow } from "./types";

/** One NB-linked team's rows (route `full` or `extendOnly`); `code` is the source's team id. */
export type RoutedTeam<T, Code> = {
  code: Code;
  teamId: Id<"teams">;
  route: Extract<CollegeTeamRoute, "full" | "extendOnly">;
  rows: T[];
};

/**
 * Group rows by team and route each team by `routeTeam` (NEO-835: the caller
 * says whether a team creates people; the team's first row answers for it).
 * `linked` maps a source's team id to the NB team holding it. `teams` is in the
 * order each team's first row appears; `waiting` is unlinked teams that would
 * create (their rows wait, P5, and the caller names the school); `skipped` is
 * the other unlinked ones (counted only).
 */
export function routeTeamRows<T, Code>(
  rows: ReadonlyArray<T>,
  teamOf: (row: T) => Code,
  createsOf: (row: T) => boolean,
  linked: ReadonlyMap<Code, Id<"teams">>,
): {
  teams: RoutedTeam<T, Code>[];
  waiting: Array<{ code: Code; rows: number }>;
  skipped: Array<{ code: Code; rows: number }>;
} {
  const groups = new Map<Code, { creates: boolean; rows: T[] }>();
  for (const row of rows) {
    const code = teamOf(row);
    const g = groups.get(code);
    if (g) g.rows.push(row);
    else groups.set(code, { creates: createsOf(row), rows: [row] });
  }
  const out: ReturnType<typeof routeTeamRows<T, Code>> = { teams: [], waiting: [], skipped: [] };
  for (const [code, g] of groups) {
    const teamId = linked.get(code);
    const route = routeTeam(g.creates, teamId !== undefined);
    if (route === "waiting") out.waiting.push({ code, rows: g.rows.length });
    else if (route === "skipped") out.skipped.push({ code, rows: g.rows.length });
    else out.teams.push({ code, teamId: teamId as Id<"teams">, route, rows: g.rows });
  }
  return out;
}

/** One NB-linked team's rows (route `full` or `extendOnly`). */
export type CollegeTeamGroup<T> = {
  cfbdTeamId: number;
  teamId: Id<"teams">;
  route: Extract<CollegeTeamRoute, "full" | "extendOnly">;
  rows: T[];
};

/** A team with no NB link and how many rows hang on it. */
export type CollegeUnlinkedTeam = { cfbdTeamId: number; rows: number };

export type CollegeRouted<T> = {
  /** Linked teams, in the order their first row appears. */
  teams: CollegeTeamGroup<T>[];
  /** Unlinked FBS/FCS teams: their rows wait (P5). The caller names the school. */
  waiting: CollegeUnlinkedTeam[];
  /** Unlinked teams of any other classification: counted only (P5). */
  skipped: CollegeUnlinkedTeam[];
};

/** `routeTeamRows` by CFBD team id, a team creating by its classification (FBS and FCS). */
function routeCollegeRows<T>(
  rows: ReadonlyArray<T>,
  teamOf: (row: T) => number,
  classificationOf: (row: T) => string | undefined,
  linked: ReadonlyMap<number, Id<"teams">>,
): CollegeRouted<T> {
  const byCfbdId = <G extends { code: number }>({ code, ...rest }: G) => ({ cfbdTeamId: code, ...rest });
  const routed = routeTeamRows(rows, teamOf, (r) => createsPeople(classificationOf(r)), linked);
  return {
    teams: routed.teams.map(byCfbdId),
    waiting: routed.waiting.map(byCfbdId),
    skipped: routed.skipped.map(byCfbdId),
  };
}

/**
 * The season's roster rows, one per athlete id (the first), refused names
 * dropped and counted in `held`, then routed by team.
 */
export function collegeRosterByTeam(
  rows: ReadonlyArray<CollegeRosterRow>,
  linked: ReadonlyMap<number, Id<"teams">>,
): CollegeRouted<CollegeRosterRow> & { held: number } {
  const seen = new Set<string>();
  const kept: CollegeRosterRow[] = [];
  let held = 0;
  for (const r of rows) {
    if (seen.has(r.cfbdId)) continue;
    seen.add(r.cfbdId);
    if (!rosterNameIsUsable(r.name)) {
      held += 1;
      continue;
    }
    kept.push(r);
  }
  const routed = routeCollegeRows(
    kept,
    (r) => r.cfbdTeamId,
    (r) => r.classification,
    linked,
  );
  return { ...routed, held };
}

// ---------------------------------------------------------------------------
// NEO-806: a same-name run is never cut between two calls
// ---------------------------------------------------------------------------

/** The shared normaliser's key for a name, or `null` for a name it refuses or empties (which equals nothing). */
function nameKey(name: string): string | null {
  try {
    return normalizePlayerName(name) || null;
  } catch {
    return null;
  }
}

function sameNameAt<T>(rows: ReadonlyArray<T>, nameOf: (r: T) => string, i: number): boolean {
  const a = nameKey(nameOf(rows[i - 1]));
  return a !== null && a === nameKey(nameOf(rows[i]));
}

/**
 * Rows with the same normalised name made adjacent (the first row of a name
 * keeps its place, the rest of that name follow it, input order kept inside a
 * name). A twin the college rule must see beside its anchor (`slotTwinKeys`,
 * `bridgeTwinKeys`) then lands in the same call; CFBD's own order is unsorted.
 */
export function groupSameNameRows<T>(rows: ReadonlyArray<T>, nameOf: (r: T) => string): T[] {
  const slots: T[][] = [];
  const slotOfName = new Map<string, number>();
  for (const r of rows) {
    const key = nameKey(nameOf(r));
    const at = key === null ? undefined : slotOfName.get(key);
    if (at !== undefined) {
      slots[at].push(r);
      continue;
    }
    if (key !== null) slotOfName.set(key, slots.length);
    slots.push([r]);
  }
  return slots.flat();
}

/** `end` moved forward past the rest of the same-name run it would cut (a part runs over its size to finish one). */
export function sameNameRunEnd<T>(rows: ReadonlyArray<T>, nameOf: (r: T) => string, end: number): number {
  let at = end;
  while (at > 0 && at < rows.length && sameNameAt(rows, nameOf, at)) at += 1;
  return at;
}

/**
 * `at` (the first row NOT taken) moved back to the start of the same-name run
 * it would cut. When the run starts at the first row, `at` stays: a call must
 * always take a row or the chunk loop would stop.
 */
export function sameNameRunStart<T>(rows: ReadonlyArray<T>, nameOf: (r: T) => string, at: number): number {
  let start = at;
  while (start > 0 && start < rows.length && sameNameAt(rows, nameOf, start)) start -= 1;
  return start === 0 ? at : start;
}

/** One head coach's season on one team (D17, D19). */
export type CollegeCoachEntry = {
  coachId: number;
  /** The `cfbdCoachId` slot value: the id's decimal text. */
  coachKey: string;
  name: string;
  cfbdTeamId: number;
  /** Games counted (rows for one coach and team add up). */
  games: number;
};

/**
 * The season's head-coach entries: season rows with `games > 0` only (D19), one
 * entry per (coach, team), sorted by team then coach id. Zero-game rows are
 * counted in `zeroGames`; a row whose id is not a storable `cfbdCoachId` in
 * `skipped`. An interim coach is his own row with his own games, so he is his
 * own entry.
 */
export function collegeCoachEntries(rows: ReadonlyArray<CollegeCoachRow>): {
  entries: CollegeCoachEntry[];
  zeroGames: number;
  skipped: number;
} {
  const byKey = new Map<string, CollegeCoachEntry>();
  let zeroGames = 0;
  let skipped = 0;
  for (const r of rows) {
    if (!(r.games > 0)) {
      zeroGames += 1;
      continue;
    }
    const coachKey = String(r.coachId);
    if (!isCfbdCoachId(coachKey)) {
      skipped += 1;
      continue;
    }
    const key = JSON.stringify([r.teamId, coachKey]);
    const seen = byKey.get(key);
    if (seen) seen.games += r.games;
    else byKey.set(key, { coachId: r.coachId, coachKey, name: r.name, cfbdTeamId: r.teamId, games: r.games });
  }
  const entries = [...byKey.values()].sort(
    (a, b) => a.cfbdTeamId - b.cfbdTeamId || a.coachId - b.coachId,
  );
  return { entries, zeroGames, skipped };
}

/** The coach entries routed by team; `classificationOf` reads the same season's `/teams`. */
export function collegeCoachesByTeam(
  entries: ReadonlyArray<CollegeCoachEntry>,
  linked: ReadonlyMap<number, Id<"teams">>,
  classificationOf: (cfbdTeamId: number) => string | undefined,
): CollegeRouted<CollegeCoachEntry> {
  return routeCollegeRows(
    entries,
    (e) => e.cfbdTeamId,
    (e) => classificationOf(e.cfbdTeamId),
    linked,
  );
}

/**
 * The row the roster loader is sent for one roster person (P6): the
 * `cfbdAthleteId` slot as his key, the CFBD team he was on as the NEO-701 fit
 * list (the person's team this season only; class `year` is never read) and a
 * `{S, S}` stint on the NB team. No `candidateDrop` (NEO-822): a same-name
 * candidate already holding a CFBD id stays a candidate, so one who fits the
 * school takes a second id and one who does not is asked about. Mirrors the wire
 * row `footballSyncWrites.applyRoster` builds (lines 297-306); there is no
 * birth year (CFBD has none).
 */
export function collegeLoaderRow(
  row: Pick<CollegeRosterRow, "cfbdId" | "name" | "cfbdTeamId">,
  teamId: Id<"teams">,
  season: number,
) {
  return {
    key: row.cfbdId,
    name: row.name,
    sourceId: { slot: "cfbdAthleteId" as const, value: row.cfbdId },
    sourceTeamIds: { slot: "cfbdTeamId" as const, values: [row.cfbdTeamId] },
    stints: [{ teamId, fromYear: season, toYear: season }],
  };
}
