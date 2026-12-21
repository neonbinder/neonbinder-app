/**
 * NEO-827 — the nightly NPB roster sync (npb.jp, the league's own site): the
 * cron entry, the lease, the plan, the safety stop and the apply. The port of
 * `collegeSync.ts` for npb.jp's twelve active rosters; the database half is
 * `npbSyncWrites.ts`, the pure rules are `lib/npbSync/`, the reads are
 * `adapters/npb.ts`.
 *
 * npb.jp is an input and a link, never NB's truth: a night adds the roster's
 * season to each active player's stint on his club's NB team, extends a stint
 * the season continues, creates the players NB lacks (linked by their npb.jp
 * id), and turns every disagreement into an "NPB:" suggestion. It never
 * deletes or renames an NB row.
 *
 * ## Shape of a night (BC1, as football and college)
 *
 *   club 0 .. club 11 -> (apply only) sweep -> end
 *
 * Each step is its own action, chained through the scheduler, carrying the
 * small running state in its arguments. The night runs the chain TWICE: the
 * PLAN phase reads each club's roster (and the English or Japanese page of a
 * player NB does not link yet), counts and writes nothing; `checkSafetyStop`
 * reads the counts; then the APPLY phase runs the same clubs over what the plan
 * read and writes. npb.jp is read ONCE (plan phase); the apply makes no read of
 * its own.
 *
 * ## One club
 *
 *  - The season is the one the roster page prints, never the clock.
 *  - The page's printed club name is compared with the one the club's code was
 *    read under (`lib/npbSync/clubs.ts`). A different name stops that club (no
 *    row of it is written) and raises a `teamName` question.
 *  - A club whose NB team the code and season do not pick (none, or several)
 *    waits: its rows are not written and it is listed in `lastRun.detail`.
 *  - A person NB already links by his npb.jp id costs no extra read. A person
 *    it does not link has his English page read (its name is "Given Family");
 *    when that page does not exist his Japanese page names him (a foreign
 *    player's printed romaji, title-cased, else his kana romanized with the
 *    other spellings as aliases). A person who cannot be named is not created.
 *    Kanji is never stored.
 *
 * ## Failure rules (D12)
 *
 *  - A club whose reads fail (the roster page, or any player page of it) writes
 *    nothing and blocks no other club. The last step throws when any club
 *    failed, so Sentry hears of it; a dry run never throws.
 *
 * ## The flag
 *
 * `NPB_SYNC_ENABLED`. Off: the cron entry returns before any fetch, read or
 * write. A dry run (`runNow({ dryRun: true })`) needs no flag.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { createNpbClient, MIN_INTERVAL_MS, type NpbClient } from "./adapters/npb";
import { type FootballChunkResult } from "./footballSyncWrites";
import {
  freshNightCarry,
  haltPlan,
  makeTally,
  planCarryArgs,
  sharedTargetsOf,
  sumRun,
  type NightCarry,
  type Tally,
} from "./footballSync";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import { addCounts, lastRunCounts, safetyCountsOf, type SyncCounts } from "./lib/mlbSync/runCounts";
import { checkSafetyStop, DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { MLB_SYNC_DETAIL_FAILURES_MAX, truncateSyncError } from "./lib/mlbSyncSuggestion";
import { NPB_CLUBS, sameClubName } from "./lib/npbSync/clubs";
import { nameFromJaPage } from "./lib/npbSync/names";
import type { NpbRosterRow } from "./lib/npbSync/rows";
import { chunk, messageOf } from "./mlbSync";
import { rosterNameIsUsable } from "./mlbSyncWrites";
import { NPB_LINK_READ_CHUNK, NPB_ROWS_PER_CALL, npbFlagOn } from "./npbSyncWrites";
import { deploymentName } from "./observability";
import { tiedIdsOf } from "./lib/newestId";

/** A runaway guard on the sweep's paging loop (= footballSync's). */
const MAX_SWEEP_PAGES = 500;

