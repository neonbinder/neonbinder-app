/**
 * NEO-677 — the nightly MLB sync: the cron entry, the lease, the plan, the
 * safety stop and the apply. The database half is `mlbSyncWrites.ts`; the pure
 * rules are `lib/mlbSync/`; the API is `adapters/mlbStatsApi.ts`.
 *
 * MLB is an input and a link, never NB's truth: a night adds rows MLB names
 * (a club, a league, a player on a roster), extends or adds a closed one-season
 * stint, ends an open stint on a release, fills a birth date NB has none of, and
 * turns every disagreement into a suggestion for an operator. It never deletes
 * or renames an NB row.
 *
 * ## Shape of a night (BC1)
 *
 * Every step is its own action, chained through the scheduler so none nears
 * Convex's limits, and carries the small running state (seasons, the team list,
 * the night's transactions, the counts and failures) in its arguments:
 *
 *   seasons -> teams (leagues, then MLB clubs, then MiLB) -> transactions
 *   -> rosters, one sport at a time (each club's players, then its managers, then its coaches)
 *   -> draft -> people -> (apply only) sweep -> end
 *
 * The night runs that chain TWICE. The PLAN phase counts what the night would
 * do and writes nothing (see `mlbSyncWrites.ts`: a plan chunk is rolled back).
 * At its end `checkSafetyStop` reads the counts: over a threshold, nothing is
 * written, the reason is recorded and the run reports a failure; otherwise the
 * APPLY phase runs the same chain again and writes. Re-fetching in apply is
 * fine (the API is CDN-cached) and means no plan is stored.
 *
 * ## Failure rules
 *
 *  - A failed fetch writes nothing for its scope and clears no suggestion in
 *    it (invariant 8: missing data is not a claim).
 *  - A failed transactions read skips the whole roster pass.
 *  - A failed people read leaves the people cursor where it was.
 *  - A pass's `lastSuccessStartedAt` moves only when the whole pass was
 *    fully successful, and never on a dry run.
 *  - The last step throws when any pass failed, so Convex's exception reporting
 *    reaches Sentry; a dry run never throws.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  getCareerTeams,
  getCoachRoster,
  getDraft,
  getPeopleChanges,
  getRoster,
  getSeason,
  getTeams,
  getTransactions,
  type MlbResult,
} from "./adapters/mlbStatsApi";
import type { MlbSeason } from "./lib/mlbSync/apiTypes";
import {
  MLB_SYNC_DETAIL_FAILURES_MAX,
  truncateSyncError,
  type MlbSyncPass,
} from "./lib/mlbSyncSuggestion";
import {
  addToPass,
  emptyRunCounts,
  lastRunCounts,
  safetyCountsOf,
  sumRun,
  SYNC_PASSES,
  type RunCounts,
} from "./lib/mlbSync/runCounts";
import {
  checkApplyOverrun,
  checkSafetyStop,
  DEFAULT_SAFETY_THRESHOLDS,
} from "./lib/mlbSync/safetyStop";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import { pickCoaches, pickManagers } from "./lib/mlbSync/managers";
import { tiedIdsOf } from "./lib/newestId";
import type { StintRole } from "../lib/players/stint-role";
import { MLB_SYNC_SPORT_IDS } from "./lib/mlbSync/sports";
import {
  rehabIndex,
  transactionAccumulator,
  type Release,
} from "./lib/mlbSync/stints";
import {
  mapApiTeams,
  type MlbLeagueInput,
  type MlbTeamInput,
} from "./lib/mlbSync/teams";
import {
  earliestSeasonStart,
  transactionWindows,
} from "./lib/mlbSync/transactionWindow";
import {
  LEAGUES_PER_CALL,
  PEOPLE_PER_CALL,
  ROSTER_ROWS_PER_CALL,
  TEAMS_PER_CALL,
  rosterNameIsUsable,
} from "./mlbSyncWrites";
import { deploymentName } from "./observability";

/** Fetches in flight at once (the contract: at most four). */
export const MAX_IN_FLIGHT = 4;
/**
 * Transaction windows read at once. One: a window is up to `MAX_RESPONSE_BYTES`
 * of text and its parse is several times that, and this action runs in the V8
 * runtime (a 64 MiB limit), so two parsed at once are not provably bounded (S2).
 */
const TRANSACTION_WINDOWS_IN_FLIGHT = 1;
/** Teams asked about per `detectTeams` query. */
export const DETECT_CHUNK = 50;
/** Draft person ids checked against NB per `draftUnheldIds` query. */
const DRAFT_LOOKUP_CHUNK = 100;
/** A runaway guard on the sweep's paging loop. */
const MAX_SWEEP_PAGES = 500;
/**
 * The loaders' `loadStartedAt` is the run's own start: a player whose row is
 * newer than it was made BY this run, which is how a twin (two people of one
 * name met in a night) is told from a player who was already there. Never in
 * the future (the loader refuses that): every roster write comes hundreds of
 * milliseconds after the start, so the clock skew between Convex hosts is moot.
 */
const LOAD_STARTED_SKEW_MS = 0;

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Phase = "plan" | "apply";
type StepKind =
  | "seasons"
  | "teams"
  | "transactions"
  | "rosters"
  | "draft"
  | "people"
  | "sweep"
  | "end";
type Step = { kind: StepKind; index?: number };

const ORDER: Step[] = [
  { kind: "seasons" },
  { kind: "teams" },
  { kind: "transactions" },
  ...MLB_SYNC_SPORT_IDS.map((_, index) => ({
    kind: "rosters" as const,
    index,
  })),
  { kind: "draft" },
  { kind: "people" },
  { kind: "sweep" },
  { kind: "end" },
];

const PASS_OF: Record<StepKind, MlbSyncPass> = {
  seasons: "teams",
  teams: "teams",
  transactions: "rosters",
  rosters: "rosters",
  // NEO-678: the draft's creates are counted in the people pass (no new pass).
  draft: "people",
  people: "people",
  sweep: "people",
  end: "people",
};

type Failure = { pass: MlbSyncPass; message: string };

