/**
 * NEO-681 — the Set Up wizard's build queue.
 *
 * Go turns a brand-new set into a run (`setUpRuns`, one per set) and a queue of
 * jobs (`setUpJobs`, one per Base, insert and parallel leaf). The queue, the
 * leases, the order and the throttle live HERE, on the server. Every checklist
 * and token read is bound to the caller's identity (`siteTokenForCurrentUser`),
 * and a scheduled function has none, so a job runs the same public actions the
 * Set Builder calls AS the admin: first the admin's open wizard (the browser
 * claims, runs and reports), and since NEO-940 the server too (`setUpExecutor`:
 * a pump claims through the helpers below and a worker action runs the job over
 * a loopback client carrying a Clerk session minted for the run's actor). The
 * executor sits behind this interface, so neither swap changed the calls.
 *
 * ## The calls
 *
 *   eligibility  may this set be set up, does the run link its cards, has a run started
 *   go           make the run and a job for every leaf without one (a finished run on a
 *                set with unlinked cards is put back in the queue first). An agent's two asks:
 *                `onlyNew` (rows never built, nothing requeued) and `linkRemaining`
 *   claim        take one queued job (lease, throttle, a parallel's holds)
 *   renew        the runner's heartbeat: extend the claim's lease
 *   report       the claimed job's outcome: built | parked | held | failed
 *   retry        a failed job back to queued
 *   skip         a failed job set aside (and the parallels that need it)
 *   jobs         the run's rows, in build order, with live names
 *
 * ## Rules ported, not re-derived
 *
 *   - A parallel's source is resolved live (`resolveBuildSource`), never stored,
 *     so Group Parallels changes are followed.
 *   - A parallel waits for its source's job to be built, then for no source card
 *     to hold it back (`parallelBuildHold`, NEO-645 J3 / NEO-661: pink, or still
 *     waiting on its team lookup; pink wins). The same function the build's own
 *     refusal reads (`BLOCKED_SOURCE_NOT_TIDY` / `_LOOKING_UP_TEAMS`), so the
 *     claim and the build cannot disagree.
 *   - A brand-new set (no cards) is built from its checklist. A set WITH cards is
 *     set up only to link them (NEO-779, Jason: "the wizard should function anytime
 *     1 or more marketplaces (that are not paused) have cards that are not yet
 *     listed"): the run is latched `linking` and its jobs attach marketplace ids to
 *     the set's own cards. `go` refuses a set with cards unless a marketplace still
 *     has a part of it to link (`linkableSides`) or it already has a run.
 *
 * ## Limits
 *
 *   - Throttle (Jason, Q4 default): at most two jobs building per run, at most
 *     one of them a checklist job.
 *   - A claim's lease lasts `LEASE_MS` (10 minutes, the cache's fetching-stale
 *     window). A `building` job whose lease ran out reads as `queued` everywhere
 *     and may be claimed again; the claim bumps `attempts`, so the dead
 *     runner's late report is refused. A live runner renews its lease
 *     (`renew`) every few minutes, so a long job is never claimed twice.
 *   - Every reader of `leafId` re-verifies the leaf exists; a job whose leaf is
 *     gone is left out of `jobs` and cannot be claimed. A deleted row's jobs go
 *     with it (`sweepSetUpStateForDeletedRow`).
 *
 * ## Purge
 *
 * When the last job of a run is built (none queued, building, parked or failed),
 * the report schedules `marketplaceFetchCache.purgeSet` for the cache alone
 * (`cacheOnly`: the run and its jobs stay for the Build ledger). The run's idle
 * check (`marketplaceFetchCache.armIdleCheck`, armed by `go`, re-arming itself)
 * purges everything 7 days after its last activity.
 *
 * Nothing here stores an answer (invariant 9): a job is a temporary row of a
 * temporary queue, gone with its run.
 */

import { ConvexError, v } from "convex/values";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import {
  MAX_INSERT_CARDS_FOR_BUILD,
  MAX_PARALLELS_PER_INSERT,
  BLOCKED_NO_BASE,
  MAX_VARIANT_TYPES_PER_SET,
  pickBaseVariantType,
  resolveBuildSource,
  sourceOfParallelType,
} from "./parallelChecklistBuild";
import { baseCountsForParallels, rowHoldsCards } from "./baseForParallels";
import { parallelBuildHold } from "./features/cardAttention";
import { variantTypeKind } from "./variantRole";
import { pausedSides } from "./marketplacePause";
import type { PlatformSide } from "./platformSlots";
import type { ResolvableRow } from "./marketplaceResolvability";
import type { FacetBearingRow } from "./bscFacets";
import { linkableSides, type LinkableLeaf, type LinkProbe } from "./lib/setUpLinkable";
import {
  setUpFetchSourceValidator,
  setUpJobKindValidator,
  setUpJobNoteValidator,
  setUpJobStatusValidator,
} from "./schema";
import { MAX_JOB_FAILURE_CHARS } from "./lib/fetchCacheKey";
import { MAX_NOTE_CHARS, type BuildNote } from "./lib/setUp/buildNote";
import { stripInvisible } from "./lib/stripInvisible";
import { isRunActor } from "./lib/setUp/confirmLease";
import {
  MAX_STATUS_LINES,
  armIdleCheck,
  effectiveStatus,
  touchRunActivity,
} from "./marketplaceFetchCache";
import { fillSetTeamFromNameOnce } from "./setUpTeamFill";
import { recordUsageEvent } from "./usageEvents";
import {
  HELD_RETRY_MS,
  HELD_WINDOW_MS,
  effectiveActorOf,
  executorPaused,
  fetchDriverStateOf,
  stampActor,
} from "./lib/setUpRunState";

/** How long a claim holds a job before it reads as queued again (10 minutes). */
export const LEASE_MS = 10 * 60 * 1000;

/** Most jobs building at once in one run (Q4). */
export const MAX_BUILDING_JOBS = 2;
/** Most of those that may be checklist jobs (Q4): their team lookups are the BSC-heavy part. */
export const MAX_BUILDING_CHECKLIST_JOBS = 1;

/** Jobs one `go` page creates; past it the rest follow on a scheduled page. */
export const GO_JOBS_PER_PAGE = 300;

/** Insert rows read under one variant type by `go` (a set holds hundreds at most). */
const MAX_INSERTS_PER_TYPE = 2_000;

/**
 * Cards a claim reads to judge a parallel's hold. A claim is one mutation, so
 * the read is bounded; a source over it is judged on its first cards only and
 * the build's own refusal (it pages every card) catches the rest, which the
 * runner reads as held.
 */
export const HOLD_SCAN_CARDS = 1_500;

/** Jobs one read of a run covers. A run holds one per leaf of one set. */
export const MAX_JOBS_PER_RUN = 5_000;

/**
 * Rows `jobs` returns. It is a subscribed query that reads a leaf, its parents
 * and its source per row, so it is bounded well under the run's cap. A set has a
 * few hundred leaves at the most; past this the open work (building, parked,
 * failed, queued) is kept and the built rows are the ones left out.
 */
export const MAX_JOB_ROWS = 1_000;

/** Why a set may not be set up (the refusal `go` throws): it has cards and no marketplace has a part of it left to link. */
export const NOT_A_NEW_SET = "Nothing to set up here: this set's cards are already linked wherever they can be.";

/**
 * Why `go` stopped: a set with no Base has a Parallel type whose rows copy from a
 * parallel nobody has picked yet (NEO-673's pick, `parallelSourceId`).
 */
export const PICK_PARALLEL_SOURCE_FIRST =
  "Pick the parallel the others copy from before you set this set up.";

/** Why `go` stopped: the set has no Base, insert or parallel row to build. */
export const NOTHING_TO_BUILD =
  "Nothing to build here: this set has no Base, inserts or parallels yet.";

/** NEO-1048 — why an `onlyNew` go made nothing. */
export const EVERY_ROW_BUILT = "Every row in this set is already built.";
/** NEO-1176 — why a `linkRemaining` go did nothing. */
export const NOTHING_LEFT_TO_LINK = "This set has no cards left to link.";
/** NEO-1176 — a `linkRemaining` go with no fetch answered since the set was built. */
export const FETCH_BEFORE_LINKING =
  "Run set_fetch first and wait for it to settle, then ask to link the remaining cards.";
/** NEO-1176 — the Fetch step's held reason: the marketplace fetch is still running. */
export const FETCH_STILL_RUNNING = "Fetching from the marketplaces…";
/** NEO-1176 — the Build step's held reasons for a run that has not finished. */
export const STILL_BUILDING = "Still building.";
export const stillNeedYou = (count: number) => `${count} still ${count === 1 ? "needs" : "need"} you.`;

/** Longest batch id a parked report may carry (a minted id is a UUID, 36). */
export const MAX_BATCH_ID_CHARS = 128;
/** Most sources a parked report may name: BSC, SportLots and the checklist. */
export const MAX_PARKED_SOURCES = 3;
/** Why a report was refused as malformed or as naming a batch that is not the job's. */
export const BAD_PARKED_REPORT = "That report doesn't match this job.";

/** Why `go` stopped: the run already holds the most jobs one set may queue. */
export const TOO_MANY_JOBS =
  "This set has more inserts and parallels than Set Up can queue at once (5,000).";

/** Why a claim did not take the job. */
export const claimRefusalValidator = v.union(
  v.literal("gone"),
  v.literal("notQueued"),
  v.literal("throttled"),
  v.literal("waitingOnSource"),
  v.literal("tidyUpFirst"),
  v.literal("lookingUpTeams"),
);

/** Why a report or retry changed nothing. */
export const reportRefusalValidator = v.union(
  v.literal("gone"),
  v.literal("stale"),
  v.literal("notBuilding"),
  v.literal("notFailed"),
);