/**
 * The seam a test replaces: how the night reaches npb.jp and how it paces
 * itself. Production reads the real site, one request every `MIN_INTERVAL_MS`.
 */
export const npbSyncIo: {
  makeClient: () => NpbClient;
  /** Waited before each club's first read, so two clubs never share a 2 s window. */
  pause: () => Promise<void>;
} = {
  makeClient: () => createNpbClient(),
  pause: () => new Promise((resolve) => setTimeout(resolve, MIN_INTERVAL_MS)),
};

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Phase = "plan" | "apply";
const PASS = "npbRosters" as const;
type NpbPass = typeof PASS;

type StepKind = "club" | "sweep" | "end";
type Step = { kind: StepKind; index?: number };

/** What one club's plan-phase read left for the apply phase. */
type ClubRead =
  | { state: "failed" }
  | { state: "renamed"; season: number; printedName: string }
  | { state: "ok"; season: number; rows: NpbRosterRow[]; ids: string[]; tied: string[] };

export type NpbCarry = NightCarry<NpbPass> & {
  /** One entry per club, in `NPB_CLUBS` order, once its plan-phase step has run. */
  clubs?: Array<ClubRead | null>;
  /** The lines the run detail lists: clubs that waited or stopped, people who could not be named. */
  notes?: string[];
};

export const freshNpbCarry = (
  phase: Phase,
  planCounts?: Record<NpbPass, SyncCounts>,
  nightShared?: Id<"players">[],
): NpbCarry => freshNightCarry([PASS], phase, planCounts, nightShared);

type Run = { runId: string; startedAt: number; dryRun: boolean; override: boolean };

const runValidator = v.object({
  runId: v.string(),
  startedAt: v.number(),
  dryRun: v.boolean(),
  override: v.boolean(),
});
const stepValidator = v.object({ kind: v.string(), index: v.optional(v.number()) });

/** The club steps, then the sweep and the end (the sweep runs in the apply phase only). */
const stepAfter = (current: Step): Step => {
  if (current.kind === "club") {
    const next = (current.index ?? 0) + 1;
    return next < NPB_CLUBS.length ? { kind: "club", index: next } : { kind: "sweep" };
  }
  return { kind: "end" };
};

const FIRST: Step = { kind: "club", index: 0 };

const note = (carry: NpbCarry, line: string): void => {
  const notes = (carry.notes ??= []);
  if (!notes.includes(line)) notes.push(line);
};

// ---------------------------------------------------------------------------
// Reading a club (plan phase only)
// ---------------------------------------------------------------------------

/** `mlbSync.callChunk`: a plan chunk rolls back and carries its result in the thrown error (`npbSyncPlan`). */
async function callChunk(plan: boolean, call: () => Promise<FootballChunkResult>): Promise<FootballChunkResult> {
  try {
    const out = await call();
    if (plan) throw new Error("A plan chunk returned instead of rolling back.");
    return out;
  } catch (e) {
    if (plan && e instanceof ConvexError) {
      const data = e.data as { npbSyncPlan?: FootballChunkResult } | string;
      if (typeof data === "object" && data !== null && data.npbSyncPlan) return data.npbSyncPlan;
    }
    throw e;
  }
}

/**
 * `footballSync.writeChunks` over this night's one pass: write `rows` in
 * chunks, folding each plan chunk's creates, questions and targets into the
 * carry and its counts into the pass.
 */