export type Carry = {
  phase: Phase;
  /** sportId -> that sport's current season (a sport whose read failed is absent). */
  seasons: Record<string, MlbSeason>;
  teams: MlbTeamInput[];
  /** The night's transactions, reduced to what the roster pass reads. */
  txn?: { releases: Release[]; rehabPairs: string[] };
  skipRosters: boolean;
  counts: RunCounts;
  failures: Failure[];
  /** Plan phase only: MLB person ids a plan chunk already counted as created (at most `CARRY_CAPS.planned`). */
  planned: number[];
  /**
   * Plan phase only: [NB player id, MLB person id] pairs a roster plan would
   * newly link, each pair once (at most `CARRY_CAPS.targets`). Two or more
   * people on one player id is a night-wide shared target (A2).
   */
  targets?: Array<[string, number]>;
  /**
   * Plan phase only: MLB club ids the teams step would create or link, so the
   * roster pass counts a new club's roster only when the apply phase will have
   * that club to read.
   */
  plannedTeams?: number[];
  /**
   * Plan phase only: MLB person ids a plan chunk raised an identity question
   * for (at most `CARRY_CAPS.planned`). The apply phase stores that question
   * and leaves the person alone, so a later plan chunk does the same.
   */
  asked?: number[];
  /** Apply phase only: the NB players the plan found targeted by two or more people. */
  nightShared?: Id<"players">[];
  /**
   * NEO-679, history run only: NB players that count as shared in every phase
   * of every season (the people aiming at them are asked about, none adopted).
   * The nightly never sets it.
   */
  standingShared?: Id<"players">[];
  /** Set by the plan phase once it has run (the apply phase reports beside it). */
  planCounts?: RunCounts;
  /**
   * Set once the night stopped itself: in the apply phase a running total
   * passed what the plan counted (N1), and in either phase `haltPlan` set it
   * at a carry cap (the plan phase writes nothing; an apply that trips a cap
   * may have written earlier chunks). No chunk is written after.
   */
  halted?: string;
};

export const freshCarry = (
  phase: Phase,
  planCounts?: RunCounts,
  nightShared?: Id<"players">[],
): Carry => ({
  phase,
  seasons: {},
  teams: [],
  planned: [],
  skipRosters: false,
  counts: emptyRunCounts(),
  failures: [],
  ...(planCounts ? { planCounts } : {}),
  ...(nightShared && nightShared.length > 0 ? { nightShared } : {}),
});

/**
 * The NB players two or more distinct MLB people would newly be linked to, over
 * the whole night, and how many people stand on them (the apply phase asks each
 * of those people about it, so the count is what the night would raise).
 */
export const sharedTargetsOf = (
  targets: ReadonlyArray<readonly [string, number]> | undefined,
): { ids: Id<"players">[]; people: number } => {
  const byPlayer = new Map<string, Set<number>>();
  for (const [playerId, personId] of targets ?? []) {
    const set = byPlayer.get(playerId) ?? new Set<number>();
    set.add(personId);
    byPlayer.set(playerId, set);
  }
  const ids: Id<"players">[] = [];
  let people = 0;
  for (const [playerId, set] of byPlayer) {
    if (set.size < 2) continue;
    ids.push(playerId as Id<"players">);
    people += set.size;
  }
  return { ids, people };
};

/**
 * Stop the night at a carry cap: record why, and let the chain walk to its end,
 * which reports it. The plan phase writes nothing, so it says so; the apply
 * phase can reach a cap after earlier chunks wrote (the clubs and leagues come
 * first), so it says only that it stopped.
 */
export const haltPlan = (carry: Carry, message: string): void => {
  if (carry.halted) return;
  const tail =
    carry.phase === "plan"
      ? "Nothing was written."
      : "The night stopped here; what it had already written stays, and the rest is read again on the next run.";
  const full = `${message} ${tail}`;
  carry.halted = full;
  carry.failures.push({ pass: "rosters", message: full });
};

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
  cursors: v.object({
    teams: v.optional(v.number()),
    rosters: v.optional(v.number()),
    people: v.optional(v.number()),
  }),
});
type Run = {
  runId: string;
  startedAt: number;
  dryRun: boolean;
  override: boolean;
  cursors: {
    teams?: number;
    rosters?: number;
    people?: number;
  };
};

const stepValidator = v.object({
  kind: v.string(),
  index: v.optional(v.number()),
});

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** `fn` over `items`, at most `limit` at a time; results in input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      out[at] = await fn(items[at], at);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    out.push(items.slice(i, i + size));
  return out;
}

export const messageOf = (e: unknown): string =>
  e instanceof ConvexError
    ? typeof e.data === "string"
      ? e.data
      : "a ConvexError"
    : e instanceof Error
      ? e.message
      : String(e);

type ChunkResult = {
  counts: Record<string, number>;
  consumed: number;
  createdIds?: number[];
  askedIds?: number[];
  targets?: Array<{ playerId: Id<"players">; personId: number }>;
};

/**
 * Run one plan-or-apply mutation. A PLAN mutation always ends by throwing a
 * `ConvexError({ mlbSyncPlan })` (that rolls its transaction back); the result
 * is read off the error. Anything else thrown is a real failure.
 */
async function callChunk(
  plan: boolean,
  call: () => Promise<ChunkResult>,
): Promise<ChunkResult> {
  try {
    const out = await call();
    if (plan) throw new Error("A plan chunk returned instead of rolling back.");
    return out;
  } catch (e) {
    if (plan && e instanceof ConvexError) {
      const data = e.data as { mlbSyncPlan?: ChunkResult } | string;
      if (typeof data === "object" && data !== null && data.mlbSyncPlan)
        return data.mlbSyncPlan;
    }
    throw e;
  }
}

const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * The pass counter for one chunk-writing step: folds each chunk's counts into
 * the carry. The apply phase keeps running totals: past what the plan counted,
 * no further write chunk is scheduled (N1).
 */
export function makeTally(carry: Carry, override: boolean): Tally {
  return (pass, counts) => {
    carry.counts = addToPass(carry.counts, pass, counts);
    if (carry.phase === "apply" && carry.planCounts && !carry.halted) {
      const verdict = checkApplyOverrun(
        safetyCountsOf(sumRun(carry.counts)),
        safetyCountsOf(sumRun(carry.planCounts)),
        DEFAULT_SAFETY_THRESHOLDS,
        override,
      );
      if (!verdict.ok) carry.halted = verdict.reason;
    }
  };
}

/** The MLB sport's season, for stamping a suggestion; the calendar year when it was not read. */
const stampSeason = (carry: Carry): number =>
  carry.seasons["1"]?.seasonId ?? new Date().getUTCFullYear();

export type Tally = (
  pass: MlbSyncPass,
  counts: Partial<Record<string, number>>,
) => void;

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function seasonsStep(carry: Carry, tally: Tally): Promise<void> {
  const results = await mapLimit(MLB_SYNC_SPORT_IDS, MAX_IN_FLIGHT, (id) =>
    getSeason(id),
  );
  results.forEach((res, i) => {
    tally("teams", { fetched: 1 });
    if (res.ok) {
      carry.seasons[String(MLB_SYNC_SPORT_IDS[i])] = res.data;
    } else {
      tally("teams", { failedFetches: 1 });
      carry.failures.push({ pass: "teams", message: res.error });
    }
  });
}