/** Why a renew changed nothing. */
export const renewRefusalValidator = v.union(
  v.literal("gone"),
  v.literal("stale"),
  v.literal("notBuilding"),
);

export const reportOutcomeValidator = v.union(
  v.object({ kind: v.literal("built"), note: v.optional(setUpJobNoteValidator) }),
  v.object({
    kind: v.literal("parked"),
    batchId: v.string(),
    sources: v.array(setUpFetchSourceValidator),
  }),
  v.object({ kind: v.literal("held") }),
  // NEO-1107: `note` is a parallel build that wrote no card saying what it couldn't place or left off.
  v.object({ kind: v.literal("failed"), failure: v.string(), note: v.optional(setUpJobNoteValidator) }),
);

const jobRowValidator = v.object({
  jobId: v.id("setUpJobs"),
  leafId: v.id("selectorOptions"),
  /** The leaf's live name (`value`). */
  name: v.string(),
  /** The leaf's live level: the Base is a `variantType`. */
  level: v.union(v.literal("variantType"), v.literal("insert"), v.literal("parallel")),
  /** The leaf's live parent row. */
  parentId: v.optional(v.id("selectorOptions")),
  kind: setUpJobKindValidator,
  /** A parallel's source leaf, resolved live (absent when it cannot be). */
  sourceLeafId: v.optional(v.id("selectorOptions")),
  /** `building` with a lease that ran out reads as `queued`. */
  status: setUpJobStatusValidator,
  failure: v.optional(v.string()),
  /** NEO-1107: a parallel's "what to check" sentence: built, or failed with no card written. */
  check: v.optional(v.string()),
  candidateBatchId: v.optional(v.string()),
  sources: v.optional(v.array(setUpFetchSourceValidator)),
  /**
   * A parked row whose confirm lease is live: Match Cards waits. `agent`: an agent's confirm is committing it;
   * `browser`: the admin's own Match Cards (another tab) is.
   */
  confirming: v.optional(v.union(v.literal("agent"), v.literal("browser"))),
  /**
   * `confirming: "browser"` and the caller is the admin whose Match Cards holds the row (the run's actor): the
   * ledger may say "another tab". Computed against the caller on the server; never an identity. Absent for any
   * other viewer.
   */
  heldByYou: v.optional(v.literal(true)),
  attempts: v.number(),
});

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

/**
 * NEO-1107: a reported note, each sentence stripped of invisible characters and held to its bound
 * (`report` is public). Cut by code point, so no surrogate pair is split.
 */
function boundedNote(note: BuildNote): BuildNote {
  const bound = (sentence: string) => [...stripInvisible(sentence)].slice(0, MAX_NOTE_CHARS).join("");
  return {
    ...(note.check !== undefined ? { check: bound(note.check) } : {}),
    ...(note.leftOff !== undefined ? { leftOff: bound(note.leftOff) } : {}),
  };
}

/** What a stored job's status reads as at `now`: an expired lease is queued. */
export function displayStatus(
  job: Pick<Doc<"setUpJobs">, "status" | "leaseExpiresAt">,
  now: number,
): Doc<"setUpJobs">["status"] {
  if (job.status === "building" && (job.leaseExpiresAt ?? 0) <= now) return "queued";
  return job.status;
}

/** Is the run inside its held-parallel re-check window (it moved less than `HELD_WINDOW_MS` ago)? */
export function heldWindowLive(run: Pick<Doc<"setUpRuns">, "lastMovedAt">, now: number): boolean {
  return run.lastMovedAt !== undefined && now - run.lastMovedAt < HELD_WINDOW_MS;
}

/**
 * Asks for the run's pump (`setUpExecutor.pump`) `delayMs` from now, once. The pending pump's id is
 * kept on the run (`pumpId`, patterned on `purgeCheckId` / `armIdleCheck`): a pending pump due no
 * later than wanted is kept, a later one is cancelled and replaced by the earlier, and anything else
 * (ran, failed, gone) is replaced, so a burst of reports makes one pump, not one each. The kill switch
 * (`executorPaused`) schedules nothing: the jobs stay queued.
 */
export async function schedulePump(
  ctx: Pick<MutationCtx, "db" | "scheduler">,
  runId: Id<"setUpRuns">,
  delayMs: number = 0,
): Promise<void> {
  if (executorPaused()) return;
  const run = await ctx.db.get(runId);
  if (!run) return;
  const at = Date.now() + Math.max(0, delayMs);
  if (run.pumpId) {
    const pending = await ctx.db.system.get(run.pumpId);
    if (pending && pending.state.kind === "pending") {
      if (pending.scheduledTime <= at) return;
      await ctx.scheduler.cancel(run.pumpId);
    }
  }
  const pumpId = await ctx.scheduler.runAt(at, internal.setUpExecutor.pump, { runId });
  await ctx.db.patch(runId, { pumpId });
}

export async function runOfSet(ctx: QueryCtx, setId: Id<"selectorOptions">) {
  return ctx.db
    .query("setUpRuns")
    .withIndex("by_set", (q) => q.eq("setId", setId))
    .first();
}

type ChainRow = ResolvableRow & FacetBearingRow;

/** A row as the resolvability gate reads it: its level, value and marketplace slots. */
function chainRowOf(row: Doc<"selectorOptions">): ChainRow {
  return {
    level: row.level,
    value: row.value,
    platformData: row.platformData ?? {},
    platformFacets: row.platformFacets,
  };
}

/** The set's ancestors and the set itself, sport first. */
async function setChainOf(ctx: QueryCtx, set: Doc<"selectorOptions">): Promise<ChainRow[]> {
  const chain: ChainRow[] = [];
  let current: Doc<"selectorOptions"> | null = set;
  while (current) {
    chain.unshift(chainRowOf(current));
    current = current.parentId ? await ctx.db.get(current.parentId) : null;
  }
  return chain;
}

/**
 * NEO-779 — the sides a set WITH cards could still be linked on (`linkableSides`, Jason's door
 * rule: some part has cards and none of them holds a ref on the side).
 * Reads rows from the set down (the Base, each insert, each parallel; a row whose subtree is a
 * known zero is not walked), then, per part with a slot on the side, its cards through
 * `by_selector_option` until one holds a ref there, within `LINK_PROBE_CARD_BUDGET` reads.
 * NEO-828: an insert or parallel with no id of its own on a side can't be linked there, so it is
 * left out of that side's decision (only the Base counts without a slot).
 */
async function linkableSidesOf(
  ctx: QueryCtx,
  set: Doc<"selectorOptions">,
  types: readonly Doc<"selectorOptions">[],
): Promise<PlatformSide[]> {
  const paused = pausedSides();
  if (paused.has("bsc") && paused.has("sportlots")) return [];
  const setChain = await setChainOf(ctx, set);
  const leaves: LinkableLeaf<Id<"selectorOptions">>[] = [];
  for (const type of types) {
    const typeChain = [...setChain, chainRowOf(type)];
    if (variantTypeKind(type) === "base") {
      leaves.push({ id: type._id, chain: typeChain, hasCards: (type.cardCount ?? 0) > 0, isBase: true });
      continue;
    }
    if (type.subtreeCardCount === 0) continue;
    const inserts = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "insert").eq("parentId", type._id))
      .take(MAX_INSERTS_PER_TYPE);
    for (const insert of inserts) {
      const insertChain = [...typeChain, chainRowOf(insert)];
      leaves.push({ id: insert._id, chain: insertChain, hasCards: (insert.cardCount ?? 0) > 0 });
      if (insert.subtreeCardCount === 0) continue;
      const parallels = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "parallel").eq("parentId", insert._id))
        .take(MAX_PARALLELS_PER_INSERT);
      for (const parallel of parallels) {
        leaves.push({
          id: parallel._id,
          chain: [...insertChain, chainRowOf(parallel)],
          hasCards: (parallel.cardCount ?? 0) > 0,
        });
      }
    }
  }
  const probe: LinkProbe<Id<"selectorOptions">> = async (leafId, sides, limit) => {
    const linked = new Set<PlatformSide>();
    let read = 0;
    for await (const card of ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))) {
      read += 1;
      for (const side of sides) if (card.platformData?.[side]?.ref) linked.add(side);
      if (sides.every((side) => linked.has(side))) return { linked: [...linked], read, complete: true };
      if (read >= limit) return { linked: [...linked], read, complete: false };
    }
    return { linked: [...linked], read, complete: true };
  };
  return linkableSides(setChain, leaves, paused, probe);
}

/**
 * May this set be set up, and does setting it up link its own cards?
 *
 *   - Brand new (NEO-681): a set row whose subtree holds exactly zero cards (an absent count is
 *     unknown, so not new) and which has at least one variant type and at most one Base
 *     (`pickBaseVariantType`, the production reader). A set with NO Base is accepted
 *     (NEO-791, Jason: "yes the wizard should accept them"): the wizard builds whatever types the
 *     set has. Built from its checklist: `linking` is false.
 *   - With cards (NEO-779): exactly one Base, and a marketplace side that is not paused where
 *     the set resolves at set level and some part holds cards, none of which holds a ref on that
 *     side (`linkableSides`). A part with no id of its own on a side (a checklist-only insert)
 *     can't be linked there and never counts for it (NEO-828). `linking` is true. A set with
 *     cards and no Base stays refused.
 *   - No variant type at all, more than `MAX_VARIANT_TYPES_PER_SET`, or several Bases: never.
 */