async function writeChunks<R>(
  carry: NpbCarry,
  tally: Tally<NpbPass>,
  plan: boolean,
  rows: ReadonlyArray<R>,
  seenPairs: Set<string>,
  call: (part: R[]) => Promise<FootballChunkResult>,
): Promise<void> {
  let offset = 0;
  while (!carry.halted && offset < rows.length) {
    const part = rows.slice(offset, offset + NPB_ROWS_PER_CALL);
    const out = await callChunk(plan, () => call(part));
    if (plan && out.createdKeys) {
      if (carry.planned.length + out.createdKeys.length > CARRY_CAPS.planned) {
        haltPlan(carry, `The night's plan lists more than ${CARRY_CAPS.planned} new people, more than one step can carry.`, PASS);
      } else {
        carry.planned.push(...out.createdKeys);
      }
    }
    if (plan && out.askedKeys && out.askedKeys.length > 0) {
      const asked = (carry.asked ??= []);
      if (asked.length + out.askedKeys.length > CARRY_CAPS.planned) {
        haltPlan(carry, `The night's plan asks about more than ${CARRY_CAPS.planned} people, more than one step can carry.`, PASS);
      } else {
        asked.push(...out.askedKeys);
      }
    }
    if (plan && out.targets) {
      const pairs = (carry.targets ??= []);
      for (const t of out.targets) {
        const key = `${t.playerId}:${t.key}`;
        if (seenPairs.has(key)) continue;
        if (pairs.length >= CARRY_CAPS.targets) {
          haltPlan(carry, `The night's plan links more than ${CARRY_CAPS.targets} players, more than one step can carry.`, PASS);
          break;
        }
        seenPairs.add(key);
        pairs.push([t.playerId, t.key]);
      }
    }
    tally(PASS, out.counts);
    if (out.consumed <= 0) break;
    offset += out.consumed;
  }
}

/** A club's reads failed: nothing of it is written, no other club is touched. */
function failClub(carry: NpbCarry, tally: Tally<NpbPass>, index: number, message: string): void {
  (carry.clubs ??= [])[index] = { state: "failed" };
  tally(PASS, { failedFetches: 1 });
  carry.failures.push({ pass: PASS, message: `${NPB_CLUBS[index].name}: ${message}` });
}

/**
 * The plan phase's reads for one club: its roster page, then one English page
 * (else one Japanese page) per person NB does not link yet. Whatever fails
 * fails the club, whole.
 */
async function readClub(ctx: ActionCtx, carry: NpbCarry, tally: Tally<NpbPass>, index: number): Promise<void> {
  const club = NPB_CLUBS[index];
  if (index > 0) await npbSyncIo.pause();
  const client = npbSyncIo.makeClient();
  tally(PASS, { fetched: 1 });
  const roster = await client.getRoster(club.letter);
  if (!roster.ok) return failClub(carry, tally, index, roster.error);
  const { season, teamName, players } = roster.data;
  if (!sameClubName(teamName, club)) {
    // A new printed name stops the club before a single player page is read.
    (carry.clubs ??= [])[index] = { state: "renamed", season, printedName: teamName };
    return;
  }

  const unlinked = new Set<string>();
  for (const part of chunk(
    players.map((p) => p.id),
    NPB_LINK_READ_CHUNK,
  )) {
    for (const id of await ctx.runQuery(internal.npbSyncWrites.unlinkedIds, { ids: part })) unlinked.add(id);
  }

  const rows: NpbRosterRow[] = [];
  for (const p of players) {
    let row: NpbRosterRow | null;
    if (!unlinked.has(p.id)) {
      // Linked: the roster page's own English name and birth date stand for him.
      row = { npbId: p.id, name: p.name.name, ...(p.birthDate !== null ? { birthDate: p.birthDate } : {}) };
    } else {
      const en = await client.getPlayerEn(p.id);
      if (en.ok) {
        row = {
          npbId: p.id,
          name: en.data.name.name,
          ...(en.data.birthDate !== null ? { birthDate: en.data.birthDate } : {}),
        };
      } else if (en.status === 404) {
        const ja = await client.getPlayerJa(p.id);
        if (!ja.ok) return failClub(carry, tally, index, ja.error);
        const named = nameFromJaPage(ja.data);
        row =
          named === null
            ? null
            : {
                npbId: p.id,
                name: named.name,
                ...(named.aliases.length > 0 ? { aliases: named.aliases } : {}),
                ...(ja.data.birthDate !== null ? { birthDate: ja.data.birthDate } : {}),
              };
        if (row === null) {
          tally(PASS, { held: 1 });
          note(carry, `Could not name ${p.id} (${club.name}); not created`);
          continue;
        }
      } else {
        return failClub(carry, tally, index, en.error);
      }
    }
    if (!rosterNameIsUsable(row.name)) {
      tally(PASS, { held: 1 });
      continue;
    }
    rows.push(row);
  }
  // NEO-817: the roster page's whole id list, before unnameable people were dropped here,
  // and the ids of the people it names that share a normalised name.
  (carry.clubs ??= [])[index] = {
    state: "ok",
    season,
    rows,
    ids: players.map((p) => p.id),
    tied: tiedIdsOf(rows.map((r) => ({ id: r.npbId, name: r.name }))),
  };
}

