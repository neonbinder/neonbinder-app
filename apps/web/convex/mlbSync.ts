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
 *   -> rosters, one sport at a time -> people -> (apply only) sweep -> end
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
  getPeopleChanges,
  getRoster,
  getSeason,
  getTeams,
  getTransactions,
  type MlbResult,
} from "./adapters/mlbStatsApi";
import type { MlbSeason } from "./lib/mlbSync/apiTypes";
import type { MlbSyncPass } from "./lib/mlbSyncSuggestion";
import {
  addToPass,
  describeCounts,
  emptyRunCounts,
  lastRunCounts,
  safetyCountsOf,
  sumRun,
  SYNC_PASSES,
  type RunCounts,
} from "./lib/mlbSync/runCounts";
import {
  checkSafetyStop,
  DEFAULT_SAFETY_THRESHOLDS,
} from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_SPORT_IDS } from "./lib/mlbSync/sports";
import { rehabIndex, releasesFrom, type Release } from "./lib/mlbSync/stints";
import {
  mapApiTeams,
  type MlbLeagueInput,
  type MlbTeamInput,
} from "./lib/mlbSync/teams";
import {
  earliestSeasonStart,
  seasonStartDate,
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
const MAX_IN_FLIGHT = 4;
/** Teams asked about per `detectTeams` query. */
const DETECT_CHUNK = 50;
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
  "seasons" | "teams" | "transactions" | "rosters" | "people" | "sweep" | "end";
type Step = { kind: StepKind; index?: number };

const ORDER: Step[] = [
  { kind: "seasons" },
  { kind: "teams" },
  { kind: "transactions" },
  ...MLB_SYNC_SPORT_IDS.map((_, index) => ({
    kind: "rosters" as const,
    index,
  })),
  { kind: "people" },
  { kind: "sweep" },
  { kind: "end" },
];

const PASS_OF: Record<StepKind, MlbSyncPass> = {
  seasons: "teams",
  teams: "teams",
  transactions: "rosters",
  rosters: "rosters",
  people: "people",
  sweep: "people",
  end: "people",
};

type Failure = { pass: MlbSyncPass; message: string };

type Carry = {
  phase: Phase;
  /** sportId -> that sport's current season (a sport whose read failed is absent). */
  seasons: Record<string, MlbSeason>;
  teams: MlbTeamInput[];
  /** The night's transactions, reduced to what the roster pass reads. */
  txn?: { releases: Release[]; rehabPairs: string[] };
  skipRosters: boolean;
  counts: RunCounts;
  failures: Failure[];
  /** Plan phase only: MLB person ids a plan chunk already counted as created. */
  planned: number[];
  /** Set by the plan phase once it has run (the apply phase reports beside it). */
  planCounts?: RunCounts;
};

const freshCarry = (phase: Phase, planCounts?: RunCounts): Carry => ({
  phase,
  seasons: {},
  teams: [],
  planned: [],
  skipRosters: false,
  counts: emptyRunCounts(),
  failures: [],
  ...(planCounts ? { planCounts } : {}),
});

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
  cursors: { teams?: number; rosters?: number; people?: number };
};

const stepValidator = v.object({
  kind: v.string(),
  index: v.optional(v.number()),
});

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** `fn` over `items`, at most `limit` at a time; results in input order. */
async function mapLimit<T, R>(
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

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    out.push(items.slice(i, i + size));
  return out;
}

const messageOf = (e: unknown): string =>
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

/** The MLB sport's season, for stamping a suggestion; the calendar year when it was not read. */
const stampSeason = (carry: Carry): number =>
  carry.seasons["1"]?.seasonId ?? new Date().getUTCFullYear();