export async function setUpStateOf(
  ctx: QueryCtx,
  set: Doc<"selectorOptions"> | null,
): Promise<{ eligible: boolean; linking: boolean }> {
  const no = { eligible: false, linking: false };
  if (!set || set.level !== "setName") return no;
  const types = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", set._id))
    .take(MAX_VARIANT_TYPES_PER_SET + 1);
  if (types.length === 0 || types.length > MAX_VARIANT_TYPES_PER_SET) return no;
  const picked = pickBaseVariantType(types);
  const hasBase = "base" in picked;
  if (!hasBase && picked.blockedReason !== BLOCKED_NO_BASE) return no;
  if (set.subtreeCardCount === 0) return { eligible: true, linking: false };
  if (!hasBase) return no;
  const sides = await linkableSidesOf(ctx, set, types);
  return sides.length > 0 ? { eligible: true, linking: true } : no;
}

/**
 * A finished run: it has jobs, and none is queued, building, parked or failed (every job built or
 * skipped, the moment the Set Builder's Continue set up tab goes away).
 */
async function runIsFinished(ctx: QueryCtx, run: Doc<"setUpRuns">): Promise<boolean> {
  const anyJob = await ctx.db
    .query("setUpJobs")
    .withIndex("by_run_and_status", (q) => q.eq("runId", run._id))
    .first();
  if (!anyJob) return false;
  for (const status of ["queued", "building", "parked", "failed"] as const) {
    const open = await ctx.db
      .query("setUpJobs")
      .withIndex("by_run_and_status", (q) => q.eq("runId", run._id).eq("status", status))
      .first();
    if (open) return false;
  }
  return true;
}

/** NEO-787: `set_built` once a run has no job left to do. Counts jobs only; never a name. */
async function recordSetBuilt(ctx: MutationCtx, run: Doc<"setUpRuns">): Promise<void> {
  const jobs = await ctx.db
    .query("setUpJobs")
    .withIndex("by_run_and_status", (q) => q.eq("runId", run._id))
    .take(MAX_JOBS_PER_RUN);
  await recordUsageEvent(ctx, {
    event: "set_built",
    props: { mode: run.linking === true ? "link" : "build", jobs: jobs.length },
  });
}

/**
 * Schedules the cache purge when no job of the run is left to do: none queued,
 * building, parked or failed. The cache alone goes (`cacheOnly`): the jobs and
 * the run stay for the Build step's ledger, and leave with the 7-day idle purge.
 */
async function purgeIfRunFinished(
  ctx: MutationCtx,
  run: Doc<"setUpRuns">,
): Promise<boolean> {
  for (const status of ["queued", "building", "parked", "failed"] as const) {
    const open = await ctx.db
      .query("setUpJobs")
      .withIndex("by_run_and_status", (q) => q.eq("runId", run._id).eq("status", status))
      .first();
    if (open) return false;
  }
  await ctx.scheduler.runAfter(0, internal.marketplaceFetchCache.purgeSet, {
    setId: run.setId,
    cacheOnly: true,
  });
  return true;
}

// ---------------------------------------------------------------------------
// eligibility
// ---------------------------------------------------------------------------

/**
 * `eligibility`'s answer without its admin gate: `setUpStatus.forSet` (NEO-940) reports the same
 * three facts beside the rest of a set's Set Up state.
 */
export async function eligibilityOf(
  ctx: QueryCtx,
  setId: Id<"selectorOptions">,
): Promise<{ eligible: boolean; hasRun: boolean; linking: boolean }> {
  const set = await ctx.db.get(setId);
  if (!set || set.level !== "setName") return { eligible: false, hasRun: false, linking: false };
  const run = await runOfSet(ctx, setId);
  const state = await setUpStateOf(ctx, set);
  const linking =
    run === null
      ? state.linking
      : run.linking === true || (state.linking && (await runIsFinished(ctx, run)));
  return { eligible: state.eligible, hasRun: run !== null, linking };
}

export const eligibility = query({
  args: { setId: v.id("selectorOptions") },
  returns: v.object({
    eligible: v.boolean(),
    hasRun: v.boolean(),
    /**
     * NEO-779: the run links the set's own cards instead of building from a checklist, so the
     * wizard skips its Checklist step. True for a run stamped `linking`; for a set with no run, one
     * that would start linking; for a finished run, one that `go` would put back in the queue.
     */
    linking: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await eligibilityOf(ctx, args.setId);
  },
});

// ---------------------------------------------------------------------------
// go
// ---------------------------------------------------------------------------

/**
 * Makes a job for every leaf of the run's set that has none, at most
 * `GO_JOBS_PER_PAGE` of them. Re-running reaches the same end state (leaves
 * with a job are skipped), so the continuation carries no cursor.
 *
 * The leaves, by level and the variant type's kind (the rules
 * `resolveBuildSource` and `getParallelsForBuild` read):
 *   - the Base variant type: a checklist job;
 *   - an insert under a Parallel variant type (a base parallel): a parallel job, except the
 *     insert the operator picked as the source of a set with no Base (NEO-673's
 *     `parallelSourceId`, read by `sourceOfParallelType`): it is built from its checklist, so it
 *     gets a checklist job and its siblings wait on it (NEO-791);
 *   - any other insert: a checklist job;
 *   - a parallel-level row: a parallel job (built from its insert).
 *
 * A Base that does not count (NEO-1138, `baseCountsForParallels`) gets no job: it has nothing to
 * build from, and a queued job would make it count again. `onlyNew` (NEO-1048) also leaves out a
 * leaf that already holds cards, which a build would write over.
 * `leaves` is how many were seen before the walk stopped.
 */
export async function enqueueLeaves(
  ctx: MutationCtx,
  run: Doc<"setUpRuns">,
  now: number,
  /** The most jobs one run may hold; a parameter only so a test can lower it. */
  cap: number = MAX_JOBS_PER_RUN,
  onlyNew: boolean = false,
): Promise<{ created: number; hasMore: boolean; capped: boolean; leaves: number }> {
  const set = await ctx.db.get(run.setId);
  if (!set || set.level !== "setName") return { created: 0, hasMore: false, capped: false, leaves: 0 };

  /**
   * Does this leaf already have a job in this run? One `by_leaf` read per leaf,
   * so the answer never depends on how many jobs the run holds (a bounded list
   * of the run's jobs misses the ones past its bound, and every page then makes
   * them again).
   */
  const hasJob = async (leafId: Id<"selectorOptions">): Promise<boolean> =>
    (await jobOfLeaf(ctx, run, leafId)) !== null;
  /** Jobs the run held when the first one was about to be made (read once, lazily). */
  let held: number | null = null;

  const types = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", set._id))
    .take(MAX_VARIANT_TYPES_PER_SET);
  const position = new Map<Id<"selectorOptions">, number>(
    (set.children ?? []).map((id, i) => [id, i]),
  );
  types.sort(
    (a, b) =>
      (position.get(a._id) ?? Number.MAX_SAFE_INTEGER) -
      (position.get(b._id) ?? Number.MAX_SAFE_INTEGER),
  );

  let created = 0;
  let leaves = 0;
  let hasMore = false;
  let capped = false;
  /** False once the page is full or the run is at its cap: the caller stops walking. */
  const add = async (leaf: Doc<"selectorOptions">, kind: "checklist" | "parallel") => {
    leaves++;
    if (await hasJob(leaf._id)) return true;
    if (onlyNew && (await rowHoldsCards(ctx, leaf))) return true;
    if (held === null) {
      held = (
        await ctx.db
          .query("setUpJobs")
          .withIndex("by_run_and_status", (q) => q.eq("runId", run._id))
          .take(cap)
      ).length;
    }
    // The hard total: past it no page makes a job and none is scheduled.
    if (held + created >= cap) {
      capped = true;
      return false;
    }
    if (created >= GO_JOBS_PER_PAGE) {
      hasMore = true;
      return false;
    }
    await ctx.db.insert("setUpJobs", {
      runId: run._id,
      setId: run.setId,
      leafId: leaf._id,
      kind,
      status: "queued",
      attempts: 0,
      updatedAt: now,
    });
    created++;
    return true;
  };

  for (const type of types) {
    const typeKind = variantTypeKind(type);
    if (typeKind === "base") {
      if (!(await baseCountsForParallels(ctx, type, types))) continue;
      if (!(await add(type, "checklist"))) break;
      continue;
    }
    const inserts = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "insert").eq("parentId", type._id))
      .take(MAX_INSERTS_PER_TYPE);
    let full = false;
    // NEO-791 — a Parallel type of a set with no Base copies from the parallel the operator
    // picked (`sourceOfParallelType`, production's reader); that one is built from its checklist.
    let chosenSourceId: Id<"selectorOptions"> | null = null;
    if (typeKind === "parallel") {
      const found = await sourceOfParallelType(ctx, type);
      if ("source" in found && found.kind === "chosenParallel") chosenSourceId = found.source._id;
    }
    for (const insert of inserts) {
      const insertKind =
        typeKind === "parallel" && insert._id !== chosenSourceId ? "parallel" : "checklist";
      if (!(await add(insert, insertKind))) {
        full = true;
        break;
      }
      const parallels = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "parallel").eq("parentId", insert._id))
        .take(MAX_PARALLELS_PER_INSERT);
      for (const parallel of parallels) {
        if (!(await add(parallel, "parallel"))) {
          full = true;
          break;
        }
      }
      if (full) break;
    }
    if (full) break;
  }
  if (capped) {
    console.warn(`[setUp] run holds ${cap} jobs, the most one set may queue; the rest are not made`);
  }
  return { created, hasMore, capped, leaves };
}

/** The leaf's job in this run, or null. */
async function jobOfLeaf(ctx: QueryCtx, run: Doc<"setUpRuns">, leafId: Id<"selectorOptions">) {
  return ctx.db
    .query("setUpJobs")
    .withIndex("by_leaf", (q) => q.eq("leafId", leafId))
    .filter((q) => q.eq(q.field("runId"), run._id))
    .first();
}