async function teamsStep(
  ctx: ActionCtx,
  carry: Carry,
  tally: Tally,
): Promise<void> {
  const plan = carry.phase === "plan";
  // Sports that share a season are read in one call (the usual case: one group).
  const groups = new Map<number, number[]>();
  for (const id of MLB_SYNC_SPORT_IDS) {
    const season = carry.seasons[String(id)]?.seasonId;
    if (season === undefined) continue;
    groups.set(season, [...(groups.get(season) ?? []), id]);
  }
  const entries = [...groups.entries()];
  const reads = await mapLimit(entries, MAX_IN_FLIGHT, ([season, sports]) =>
    getTeams(sports, season),
  );

  const leagues = new Map<number, MlbLeagueInput>();
  const teams: MlbTeamInput[] = [];
  reads.forEach((res, i) => {
    tally("teams", { fetched: 1 });
    if (!res.ok) {
      tally("teams", { failedFetches: 1 });
      carry.failures.push({ pass: "teams", message: res.error });
      return;
    }
    const mapped = mapApiTeams(res.data, entries[i][0]);
    for (const l of mapped.leagues)
      if (!leagues.has(l.mlbamId)) leagues.set(l.mlbamId, l);
    teams.push(...mapped.teams);
  });
  // Past what one step can carry, the night stops here, before it keeps a list
  // it could not schedule (and before the apply phase writes anything).
  if (teams.length > CARRY_CAPS.teams) {
    haltPlan(
      carry,
      `MLB lists more than ${CARRY_CAPS.teams} clubs, more than one step can carry.`,
    );
    return;
  }
  carry.teams = teams;

  const fail = (e: unknown) => {
    carry.failures.push({ pass: "teams", message: messageOf(e) });
  };
  for (const part of chunk([...leagues.values()], LEAGUES_PER_CALL)) {
    if (carry.halted) return;
    try {
      const res = await callChunk(plan, () =>
        ctx.runMutation(internal.mlbSyncWrites.applyLeagues, {
          plan,
          leagues: part,
        }),
      );
      tally("teams", res.counts);
    } catch (e) {
      fail(e);
    }
  }
  // MLB clubs before MiLB, in chunks of their own: an affiliate's parent club
  // must already exist when its chunk reads the parent's rows.
  const parts = [
    ...chunk(
      teams.filter((t) => t.sportId === 1),
      TEAMS_PER_CALL,
    ),
    ...chunk(
      teams.filter((t) => t.sportId !== 1),
      TEAMS_PER_CALL,
    ),
  ];
  const runTeams = async (part: MlbTeamInput[]) => {
    const out = await callChunk(plan, () =>
      ctx.runMutation(internal.mlbSyncWrites.applyTeams, { plan, teams: part }),
    );
    if (plan && out.createdIds) {
      const planned = carry.plannedTeams ?? [];
      if (planned.length + out.createdIds.length > CARRY_CAPS.teams) {
        haltPlan(
          carry,
          `The night's plan lists more than ${CARRY_CAPS.teams} new clubs, more than one step can carry.`,
        );
        return out;
      }
      carry.plannedTeams = planned;
      planned.push(...out.createdIds);
    }
    return out;
  };
  for (const part of parts) {
    if (carry.halted) return;
    try {
      tally("teams", (await runTeams(part)).counts);
    } catch (e) {
      // A chunk is one transaction: one club the loader refuses rolls back its
      // neighbours. Run them one at a time so only the refused club is lost.
      if (part.length === 1) {
        fail(e);
        continue;
      }
      for (const one of part) {
        if (carry.halted) return;
        try {
          tally("teams", (await runTeams([one])).counts);
        } catch (inner) {
          fail(inner);
        }
      }
    }
  }
}

const pairKey = (personId: number, teamMlbId: number): string =>
  `${personId}:${teamMlbId}`;

async function transactionsStep(
  run: Run,
  carry: Carry,
  tally: Tally,
): Promise<void> {
  const fail = (message: string) => {
    carry.skipRosters = true;
    tally("rosters", { failedFetches: 1 });
    carry.failures.push({ pass: "rosters", message });
  };
  const seasonStart = earliestSeasonStart(Object.values(carry.seasons));
  // The window starts where the rosters pass last succeeded (a failed night
  // re-reads it); the season-start clamp below bounds an old cursor.
  const cursor = run.cursors.rosters;
  const windows = transactionWindows({
    ...(cursor !== undefined ? { lastSuccessStartedAt: cursor } : {}),
    ...(seasonStart
      ? { firstRunStartDate: seasonStart, seasonStartDate: seasonStart }
      : {}),
    now: Date.now(),
  });
  if (windows.length === 0) {
    // No cursor and no season start: never guess a start. Rosters wait.
    fail(
      "No transactions window could be chosen, so the roster pass was skipped.",
    );
    return;
  }
  // Each window is folded into the night's reduction as it arrives and then
  // dropped (S2); at most TRANSACTION_WINDOWS_IN_FLIGHT are being read.
  const acc = transactionAccumulator();
  let failed: string | undefined;
  await mapLimit(windows, TRANSACTION_WINDOWS_IN_FLIGHT, async (w) => {
    if (failed !== undefined) return;
    const res = await getTransactions(w.startDate, w.endDate);
    tally("rosters", { fetched: 1 });
    if (!res.ok) {
      failed ??= res.error;
      return;
    }
    acc.add(res.data);
  });
  if (failed !== undefined) {
    fail(`${failed} (the roster pass was skipped)`);
    return;
  }
  const reduced = acc.result();
  if (reduced.releases.length > CARRY_CAPS.releases) {
    haltPlan(
      carry,
      `MLB lists more than ${CARRY_CAPS.releases} releases in the window, more than one step can carry.`,
    );
    return;
  }
  if (reduced.rehabPairs.length > CARRY_CAPS.rehabPairs) {
    haltPlan(
      carry,
      `MLB lists more than ${CARRY_CAPS.rehabPairs} rehab assignments in the window, more than one step can carry.`,
    );
    return;
  }
  carry.txn = reduced;
}

/**
 * NEO-701: the MLB clubs MLB lists for each person (his career), read only for
 * the people whose NB candidates hold a stint in MLB's world (the gate). A read
 * that fails leaves those people `unreadable` for tomorrow. Shared by a team's
 * players and its managers.
 */