/** One club's step: read it (plan phase), then write what the plan read (plan counts it, apply writes it). */
async function clubStep(
  ctx: ActionCtx,
  run: Run,
  carry: NpbCarry,
  tally: Tally<NpbPass>,
  index: number,
): Promise<void> {
  const club = NPB_CLUBS[index];
  const plan = carry.phase === "plan";
  if (plan) await readClub(ctx, carry, tally, index);
  const read = carry.clubs?.[index];
  if (!read || read.state === "failed") return;
  carry.season = Math.max(carry.season ?? 0, read.season);

  const detected = await ctx.runQuery(internal.npbSyncWrites.detectClubTeam, {
    npbTeamCode: club.code,
    season: read.season,
  });
  if (detected.state !== "present" || detected.eraId === undefined) {
    tally(PASS, { teamsWaiting: 1 });
    note(carry, `Waiting: ${club.name}`);
    return;
  }
  const teamId = detected.eraId;

  if (read.state === "renamed") {
    note(carry, `Stopped: ${club.name} now prints "${read.printedName}"`);
    try {
      const out = await callChunk(plan, () =>
        ctx.runMutation(internal.npbSyncWrites.raiseClubRename, {
          plan,
          season: read.season,
          teamId,
          printedName: read.printedName,
        }),
      );
      tally(PASS, out.counts);
    } catch (e) {
      carry.failures.push({ pass: PASS, message: `${club.name}: ${messageOf(e)}` });
    }
    return;
  }

  const seenPairs = new Set((carry.targets ?? []).map(([playerId, key]) => `${playerId}:${key}`));
  try {
    await writeChunks(carry, tally, plan, read.rows, seenPairs, (part) =>
      ctx.runMutation(internal.npbSyncWrites.applyNpbRoster, {
        plan,
        season: read.season,
        teamId,
        npbTeamCode: club.code,
        loadStartedAt: run.startedAt,
        rows: part,
        fetchedIds: read.ids,
        tiedIds: read.tied,
        ...planCarryArgs(carry, plan),
      }),
    );
  } catch (e) {
    carry.failures.push({ pass: PASS, message: `${club.name}: ${messageOf(e)}` });
  }
}

async function sweepStep(carry: NpbCarry, tally: Tally<NpbPass>, ctx: ActionCtx): Promise<void> {
  // The re-verify reads NB rows only (no fetch), so it runs whatever failed.
  let cursor: string | null = null;
  for (let page = 0; page < MAX_SWEEP_PAGES; page++) {
    const res: { cleared: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
      internal.mlbSyncSuggestions.sweepResolved,
      { cursor, syncSource: "npb" },
    );
    tally(PASS, { suggestionsCleared: res.cleared });
    if (res.isDone) return;
    cursor = res.continueCursor;
  }
  carry.failures.push({ pass: PASS, message: "The suggestion sweep did not finish." });
}

// ---------------------------------------------------------------------------
// Finishing
// ---------------------------------------------------------------------------