/** Jobs of the run that are not done, by status. */
async function openJobCounts(ctx: QueryCtx, run: Doc<"setUpRuns">) {
  const count = async (status: "queued" | "building" | "parked" | "failed") =>
    (
      await ctx.db
        .query("setUpJobs")
        .withIndex("by_run_and_status", (q) => q.eq("runId", run._id).eq("status", status))
        .take(MAX_JOBS_PER_RUN)
    ).length;
  return {
    queued: await count("queued"),
    building: await count("building"),
    parked: await count("parked"),
    failed: await count("failed"),
  };
}

const hasOpenJob = async (ctx: QueryCtx, run: Doc<"setUpRuns">) =>
  Object.values(await openJobCounts(ctx, run)).some((count) => count > 0);

/**
 * NEO-1048 — a set with no run and no row left to build: it has leaves and every one holds cards.
 * Read before a run is made, so an `onlyNew` go on a built set whose run was purged leaves nothing
 * behind.
 */
async function everyLeafHoldsCards(ctx: QueryCtx, set: Doc<"selectorOptions">): Promise<boolean> {
  const types = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", set._id))
    .take(MAX_VARIANT_TYPES_PER_SET);
  let leaves = 0;
  const built = async (leaf: Doc<"selectorOptions">) => {
    leaves++;
    return rowHoldsCards(ctx, leaf);
  };
  for (const type of types) {
    if (variantTypeKind(type) === "base") {
      if (!(await baseCountsForParallels(ctx, type, types))) continue;
      if (!(await built(type))) return false;
      continue;
    }
    const inserts = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "insert").eq("parentId", type._id))
      .take(MAX_INSERTS_PER_TYPE);
    for (const insert of inserts) {
      if (!(await built(insert))) return false;
      const parallels = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "parallel").eq("parentId", insert._id))
        .take(MAX_PARALLELS_PER_INSERT);
      for (const parallel of parallels) {
        if (!(await built(parallel))) return false;
      }
    }
  }
  return leaves > 0;
}

/**
 * NEO-1138 — the picked source of a Parallel type (NEO-673) is built from its checklist, never
 * copied. A job made for it before the pick is a parallel job that cannot run, and its siblings
 * wait on it for ever. Not yet built: it becomes a checklist job, built already when the row holds
 * cards (a linking run queues it instead, to link them). A skipped row stays skipped.
 */
export async function takeUpChosenSources(
  ctx: MutationCtx,
  run: Doc<"setUpRuns">,
  now: number,
): Promise<void> {
  const types = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", run.setId))
    .take(MAX_VARIANT_TYPES_PER_SET);
  let markedBuilt = false;
  for (const type of types) {
    if (variantTypeKind(type) !== "parallel" || !type.parallelSourceId) continue;
    const found = await sourceOfParallelType(ctx, type);
    if (!("source" in found) || found.kind !== "chosenParallel") continue;
    const job = await jobOfLeaf(ctx, run, found.source._id);
    if (!job || job.kind !== "parallel") continue;
    const shown = displayStatus(job, now);
    if (shown !== "queued" && shown !== "failed") continue;
    const built = run.linking !== true && (await rowHoldsCards(ctx, found.source));
    await ctx.db.patch(job._id, {
      kind: "checklist",
      status: built ? "built" : "queued",
      leaseExpiresAt: undefined,
      failure: undefined,
      note: undefined,
      strandedLaps: undefined,
      clerkWait: undefined,
      updatedAt: now,
    });
    markedBuilt ||= built;
  }
  if (markedBuilt && (await purgeIfRunFinished(ctx, run))) await recordSetBuilt(ctx, run);
}

/** A set whose variant types can be built: at least one, not past the bound, at most one Base. */
async function hasBuildableTypes(ctx: QueryCtx, set: Doc<"selectorOptions">): Promise<boolean> {
  const types = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", set._id))
    .take(MAX_VARIANT_TYPES_PER_SET + 1);
  if (types.length === 0 || types.length > MAX_VARIANT_TYPES_PER_SET) return false;
  const picked = pickBaseVariantType(types);
  return "base" in picked || picked.blockedReason === BLOCKED_NO_BASE;
}

/**
 * The set's run, made when it has none (and touched when it has one): the one
 * place a run starts, shared by `go` and by the Fetch step's first call
 * (`setUpFetch.startRun`), since the fetch cache is written only while a run
 * exists. A set that already has cards and no run is refused unless a marketplace
 * has a part of it left to link (NEO-779); the run it makes is stamped `linking`.
 *
 * A FINISHED run (every job built or skipped) on a set that has cards a marketplace
 * could still link is latched `linking` too (D4) and reported as `rearm`: `go` puts
 * its jobs back in the queue. A run in flight is only touched, as before.
 *
 * `onlyNew` (NEO-1048) never latches `linking` and never re-arms, and may make a run for a set
 * that has cards and nothing to link: its rows never built are still buildable.
 */
export async function ensureRunState(
  ctx: MutationCtx,
  set: Doc<"selectorOptions">,
  userId: string,
  now: number,
  onlyNew: boolean = false,
): Promise<{ run: Doc<"setUpRuns">; rearm: boolean }> {
  const existing = await runOfSet(ctx, set._id);
  if (existing) {
    await touchRunActivity(ctx, existing, now);
    if (onlyNew || !(await runIsFinished(ctx, existing))) return { run: existing, rearm: false };
    const state = await setUpStateOf(ctx, set);
    if (!state.linking) return { run: existing, rearm: false };
    // This door is also the fetch start's and the driver's: nothing here touches the fetch counters.
    if (existing.linking !== true) await ctx.db.patch(existing._id, { linking: true as const });
    return { run: (await ctx.db.get(existing._id))!, rearm: true };
  }
  const state = await setUpStateOf(ctx, set);
  if (!state.eligible && !(onlyNew && (await hasBuildableTypes(ctx, set)))) {
    throw new ConvexError(NOT_A_NEW_SET);
  }
  const runId = await ctx.db.insert("setUpRuns", {
    setId: set._id,
    startedByUserId: userId,
    startedAt: now,
    lastActivityAt: now,
    // NEO-940 (F1): inserted with the tombstone, so a run with neither field is a row written before
    // this deployed. Go / Retry / the fetch start stamp the actor and unset it.
    actorCleared: true as const,
    ...(state.linking && !onlyNew ? { linking: true as const } : {}),
  });
  const run = (await ctx.db.get(runId))!;
  await armIdleCheck(ctx, run);
  // NEO-859 — a new Set Up run on a set with no cards reads its name once for a
  // whole-set team and league (a `linking` run means the set has cards, and so
  // does an `onlyNew` run on a set that is not eligible).
  if (state.eligible && !state.linking) await fillSetTeamFromNameOnce(ctx, set, now);
  return { run, rearm: false };
}

export async function ensureRun(
  ctx: MutationCtx,
  set: Doc<"selectorOptions">,
  userId: string,
  now: number,
): Promise<Doc<"setUpRuns">> {
  const { run } = await ensureRunState(ctx, set, userId, now);
  return run;
}

/**
 * Puts a finished run's jobs back in the queue (D5): every built or skipped job becomes `queued`
 * again, its row kept (Tidy Up All still has its rows). At most `GO_JOBS_PER_PAGE` per call; a job
 * that changed after `rearmedAt` (rebuilt since this re-arm began) is left alone, so a later page
 * never queues the same job twice.
 */
async function requeueFinishedJobs(
  ctx: MutationCtx,
  run: Doc<"setUpRuns">,
  now: number,
  rearmedAt: number,
): Promise<{ hasMore: boolean }> {
  let requeued = 0;
  // NEO-779 (S4) — a next page is asked for only when this one requeued
  // something. A job rebuilt since the re-arm began stays `built` and is read
  // again by every page, so a page that moves nothing would only repeat itself.
  let more = false;
  for (const status of ["built", "skipped"] as const) {
    const room = GO_JOBS_PER_PAGE - requeued;
    if (room <= 0) {
      more = true;
      break;
    }
    const rows = await ctx.db
      .query("setUpJobs")
      .withIndex("by_run_and_status", (q) => q.eq("runId", run._id).eq("status", status))
      .take(room + 1);
    for (const job of rows.slice(0, room)) {
      if (job.updatedAt > rearmedAt) continue;
      await ctx.db.patch(job._id, {
        status: "queued",
        leaseExpiresAt: undefined,
        candidateBatchId: undefined,
        sources: undefined,
        failure: undefined,
        note: undefined,
        strandedLaps: undefined,
        clerkWait: undefined,
        updatedAt: now,
      });
      requeued++;
    }
    if (rows.length > room) more = true;
  }
  return { hasMore: more && requeued > 0 };
}

/**
 * NEO-791 — the set has no Base and one of its Parallel types holds rows but no valid pick
 * (`sourceOfParallelType`, NEO-673's reader: a pick that is gone or sits elsewhere reads as none).
 * A set with a Base never needs one.
 */
async function needsParallelSourcePick(ctx: QueryCtx, set: Doc<"selectorOptions">): Promise<boolean> {
  const types = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", set._id))
    .take(MAX_VARIANT_TYPES_PER_SET);
  for (const type of types) {
    if (variantTypeKind(type) !== "parallel") continue;
    const firstInsert = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "insert").eq("parentId", type._id))
      .first();
    if (!firstInsert) continue;
    const found = await sourceOfParallelType(ctx, type);
    if ("blockedReason" in found && found.blockedReason === BLOCKED_NO_BASE) return true;
  }
  return false;
}

/**
 * Is the run's marketplace fetch still running: its lists or a retry, or a card line not yet
 * answered? A run never asked to fetch has none running.
 */