async function readCareers(
  ctx: ActionCtx,
  carry: Carry,
  tally: Tally,
  people: ReadonlyArray<{ personId: number; fullName: string; birthDate?: string }>,
): Promise<{ careers: Map<number, number[]>; unreadable: Set<number> }> {
  const careers = new Map<number, number[]>();
  const unreadable = new Set<number>();
  if (people.length === 0) return { careers, unreadable };
  const needed: number[] = [];
  for (const part of chunk(
    people.map((p) => ({
      personId: p.personId,
      fullName: p.fullName,
      ...(p.birthDate ? { birthDate: p.birthDate } : {}),
    })),
    ROSTER_ROWS_PER_CALL,
  )) {
    needed.push(
      ...(await ctx.runQuery(internal.mlbSyncWrites.careerReadsNeeded, {
        rows: part,
      })),
    );
  }
  if (needed.length > 0) {
    const read = await getCareerTeams(needed);
    tally("rosters", { fetched: 1 });
    if (!read.ok) {
      // Cannot tell whose career this is: leave them for tomorrow.
      for (const personId of needed) unreadable.add(personId);
      tally("rosters", { failedFetches: 1 });
      carry.failures.push({ pass: "rosters", message: read.error });
    } else {
      for (const c of read.data) careers.set(c.id, c.teamIds);
    }
  }
  return { careers, unreadable };
}

/** What a plan chunk carries from the earlier chunks, or what an apply chunk is told about the night. */
function planCarryArgs(carry: Carry, plan: boolean) {
  return plan
    ? {
        plannedIds: carry.planned,
        plannedAdoptedIds: (carry.targets ?? []).map((t) => t[1]),
        plannedAskedIds: carry.asked ?? [],
        ...(carry.standingShared ? { standingShared: carry.standingShared } : {}),
      }
    : {
        ...(carry.nightShared ? { nightShared: carry.nightShared } : {}),
        ...(carry.standingShared ? { standingShared: carry.standingShared } : {}),
      };
}

/**
 * Write `rows` in chunks of `ROSTER_ROWS_PER_CALL`, folding each chunk's plan
 * results into the carry (what it would create, ask about and link) and its
 * counts into the pass. `leading` says the first call has work even with no
 * rows (a team's releases). Shared by the rosters, the managers and the draft.
 */
async function writeChunks<R>(
  carry: Carry,
  tally: Tally,
  plan: boolean,
  rows: ReadonlyArray<R>,
  leading: boolean,
  seenPairs: Set<string>,
  call: (part: R[], first: boolean) => Promise<ChunkResult>,
  pass: MlbSyncPass = "rosters",
): Promise<void> {
  let offset = 0;
  let first = true;
  while (
    !carry.halted &&
    (first ? rows.length > 0 || leading : offset < rows.length)
  ) {
    const part = rows.slice(offset, offset + ROSTER_ROWS_PER_CALL);
    const out = await callChunk(plan, () => call(part, first));
    first = false;
    if (plan && out.createdIds) {
      if (carry.planned.length + out.createdIds.length > CARRY_CAPS.planned) {
        haltPlan(
          carry,
          `The night's plan lists more than ${CARRY_CAPS.planned} new players, more than one step can carry.`,
        );
      } else {
        carry.planned.push(...out.createdIds);
      }
    }
    if (plan && out.askedIds && out.askedIds.length > 0) {
      const asked = (carry.asked ??= []);
      if (asked.length + out.askedIds.length > CARRY_CAPS.planned) {
        haltPlan(
          carry,
          `The night's plan asks about more than ${CARRY_CAPS.planned} players, more than one step can carry.`,
        );
      } else {
        asked.push(...out.askedIds);
      }
    }
    if (plan && out.targets) {
      const pairs = (carry.targets ??= []);
      for (const t of out.targets) {
        const key = `${t.playerId}:${t.personId}`;
        if (seenPairs.has(key)) continue;
        if (pairs.length >= CARRY_CAPS.targets) {
          haltPlan(
            carry,
            `The night's plan links more than ${CARRY_CAPS.targets} players, more than one step can carry.`,
          );
          break;
        }
        seenPairs.add(key);
        pairs.push([t.playerId, t.personId]);
      }
    }
    tally(pass, out.counts);
    if (out.consumed <= 0) break;
    offset += out.consumed;
  }
}

/** A club the roster pass reads: its MLB id, and the NB era row it writes to (null in a plan for a club the apply would create first). */
export type RosterTeam = { mlbamId: number; teamId: Id<"teams"> | null };

/**
 * Everything one club's roster and staff reads need, so the nightly and the
 * NEO-679 history run call the same per-club code (`playersOfTeam`,
 * `staffOfTeam`). Differences between the two are inputs, never branches:
 * the history run passes no releases, a season-end `readEnd`, its own season,
 * rehab pairs and load start, and the managers only (`staffRoles`).
 */
export type TeamPassEnv = {
  ctx: ActionCtx;
  carry: Carry;
  tally: Tally;
  plan: boolean;
  seasonId: number;
  loadStartedAt: number;
  /** `person:team` pairs every transaction of the window sent to that team as rehab. */
  rehabPairs: ReadonlySet<string>;
  /** The window's releases; the history run sends none. */
  releases: ReadonlyArray<Release>;
  /** The earliest season start the per-person rehab read begins at (none: an RA person stays skipped). */
  readStart: string | undefined;
  /** Where that read ends; the nightly's is today. */
  readEnd?: string;
  /**
   * NEO-858: which staff of the coach roster are written, managers first
   * whatever the order given. The nightly passes both; the history run passes
   * the managers only (coaches are not a backfill).
   */
  staffRoles: ReadonlyArray<StintRole>;
  /**
   * NEO-817: whether a person whose MLB person id changed keeps NB's row and
   * takes the new id (`idsSwapped`, `lib/newestId.ts`). The current season's
   * nightly says true; the history run says false. Absent = false: no id list
   * is sent and nothing swaps unless a caller asks.
   */
  swapIds?: boolean;
  /** Whether the rosters pass has a cursor (a later night: the window is not the season). */
  hasCursor: boolean;
  seenPairs: Set<string>;
  /** Runs writes one at a time, so a plan sees every earlier chunk's creates. */
  serial: <R>(fn: () => Promise<R>) => Promise<R>;
};

/** One gate per pass: the returned function runs its callbacks one after another. */
export function serialRunner(): <R>(fn: () => Promise<R>) => Promise<R> {
  let gate: Promise<unknown> = Promise.resolve();
  return <R>(fn: () => Promise<R>): Promise<R> => {
    const next = gate.then(fn, fn);
    gate = next.catch(() => undefined);
    return next;
  };
}

/** One club's coach roster read, as `getCoachRoster` answers. */
type CoachRosterRead = Awaited<ReturnType<typeof getCoachRoster>>;

/**
 * What a club's player group hands its staff group (NEO-817): the one id list
 * and tie list all three of the club's write groups judge, and the coach roster
 * read already made to build them (so the staff group never reads it twice).
 * Absent fields mean the rule is off for this club tonight.
 */