type Outcome = "ok" | "partial" | "failed";

/** `collegeSync.finish` for the one pass. Every exit of a run comes here. */
async function finish(ctx: ActionCtx, run: Run, carry: NpbCarry, stop?: { reason: string }): Promise<void> {
  const now = Date.now();
  const counts = carry.counts[PASS];
  const total = sumRun(carry.counts);
  const mine = carry.failures.map((f) => f.message);
  let outcome: Outcome = "ok";
  if (stop) outcome = "failed";
  else if (mine.length > 0) outcome = counts.fetched > counts.failedFetches ? "partial" : "failed";
  const notes: string[] = [];
  if (stop) notes.push(stop.reason);
  if (mine.length > 0) notes.push(`${mine.length} failure(s): ${mine.slice(0, 3).join(" | ")}`);
  const lines = [...mine, ...(carry.notes ?? [])];

  await ctx.runMutation(internal.npbSyncWrites.finishRun, {
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: now,
    dryRun: run.dryRun,
    ...(carry.season !== undefined ? { season: carry.season } : {}),
    outcome,
    counts,
    ...(notes.length > 0 ? { error: notes.join(" ") } : {}),
    detail: {
      counts: { ...counts },
      failures: lines.slice(0, MLB_SYNC_DETAIL_FAILURES_MAX).map(truncateSyncError),
      ...(run.dryRun ? { dryRun: true } : {}),
      ...(!run.dryRun && carry.planCounts ? { planCounts: { ...carry.planCounts[PASS] } } : {}),
    },
  });

  const failed = stop !== undefined || mine.length > 0;
  const event = {
    dryRun: run.dryRun,
    stopped: stop !== undefined,
    outcome: failed ? "failed" : "ok",
    failedClubs: counts.failedFetches,
    durationMs: now - run.startedAt,
    ...total,
    lastRun: lastRunCounts(total),
  };
  const line = JSON.stringify({ msg: "npb_sync_run", ...event });
  if (failed) console.warn(line);
  else console.log(line);
  try {
    await ctx.runAction(internal.posthog.captureEvent, {
      distinctId: "npb-sync",
      event: "npb_sync_run",
      properties: { ...event, deployment: deploymentName() },
    });
  } catch {
    // Telemetry must never fail the run it reports.
  }

  if (!run.dryRun && failed) {
    throw new Error(
      stop ? stop.reason : "The NPB sync failed for at least one club. See npbSyncState.lastRun.",
    );
  }
}

/** `footballSync.scheduleNext`: a scheduling failure finishes the run (releasing the lease). */
async function scheduleNext(ctx: ActionCtx, run: Run, next: Step, carry: NpbCarry): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.npbSync.step, { run, step: next, carry });
  } catch (e) {
    carry.failures.push({ pass: PASS, message: `The next step could not be scheduled: ${messageOf(e)}` });
    await finish(ctx, run, carry, {
      reason: "The NPB sync could not schedule its next step. Nothing further was written.",
    });
  }
}