async function fetchUnderWay(ctx: QueryCtx, run: Doc<"setUpRuns">, now: number): Promise<boolean> {
  if (run.fetchAsks === undefined) return false;
  const driver = fetchDriverStateOf(run);
  if (driver.listsState === "running" || driver.retrying) return true;
  const headers = await ctx.db
    .query("marketplaceFetchCache")
    .withIndex("by_set_side_key", (q) => q.eq("setId", run.setId))
    .take(MAX_STATUS_LINES);
  return headers.some((header) => {
    const status = effectiveStatus(header, now);
    return header.kind === "checklist" && (status === "waiting" || status === "fetching");
  });
}

/**
 * NEO-1176 — the Build step's `fetchSettled`, read off the run: the latest lists ask answered, and
 * on a built run it was asked after the last job finished (`fetchAskedAt`, stamped by each lists ask
 * and by nothing else; the finished run's cache is gone). A run with no job yet has built nothing, so
 * any answered ask counts. A retry or a card line still out is `fetchUnderWay`'s.
 */
async function fetchSettledSinceBuilt(ctx: QueryCtx, run: Doc<"setUpRuns">): Promise<boolean> {
  const fetch = fetchDriverStateOf(run);
  if (fetch.listsState !== "done" || fetch.settledAsk < fetch.asks) return false;
  let builtAt = 0;
  for (const status of ["built", "skipped"] as const) {
    const jobs = await ctx.db
      .query("setUpJobs")
      .withIndex("by_run_and_status", (q) => q.eq("runId", run._id).eq("status", status))
      .take(MAX_JOBS_PER_RUN);
    for (const job of jobs) builtAt = Math.max(builtAt, job.updatedAt);
  }
  return builtAt === 0 || (run.fetchAskedAt ?? 0) > builtAt;
}

/**
 * NEO-1176 — why the set's remaining cards cannot be linked now, or null. The Build step's own
 * gate for "Link remaining cards": a marketplace still has a part of the set to link
 * (`setUpStateOf`), the fetch has settled, a run that was building has finished, and with no job
 * open the fetch was asked after the build (`fetchSettledSinceBuilt`).
 */
async function linkRefusalOf(
  ctx: QueryCtx,
  set: Doc<"selectorOptions">,
  run: Doc<"setUpRuns"> | null,
  now: number,
): Promise<string | null> {
  if (run && (await fetchUnderWay(ctx, run, now))) return FETCH_STILL_RUNNING;
  if (!(await setUpStateOf(ctx, set)).linking) return NOTHING_LEFT_TO_LINK;
  if (!run) return FETCH_BEFORE_LINKING;
  const open = await openJobCounts(ctx, run);
  const needYou = open.parked + open.failed;
  if (run.linking !== true) {
    if (needYou > 0) return stillNeedYou(needYou);
    if (open.queued + open.building > 0) return STILL_BUILDING;
  }
  // A linking run with rows still open keeps its cache; the ask it needs is a finished run's.
  if (needYou + open.queued + open.building === 0 && !(await fetchSettledSinceBuilt(ctx, run))) {
    return FETCH_BEFORE_LINKING;
  }
  return null;
}

