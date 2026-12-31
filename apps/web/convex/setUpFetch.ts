/**
 * NEO-681 — the Set Up wizard's Fetch step, server half.
 *
 * Jason: "fetch from BSC exactly once", and SportLots the same ("yes
 * absolutely"). The step has two calls, both run as the admin whose wizard is
 * open (every marketplace token read is bound to the caller's identity, so no
 * scheduled function can do this):
 *
 *   fetchOptions  asks BSC for the set's variant types again while Inserts or
 *                 Parallels are missing or have no BSC link (NEO-1076), then
 *                 asks for the lists under every variant type but the Base
 *                 (through the cached `fetchRawOptions` path), and writes one
 *                 LABELLED line per request that will be made: one per option
 *                 per side, and the Base's own once it is mapped. A line is a
 *                 `waiting` header of the fetch cache; no card list is fetched
 *                 yet. A variant type that is not Base, Insert or Parallel
 *                 (Mail-In, Promo, ...) is BSC's alone (NEO-1104): no SportLots
 *                 lines, and its lists are stored here when it has none, since
 *                 no Reconcile step saves them. A list BSC also answers under
 *                 Insert or Parallel belongs there, and these types' lines come
 *                 last, after the Base's.
 *   fetchLine     fetches ONE line's request through the adapter's cache seam,
 *                 so it is asked once and every later step (the Reconcile Base
 *                 check, the build, Match Cards) is served from the cache. A
 *                 failed line is re-fetched by calling it again (Retry).
 *
 * The wizard's Map Base step starts the Base's fetch by calling `fetchOptions`
 * again (the lists are cached, so it asks nothing new, and it now writes the
 * Base's lines) and then `fetchLine` on each. Nothing here is a new
 * marketplace request shape: a line's request is the one `fetchCardChecklist`
 * and `buildParallelChecklist` send for the row it becomes
 * (`bscLineFilters`, pinned by `bscCacheKeyEquality.test.ts`).
 *
 * The cache is marketplace INPUT only (invariant 2a): no line, count or label
 * here is NB data (the rows the variant-type sync and a BSC-only type's lists
 * write are, and they go through the production stores), and
 * `marketplaceFetchCache.statusForSet` is the only thing a client reads. The
 * cache is written only while the set has a run
 * (`ensureRun`); a set with cards and no run is refused like `go` refuses it,
 * unless a marketplace still has a part of it to link (NEO-779): then the run is
 * a linking run and the lines are the same ones, read for the set's own cards
 * (the Checklist step is skipped; the cache is still marketplace INPUT only).
 */

import { ConvexError, v } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { bscCallDomainFor } from "./bscCallGate";
import { resolveBscTarget } from "./lib/bscHttp";
import { missingBscChecklistScope } from "./bscFacets";
import { MAX_VARIANT_TYPES_PER_SET, pickBaseVariantType } from "./parallelChecklistBuild";
import { variantTypeKind } from "./variantRole";
import { planVariantSync } from "./lib/reconcile/planVariantSync";
import { parallelsInTree } from "./lib/reconcile/heldElsewhere";
import { storeReconciledUntilDone } from "./lib/reconcile/storeReconciledUntilDone";
import { buildTwinsLeft, twinNoticeIdOk } from "./selectorSyncStore";
import { selectorValueKey } from "./selectorSyncMatch";
import { buildIsFinished } from "./lib/setUpFacts";
import type { RawOptionsResult } from "./lib/reconcile/reconcileTypes";
import { pausedSides } from "./marketplacePause";
import { slotEntries, slotFacet, slotIds } from "./platformSlots";
import { bscLineFilters, bscRequestFilterSets } from "./lib/bscChecklistRequests";
import { fetchCacheKey, type FetchCacheSide } from "./lib/fetchCacheKey";
import { baseRequestsOf } from "./lib/setUpBaseRequests";
import { SL_CACHE_DOMAIN, slChecklistCacheKey } from "./lib/slChecklistRequests";
import { fetchLineFailureKindValidator, type FetchFailureKind } from "./lib/marketplaceFetchFailure";
import { ensureRun } from "./setUp";
import { applyFetchRequest } from "./lib/setUpFetchRun";
import { executorPaused, fetchDriverStateOf, stampActor } from "./lib/setUpRunState";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import { addChecklistVariantTypes } from "./selectorOptions";
import { fetchCacheStatusValidator } from "./schema";
import { MAX_DECLARE_LINES_PER_CALL } from "./marketplaceFetchCache";
import type { Doc } from "./_generated/dataModel";

