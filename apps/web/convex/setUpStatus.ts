/**
 * NEO-940 — one read of where a set stands in Set Up, for the MCP's `set_setup` (the web wizard keeps
 * its own subscriptions; they are not replaced). A plain status, never a run or a job document:
 *
 *   - `eligible` / `hasRun` / `linking`  `setUp.eligibility`'s answer (the same function);
 *   - `paused`                           the executor's kill switch is on: queued jobs wait and nothing
 *                                        builds until it is lifted;
 *   - `facts`                            what the wizard's own steps read off the set's rows: its
 *                                        title, which variant types it has, whether the Base is mapped
 *                                        (`lib/setUpFacts`, the wizard's own rule);
 *   - `parallelSource`                  a set with no Base builds its Parallel type from one of that
 *                                        type's own parallels the admin picks: null when the set has a
 *                                        Base that counts (`baseCountsForParallels`) or no Parallel
 *                                        type rows, else whether a pick is owed
 *                                        (`pickOwed`, the Build step's `pickNeeded` and `setUp.go`'s
 *                                        refusal), the Parallel type's NB id, the current pick and, while
 *                                        one is owed, the parallels it can be (NB id and name, in the
 *                                        picker's order; `parallelSourcePickOf`);
 *   - `checklistStored`                  a ready published checklist exists;
 *   - `checklistSourceKind`              where that checklist came from (NEO-941): `upload` (a file the
 *                                        admin picked), `link` (the server read it from a link) or
 *                                        `agentText` (an agent pasted its text). Absent when no checklist
 *                                        is stored; a header with no stamp (made before the field) is an
 *                                        `upload`. Read-only status for the agent (J3: it "must be aware of
 *                                        the status" of a checklist when it conflicts with BSC/SportLots);
 *   - `checklistSectionCount` / `checklistCardCount`  how many sections and cards the stored checklist
 *                                        holds (NEO-941; absent when none is stored), so an agent can
 *                                        check a checklist it sent in pieces against its source;
 *   - `checklistUpload`                  the caller's own unfinished agent upload, a checklist sent in
 *                                        pieces that the last piece has not finished: the sections and
 *                                        cards received so far (absent when none is open);
 *   - `fetch`                            the fetch driver's state (`fetchDriverStateOf`) and the fetch
 *                                        ledger's lines (side, kind, status, label, counts);
 *   - `fetch.notices`                    NEO-1176, what a Fetch left for the admin, read off the
 *                                        columns' `done` sync notices: the variant types a marketplace
 *                                        link was taken off because it no longer returns them, and, per
 *                                        type, the names two or more of its lists share, which were not
 *                                        stored. Names only: the stored notices hold marketplace ids;
 *   - `jobs`                             counts by status (an expired lease reads as queued) and the
 *                                        rows that need someone: failed, parked and building, with the
 *                                        failure sentence (a failed row may also carry `check` and
 *                                        `leftOff`, NEO-1107). `notes` (NEO-1107) are the built rows that have
 *                                        something to say: `check` (someone can act on it) and `leftOff`
 *                                        (parent cards the parallel doesn't hold), at most `MAX_LISTED_JOBS`
 *                                        (`notesTruncated`). `leftOff` is for the report at the end, so
 *                                        on either kind of row it is sent only once no row is queued or
 *                                        building.
 *
 * `compact` (NEO-1006) is the poll's form: `fetch.lines` holds only the lines still waiting, fetching
 * or failed, and `fetch.lineCounts` counts every line read by status. Everything else is the same.
 *
 * What it never returns, by construction (each field is named, nothing is spread): a marketplace id
 * (a fetch line's `platformValue`, a job's candidate batch), the run's actor, the actor's Clerk session or
 * `startedByUserId`. Every public function gates on `requireAdmin`.
 */

import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { MAX_STATUS_LINES, effectiveStatus } from "./marketplaceFetchCache";
import { pausedPlatforms } from "./marketplacePause";
import { parallelSourcePickOf } from "./parallelChecklistBuild";
import { readSelectorOptionRows } from "./selectorOptions";
import { MAX_JOBS_PER_RUN, displayStatus, eligibilityOf, runOfSet } from "./setUp";
import { fetchLineFailureKindValidator } from "./lib/marketplaceFetchFailure";
import { executorPaused, fetchDriverStateOf } from "./lib/setUpRunState";
import { baseIsMapped, setUpTitle, variantTypeOfKind } from "./lib/setUpFacts";
import { ownAgentUploadForSet, readyChecklistForSet } from "./lib/publishedChecklistSections";
import {
  fetchCacheKindValidator,
  fetchCacheSideValidator,
  fetchCacheStatusValidator,
  publishedChecklistSourceKindValidator,
  setUpFetchSourceValidator,
  setUpJobKindValidator,
  setUpJobStatusValidator,
} from "./schema";