export const go = mutation({
  args: {
    setId: v.id("selectorOptions"),
    /**
     * NEO-1048 — build only the rows never built: nothing is requeued, `linking` is not latched,
     * and a row with a job or with cards is left alone. The agent's plain "Build it".
     */
    onlyNew: v.optional(v.boolean()),
    /**
     * NEO-1176 — link the set's remaining cards, as the Build step's "Link remaining cards" and
     * then "Build it" do. Ignored with `onlyNew`.
     */
    linkRemaining: v.optional(v.boolean()),
  },
  returns: v.object({
    /** Absent only with `reason`, on a set that has no run. */
    runId: v.optional(v.id("setUpRuns")),
    /** Jobs made by this call. */
    created: v.number(),
    /** More leaves wait; a scheduled page is already making them. */
    hasMore: v.boolean(),
    /** Nothing was written, and this says why (an `onlyNew` or `linkRemaining` ask only). */
    reason: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const set = await ctx.db.get(args.setId);
    if (!set || set.level !== "setName") throw new ConvexError(NOT_A_NEW_SET);
    const now = Date.now();
    const onlyNew = args.onlyNew === true;
    const existing = await runOfSet(ctx, set._id);
    const refuse = (reason: string) => ({
      ...(existing ? { runId: existing._id } : {}),
      created: 0,
      hasMore: false,
      reason,
    });

    if (args.linkRemaining === true && !onlyNew) {
      const refusal = await linkRefusalOf(ctx, set, existing, now);
      if (refusal) return refuse(refusal);
      // A run with no job yet has built nothing: it links, as a run made now would.
      if (existing && existing.linking !== true) {
        const anyJob = await ctx.db
          .query("setUpJobs")
          .withIndex("by_run_and_status", (q) => q.eq("runId", existing._id))
          .first();
        if (!anyJob) await ctx.db.patch(existing._id, { linking: true as const });
      }
    }

    // NEO-1048: on a set with a run the rows are walked before the run is touched, so a go that
    // finds nothing new writes nothing at all.
    let made =
      onlyNew && existing
        ? await enqueueLeaves(ctx, existing, now, MAX_JOBS_PER_RUN, true)
        : null;
    if (made && made.created === 0 && !made.hasMore && made.leaves > 0 && !(await hasOpenJob(ctx, existing!))) {
      return refuse(EVERY_ROW_BUILT);
    }
    if (onlyNew && !existing && (await everyLeafHoldsCards(ctx, set))) return refuse(EVERY_ROW_BUILT);

    const { run, rearm } = await ensureRunState(ctx, set, userId, now, onlyNew);
    // NEO-940 (B1): Go makes the caller the run's actor, from `requireAdmin`'s own userId. The run
    // moved now: a held parallel is re-checked for the next 10 minutes.
    await stampActor(ctx, run, userId);
    await ctx.db.patch(run._id, { lastMovedAt: now });

    // NEO-791: a set with no Base needs its Parallel type's source picked first
    // (the throw rolls back the run just made).
    if (await needsParallelSourcePick(ctx, set)) throw new ConvexError(PICK_PARALLEL_SOURCE_FIRST);
    // NEO-1138: before any requeue, so only rows not yet built are turned into the source's job.
    await takeUpChosenSources(ctx, run, now);

    const requeue = rearm ? await requeueFinishedJobs(ctx, run, now, now) : { hasMore: false };
    made ??= await enqueueLeaves(ctx, run, now, MAX_JOBS_PER_RUN, onlyNew);
    const { created, hasMore, capped } = made;
    // Refused whole: the page's jobs go with the throw, so a set too big for the
    // queue is never half-queued by this call.
    if (capped) throw new ConvexError(TOO_MANY_JOBS);
    // NEO-791: no leaf to build and no job in the run (the throw rolls back the run just made).
    if (created === 0 && !hasMore && !requeue.hasMore) {
      const anyJob = await ctx.db
        .query("setUpJobs")
        .withIndex("by_run_and_status", (q) => q.eq("runId", run._id))
        .first();
      if (!anyJob) throw new ConvexError(NOTHING_TO_BUILD);
    }
    if (hasMore || requeue.hasMore) {
      await ctx.scheduler.runAfter(0, internal.setUp.continueGo, {
        runId: run._id,
        ...(requeue.hasMore ? { rearmedAt: now } : {}),
        ...(onlyNew ? { onlyNew: true } : {}),
      });
    }
    await schedulePump(ctx, run._id);
    return { runId: run._id, created, hasMore: hasMore || requeue.hasMore };
  },
});

/** Why a queued parallel job's claim is refused for its source (`claim`'s answer for it). */
export type ParallelClaimHold = "waitingOnSource" | "tidyUpFirst" | "lookingUpTeams";

/**
 * The hold `claim` puts on a queued parallel job: its source (`resolveBuildSource`,
 * live) has not been built (`waitingOnSource`), or has a card pink (`tidyUpFirst`) or
 * still waiting on its team lookup (`lookingUpTeams`; NEO-661: pink wins over a lookup,
 * `parallelBuildHold`). Anything but an `ok` source is the build's to refuse with its own
 * sentence, so it is not held here. Only a queued job is held. `claim` calls this; the
 * worklist (`tidyWorklist`) resolves the same source itself and calls `sourceClaimHold`,
 * the half that reads the source, so they cannot disagree.
 */
export async function parallelClaimHold(
  ctx: { db: QueryCtx["db"] },
  job: Doc<"setUpJobs">,
  leaf: Doc<"selectorOptions">,
  now: number,
): Promise<ParallelClaimHold | null> {
  if (job.kind !== "parallel" || displayStatus(job, now) !== "queued") return null;
  const resolved = await resolveBuildSource(ctx, leaf);
  if (resolved.status !== "ok") return null;
  return sourceClaimHold(ctx, resolved.source._id, now);
}

/**
 * What a source leaf holds back from the parallels built from it: its own set-up job not
 * built yet (`waitingOnSource`), else a pink card (`tidyUpFirst`) or one waiting on its
 * team lookup (`lookingUpTeams`) among the first `HOLD_SCAN_CARDS` of its cards. One
 * source's answer is the same for every parallel that copies from it.
 */
export async function sourceClaimHold(
  ctx: { db: QueryCtx["db"] },
  sourceLeafId: Id<"selectorOptions">,
  // Kept for the call shape of the gate above; the answer does not depend on the clock.
  _now: number,
): Promise<ParallelClaimHold | null> {
  const sourceJob = await ctx.db
    .query("setUpJobs")
    .withIndex("by_leaf", (q) => q.eq("leafId", sourceLeafId))
    .first();
  if (sourceJob && sourceJob.status !== "built") return "waitingOnSource";
  let hold: "fix" | "lookup" | null = null;
  const cards = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", sourceLeafId))
    .take(Math.min(HOLD_SCAN_CARDS, MAX_INSERT_CARDS_FOR_BUILD));
  for (const card of cards) {
    const held = parallelBuildHold(card);
    if (held === "fix") return "tidyUpFirst";
    if (held === "lookup") hold = "lookup";
  }
  return hold === "lookup" ? "lookingUpTeams" : null;
}

/** The next page of `go`: the same convergent walk, no identity needed. */
export const continueGo = internalMutation({
  args: {
    runId: v.id("setUpRuns"),
    rearmedAt: v.optional(v.number()),
    /** NEO-1048: the go this page belongs to builds only rows never built. */
    onlyNew: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    const now = Date.now();
    const requeue =
      args.rearmedAt !== undefined
        ? await requeueFinishedJobs(ctx, run, now, args.rearmedAt)
        : { hasMore: false };
    const { created, hasMore } = await enqueueLeaves(
      ctx,
      run,
      now,
      MAX_JOBS_PER_RUN,
      args.onlyNew === true,
    );
    if (hasMore || requeue.hasMore) {
      await ctx.scheduler.runAfter(0, internal.setUp.continueGo, {
        runId: run._id,
        ...(requeue.hasMore ? { rearmedAt: args.rearmedAt } : {}),
        ...(args.onlyNew === true ? { onlyNew: true } : {}),
      });
    }
    // The jobs this page made (or put back in the queue) are the pump's to claim.
    if (created > 0 || args.rearmedAt !== undefined) await schedulePump(ctx, run._id);
    return null;
  },
});

// ---------------------------------------------------------------------------
// claim
// ---------------------------------------------------------------------------

/** What `claim` answers: the job is yours (with the attempt to report with), or why not. */
export type ClaimOutcome =
  | { claimed: true; attempt: number; kind: Doc<"setUpJobs">["kind"]; leafId: Id<"selectorOptions"> }
  | { claimed: false; reason: "gone" | "notQueued" | "throttled" | ParallelClaimHold };

/**
 * `claim`'s body (NEO-940: factored out so the server pump claims through the very same code; the
 * public mutation keeps `requireAdmin` and calls this, unchanged in behaviour). A claim is a status
 * move to `building`, not a "move" of the run: it does not stamp `lastMovedAt`, or a held parallel's
 * claim-then-held cycle would keep its own re-check window open forever.
 */
export async function claimJob(
  ctx: MutationCtx,
  job: Doc<"setUpJobs"> | null,
): Promise<ClaimOutcome> {
  if (!job) return { claimed: false as const, reason: "gone" as const };
  const leaf = await ctx.db.get(job.leafId);
  if (!leaf) return { claimed: false as const, reason: "gone" as const };
  const now = Date.now();
  if (displayStatus(job, now) !== "queued") {
    return { claimed: false as const, reason: "notQueued" as const };
  }

  // The throttle: jobs of this run whose lease is live, this one excluded.
  // Expired-but-unreclaimed rows sit in the same index range, so the whole
  // range is read (one run's building rows are bounded by its leaves), never a
  // prefix that dead claims could fill.
  const building = await ctx.db
    .query("setUpJobs")
    .withIndex("by_run_and_status", (q) => q.eq("runId", job.runId).eq("status", "building"))
    .take(MAX_JOBS_PER_RUN);
  const live = building.filter((b) => b._id !== job._id && displayStatus(b, now) === "building");
  if (
    live.length >= MAX_BUILDING_JOBS ||
    (job.kind === "checklist" &&
      live.filter((b) => b.kind === "checklist").length >= MAX_BUILDING_CHECKLIST_JOBS)
  ) {
    return { claimed: false as const, reason: "throttled" as const };
  }

  const held = await parallelClaimHold(ctx, job, leaf, now);
  if (held) return { claimed: false as const, reason: held };

  const attempt = job.attempts + 1;
  await ctx.db.patch(job._id, {
    status: "building",
    leaseExpiresAt: now + LEASE_MS,
    attempts: attempt,
    failure: undefined,
    note: undefined,
    updatedAt: now,
  });
  const run = await ctx.db.get(job.runId);
  if (run) await touchRunActivity(ctx, run, now);
  return { claimed: true as const, attempt, kind: job.kind, leafId: job.leafId };
}

export const claim = mutation({
  args: { jobId: v.id("setUpJobs") },
  returns: v.union(
    v.object({
      claimed: v.literal(true),
      /** Pass back to `report`: a later claim of the same job makes it stale. */
      attempt: v.number(),
      kind: setUpJobKindValidator,
      leafId: v.id("selectorOptions"),
    }),
    v.object({ claimed: v.literal(false), reason: claimRefusalValidator }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await claimJob(ctx, await ctx.db.get(args.jobId));
  },
});

// ---------------------------------------------------------------------------
// renew
// ---------------------------------------------------------------------------

/**
 * The runner's heartbeat: a big checklist job (fetch, team lookups, the stream
 * wait, a chunked commit) can outlast one lease, and a job whose lease ran out
 * reads as queued and may be claimed again, fetching and committing its leaf a
 * second time. Renewing pushes the lease out by another `LEASE_MS` from now.
 *
 * Only the claim that holds the job renews it: the job must be `building` and
 * `attempt` must be the one `claim` returned. A later claim, a report, a retry
 * or a parked job answers `stale` / `notBuilding` and the runner stops that
 * job's writes. A lease that has run out but was never re-claimed still renews
 * (nobody else holds the job).
 */
/** `renew`'s body, shared with the server worker's heartbeat (a renew never stamps `lastMovedAt`). */
export async function renewJob(
  ctx: MutationCtx,
  job: Doc<"setUpJobs"> | null,
  attempt: number,
): Promise<{ ok: true } | { ok: false; reason: "gone" | "stale" | "notBuilding" }> {
  if (!job) return { ok: false as const, reason: "gone" as const };
  if (job.status !== "building") return { ok: false as const, reason: "notBuilding" as const };
  if (attempt !== job.attempts) return { ok: false as const, reason: "stale" as const };
  const now = Date.now();
  await ctx.db.patch(job._id, { leaseExpiresAt: now + LEASE_MS, updatedAt: now });
  return { ok: true as const };
}

export const renew = mutation({
  args: { jobId: v.id("setUpJobs"), attempt: v.number() },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({ ok: v.literal(false), reason: renewRefusalValidator }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await renewJob(ctx, await ctx.db.get(args.jobId), args.attempt);
  },
});

// ---------------------------------------------------------------------------
// report
// ---------------------------------------------------------------------------

/**
 * `report`'s body (NEO-940: shared with the server executor's internal `settle`, which reports a
 * worker's outcome without going over loopback, so an actor who lost admin can still settle). The
 * public mutation keeps `requireAdmin`. Beyond what the browser's report always did, a report:
 * resets the job's `strandedLaps`, stamps the run's `lastMovedAt` (a `held` outcome does not: it is
 * the job going back, not the run moving, and stamping it would keep the re-check window open for
 * ever) and asks for the pump, which claims whatever this report unblocked; a `held` outcome asks
 * for it `HELD_RETRY_MS` out (production's re-check), and only inside the window.
 */
export async function reportJob(
  ctx: MutationCtx,
  job: Doc<"setUpJobs"> | null,
  attempt: number | undefined,
  outcome: typeof reportOutcomeValidator.type,
  options: { pump?: boolean; batchId?: string; lease?: number } = {},
): Promise<{ ok: true } | { ok: false; reason: "gone" | "stale" | "notBuilding" }> {
  // A validator cannot cap a string or an array, so the cap is here, before
  // anything is read or stored.
  if (
    outcome.kind === "parked" &&
    (outcome.batchId.length > MAX_BATCH_ID_CHARS || outcome.sources.length > MAX_PARKED_SOURCES)
  ) {
    throw new ConvexError(BAD_PARKED_REPORT);
  }
  if (!job) return { ok: false as const, reason: "gone" as const };

  // A building job reports once, from the claim that holds it. A parked job
  // reports again when Match Cards is confirmed (built or failed) or re-run
  // (parked on a fresh batch); it is never "held".
  if (job.status === "building") {
    if (attempt !== undefined && attempt !== job.attempts) {
      return { ok: false as const, reason: "stale" as const };
    }
  } else if (job.status === "parked") {
    // A dead runner's late report must not overwrite the claim that replaced it.
    if (attempt !== undefined && attempt !== job.attempts) {
      return { ok: false as const, reason: "stale" as const };
    }
    if (outcome.kind === "held") return { ok: false as const, reason: "notBuilding" as const };
    // NEO-942: a report bound to a batch (the Match Cards tail's settle) lands only on the batch it was
    // made for. A re-park on a fresh batch keeps the attempt, so the attempt alone cannot tell them apart.
    if (options.batchId !== undefined && options.batchId !== job.candidateBatchId) {
      return { ok: false as const, reason: "stale" as const };
    }
    // NEO-942: a report that carries a confirm lease (the browser's Match Cards Confirm) lands only while that
    // exact lease is still the row's. A lease that lapsed and was taken by another confirm differs, and the
    // report neither settles the row nor clears the other holder's lease (the refusal returns before any patch).
    if (options.lease !== undefined && options.lease !== job.confirmingUntil) {
      return { ok: false as const, reason: "stale" as const };
    }
    // NEO-942: a report bound to neither (a re-run's park, a plain report) must not clear a lease somebody holds
    // right now: the tail's report carries its batch and the browser's confirm its lease, so neither lands here.
    // Refused before any patch; once the lease has lapsed the report lands as it always did.
    if (
      options.lease === undefined &&
      options.batchId === undefined &&
      job.confirmingUntil !== undefined &&
      job.confirmingUntil > Date.now()
    ) {
      return { ok: false as const, reason: "stale" as const };
    }
  } else {
    return { ok: false as const, reason: "notBuilding" as const };
  }

  // A parked job names a staged fetch (Match Cards opens from it, and the stale
  // sweep jumps it). The batch must be a real one for this job's own leaf: an
  // invented id would shield nothing's rows from the sweep and open nothing.
  if (outcome.kind === "parked") {
    const batchId = outcome.batchId;
    const staged = await ctx.db
      .query("checklistCandidates")
      .withIndex("by_batch", (q) => q.eq("batchId", batchId))
      .first();
    if (!staged || staged.selectorOptionId !== job.leafId) {
      throw new ConvexError(BAD_PARKED_REPORT);
    }
  }

  const now = Date.now();
  const cleared = {
    leaseExpiresAt: undefined,
    candidateBatchId: undefined,
    sources: undefined,
    confirmingUntil: undefined,
    confirmingBy: undefined,
    failure: undefined,
    note: undefined,
    strandedLaps: undefined,
    clerkWait: undefined,
    updatedAt: now,
  };
  switch (outcome.kind) {
    case "built":
      await ctx.db.patch(job._id, {
        ...cleared,
        status: "built",
        ...(outcome.note ? { note: boundedNote(outcome.note) } : {}),
      });
      break;
    case "parked":
      await ctx.db.patch(job._id, {
        ...cleared,
        status: "parked",
        candidateBatchId: outcome.batchId,
        sources: outcome.sources,
      });
      break;
    case "held":
      await ctx.db.patch(job._id, { ...cleared, status: "queued" });
      break;
    case "failed":
      await ctx.db.patch(job._id, {
        ...cleared,
        status: "failed",
        failure: outcome.failure.slice(0, MAX_JOB_FAILURE_CHARS),
        ...(outcome.note ? { note: boundedNote(outcome.note) } : {}),
      });
      break;
  }

  const run = await ctx.db.get(job.runId);
  if (run) {
    await touchRunActivity(ctx, run, now);
    if (outcome.kind !== "held") await ctx.db.patch(run._id, { lastMovedAt: now });
    if (outcome.kind === "built" && (await purgeIfRunFinished(ctx, run))) await recordSetBuilt(ctx, run);
    if (options.pump !== false) {
      if (outcome.kind !== "held") await schedulePump(ctx, run._id);
      else if (heldWindowLive(run, now)) await schedulePump(ctx, run._id, HELD_RETRY_MS);
    }
  }
  return { ok: true as const };
}

export const report = mutation({
  args: {
    jobId: v.id("setUpJobs"),
    /** The `attempt` `claim` returned. Absent: any current `building` claim. */
    attempt: v.optional(v.number()),
    outcome: reportOutcomeValidator,
    /**
     * NEO-942: the confirm lease the browser's Match Cards Confirm holds (`matchCards.claimBrowserConfirm`).
     * A parked row's report that carries one lands only while the row still holds exactly that lease.
     */
    lease: v.optional(v.number()),
  },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({ ok: v.literal(false), reason: reportRefusalValidator }),
  ),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const job = await ctx.db.get(args.jobId);
    // NEO-942: a parked row whose confirm lease is live answers a report only to the admin whose run it is, as the
    // lease mutations do (a run with no actor lets any admin in). Another admin's report is refused before the lease
    // is compared, so a lease number in hand settles nothing and says nothing about the row.
    if (
      job?.status === "parked" &&
      job.confirmingUntil !== undefined &&
      job.confirmingUntil > Date.now() &&
      !(await isRunActor(ctx, job._id, userId))
    ) {
      return { ok: false as const, reason: "stale" as const };
    }
    return await reportJob(
      ctx,
      job,
      args.attempt,
      args.outcome,
      args.lease !== undefined ? { lease: args.lease } : {},
    );
  },
});