export type ClubRead = {
  fetchedIds?: number[];
  tiedIds?: number[];
  coachRead?: CoachRosterRead;
};

/**
 * A club's players (D3' rehab skip, careers, releases), written one club at a
 * time. NEO-817: in the nightly this first reads the club's coach roster (the
 * staff group's own read, made early and reused) so players, managers and
 * coaches all judge one list: both rosters' ids as the adapter returned them,
 * plus the ids sharing a normalised name across them. A failed coach read sends
 * no list to any group; the players are written all the same. Returns that
 * read for the staff group; empty when the player roster read failed.
 */
export async function playersOfTeam(
  env: TeamPassEnv,
  team: RosterTeam,
): Promise<ClubRead> {
  const { ctx, carry, tally, plan, readStart } = env;
  const res = await getRoster(team.mlbamId, env.seasonId);
  tally("rosters", { fetched: 1 });
  if (!res.ok) {
    // Nothing is written for this team and no release is read off a
    // roster we could not see.
    tally("rosters", { failedFetches: 1 });
    carry.failures.push({ pass: "rosters", message: res.error });
    return {};
  }
  // NEO-817: both rosters as the adapters return them (they drop a row with no
  // name or id first), before the dedupe and the name filter below.
  const club: ClubRead = {};
  if (env.swapIds === true) {
    const staffWanted = STAFF_ROLE_ORDER.some((r) => env.staffRoles.includes(r));
    if (!staffWanted) {
      club.fetchedIds = res.data.map((p) => p.personId);
    } else {
      let coachRead: CoachRosterRead;
      try {
        coachRead = await getCoachRoster(team.mlbamId, env.seasonId);
      } catch (e) {
        coachRead = { ok: false, error: messageOf(e) };
      }
      club.coachRead = coachRead;
      if (coachRead.ok) {
        club.fetchedIds = [...res.data.map((p) => p.personId), ...coachRead.data.map((m) => m.personId)];
        club.tiedIds = tiedIdsOf([
          ...res.data.map((p) => ({ id: String(p.personId), name: p.fullName })),
          ...coachRead.data.map((m) => ({ id: String(m.personId), name: m.fullName })),
        ]).map(Number);
      }
    }
  }
  const { fetchedIds, tiedIds } = club;
  const seen = new Set<number>();
  const people = res.data.filter((p) => {
    if (seen.has(p.personId)) return false;
    seen.add(p.personId);
    return true;
  });
  const usable = people.filter((p) => rosterNameIsUsable(p.fullName));
  tally("rosters", { held: people.length - usable.length });

  // D3': skip a NEW stint for a rehabber. Only rehab assignments to this
  // team (the night's window; the first night's window is the whole
  // season), or, for a person with no stint yet, only rehab assignments
  // since the season began (read per person). Roster status RA is a reason
  // to CHECK, not a verdict: a rehabber who also has a non-rehab
  // transaction into this team this season (an option, a recall) is on
  // this team too, so RA skips only when the season holds none.
  const rehab = new Map<number, boolean>();
  const isRa = new Map<number, boolean>();
  for (const p of usable) {
    rehab.set(p.personId, env.rehabPairs.has(pairKey(p.personId, team.mlbamId)));
    isRa.set(p.personId, p.statusCode === "RA");
  }
  const unreadable = new Set<number>();
  // Who is read: with a cursor, everyone the window does not already call a
  // rehabber, and every RA (the window is not the season); on the first
  // night the season-wide index settles a rehab-only pair, so only an RA
  // it does not settle is read.
  const toCheck = usable
    .filter((p) =>
      isRa.get(p.personId)
        ? env.hasCursor || !rehab.get(p.personId)
        : env.hasCursor && !rehab.get(p.personId),
    )
    .map((p) => p.personId);
  if (toCheck.length > 0 && !readStart) {
    // No season start is known, so the season cannot be read: an RA person
    // stays skipped (fail closed) rather than getting a stint unchecked.
    for (const personId of toCheck)
      if (isRa.get(personId)) rehab.set(personId, true);
  }
  if (toCheck.length > 0 && readStart) {
    // A new club (a plan before its creation) has no stints: all are new.
    const need =
      team.teamId === null
        ? toCheck
        : await ctx.runQuery(internal.mlbSyncWrites.rosterNewCandidates, {
            teamId: team.teamId,
            season: env.seasonId,
            personIds: toCheck,
          });
    await mapLimit(need, MAX_IN_FLIGHT, async (personId) => {
      const read = await getTransactions(readStart, env.readEnd ?? today(), {
        playerId: personId,
      });
      tally("rosters", { fetched: 1 });
      if (!read.ok) {
        // Cannot tell whether this is a rehab visit: leave him for tomorrow.
        unreadable.add(personId);
        tally("rosters", { failedFetches: 1 });
        carry.failures.push({ pass: "rosters", message: read.error });
        return;
      }
      const index = rehabIndex(read.data);
      if (isRa.get(personId))
        rehab.set(personId, !index.hasNonRehabInto(personId, team.mlbamId));
      else if (index.isRehabOnly(personId, team.mlbamId))
        rehab.set(personId, true);
    });
  }

  // NEO-701: the clubs MLB lists for each person, read only for the people
  // whose NB candidates hold a stint in MLB's world (the gate); everyone
  // else's rule needs just the roster he was read from.
  const readable = usable.filter((p) => !unreadable.has(p.personId));
  const careerRead = await readCareers(ctx, carry, tally, readable);
  for (const personId of careerRead.unreadable) unreadable.add(personId);
  const careers = careerRead.careers;

  const rows = readable
    .filter((p) => !unreadable.has(p.personId))
    .map((p) => ({
      personId: p.personId,
      fullName: p.fullName,
      ...(p.birthDate ? { birthDate: p.birthDate } : {}),
      mlbTeamIds: [
        ...new Set([...(careers.get(p.personId) ?? []), team.mlbamId]),
      ],
      rehab: rehab.get(p.personId) === true,
    }));
  const releases =
    team.teamId === null
      ? []
      : env.releases
          .filter((r) => r.teamMlbId === team.mlbamId)
          .map((r) => ({
            personId: r.personId,
            onRoster: seen.has(r.personId),
          }));

  // Fetches run four at a time; the writes go one team at a time, so a plan
  // sees every earlier chunk's creates (`carry.planned`) and counts a man
  // who is on two rosters once.
  await env.serial(() =>
    writeChunks(carry, tally, plan, rows, releases.length > 0, env.seenPairs, (part, first) =>
      ctx.runMutation(internal.mlbSyncWrites.applyRoster, {
        plan,
        season: env.seasonId,
        teamId: team.teamId,
        loadStartedAt: env.loadStartedAt,
        rows: part,
        releases: first ? releases : [],
        ...(fetchedIds !== undefined ? { fetchedIds } : {}),
        ...(tiedIds !== undefined ? { tiedIds } : {}),
        ...planCarryArgs(carry, plan),
      }),
    ),
  );
  return club;
}