async function endStep(ctx: ActionCtx, run: Run, carry: NpbCarry): Promise<void> {
  if (carry.phase === "apply") {
    await finish(ctx, run, carry, carry.halted ? { reason: carry.halted } : undefined);
    return;
  }
  if (carry.halted) {
    await finish(ctx, run, carry, { reason: carry.halted });
    return;
  }
  if (!(carry.clubs ?? []).some((c) => c && c.state !== "failed")) {
    // Every club failed: there is nothing to apply. The sweep reads NB rows only,
    // so a real run still clears what has resolved (as the college night does).
    if (!run.dryRun) {
      try {
        await sweepStep(carry, makeTally<NpbPass>(carry, run.override), ctx);
      } catch (e) {
        // A throwing sweep is a recorded failure, never a skipped finish.
        carry.failures.push({ pass: PASS, message: messageOf(e) });
      }
    }
    await finish(ctx, run, carry);
    return;
  }
  // Each person on a night-wide shared target is asked about in the apply.
  const shared = sharedTargetsOf(carry.targets);
  carry.counts = {
    ...carry.counts,
    [PASS]: addCounts(carry.counts[PASS], { suggestionsRaised: shared.people }),
  };
  if (run.dryRun) {
    await finish(ctx, run, carry);
    return;
  }
  const verdict = checkSafetyStop(safetyCountsOf(sumRun(carry.counts)), DEFAULT_SAFETY_THRESHOLDS, run.override);
  if (!verdict.ok) {
    await finish(ctx, run, carry, { reason: verdict.reason });
    return;
  }
  const next = freshNpbCarry("apply", carry.counts, shared.ids);
  next.season = carry.season;
  if (carry.clubs !== undefined) next.clubs = carry.clubs;
  if (carry.notes !== undefined) next.notes = [...carry.notes];
  // The plan's failed reads stay on the apply's record (the apply makes no read of its own).
  next.failures = [...carry.failures];
  next.counts = {
    [PASS]: addCounts(next.counts[PASS], {
      fetched: carry.counts[PASS].fetched,
      failedFetches: carry.counts[PASS].failedFetches,
    }),
  };
  await scheduleNext(ctx, run, FIRST, next);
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
  const lease = await ctx.runMutation(internal.npbSyncWrites.takeLease, { runId, now });
  if (!lease.ok) return { started: false, reason: "Another NPB sync run holds the lease." };
  const run: Run = { runId, startedAt: now, dryRun: opts.dryRun, override: opts.override };
  await ctx.scheduler.runAfter(0, internal.npbSync.step, { run, step: FIRST, carry: freshNpbCarry("plan") });
  return { started: true, runId };
}

/**
 * The cron entry. With the flag off it returns at once: no fetch, no read, no
 * write. Production sets the flag only after the dry run has been read.
 */
export const nightly = internalAction({
  args: {},
  returns: startResultValidator,
  handler: async (ctx) => {
    if (!npbFlagOn()) return { started: false, reason: "NPB_SYNC_ENABLED is not true." };
    return await begin(ctx, { dryRun: false, override: false });
  },
});

/**
 * Ops entry. `dryRun: true` plans only (no flag needed) and writes nothing but
 * its summary onto `npbSyncState`. A real run needs the flag. `override` lets a
 * night past the safety stop (after the dry run's numbers were read). Read the
 * result with `npbSyncWrites:readState`. A dry run still reads npb.jp: twelve
 * roster pages and a page for each person NB does not link yet.
 */
export const runNow = internalAction({
  args: { dryRun: v.optional(v.boolean()), override: v.optional(v.boolean()) },
  returns: startResultValidator,
  handler: async (ctx, args) => {
    const dryRun = args.dryRun === true;
    if (!dryRun && !npbFlagOn()) return { started: false, reason: "NPB_SYNC_ENABLED is not true." };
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
    const carry = args.carry as NpbCarry;

    const stillMine = await ctx.runMutation(internal.npbSyncWrites.renewLease, {
      runId: run.runId,
      now: Date.now(),
    });
    if (!stillMine) {
      console.warn(JSON.stringify({ msg: "npb_sync_lease_lost", runId: run.runId }));
      return null;
    }
    if (current.kind === "end") {
      await endStep(ctx, run, carry);
      return null;
    }
    const tally = makeTally<NpbPass>(carry, run.override);
    try {
      if (!carry.halted) {
        if (current.kind === "club") await clubStep(ctx, run, carry, tally, current.index ?? 0);
        else if (current.kind === "sweep" && carry.phase === "apply") await sweepStep(carry, tally, ctx);
      }
    } catch (e) {
      carry.failures.push({ pass: PASS, message: messageOf(e) });
    }
    await scheduleNext(ctx, run, stepAfter(current), carry);
    return null;
  },
});