// ---------------------------------------------------------------------------
// retry
// ---------------------------------------------------------------------------

/** `retry`'s write to one failed job (shared with `retryAll`): back in the queue, its failure gone. */
async function requeueFailedJob(ctx: MutationCtx, jobId: Id<"setUpJobs">, now: number): Promise<void> {
  await ctx.db.patch(jobId, {
    status: "queued",
    failure: undefined,
    note: undefined,
    strandedLaps: undefined,
    clerkWait: undefined,
    updatedAt: now,
  });
}

/** What follows an admin's retry, once: the run's activity, the actor, the run moved, one pump. */
async function markRunRetried(
  ctx: MutationCtx,
  runId: Id<"setUpRuns">,
  userId: string,
  now: number,
): Promise<void> {
  const run = await ctx.db.get(runId);
  if (!run) return;
  await touchRunActivity(ctx, run, now);
  // NEO-940 (B1): Retry makes the caller the run's actor (from `requireAdmin`), and the run moved.
  await stampActor(ctx, run, userId);
  await ctx.db.patch(run._id, { lastMovedAt: now });
  await schedulePump(ctx, run._id);
}

export const retry = mutation({
  args: { jobId: v.id("setUpJobs") },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({ ok: v.literal(false), reason: reportRefusalValidator }),
  ),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const job = await ctx.db.get(args.jobId);
    if (!job) return { ok: false as const, reason: "gone" as const };
    if (job.status !== "failed") return { ok: false as const, reason: "notFailed" as const };
    const now = Date.now();
    await requeueFailedJob(ctx, job._id, now);
    await markRunRetried(ctx, job.runId, userId, now);
    return { ok: true as const };
  },
});

/**
 * One page of `retryAll`: at most `GO_JOBS_PER_PAGE` failed jobs back in the queue. A job written
 * after `askedAt` failed since the press and is left alone, so a later page never retries it twice
 * (`requeueFinishedJobs`' own guard).
 */
async function requeueFailedPage(
  ctx: MutationCtx,
  runId: Id<"setUpRuns">,
  now: number,
  askedAt: number,
): Promise<{ retried: number; hasMore: boolean }> {
  const rows = await ctx.db
    .query("setUpJobs")
    .withIndex("by_run_and_status", (q) => q.eq("runId", runId).eq("status", "failed"))
    .take(GO_JOBS_PER_PAGE + 1);
  let retried = 0;
  for (const job of rows.slice(0, GO_JOBS_PER_PAGE)) {
    if (job.updatedAt > askedAt) continue;
    await requeueFailedJob(ctx, job._id, now);
    retried++;
  }
  return { retried, hasMore: rows.length > GO_JOBS_PER_PAGE && retried > 0 };
}

/**
 * NEO-1115 — the Build step's "Retry all": every failed job of the set's run, each as `retry` puts
 * it back. No other job is touched. With nothing failed it writes nothing.
 */