/** The staff roles in the order `staffOfTeam` writes them. */
const STAFF_ROLE_ORDER: ReadonlyArray<StintRole> = ["manager", "coach"];

/**
 * NEO-678 (L10), NEO-858: the team's staff, from its coach roster, read once.
 * Managers (MNGR, NTRM) are a player row with a manager stint for the season;
 * every other row is a coach, a player row with a coach stint. One write group
 * per role in `env.staffRoles`, managers first, each through the same chunking
 * and the same identify-and-load core: no rehab filter, no release. A person
 * a manager group has just asked about is left alone by the coach group (his
 * question is open). A failed coach read writes nothing for this team's staff
 * (the player roster above is not touched). NEO-817: a manager or coach whose
 * MLB id changed is decided in the write core before its leave-alone for an
 * open question, and a swapped person is marked left alone for the rest of that
 * night. `club` is what `playersOfTeam` returned for this club: its coach roster
 * read (made once, there) and the one id and tie list every group of the club
 * judges; without them (a history run, a failed read) no list is sent and
 * nothing swaps.
 */
export async function staffOfTeam(
  env: TeamPassEnv,
  team: RosterTeam,
  club: ClubRead = {},
): Promise<void> {
  const { ctx, carry, tally, plan } = env;
  const roles = STAFF_ROLE_ORDER.filter((r) => env.staffRoles.includes(r));
  if (roles.length === 0) return;
  const res = club.coachRead ?? (await getCoachRoster(team.mlbamId, env.seasonId));
  tally("rosters", { fetched: 1 });
  if (!res.ok) {
    tally("rosters", { failedFetches: 1 });
    carry.failures.push({ pass: "rosters", message: res.error });
    return;
  }
  const fetchedIds = env.swapIds === true ? club.fetchedIds : undefined;
  const tiedIds = fetchedIds !== undefined ? club.tiedIds : undefined;
  for (const role of roles) {
    const staff = role === "manager" ? pickManagers(res.data) : pickCoaches(res.data);
    const usable = staff.filter((m) => rosterNameIsUsable(m.fullName));
    tally("rosters", { held: staff.length - usable.length });
    const read = await readCareers(ctx, carry, tally, usable);
    const rows = usable
      .filter((m) => !read.unreadable.has(m.personId))
      .map((m) => ({
        personId: m.personId,
        fullName: m.fullName,
        ...(m.birthDate ? { birthDate: m.birthDate } : {}),
        mlbTeamIds: [...new Set([...(read.careers.get(m.personId) ?? []), team.mlbamId])],
        rehab: false,
      }));
    await env.serial(() =>
      writeChunks(carry, tally, plan, rows, false, env.seenPairs, (part) =>
        ctx.runMutation(internal.mlbSyncWrites.applyRoster, {
          plan,
          season: env.seasonId,
          teamId: team.teamId,
          loadStartedAt: env.loadStartedAt,
          rows: part,
          releases: [],
          role,
          ...(fetchedIds !== undefined ? { fetchedIds } : {}),
          ...(tiedIds !== undefined ? { tiedIds } : {}),
          ...planCarryArgs(carry, plan),
        }),
      ),
    );
    if (carry.halted) return;
  }
}

async function rostersStep(
  ctx: ActionCtx,
  run: Run,
  carry: Carry,
  sportIndex: number,
  tally: Tally,
): Promise<void> {
  const sportId = MLB_SYNC_SPORT_IDS[sportIndex];
  const season = carry.seasons[String(sportId)];
  if (carry.skipRosters || !season || !carry.txn) return;
  const plan = carry.phase === "plan";
  const sportTeams = carry.teams.filter((t) => t.sportId === sportId);
  if (sportTeams.length === 0) return;

  // Which rosters may run: a renamed or ambiguous club waits (BC3).
  const detected: Array<{
    mlbamId: number;
    state: string;
    eraId?: Id<"teams">;
    extending?: true;
  }> = [];
  for (const part of chunk(sportTeams, DETECT_CHUNK)) {
    detected.push(
      ...(await ctx.runQuery(internal.mlbSyncWrites.detectTeams, {
        teams: part,
      })),
    );
  }
  const eligible: Array<{ mlbamId: number; teamId: Id<"teams"> | null }> = [];
  const plannedTeams = new Set(carry.plannedTeams ?? []);
  for (const d of detected) {
    // A club whose years the apply phase opens first (R1b) is read once they
    // are open; a plan reads it at once (it writes nothing).
    if (d.state === "present" && d.eraId && (!d.extending || plan))
      eligible.push({ mlbamId: d.mlbamId, teamId: d.eraId });
    // Only a plan reaches a team the apply phase has yet to create, and only
    // one the plan's teams step would create or link (else there is none).
    else if (d.state === "new" && plan && plannedTeams.has(d.mlbamId))
      eligible.push({ mlbamId: d.mlbamId, teamId: null });
  }

  const serial = serialRunner();

  const txn = carry.txn;
  const rehabPairs = new Set(txn.rehabPairs);
  // The earliest season start of the sports synced, not this host sport's: a
  // rehab dated a day before the host sport's season began is still this season's.
  const readStart = earliestSeasonStart(Object.values(carry.seasons));
  const hasCursor = run.cursors.rosters !== undefined;
  const seenPairs = new Set(
    (carry.targets ?? []).map(([playerId, personId]) => `${playerId}:${personId}`),
  );

  const env: TeamPassEnv = {
    ctx,
    carry,
    tally,
    plan,
    seasonId: season.seasonId,
    loadStartedAt: run.startedAt - LOAD_STARTED_SKEW_MS,
    rehabPairs,
    releases: txn.releases,
    readStart,
    staffRoles: ["manager", "coach"],
    swapIds: true,
    hasCursor,
    seenPairs,
    serial,
  };

  await mapLimit(eligible, MAX_IN_FLIGHT, async (team) => {
    if (carry.halted) return;
    let club: ClubRead = {};
    try {
      club = await playersOfTeam(env, team);
    } catch (e) {
      carry.failures.push({ pass: "rosters", message: messageOf(e) });
    }
    if (carry.halted) return;
    try {
      await staffOfTeam(env, team, club);
    } catch (e) {
      carry.failures.push({ pass: "rosters", message: messageOf(e) });
    }
  });
}