type FetchCacheStatus = Doc<"marketplaceFetchCache">["status"];

/** What `marketplaceFetchCache.headerById` answers, named so the actions' own types do not loop. */
type LineHeader = {
  setId: Id<"selectorOptions">;
  side: FetchCacheSide;
  kind: "checklist" | "options";
  requestKey: string;
  domain: string;
  status: FetchCacheStatus;
  label?: string;
  platformValue?: string;
  variantTypeId?: Id<"selectorOptions">;
};

/** What `lineContext` answers; the fields past `variantTypes` are absent for anything but a set's row. */
type LineContext = {
  variantTypes: Array<{
    id: Id<"selectorOptions">;
    title: string;
    kind: "base" | "insert" | "parallel" | null;
  }>;
  baseId?: Id<"selectorOptions">;
  baseHasBscVariant?: boolean;
  insertAndParallelHaveBscVariant?: boolean;
};

/**
 * Most lines `fetchOptions` writes for one set. `statusForSet` reads at most
 * 500; the lines past this are not pre-fetched, and the build asks for them
 * through the same cache seam when it gets to them (still once).
 */
export const MAX_FETCH_LINES = 400;

/** The sentence the Fetch step shows when a marketplace's lists did not answer. */
export const OPTIONS_DID_NOT_ANSWER = "The marketplaces didn't answer.";

/** The BSC call domain of this caller: the namespace on the fake, else the deployment's. */
export function bscDomainOf(userId: string): string {
  const fake = resolveBscTarget(process.env).mode !== "real";
  return bscCallDomainFor(fake ? userId : null).gateKey;
}