export const retryAll = mutation({
  args: { setId: v.id("selectorOptions") },
  returns: v.object({
    /** Jobs put back by this call. */
    retried: v.number(),
    /** More failed jobs wait; a scheduled page is already putting them back. */
    hasMore: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const run = await runOfSet(ctx, args.setId);
    if (!run) return { retried: 0, hasMore: false };
    const now = Date.now();
    const page = await requeueFailedPage(ctx, run._id, now, now);
    if (page.retried === 0) return page;
    await markRunRetried(ctx, run._id, userId, now);
    if (page.hasMore) {
      await ctx.scheduler.runAfter(0, internal.setUp.continueRetryAll, { runId: run._id, askedAt: now });
    }
    return page;
  },
});

/** The next page of `retryAll`. No identity needed: the first page made the caller the actor. */
export const continueRetryAll = internalMutation({
  args: { runId: v.id("setUpRuns"), askedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    const page = await requeueFailedPage(ctx, run._id, Date.now(), args.askedAt);
    if (page.hasMore) await ctx.scheduler.runAfter(0, internal.setUp.continueRetryAll, args);
    if (page.retried > 0) await schedulePump(ctx, run._id);
    return null;
  },
});

// ---------------------------------------------------------------------------
// skip
// ---------------------------------------------------------------------------

/**
 * NEO-681 (Jason, 2026-11-28): "a pink Skip button next to Try Again that would
 * let us click down and close out and that variant just doesn't get built. The
 * user could latter go in and sync/build that set using the single variant
 * builder but it would be ignored from this full set builder."
 *
 * A failed job becomes `skipped`: never claimed again, counted as finished by
 * the Build step. Its leaf is left as it is (not built, not deleted). A
 * parallel job whose source (`resolveBuildSource`, live) is a skipped leaf
 * cannot build without it, so it is skipped with it, down the chain, in the
 * same mutation. Only queued or failed parallels are set aside: a built one
 * stays built, and one that is building or parked is mid-build.
 */
export const skip = mutation({
  args: { jobId: v.id("setUpJobs") },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({ ok: v.literal(false), reason: reportRefusalValidator }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const job = await ctx.db.get(args.jobId);
    if (!job) return { ok: false as const, reason: "gone" as const };
    if (job.status !== "failed") return { ok: false as const, reason: "notFailed" as const };
    const now = Date.now();
    const settle = {
      status: "skipped" as const,
      failure: undefined,
      leaseExpiresAt: undefined,
      strandedLaps: undefined,
      clerkWait: undefined,
      updatedAt: now,
    };
    await ctx.db.patch(job._id, settle);

    // The parallels that cannot build without a skipped leaf, transitively.
    const skippedLeaves = new Set<Id<"selectorOptions">>([job.leafId]);
    const waiting: Doc<"setUpJobs">[] = [];
    for (const status of ["queued", "failed"] as const) {
      waiting.push(
        ...(await ctx.db
          .query("setUpJobs")
          .withIndex("by_run_and_status", (q) => q.eq("runId", job.runId).eq("status", status))
          .take(MAX_JOBS_PER_RUN)),
      );
    }
    const sourceOf = new Map<Id<"setUpJobs">, Id<"selectorOptions"> | null>();
    for (const candidate of waiting) {
      if (candidate.kind !== "parallel") continue;
      const leaf = await ctx.db.get(candidate.leafId);
      const resolved = leaf ? await resolveBuildSource(ctx, leaf) : null;
      sourceOf.set(candidate._id, resolved && resolved.status === "ok" ? resolved.source._id : null);
    }
    let grew = true;
    while (grew) {
      grew = false;
      for (const candidate of waiting) {
        const source = sourceOf.get(candidate._id);
        if (!source || !skippedLeaves.has(source) || skippedLeaves.has(candidate.leafId)) continue;
        await ctx.db.patch(candidate._id, settle);
        skippedLeaves.add(candidate.leafId);
        grew = true;
      }
    }

    const run = await ctx.db.get(job.runId);
    if (run) {
      await touchRunActivity(ctx, run, now);
      await ctx.db.patch(run._id, { lastMovedAt: now });
      if (await purgeIfRunFinished(ctx, run)) await recordSetBuilt(ctx, run);
      await schedulePump(ctx, run._id);
    }
    return { ok: true as const };
  },
});

// jobs
// ---------------------------------------------------------------------------

/** One of the run's jobs as the ledger and the pump read it: the stored job, its live row, in build order. */
export type OrderedJob = { job: Doc<"setUpJobs">; row: typeof jobRowValidator.type };

/**
 * The run's jobs in build order: the Base, then inserts in their column order, then parallels (a
 * variant type's base parallels, then each insert's, in column order). Names, levels and sources are
 * live; a row whose leaf is gone is left out. At most `MAX_JOB_ROWS` rows: open work first, built rows
 * after. `jobs` returns the rows; the server pump (`setUpExecutor.pump`) walks the same order.
 */
export async function orderedJobsOf(
  ctx: QueryCtx,
  run: Doc<"setUpRuns">,
  setId: Id<"selectorOptions">,
  now: number,
): Promise<OrderedJob[]> {
  const stored: Doc<"setUpJobs">[] = [];
  for (const status of ["building", "parked", "failed", "queued", "built", "skipped"] as const) {
    const room = MAX_JOB_ROWS - stored.length;
    if (room <= 0) break;
    stored.push(
      ...(await ctx.db
        .query("setUpJobs")
        .withIndex("by_run_and_status", (q) => q.eq("runId", run._id).eq("status", status))
        .take(room)),
    );
  }
  if (stored.length >= MAX_JOB_ROWS) {
    console.warn(`[setUp.jobs] run holds ${MAX_JOB_ROWS}+ jobs; the ledger shows the first ${MAX_JOB_ROWS}`);
  }
  const set = await ctx.db.get(setId);

  const docs = new Map<Id<"selectorOptions">, Doc<"selectorOptions"> | null>();
  const read = async (id: Id<"selectorOptions">) => {
    if (!docs.has(id)) docs.set(id, await ctx.db.get(id));
    return docs.get(id) ?? null;
  };
  const indexIn = (parent: Doc<"selectorOptions"> | null, id: Id<"selectorOptions">) => {
    const at = (parent?.children ?? []).indexOf(id);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };

  const rows: Array<{ job: Doc<"setUpJobs">; row: typeof jobRowValidator.type; rank: number[]; created: number }> = [];
  for (const job of stored) {
    const leaf = await read(job.leafId);
    if (!leaf) continue;
    if (leaf.level !== "variantType" && leaf.level !== "insert" && leaf.level !== "parallel") continue;

    let sourceLeafId: Id<"selectorOptions"> | undefined;
    if (job.kind === "parallel") {
      const resolved = await resolveBuildSource(ctx, leaf);
      if (resolved.status === "ok") sourceLeafId = resolved.source._id;
    }

    // Rank: group (Base, checklist rows, parallels), the variant type's place
    // in the set, the insert's place in its type, the parallel's in its insert.
    let typeRow: Doc<"selectorOptions"> | null = null;
    let insertIndex = 0;
    let parallelIndex = 0;
    if (leaf.level === "variantType") {
      typeRow = leaf;
    } else if (leaf.level === "insert") {
      typeRow = leaf.parentId ? await read(leaf.parentId) : null;
      insertIndex = indexIn(typeRow, leaf._id);
    } else {
      const insert = leaf.parentId ? await read(leaf.parentId) : null;
      typeRow = insert?.parentId ? await read(insert.parentId) : null;
      insertIndex = insert ? indexIn(typeRow, insert._id) : Number.MAX_SAFE_INTEGER;
      parallelIndex = 1 + indexIn(insert, leaf._id);
    }
    const group = leaf.level === "variantType" ? 0 : job.kind === "checklist" ? 1 : 2;
    const typeIndex = typeRow ? indexIn(set, typeRow._id) : Number.MAX_SAFE_INTEGER;

    rows.push({
      job,
      rank: [group, typeIndex, insertIndex, parallelIndex],
      created: job._creationTime,
      row: {
        jobId: job._id,
        leafId: leaf._id,
        name: leaf.value,
        level: leaf.level,
        ...(leaf.parentId ? { parentId: leaf.parentId } : {}),
        kind: job.kind,
        ...(sourceLeafId ? { sourceLeafId } : {}),
        status: displayStatus(job, now),
        ...(job.failure !== undefined ? { failure: job.failure } : {}),
        ...(job.note?.check !== undefined ? { check: job.note.check } : {}),
        ...(job.candidateBatchId !== undefined ? { candidateBatchId: job.candidateBatchId } : {}),
        ...(job.sources !== undefined ? { sources: job.sources } : {}),
        ...(job.status === "parked" && job.confirmingUntil !== undefined && job.confirmingUntil > now
          ? { confirming: job.confirmingBy === "browser" ? ("browser" as const) : ("agent" as const) }
          : {}),
        attempts: job.attempts,
      },
    });
  }
  rows.sort((a, b) => {
    for (let i = 0; i < a.rank.length; i++) {
      if (a.rank[i] !== b.rank[i]) return a.rank[i] - b.rank[i];
    }
    return a.created - b.created;
  });
  return rows.map(({ job, row }) => ({ job, row }));
}

/**
 * The run's rows in build order (`orderedJobsOf`): names, levels and sources live, a row whose leaf
 * is gone left out.
 */
export const jobs = query({
  args: { setId: v.id("selectorOptions") },
  returns: v.array(jobRowValidator),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const run = await runOfSet(ctx, args.setId);
    if (!run) return [];
    const isActor = effectiveActorOf(run) === userId;
    return (await orderedJobsOf(ctx, run, args.setId, Date.now())).map(({ row }) =>
      isActor && row.confirming === "browser" ? { ...row, heldByYou: true as const } : row,
    );
  },
});

/**
 * NEO-940 — the Build step opened (or a source stopped holding a parallel back, or an agent answered
 * a Match Cards question): ask the pump to look again. Idempotent. It never stamps the actor, so
 * opening a page can never switch whose identity the builds run as, and it does nothing for a run
 * with no jobs or whose actor was cleared (nobody to act as). It restarts the held-parallel re-check
 * window: the run counts as moved.
 */
export const kick = mutation({
  args: { setId: v.id("selectorOptions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const run = await runOfSet(ctx, args.setId);
    if (!run) return null;
    if (effectiveActorOf(run) === null) return null;
    const anyJob = await ctx.db
      .query("setUpJobs")
      .withIndex("by_run_and_status", (q) => q.eq("runId", run._id))
      .first();
    if (!anyJob) return null;
    await ctx.db.patch(run._id, { lastMovedAt: Date.now() });
    await schedulePump(ctx, run._id);
    return null;
  },
});

// ---------------------------------------------------------------------------
// Row deletion
// ---------------------------------------------------------------------------

/**
 * The Set Up state that goes WITH a deleted selector row, in the same
 * transaction (`deleteSelectorOption`, beside the published-checklist sweep).
 *
 *   - a leaf (Base, insert, parallel): its job goes; if that was the run's last
 *     open job the cache is purged, as when the last job is built;
 *   - a set row: its jobs and run go (the run's idle check cancelled) and the
 *     cache is purged. A set is only deletable once its leaves are, so its jobs
 *     are already gone; past `cap` jobs the run stays for the purge to finish.
 */
export async function sweepSetUpStateForDeletedRow(
  ctx: MutationCtx,
  row: Doc<"selectorOptions">,
  cap: number,
): Promise<void> {
  if (row.level === "variantType" || row.level === "insert" || row.level === "parallel") {
    const own = await ctx.db
      .query("setUpJobs")
      .withIndex("by_leaf", (q) => q.eq("leafId", row._id))
      .take(cap);
    for (const job of own) {
      await ctx.db.delete(job._id);
      const run = await ctx.db.get(job.runId);
      if (run) await purgeIfRunFinished(ctx, run);
    }
    return;
  }
  if (row.level !== "setName") return;
  const run = await ctx.db
    .query("setUpRuns")
    .withIndex("by_set", (q) => q.eq("setId", row._id))
    .first();
  if (!run) return;
  const left = await ctx.db
    .query("setUpJobs")
    .withIndex("by_run_and_status", (q) => q.eq("runId", run._id))
    .take(cap + 1);
  for (const job of left.slice(0, cap)) await ctx.db.delete(job._id);
  if (left.length <= cap) {
    if (run.purgeCheckId) await ctx.scheduler.cancel(run.purgeCheckId);
    await ctx.db.delete(run._id);
  }
  await ctx.scheduler.runAfter(0, internal.marketplaceFetchCache.purgeSet, { setId: row._id });
}