/**
 * NEO-678 (L9): everyone MLB's draft of the current year lists becomes an NB
 * player on draft day, with NO stint (his first stint comes from a roster).
 * Jason's explicit exception to "players are created only by the roster pass".
 *
 * The year is the MLB sport's current season; with none read the step is
 * skipped. An empty draft (picks appear as they are made) is one fetch and no
 * write. Only person ids no NB player holds go on, so a night after draft day
 * costs this fetch and the id lookups. Unsigned picks and picks with no birth
 * date are still created; a name tie goes to the operator. Nothing but the
 * player is stored (L1). Counted in the people pass.
 */
async function draftStep(
  ctx: ActionCtx,
  run: Run,
  carry: Carry,
  tally: Tally,
): Promise<void> {
  const year = carry.seasons["1"]?.seasonId;
  if (year === undefined) return;
  const plan = carry.phase === "plan";
  const res = await getDraft(year);
  tally("people", { fetched: 1 });
  if (!res.ok) {
    // The people cursor stays where it is: the pass is idempotent, so tomorrow reads the same draft.
    tally("people", { failedFetches: 1 });
    carry.failures.push({ pass: "people", message: res.error });
    return;
  }
  const seen = new Set<number>();
  const picks = res.data.filter((p) => {
    if (seen.has(p.personId)) return false;
    seen.add(p.personId);
    return true;
  });
  if (picks.length === 0) return;
  const usable = picks.filter((p) => rosterNameIsUsable(p.fullName));
  tally("people", { held: picks.length - usable.length });
  const unheld = new Set<number>();
  for (const part of chunk(usable.map((p) => p.personId), DRAFT_LOOKUP_CHUNK)) {
    for (const id of await ctx.runQuery(internal.mlbSyncWrites.draftUnheldIds, {
      personIds: part,
    }))
      unheld.add(id);
  }
  const rows = usable
    .filter((p) => unheld.has(p.personId))
    .map((p) => ({
      personId: p.personId,
      fullName: p.fullName,
      ...(p.birthDate ? { birthDate: p.birthDate } : {}),
      // A draft pick has no MLB career yet: an empty list (not an absent one)
      // turns the NEO-701 career gate on, so a same-name veteran with MLB-club
      // stints goes to the operator instead of being adopted.
      mlbTeamIds: [] as number[],
    }));
  const seenPairs = new Set(
    (carry.targets ?? []).map(([playerId, personId]) => `${playerId}:${personId}`),
  );
  try {
    await writeChunks(
      carry,
      tally,
      plan,
      rows,
      false,
      seenPairs,
      (part) =>
        ctx.runMutation(internal.mlbSyncWrites.applyDraft, {
          plan,
          season: year,
          loadStartedAt: run.startedAt - LOAD_STARTED_SKEW_MS,
          rows: part,
          ...planCarryArgs(carry, plan),
        }),
      "people",
    );
  } catch (e) {
    carry.failures.push({ pass: "people", message: messageOf(e) });
  }
}

async function peopleStep(
  ctx: ActionCtx,
  run: Run,
  carry: Carry,
  tally: Tally,
): Promise<void> {
  const plan = carry.phase === "plan";
  // No cursor, nothing to compare to: the roster pass has just linked and
  // filled everyone it saw, and this pass only follows changes from here on.
  if (run.cursors.people === undefined) return;
  const since = new Date(run.cursors.people)
    .toISOString()
    .replace(/\.\d+Z$/, "Z");
  const res = await getPeopleChanges(since);
  tally("people", { fetched: 1 });
  if (!res.ok) {
    // The cursor stays: tomorrow reads the same window.
    tally("people", { failedFetches: 1 });
    carry.failures.push({ pass: "people", message: res.error });
    return;
  }
  for (const part of chunk(res.data, PEOPLE_PER_CALL)) {
    if (carry.halted) return;
    try {
      const out = await callChunk(plan, () =>
        ctx.runMutation(internal.mlbSyncWrites.applyPeople, {
          plan,
          season: stampSeason(carry),
          people: part,
        }),
      );
      tally("people", out.counts);
    } catch (e) {
      carry.failures.push({ pass: "people", message: messageOf(e) });
    }
  }
}

async function sweepStep(
  ctx: ActionCtx,
  carry: Carry,
  tally: Tally,
): Promise<void> {
  // The re-verify reads NB rows only (no MLB fetch), so it runs whatever failed.
  let cursor: string | null = null;
  for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
    const res: { cleared: number; isDone: boolean; continueCursor: string } =
      await ctx.runMutation(internal.mlbSyncSuggestions.sweepResolved, {
        cursor,
      });
    tally("people", { suggestionsCleared: res.cleared });
    if (res.isDone) return;
    cursor = res.continueCursor;
  }
  carry.failures.push({
    pass: "people",
    message: "The suggestion sweep did not finish.",
  });
}

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

type Outcome = "ok" | "partial" | "failed";