/** Most open rows (failed, parked, building) listed; `openTruncated` says when there were more. */
export const MAX_LISTED_JOBS = 100;

const JOB_STATUSES = ["queued", "building", "parked", "failed", "built", "skipped"] as const;

const driverStateValidator = v.object({
  listsState: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
  asks: v.number(),
  settledAsk: v.number(),
  askAgain: v.boolean(),
  retrying: v.boolean(),
});

const fetchLineValidator = v.object({
  side: fetchCacheSideValidator,
  kind: fetchCacheKindValidator,
  status: fetchCacheStatusValidator,
  failureKind: v.optional(fetchLineFailureKindValidator),
  label: v.optional(v.string()),
  rowCount: v.optional(v.number()),
  nonVariationCount: v.optional(v.number()),
});

const noticesValidator = v.object({
  /** Variant types a marketplace link was removed from (at most the stored notice's 50). */
  removedLinks: v.array(v.object({ type: v.string(), side: fetchCacheSideValidator })),
  removedLinksTotal: v.number(),
  /** Per variant type, the names its lists share on a marketplace (`total` is the true count). */
  sameNameLists: v.array(v.object({ type: v.string(), names: v.array(v.string()), total: v.number() })),
});

const lineCountsValidator = v.object({
  waiting: v.number(),
  fetching: v.number(),
  ok: v.number(),
  failed: v.number(),
});

/** The set's `done` sync notices, names only: the variant-type column's and each type's list column's. */
async function noticesOf(
  ctx: QueryCtx,
  setId: Id<"selectorOptions">,
  types: ReadonlyArray<Pick<Doc<"selectorOptions">, "_id" | "value">>,
) {
  const noticeOn = async (level: "variantType" | "insert", parentId: Id<"selectorOptions">) => {
    const row = await ctx.db
      .query("selectorSyncStatus")
      .withIndex("by_level_and_parent", (q) => q.eq("level", level).eq("parentId", parentId))
      .first();
    return row?.status === "done" ? row : null;
  };
  const column = await noticeOn("variantType", setId);
  const removedLinks = (column?.unlinked ?? []).map((entry) => ({ type: entry.value, side: entry.side }));
  const sameNameLists: Array<{ type: string; names: string[]; total: number }> = [];
  for (const type of types) {
    const lists = await noticeOn("insert", type._id);
    const names = (lists?.twinsLeft ?? []).map((entry) => entry.name);
    if (names.length > 0) {
      sameNameLists.push({ type: type.value, names, total: lists?.twinsLeftTotal ?? names.length });
    }
  }
  return {
    removedLinks,
    removedLinksTotal: column?.unlinkedTotal ?? removedLinks.length,
    sameNameLists,
  };
}

const openJobValidator = v.object({
  jobId: v.id("setUpJobs"),
  name: v.string(),
  level: v.union(v.literal("variantType"), v.literal("insert"), v.literal("parallel")),
  kind: setUpJobKindValidator,
  status: setUpJobStatusValidator,
  failure: v.optional(v.string()),
  /** NEO-1107: a failed row that wrote no card: the marketplace cards it couldn't place. */
  check: v.optional(v.string()),
  /** NEO-1107: and the parent cards it doesn't hold. Sent only once no row is queued or building. */
  leftOff: v.optional(v.string()),
  sources: v.optional(v.array(setUpFetchSourceValidator)),
  /** NEO-942: a parked row whose Match Cards confirm is running: do not confirm it again, poll. */
  confirming: v.optional(v.literal(true)),
  attempts: v.number(),
});

const jobNoteValidator = v.object({
  jobId: v.id("setUpJobs"),
  name: v.string(),
  check: v.optional(v.string()),
  leftOff: v.optional(v.string()),
});

const parallelChoiceValidator = v.object({ id: v.id("selectorOptions"), name: v.string() });

const countsValidator = v.object({
  queued: v.number(),
  building: v.number(),
  parked: v.number(),
  failed: v.number(),
  built: v.number(),
  skipped: v.number(),
});