/** The BSC request filters a header's key names, or null when it does not read as one. */
export function bscRequestOfKey(requestKey: string): Record<string, string[]> | null {
  try {
    const parsed: unknown = JSON.parse(requestKey);
    if (parsed === null || typeof parsed !== "object") return null;
    const request = (parsed as { request?: unknown }).request;
    if (request === null || typeof request !== "object" || Array.isArray(request)) return null;
    const out: Record<string, string[]> = {};
    for (const [facet, values] of Object.entries(request)) {
      if (!Array.isArray(values) || values.some((value) => typeof value !== "string")) return null;
      out[facet] = values as string[];
    }
    return out;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Internal pieces
// ---------------------------------------------------------------------------

/**
 * Start the set's run (or keep it alive): the cache is written only under one.
 * On a set with cards a marketplace could still link, the run it starts is latched
 * `linking` (and a finished run on such a set is latched too), so the wizard reads
 * the set's own cards where it would read an uploaded checklist (NEO-779).
 */
export const startRun = internalMutation({
  args: { setId: v.id("selectorOptions"), userId: v.string() },
  returns: v.object({ linking: v.boolean() }),
  handler: async (ctx, args) => {
    const set = await ctx.db.get(args.setId);
    if (!set || set.level !== "setName") throw new ConvexError("Set Up is for a set.");
    const run = await ensureRun(ctx, set, args.userId, Date.now());
    return { linking: run.linking === true };
  },
});

/** The set's variant types in set order, each with its kind (read from its title). */
export const lineContext = internalQuery({
  args: { setId: v.id("selectorOptions") },
  returns: v.object({
    variantTypes: v.array(
      v.object({
        id: v.id("selectorOptions"),
        title: v.string(),
        kind: v.union(v.literal("base"), v.literal("insert"), v.literal("parallel"), v.null()),
      }),
    ),
    /** Exactly one Base, by the production reader; absent otherwise. */
    baseId: v.optional(v.id("selectorOptions")),
    /** NEO-779: the Base holds a BSC slot tagged `variant` (only the variant-type sync writes one). */
    baseHasBscVariant: v.optional(v.boolean()),
    /** NEO-1076: the set has an Insert type AND a Parallel type, each holding a `variant`-tagged BSC slot. */
    insertAndParallelHaveBscVariant: v.optional(v.boolean()),
  }),
  handler: async (ctx, args): Promise<LineContext> => {
    const set = await ctx.db.get(args.setId);
    if (!set || set.level !== "setName") return { variantTypes: [] };
    const types = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", set._id))
      .take(MAX_VARIANT_TYPES_PER_SET + 1);
    if (types.length > MAX_VARIANT_TYPES_PER_SET) return { variantTypes: [] };
    const position = new Map<Id<"selectorOptions">, number>(
      (set.children ?? []).map((id, i) => [id, i]),
    );
    types.sort(
      (a, b) =>
        (position.get(a._id) ?? Number.MAX_SAFE_INTEGER) -
        (position.get(b._id) ?? Number.MAX_SAFE_INTEGER),
    );
    const picked = pickBaseVariantType(types);
    const hasBscVariant = (type: Doc<"selectorOptions">) =>
      slotEntries(type, "bsc").some((entry) => slotFacet(type, "bsc", entry.slot) === "variant");
    return {
      insertAndParallelHaveBscVariant: (["insert", "parallel"] as const).every((kind) =>
        types.some((type) => variantTypeKind(type) === kind && hasBscVariant(type)),
      ),
      variantTypes: types.map((type) => ({
        id: type._id,
        title: type.value,
        kind: variantTypeKind(type) ?? null,
      })),
      ...("base" in picked
        ? {
            baseId: picked.base._id,
            baseHasBscVariant: hasBscVariant(picked.base),
          }
        : {}),
    };
  },
});

/**
 * A line whose attempt never reached the cache (no sign-in, a refusal before
 * any request, or, from the fetch driver, a `fetchLine` call that threw: `unanswered`):
 * `waiting` becomes `failed`, so the ledger can offer Retry.
 * A line the seam already settled (`ok`, `failed`, `fetching`) is left alone.
 */
export const markLineFailed = internalMutation({
  args: { cacheId: v.id("marketplaceFetchCache"), failureKind: v.optional(fetchLineFailureKindValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const header = await ctx.db.get(args.cacheId);
    if (!header || header.status !== "waiting") return null;
    await ctx.db.patch(args.cacheId, {
      status: "failed",
      ...(args.failureKind ? { failureKind: args.failureKind } : {}),
    });
    return null;
  },
});

// ---------------------------------------------------------------------------
// start: the wizard's fetch, on the server (NEO-940)
// ---------------------------------------------------------------------------

/**
 * Starts (or asks again of) the set's marketplace fetch. The fetch used to be driven by the open
 * wizard (`useSetUpFetchDriver`); the server driver (`setUpFetchDriver.drive`) now runs it as the admin
 * who called this, so it goes on with the tab closed. The caller becomes the run's actor
 * (`stampActor`, from `requireAdmin`'s own userId, never an argument).
 *
 * With no argument this is the hook's `enter()` (the wizard opening, or arriving at the Fetch step):
 * the lists are asked again and the lines that did not answer are asked again; while the lists call is
 * out it is remembered and runs once when that call settles (NEO-718). `listsOnly` is `askAgain()` (Try
 * again, Map Base's save, Link remaining cards). `retryFailed` is Retry all. The call returns at once:
 * `driverState` and `marketplaceFetchCache.statusForSet` are what to watch.
 */
export const start = mutation({
  args: {
    setId: v.id("selectorOptions"),
    retryFailed: v.optional(v.boolean()),
    listsOnly: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const set = await ctx.db.get(args.setId);
    if (!set || set.level !== "setName") throw new ConvexError("Set Up is for a set.");
    const now = Date.now();
    const run = await ensureRun(ctx, set, userId, now);
    await stampActor(ctx, run, userId);
    // The kill switch: nothing is scheduled, and the run's fetch state is left as it was.
    if (executorPaused()) return null;
    const request = args.retryFailed ? "retryFailed" : args.listsOnly ? "listsOnly" : "arrive";
    const fresh = (await ctx.db.get(run._id))!;
    const applied = await applyFetchRequest(ctx, fresh, request, now);
    if (applied.schedule) {
      await ctx.scheduler.runAfter(0, internal.setUpFetchDriver.drive, {
        runId: run._id,
        gen: applied.gen,
        lap: 0,
      });
    }
    return null;
  },
});

/**
 * What the wizard reads of the server fetch: the lists ask's state and numbers (`asks` is the latest
 * ask started, `settledAsk` the highest that answered, -1 for none) and whether Retry all is under
 * way. No session, no actor, no marketplace id.
 */
export const driverState = query({
  args: { setId: v.id("selectorOptions") },
  returns: v.object({
    listsState: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    asks: v.number(),
    settledAsk: v.number(),
    retrying: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const run = await ctx.db
      .query("setUpRuns")
      .withIndex("by_set", (q) => q.eq("setId", args.setId))
      .first();
    const state = fetchDriverStateOf(run ?? {});
    return {
      listsState: state.listsState,
      asks: state.asks,
      settledAsk: state.settledAsk,
      retrying: state.retrying,
    };
  },
});

// ---------------------------------------------------------------------------
// fetchOptions
// ---------------------------------------------------------------------------

type LineSpec = {
  side: FetchCacheSide;
  requestKey: string;
  domain: string;
  label: string;
  platformValue?: string;
  variantTypeId: Id<"selectorOptions">;
};

/** Marketplace-sourced text kept on a line: display only, cut by `declareLine`. */
type OptionItem = { value: string; platformValue: string };

/**
 * NEO-1104: a variant type with no kind (Mail-In, Promo, ...) has no Reconcile
 * step to save its lists, so BSC's answer is stored here, as production stores
 * a one-marketplace column (`VariantForm.doSync`): only while the type has no
 * lists, only when `planVariantSync` says "store", and with no side covered, so
 * nothing is ever detached. SportLots' answer is left out: it lists the whole
 * brand. The checklist is left out too: the view is BSC's answer only.
 *
 * Lists that share a name (NEO-325) are not stored; the others are, and the
 * column gets the twin notice production's columns get.
 */
async function storeBscLists(
  ctx: ActionCtx,
  setId: Id<"selectorOptions">,
  variantTypeId: Id<"selectorOptions">,
  answer: RawOptionsResult,
): Promise<void> {
  const existing = await ctx.runQuery(api.selectorOptions.getSelectorOptions, {
    level: "insert",
    parentId: variantTypeId,
  });
  if (existing.length > 0) return;
  const twins = new Set(answer.twinIds?.bsc ?? []);
  // Before the store, so a store that stops part way still leaves the notice.
  await noticeTwinLists(ctx, variantTypeId, answer.bscOptions, twins);
  const lists = answer.bscOptions.filter((o) => !twins.has(o.platformValue));
  const used = await ctx.runQuery(api.selectorOptions.getUsedInsertIdentifiersBySet, {
    setId,
    excludeVariantTypeId: variantTypeId,
  });
  const tree = await ctx.runQuery(api.selectorOptions.getInsertTreeByVariantType, { variantTypeId });
  const brand = await ctx.runQuery(api.setParallelConversion.getBrandSlHolders, { variantTypeId });
  const plan = planVariantSync(
    {
      success: answer.success,
      bscOptions: lists,
      slOptions: [],
      autoMatched: [],
      unmatchedBsc: lists,
      unmatchedSl: [],
      errors: [],
      twinIds: answer.twinIds,
    },
    {
      held: parallelsInTree(tree),
      brandHeld: brand.rows.map((r) => ({ key: r.key, name: r.name, bsc: [], sportlots: r.sportlots })),
      used,
      embedded: true,
    },
  );
  if (plan.kind !== "store") return;
  await storeReconciledUntilDone(
    (args) => ctx.runMutation(api.setReconciliation.storeReconciledOptions, args),
    {
      level: "insert" as const,
      parentId: variantTypeId,
      reconciledItems: plan.items,
      coveredSides: [],
      returnedIds: plan.returnedIds,
    },
  );
}

/**
 * NEO-325's "names left for you" notice on a variant type's column, built as
 * `fetchAggregatedOptions` builds it: the ids no row holds yet, and every id
 * when the holder read cannot say. `twins` is judged on BSC's full answer.
 */
async function noticeTwinLists(
  ctx: ActionCtx,
  variantTypeId: Id<"selectorOptions">,
  lists: RawOptionsResult["bscOptions"],
  twins: ReadonlySet<string>,
): Promise<void> {
  const groups = new Map<string, { name: string; key: string; bsc: string[]; sportlots: string[] }>();
  for (const list of lists) {
    if (!twins.has(list.platformValue)) continue;
    const key = selectorValueKey(list.value);
    const group = groups.get(key) ?? { name: list.value, key, bsc: [], sportlots: [] };
    group.bsc.push(list.platformValue);
    groups.set(key, group);
  }
  if (groups.size === 0) return;
  const column = { level: "insert" as const, parentId: variantTypeId };
  let held: { bsc: string[]; sportlots: string[] } | null = null;
  try {
    held = await ctx.runQuery(internal.selectorOptions.heldIdsForTwinNotice, {
      ...column,
      bsc: [...groups.values()].flatMap((g) => g.bsc).filter((id) => twinNoticeIdOk("bsc", id)),
      sportlots: [],
    });
  } catch {
    console.warn("[setUpFetch] twin holder read failed; every twin id is reported");
  }
  const notice = buildTwinsLeft(
    [...groups.values()],
    held ? { bsc: new Set(held.bsc), sportlots: new Set(held.sportlots) } : null,
  );
  if (notice.twinsLeftTotal === 0) return;
  await ctx.runMutation(internal.selectorOptions.setSelectorSyncStatus, {
    ...column,
    status: "done",
    ...notice,
  });
}

/**
 * The variant-type sync as Fetch asks it: production's own call, which clears
 * the column's status after a clean sync. Fetch asks on every call while a link
 * is missing, so that would wipe the "no longer listed" notice an earlier ask
 * wrote (invariant 5). The status the column had before the ask goes back when
 * the sync had nothing new to say (clean, no BSC id, or BSC listed no types),
 * or when it failed over a notice about removed links.
 */
async function syncVariantTypesKeepingNotice(ctx: ActionCtx, setId: Id<"selectorOptions">) {
  const column = { level: "variantType" as const, parentId: setId };
  const read = () => ctx.runQuery(api.selectorOptions.getSelectorSyncStatus, column);
  const before = await read();
  const synced = await ctx.runAction(api.selectorOptions.ensureSelectorOptions, {
    ...column,
    force: true,
  });
  const after = await read();
  const nothingNew = after === null || synced.answeredEmpty === true;
  const coveredRemoval = after?.status === "error" && (before?.unlinked?.length ?? 0) > 0;
  if (!nothingNew && !coveredRemoval) return synced;
  // A "syncing" row belongs to a call still running; it is not put back.
  const kept = before && before.status !== "syncing" ? before : null;
  if (kept === null && after === null) return synced;
  await ctx.runMutation(internal.selectorOptions.setSelectorSyncStatus, {
    ...column,
    ...(kept ?? {}),
  });
  return synced;
}

export const fetchOptions = action({
  args: { setId: v.id("selectorOptions") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const userId = await requireAdmin(ctx);
    const { linking } = await ctx.runMutation(internal.setUpFetch.startRun, {
      setId: args.setId,
      userId,
    });
    const paused = pausedSides();
    let unanswered = false;

    // NEO-779 (R-B1): a linking run's Base was built before BSC had its variant
    // (an operator added it by hand, BSC was paused, or the set row was linked
    // later). NEO-1076: and an Insert or Parallel type that is missing, or has no
    // BSC link (made from a checklist), is never asked of BSC below. Only the
    // variant-type sync writes a BSC `variant`, so run production's own call
    // (SetVariantForm's, level variantType from the set) before anything reads
    // the lists: at most once per call, and on every call while either holds, so
    // a type BSC fills in later is still picked up. A set with no BSC id is
    // refused inside that call before anything is sent.
    if (!paused.has("bsc")) {
      const before = await ctx.runQuery(internal.setUpFetch.lineContext, { setId: args.setId });
      const baseUntagged =
        linking && before.baseId !== undefined && before.baseHasBscVariant !== true;
      if (baseUntagged || before.insertAndParallelHaveBscVariant === false) {
        // Production's own door: it runs the same variant-type sync and stores
        // its outcome in the column's sync status, so a link the sync detaches
        // (that side fetched fine, no longer returns it) leaves the notice the
        // Variant Types column shows.
        const synced = await syncVariantTypesKeepingNotice(ctx, args.setId);
        // BSC answering with no variant types at all is an answer, not a failure.
        if (synced.reason === "error" && synced.answeredEmpty !== true) unanswered = true;
      }
    }
    // NEO-718: a checklist that became ready after the variant types were
    // synced adds the kinds it calls for (the sync's own rule), so their lines
    // are declared in this same run and the Reconcile steps appear.
    await addChecklistVariantTypes(ctx, args.setId);

    const context = await ctx.runQuery(internal.setUpFetch.lineContext, { setId: args.setId });
    const bscDomain = bscDomainOf(userId);
    const specs: LineSpec[] = [];
    const seen = new Set<string>();
    const add = (spec: LineSpec) => {
      const id = `${spec.side}\u0000${spec.requestKey}`;
      if (seen.has(id) || specs.length >= MAX_FETCH_LINES) return;
      seen.add(id);
      specs.push(spec);
    };

    // The marketplaces' lists, one call per variant type but the Base: the same
    // call the Reconcile steps make, served from the cache after the first
    // (`fetchRawOptions` names the set to the adapters).
    const listsOf = async (variantTypeId: Id<"selectorOptions">) => ({
      chain: await ctx.runQuery(api.selectorOptions.getAncestorChain, { id: variantTypeId }),
      options: await ctx.runAction(api.setReconciliation.fetchRawOptions, {
        level: "insert",
        parentId: variantTypeId,
      }),
    });
    const addBscLines = (
      variantTypeId: Id<"selectorOptions">,
      chain: Parameters<typeof bscLineFilters>[0],
      options: OptionItem[],
    ) => {
      for (const option of options) {
        const filters = bscLineFilters(chain, option.platformValue);
        if (missingBscChecklistScope(filters).length > 0) continue;
        for (const request of bscRequestFilterSets(filters)) {
          const requestKey = fetchCacheKey("bsc", "checklist", bscDomain, request);
          if (requestKey === null) continue;
          add({
            side: "bsc",
            requestKey,
            domain: bscDomain,
            label: option.value,
            platformValue: option.platformValue,
            variantTypeId,
          });
        }
      }
    };

    // NEO-1104: the BSC lists answered under Insert or Parallel belong there.
    // With BSC's side of either call failed we can't know which those are, so
    // no other type's lists are stored until a Retry answers it.
    const underInsertOrParallel = new Set<string>();
    let insertOrParallelBscFailed = false;
    for (const type of context.variantTypes) {
      if (type.kind !== "insert" && type.kind !== "parallel") continue;
      const { chain, options } = await listsOf(type.id);
      if (!options.success || options.errors.length > 0) unanswered = true;
      if (!options.success || options.errors.some((error) => error.platform === "bsc")) {
        insertOrParallelBscFailed = true;
      }
      for (const option of options.bscOptions) underInsertOrParallel.add(option.platformValue);

      if (!paused.has("bsc")) addBscLines(type.id, chain, options.bscOptions);
      if (!paused.has("sportlots")) {
        for (const option of options.slOptions as OptionItem[]) {
          const requestKey = slChecklistCacheKey(option.platformValue);
          if (requestKey === null) continue;
          add({
            side: "sportlots",
            requestKey,
            domain: SL_CACHE_DOMAIN,
            label: option.value,
            platformValue: option.platformValue,
            variantTypeId: type.id,
          });
        }
      }
    }

    // The Base, once it is mapped: its request is the chain's own, known only
    // after Map Base (the form is what attaches its marketplace sets).
    if (context.baseId) {
      const baseChain = await ctx.runQuery(api.selectorOptions.getAncestorChain, {
        id: context.baseId,
      });
      const base = baseChain[baseChain.length - 1];
      if (base && slotIds(base, "sportlots").length > 0) {
        const requests = baseRequestsOf(baseChain, paused);
        for (const request of requests.bsc) {
          const requestKey = fetchCacheKey("bsc", "checklist", bscDomain, request);
          if (requestKey === null) continue;
          add({
            side: "bsc",
            requestKey,
            domain: bscDomain,
            label: base.value,
            variantTypeId: context.baseId,
          });
        }
        for (const radioId of requests.sportlots) {
          const requestKey = slChecklistCacheKey(radioId);
          if (requestKey === null) continue;
          add({
            side: "sportlots",
            requestKey,
            domain: SL_CACHE_DOMAIN,
            label: base.value,
            platformValue: radioId,
            variantTypeId: context.baseId,
          });
        }
      }
    }

    // NEO-1104: a type with no kind (Mail-In, Promo, ...) is BSC's alone, so
    // with BSC paused there is nothing to ask. Last, so at MAX_FETCH_LINES its
    // lines are the ones left out.
    const otherTypes = paused.has("bsc")
      ? []
      : context.variantTypes.filter((type) => type.kind === null);
    // A finished set gains no rows from a Fetch.
    const finished =
      otherTypes.length > 0 &&
      buildIsFinished(
        (await ctx.runQuery(api.setUp.jobs, { setId: args.setId })).map((job) => job.status),
      );
    for (const type of otherTypes) {
      const { chain, options } = await listsOf(type.id);
      const lists = options.bscOptions.filter(
        (option) => !underInsertOrParallel.has(option.platformValue),
      );
      // How SportLots' side of the call went does not matter here.
      if (!options.success || options.errors.some((error) => error.platform === "bsc")) {
        unanswered = true;
      } else if (!finished && !insertOrParallelBscFailed) {
        try {
          await storeBscLists(ctx, args.setId, type.id, {
            ...(options as RawOptionsResult),
            bscOptions: lists,
          });
        } catch (e) {
          console.error("[setUpFetch] storing a variant type's lists threw:", e instanceof Error ? e.message : e);
          unanswered = true;
        }
      }
      addBscLines(type.id, chain, lists);
    }

    // NEO-754: declared in batches (one header read per batch, not per line),
    // in the order the lines were collected.
    for (let from = 0; from < specs.length; from += MAX_DECLARE_LINES_PER_CALL) {
      await ctx.runMutation(internal.marketplaceFetchCache.declareLines, {
        setId: args.setId,
        lines: specs.slice(from, from + MAX_DECLARE_LINES_PER_CALL).map((spec) => ({
          side: spec.side,
          kind: "checklist" as const,
          requestKey: spec.requestKey,
          domain: spec.domain,
          label: spec.label,
          ...(spec.platformValue !== undefined ? { platformValue: spec.platformValue } : {}),
          variantTypeId: spec.variantTypeId,
        })),
        createdByUserId: userId,
      });
    }

    // A side that was asked and did not answer: the lines that did answer are
    // written, and the step offers "try again" (the answered lists are cached).
    if (unanswered) throw new ConvexError(OPTIONS_DID_NOT_ANSWER);
    return null;
  },
});

// ---------------------------------------------------------------------------
// fetchLine
// ---------------------------------------------------------------------------

/**
 * Fetch one declared line's request, once. A kept answer is not asked for again
 * (`ok`: nothing is sent); a `failed` line is asked again (Retry); a line a
 * fresh attempt is still fetching is left to it. Returns the line's status
 * after the call. Never throws for a marketplace failure: a failed fetch is a
 * `failed` line with its kind, which is what the ledger shows.
 */
export const fetchLine = action({
  args: { setId: v.id("selectorOptions"), cacheId: v.id("marketplaceFetchCache") },
  returns: v.object({ status: fetchCacheStatusValidator }),
  handler: async (ctx, args): Promise<{ status: FetchCacheStatus }> => {
    const userId = await requireAdmin(ctx);
    const header: LineHeader | null = await ctx.runQuery(internal.marketplaceFetchCache.headerById, {
      cacheId: args.cacheId,
    });
    if (!header || header.setId !== args.setId || header.kind !== "checklist") {
      throw new ConvexError("That line is not part of this set.");
    }
    // A BSC line belongs to the call domain it was declared under (a fake
    // user's own namespace; the deployment's on the real BSC). Another domain's
    // caller would fetch under its own key and then mark this header failed.
    if (header.side === "bsc" && header.domain !== bscDomainOf(userId)) {
      throw new ConvexError("That line is not part of this set.");
    }
    if (header.status === "ok" || header.status === "fetching") {
      return { status: header.status };
    }

    let failureKind: FetchFailureKind | undefined;
    try {
      if (header.side === "bsc") {
        const request = bscRequestOfKey(header.requestKey);
        if (!request) throw new Error("unreadable request");
        const result = await ctx.runAction(api.adapters.buysportscards.fetchBscChecklist, {
          parentFilters: {},
          facetFilters: request,
          cacheSetId: args.setId,
        });
        if (!result.success) failureKind = result.failure?.kind ?? "unknown";
      } else {
        if (!header.platformValue) throw new Error("no set id");
        const result = await ctx.runAction(api.adapters.sportlots.fetchSportLotsChecklist, {
          parentFilters: {},
          platformFilters: { variantType: header.platformValue },
          cacheSetId: args.setId,
        });
        if (!result.success) failureKind = result.failure?.kind ?? "unknown";
      }
    } catch {
      failureKind = "unknown";
    }

    // The seam settles the header itself once it has sent a request. An attempt
    // that stopped before one (no sign-in, a refusal, a write the cache refused)
    // leaves the header `waiting`: settle it, so the ledger offers Retry.
    await ctx.runMutation(internal.setUpFetch.markLineFailed, {
      cacheId: args.cacheId,
      ...(failureKind ? { failureKind } : {}),
    });
    const after: LineHeader | null = await ctx.runQuery(internal.marketplaceFetchCache.headerById, {
      cacheId: args.cacheId,
    });
    return { status: after?.status ?? "failed" };
  },
});