async function finish(
  ctx: ActionCtx,
  run: Run,
  carry: Carry,
  stop?: { reason: string },
): Promise<void> {
  const now = Date.now();
  const counts = carry.counts;
  const total = sumRun(counts);
  const failedPasses = SYNC_PASSES.filter((p) =>
    carry.failures.some((f) => f.pass === p),
  );

  const passes = {} as Record<
    MlbSyncPass,
    {
      outcome: Outcome;
      counts: Record<string, number>;
      error?: string;
      detail: {
        counts: Record<string, number>;
        failures: string[];
        dryRun?: boolean;
        planCounts?: Record<string, number>;
      };
    }
  >;
  for (const pass of SYNC_PASSES) {
    const mine = carry.failures
      .filter((f) => f.pass === pass)
      .map((f) => f.message);
    let outcome: Outcome = "ok";
    if (stop) outcome = "failed";
    else if (mine.length > 0)
      outcome =
        counts[pass].fetched > counts[pass].failedFetches
          ? "partial"
          : "failed";
    const notes: string[] = [];
    if (stop) notes.push(stop.reason);
    if (mine.length > 0)
      notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
    passes[pass] = {
      outcome,
      counts: counts[pass],
      ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
      // The full counters and failure messages, for the operator's read (the
      // dry run's players / clubs / leagues split is here, not in `error`).
      detail: {
        counts: { ...counts[pass] },
        failures: mine
          .slice(0, MLB_SYNC_DETAIL_FAILURES_MAX)
          .map(truncateSyncError),
        ...(run.dryRun ? { dryRun: true } : {}),
        // A real night: what the plan counted, beside what the apply did, so a
        // drift between the two is readable.
        ...(!run.dryRun && carry.planCounts
          ? { planCounts: { ...carry.planCounts[pass] } }
          : {}),
      },
    };
  }

  await ctx.runMutation(internal.mlbSyncWrites.finishRun, {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: now,
    dryRun: run.dryRun,
    passes,
  });

  const failed = stop !== undefined || failedPasses.length > 0;
  const event = {
    dryRun: run.dryRun,
    stopped: stop !== undefined,
    outcome: failed ? "failed" : "ok",
    failedPasses: failedPasses.length,
    durationMs: now - run.startedAt,
    ...total,
    // The lastRun shape too, so the log and the stored summary agree.
    lastRun: lastRunCounts(total),
  };
  const line = JSON.stringify({ msg: "mlb_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "mlb-sync",
      event: "mlb_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  // A dry run is a question, not an alarm; a real night that failed is both.
  if (!run.dryRun && failed) {
    throw new Error(
      stop
        ? stop.reason
        : `The MLB sync failed in: ${failedPasses.join(", ")}. See mlbSyncState.lastRun.`,
    );
  }
}

/**
 * Schedule the next link of the chain. A throw here (an argument the scheduler
 * refuses, a size past a limit) happens outside every step's own try, so left
 * alone it would end the chain with the lease held and no `lastRun`: it is
 * recorded as a failure and the run finishes (which releases the lease, and for
 * a real night throws so Sentry hears of it).
 */
export async function scheduleNext(
  ctx: ActionCtx,
  run: Run,
  pass: MlbSyncPass,
  step: Step,
  carry: Carry,
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.mlbSync.step, { run, step, carry });
  } catch (e) {
    carry.failures.push({
      pass,
      message: `The next step could not be scheduled: ${messageOf(e)}`,
    });
    await finish(ctx, run, carry, {
      reason: "The MLB sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(
  ctx: ActionCtx,
  run: Run,
  carry: Carry,
): Promise<Step | null> {
  if (carry.phase === "apply") {
    await finish(
      ctx,
      run,
      carry,
      carry.halted ? { reason: carry.halted } : undefined,
    );
    return null;
  }
  // A plan that outgrew what a step can carry reports that and writes nothing.
  if (carry.halted) {
    await finish(ctx, run, carry, { reason: carry.halted });
    return null;
  }
  // Each person on a night-wide shared target is asked about in the apply phase
  // (none is linked), so the plan counts them as suggestions now: a ceiling (an
  // over-count is fine), so the stop and the dry run's numbers see them.
  const shared = sharedTargetsOf(carry.targets);
  carry.counts = addToPass(carry.counts, "rosters", {
    suggestionsRaised: shared.people,
  });
  // The plan is done. A dry run reports it; a real night checks the stop first.
  if (run.dryRun) {
    await finish(ctx, run, carry);
    return null;
  }
  const verdict = checkSafetyStop(
    safetyCountsOf(sumRun(carry.counts)),
    DEFAULT_SAFETY_THRESHOLDS,
    run.override,
  );
  if (!verdict.ok) {
    await finish(ctx, run, carry, { reason: verdict.reason });
    return null;
  }
  await scheduleNext(
    ctx,
    run,
    "rosters",
    ORDER[0],
    freshCarry("apply", carry.counts, shared.ids),
  );
  return null;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

const startResultValidator = v.object({
  started: v.boolean(),
  runId: v.optional(v.string()),
  reason: v.optional(v.string()),
});

async function begin(
  ctx: ActionCtx,
  opts: { dryRun: boolean; override: boolean },
): Promise<{ started: boolean; runId?: string; reason?: string }> {
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const now = Date.now();
  const lease = await ctx.runMutation(internal.mlbSyncWrites.takeLease, {
    runId,
    now,
  });
  if (!lease.ok)
    return { started: false, reason: "Another MLB sync run holds the lease." };
  const run: Run = {
    runId,
    startedAt: now,
    dryRun: opts.dryRun,
    override: opts.override,
    cursors: lease.cursors,
  };
  await ctx.scheduler.runAfter(0, internal.mlbSync.step, {
    run,
    step: ORDER[0],
    carry: freshCarry("plan"),
  });
  return { started: true, runId };
}

const flagOn = (): boolean => process.env.MLB_SYNC_ENABLED === "true";

/**
 * The cron entry. With the flag off it returns at once: no fetch, no read, no
 * write. Production sets the flag only after the dry run has been read.
 */
export const nightly = internalAction({
  args: {},
  returns: startResultValidator,
  handler: async (ctx) => {
    if (!flagOn())
      return { started: false, reason: "MLB_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed) and writes nothing but
 * its summary onto `mlbSyncState`. A real run needs the flag. `override: true`
 * lets a night past the safety stop (the first production night, after the dry
 * run's numbers were read). Returns once the run is scheduled; read the result
 * with `mlbSyncWrites:readState`.
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !flagOn())
      return { started: false, reason: "MLB_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun, override: args.override === true });
  },
});

/** One link of the chain. Not for callers: `nightly` and `runNow` start it. */
export const step = internalAction({
  args: { run: runValidator, step: stepValidator, carry: v.any() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const run = args.run as Run;
    const current = args.step as Step;
    const carry = args.carry as Carry;

    const stillMine = await ctx.runMutation(internal.mlbSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      // Another run took an expired lease; this chain stops without writing.
      console.warn(
        JSON.stringify({ msg: "mlb_sync_lease_lost", runId: run.runId }),
      );
      return null;
    }

    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }

    const tally = makeTally(carry, run.override);
    try {
      // A halted apply writes nothing more; the chain still walks on to report it.
      if (!carry.halted)
        switch (current.kind) {
          case "seasons":
            await seasonsStep(carry, tally);
            break;
          case "teams":
            await teamsStep(ctx, carry, tally);
            break;
          case "transactions":
            await transactionsStep(run, carry, tally);
            break;
          case "rosters":
            await rostersStep(ctx, run, carry, current.index ?? 0, tally);
            break;
          case "draft":
            await draftStep(ctx, run, carry, tally);
            break;
          case "people":
            await peopleStep(ctx, run, carry, tally);
            break;
          case "sweep":
            if (carry.phase === "apply") await sweepStep(ctx, carry, tally);
            break;
        }
    } catch (e) {
      // A step that fails whole leaves the chain going, so the run still
      // finishes, records the failure and releases the lease.
      const pass = PASS_OF[current.kind];
      carry.failures.push({ pass, message: messageOf(e) });
      if (current.kind === "transactions") carry.skipRosters = true;
    }

    const at = ORDER.findIndex(
      (s) => s.kind === current.kind && s.index === current.index,
    );
    await scheduleNext(ctx, run, PASS_OF[current.kind], ORDER[at + 1], carry);
    return null;
  },
});