/** The year row's value above the set ("2026"), or null. The wizard reads it off the ancestor chain. */
async function yearValueOf(
  ctx: { db: { get: (id: Id<"selectorOptions">) => Promise<Doc<"selectorOptions"> | null> } },
  set: Doc<"selectorOptions">,
): Promise<string | null> {
  let cursor = set.parentId;
  for (let depth = 0; cursor && depth < 16; depth++) {
    const node = await ctx.db.get(cursor);
    if (!node) return null;
    if (node.level === "year") return node.value;
    cursor = node.parentId;
  }
  return null;
}

export const forSet = query({
  args: {
    setId: v.id("selectorOptions"),
    /** NEO-1006: settled fetch lines are counted, not listed. */
    compact: v.optional(v.boolean()),
  },
  returns: v.union(
    v.null(),
    v.object({
      eligible: v.boolean(),
      hasRun: v.boolean(),
      linking: v.boolean(),
      paused: v.boolean(),
      title: v.string(),
      facts: v.object({
        setName: v.string(),
        year: v.union(v.string(), v.null()),
        hasBase: v.boolean(),
        hasInsertType: v.boolean(),
        hasParallelType: v.boolean(),
        baseMapped: v.boolean(),
      }),
      parallelSource: v.union(
        v.null(),
        v.object({
          parallelTypeId: v.id("selectorOptions"),
          pickOwed: v.boolean(),
          source: v.union(v.null(), parallelChoiceValidator),
          options: v.array(parallelChoiceValidator),
        }),
      ),
      checklistStored: v.boolean(),
      checklistSourceKind: v.optional(publishedChecklistSourceKindValidator),
      checklistSectionCount: v.optional(v.number()),
      checklistCardCount: v.optional(v.number()),
      checklistUpload: v.optional(v.object({ sectionCount: v.number(), cardCount: v.number() })),
      fetch: v.object({
        driver: driverStateValidator,
        lines: v.array(fetchLineValidator),
        linesTruncated: v.boolean(),
        /** `compact` only. */
        lineCounts: v.optional(lineCountsValidator),
        notices: noticesValidator,
      }),
      jobs: v.object({
        counts: countsValidator,
        open: v.array(openJobValidator),
        openTruncated: v.boolean(),
        notes: v.array(jobNoteValidator),
        notesTruncated: v.boolean(),
      }),
    }),
  ),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const set = await ctx.db.get(args.setId);
    // Not a set (gone, or another level's row): there is nothing to set up.
    if (!set || set.level !== "setName") return null;
    const now = Date.now();
    const eligibility = await eligibilityOf(ctx, args.setId);
    const run = await runOfSet(ctx, args.setId);

    const types = await readSelectorOptionRows(ctx, { level: "variantType", parentId: args.setId });
    const base = variantTypeOfKind(types, "base");
    const year = await yearValueOf(ctx, set);
    const facts = {
      setName: set.value,
      year,
      hasBase: base !== undefined,
      hasInsertType: variantTypeOfKind(types, "insert") !== undefined,
      hasParallelType: variantTypeOfKind(types, "parallel") !== undefined,
      baseMapped: baseIsMapped(base, [...pausedPlatforms()]),
    };

    // The Build step's picker, read the way it reads it (`getParallelsForBuild`): only a set with no Base.
    const parallelType = variantTypeOfKind(types, "parallel");
    const pick = parallelType ? await parallelSourcePickOf(ctx, parallelType) : undefined;
    const parallelSource =
      parallelType && pick?.pickable
        ? {
            parallelTypeId: parallelType._id,
            pickOwed: pick.pickOwed,
            source: pick.source ? { id: pick.source._id, name: pick.source.value } : null,
            options: pick.options.map((row) => ({ id: row._id, name: row.value })),
          }
        : null;

    const readyChecklist = await readyChecklistForSet(ctx.db, args.setId);
    const checklistStored = readyChecklist !== null;
    // NEO-941: the caller's own unfinished agent upload (a checklist sent in pieces), as `ownAgentUpload` finds it.
    const openUpload = await ownAgentUploadForSet(ctx.db, args.setId, userId);

    const headers = await ctx.db
      .query("marketplaceFetchCache")
      .withIndex("by_set_side_key", (q) => q.eq("setId", args.setId))
      .take(MAX_STATUS_LINES + 1);
    const lines = headers.slice(0, MAX_STATUS_LINES).map((header) => ({
      side: header.side,
      kind: header.kind,
      status: effectiveStatus(header, now),
      ...(header.failureKind ? { failureKind: header.failureKind } : {}),
      ...(header.label !== undefined ? { label: header.label } : {}),
      ...(header.rowCount !== undefined ? { rowCount: header.rowCount } : {}),
      ...(header.nonVariationCount !== undefined ? { nonVariationCount: header.nonVariationCount } : {}),
    }));

    const lineCounts = { waiting: 0, fetching: 0, ok: 0, failed: 0 };
    for (const line of lines) lineCounts[line.status]++;

    const counts = { queued: 0, building: 0, parked: 0, failed: 0, built: 0, skipped: 0 };
    const needing: Array<{ job: Doc<"setUpJobs">; status: Doc<"setUpJobs">["status"] }> = [];
    const noted: Doc<"setUpJobs">[] = [];
    if (run) {
      for (const status of JOB_STATUSES) {
        const stored = await ctx.db
          .query("setUpJobs")
          .withIndex("by_run_and_status", (q) => q.eq("runId", run._id).eq("status", status))
          .take(MAX_JOBS_PER_RUN);
        for (const job of stored) {
          const shown = displayStatus(job, now);
          counts[shown]++;
          if (shown === "built" && job.note) noted.push(job);
          if (shown === "failed" || shown === "parked" || shown === "building") {
            needing.push({ job, status: shown });
          }
        }
      }
    }
    const rank = { failed: 0, parked: 1, building: 2 } as const;
    needing.sort(
      (a, b) =>
        rank[a.status as keyof typeof rank] - rank[b.status as keyof typeof rank] ||
        a.job._creationTime - b.job._creationTime,
    );
    // NEO-1107: the poll stays small while a build runs. `leftOff` is for the report at the end, so it
    // waits until no row is queued or building; `check` is always sent.
    const settled = counts.queued === 0 && counts.building === 0;
    const open = [];
    for (const { job, status } of needing.slice(0, MAX_LISTED_JOBS)) {
      const leaf = await ctx.db.get(job.leafId);
      // A job whose leaf is gone is left out, as `setUp.jobs` leaves it out.
      if (!leaf) continue;
      if (leaf.level !== "variantType" && leaf.level !== "insert" && leaf.level !== "parallel") continue;
      open.push({
        jobId: job._id,
        name: leaf.value,
        level: leaf.level,
        kind: job.kind,
        status,
        ...(job.failure !== undefined ? { failure: job.failure } : {}),
        ...(job.note?.check !== undefined ? { check: job.note.check } : {}),
        ...(settled && job.note?.leftOff !== undefined ? { leftOff: job.note.leftOff } : {}),
        ...(status === "parked" && job.sources !== undefined ? { sources: job.sources } : {}),
        ...(status === "parked" && job.confirmingUntil !== undefined && job.confirmingUntil > now
          ? { confirming: true as const }
          : {}),
        attempts: job.attempts,
      });
    }

    const said = noted.filter((job) => job.note?.check !== undefined || (settled && job.note?.leftOff !== undefined));
    said.sort((a, b) => a._creationTime - b._creationTime);
    const notes = [];
    for (const job of said.slice(0, MAX_LISTED_JOBS)) {
      const leaf = await ctx.db.get(job.leafId);
      if (!leaf) continue;
      const { check, leftOff } = job.note!;
      notes.push({
        jobId: job._id,
        name: leaf.value,
        ...(check !== undefined ? { check } : {}),
        ...(settled && leftOff !== undefined ? { leftOff } : {}),
      });
    }

    return {
      eligible: eligibility.eligible,
      hasRun: eligibility.hasRun,
      linking: eligibility.linking,
      paused: executorPaused(),
      title: setUpTitle(year, set.value),
      facts,
      parallelSource,
      checklistStored,
      ...(readyChecklist ? { checklistSourceKind: readyChecklist.sourceKind ?? ("upload" as const) } : {}),
      ...(readyChecklist
        ? { checklistSectionCount: readyChecklist.sectionCount, checklistCardCount: readyChecklist.rowCount }
        : {}),
      ...(openUpload
        ? { checklistUpload: { sectionCount: openUpload.sectionCount, cardCount: openUpload.rowCount } }
        : {}),
      fetch: {
        driver: fetchDriverStateOf(run ?? {}),
        lines: args.compact ? lines.filter((line) => line.status !== "ok") : lines,
        linesTruncated: headers.length > MAX_STATUS_LINES,
        ...(args.compact ? { lineCounts } : {}),
        notices: await noticesOf(ctx, args.setId, types),
      },
      jobs: {
        counts,
        open,
        openTruncated: needing.length > MAX_LISTED_JOBS,
        notes,
        notesTruncated: said.length > MAX_LISTED_JOBS,
      },
    };
  },
});