type Tally = (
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
  carry.teams = teams;

  const fail = (e: unknown) => {
    carry.failures.push({ pass: "teams", message: messageOf(e) });
  };
  for (const part of chunk([...leagues.values()], LEAGUES_PER_CALL)) {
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
  const runTeams = (part: MlbTeamInput[]) =>
    callChunk(plan, () =>
      ctx.runMutation(internal.mlbSyncWrites.applyTeams, { plan, teams: part }),
    );
  for (const part of parts) {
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
  const windows = transactionWindows({
    ...(run.cursors.rosters !== undefined
      ? { lastSuccessStartedAt: run.cursors.rosters }
      : {}),
    ...(earliestSeasonStart(Object.values(carry.seasons))
      ? {
          firstRunStartDate: earliestSeasonStart(
            Object.values(carry.seasons),
          ) as string,
        }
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
  const reads = await mapLimit(windows, MAX_IN_FLIGHT, (w) =>
    getTransactions(w.startDate, w.endDate),
  );
  tally("rosters", { fetched: windows.length });
  const rows = [];
  for (const res of reads) {
    if (!res.ok) {
      fail(`${res.error} (the roster pass was skipped)`);
      return;
    }
    rows.push(...res.data);
  }
  const index = rehabIndex(rows);
  const pairs = new Set<string>();
  for (const t of rows) {
    if (t.personId === undefined || t.toTeamId === undefined) continue;
    if (index.isRehabOnly(t.personId, t.toTeamId))
      pairs.add(pairKey(t.personId, t.toTeamId));
  }
  carry.txn = { releases: releasesFrom(rows), rehabPairs: [...pairs] };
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
  }> = [];
  for (const part of chunk(sportTeams, DETECT_CHUNK)) {
    detected.push(
      ...(await ctx.runQuery(internal.mlbSyncWrites.detectTeams, {
        teams: part,
      })),
    );
  }
  const eligible: Array<{ mlbamId: number; teamId: Id<"teams"> | null }> = [];
  for (const d of detected) {
    if (d.state === "present" && d.eraId)
      eligible.push({ mlbamId: d.mlbamId, teamId: d.eraId });
    // Only a plan reaches a team the apply phase has yet to create.
    else if (d.state === "new" && plan)
      eligible.push({ mlbamId: d.mlbamId, teamId: null });
  }

  let gate: Promise<unknown> = Promise.resolve();
  const serial = <R>(fn: () => Promise<R>): Promise<R> => {
    const next = gate.then(fn, fn);
    gate = next.catch(() => undefined);
    return next;
  };

  const txn = carry.txn;
  const rehabPairs = new Set(txn.rehabPairs);
  const seasonStart = seasonStartDate(season);
  const hasCursor = run.cursors.rosters !== undefined;

  await mapLimit(eligible, MAX_IN_FLIGHT, async (team) => {
    try {
      const res = await getRoster(team.mlbamId, season.seasonId);
      tally("rosters", { fetched: 1 });
      if (!res.ok) {
        // Nothing is written for this team and no release is read off a
        // roster we could not see.
        tally("rosters", { failedFetches: 1 });
        carry.failures.push({ pass: "rosters", message: res.error });
        return;
      }
      const seen = new Set<number>();
      const people = res.data.filter((p) => {
        if (seen.has(p.personId)) return false;
        seen.add(p.personId);
        return true;
      });
      const usable = people.filter((p) => rosterNameIsUsable(p.fullName));
      tally("rosters", { held: people.length - usable.length });

      // D3': skip a NEW stint for a rehabber. Roster status RA, or only rehab
      // assignments to this team in the window, or (for a person with no stint
      // yet, once a cursor exists) only rehab assignments since the season began.
      const rehab = new Map<number, boolean>();
      for (const p of usable) {
        rehab.set(
          p.personId,
          p.statusCode === "RA" ||
            rehabPairs.has(pairKey(p.personId, team.mlbamId)),
        );
      }
      const unreadable = new Set<number>();
      if (hasCursor && team.teamId !== null && seasonStart) {
        const need = await ctx.runQuery(
          internal.mlbSyncWrites.rosterNewCandidates,
          {
            teamId: team.teamId,
            season: season.seasonId,
            personIds: usable
              .filter((p) => !rehab.get(p.personId))
              .map((p) => p.personId),
          },
        );
        await mapLimit(need, MAX_IN_FLIGHT, async (personId) => {
          const read = await getTransactions(seasonStart, today(), {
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
          if (rehabIndex(read.data).isRehabOnly(personId, team.mlbamId))
            rehab.set(personId, true);
        });
      }

      const rows = usable
        .filter((p) => !unreadable.has(p.personId))
        .map((p) => ({
          personId: p.personId,
          fullName: p.fullName,
          ...(p.birthDate ? { birthDate: p.birthDate } : {}),
          rehab: rehab.get(p.personId) === true,
        }));
      const releases =
        team.teamId === null
          ? []
          : txn.releases
              .filter((r) => r.teamMlbId === team.mlbamId)
              .map((r) => ({
                personId: r.personId,
                onRoster: seen.has(r.personId),
              }));

      // Fetches run four at a time; the writes go one team at a time, so a plan
      // sees every earlier chunk's creates (`carry.planned`) and counts a man
      // who is on two rosters once.
      await serial(async () => {
        let offset = 0;
        let first = true;
        while (
          first ? rows.length > 0 || releases.length > 0 : offset < rows.length
        ) {
          const part = rows.slice(offset, offset + ROSTER_ROWS_PER_CALL);
          const out = await callChunk(plan, () =>
            ctx.runMutation(internal.mlbSyncWrites.applyRoster, {
              plan,
              season: season.seasonId,
              teamId: team.teamId,
              loadStartedAt: run.startedAt - LOAD_STARTED_SKEW_MS,
              rows: part,
              releases: first ? releases : [],
              ...(plan ? { plannedIds: carry.planned } : {}),
            }),
          );
          first = false;
          if (plan && out.createdIds) carry.planned.push(...out.createdIds);
          tally("rosters", out.counts);
          if (out.consumed <= 0) break;
          offset += out.consumed;
        }
      });
    } catch (e) {
      carry.failures.push({ pass: "rosters", message: messageOf(e) });
    }
  });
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
    { outcome: Outcome; counts: Record<string, number>; error?: string }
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
    if (run.dryRun)
      notes.push(`Dry run, ${pass}: ${describeCounts(counts[pass])}.`);
    if (mine.length > 0)
      notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
    passes[pass] = {
      outcome,
      counts: counts[pass],
      ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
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

async function endStep(
  ctx: ActionCtx,
  run: Run,
  carry: Carry,
): Promise<Step | null> {
  if (carry.phase === "apply") {
    await finish(ctx, run, carry);
    return null;
  }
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
  await ctx.scheduler.runAfter(0, internal.mlbSync.step, {
    run,
    step: ORDER[0],
    carry: freshCarry("apply", carry.counts),
  });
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

    const tally: Tally = (pass, counts) => {
      carry.counts = addToPass(carry.counts, pass, counts);
    };
    try {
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
    await ctx.scheduler.runAfter(0, internal.mlbSync.step, {
      run,
      step: ORDER[at + 1],
      carry,
    });
    return null;
  },
});
