/**
 * NEO-759 — one collector's listed total on one listing platform.
 *
 * The Sync status tab's "Listed now" number is the sum of `counts.listed` over
 * the owner's `marketplaceListingSyncs` records on that platform. This module
 * keeps it as a stored running total (`marketplaceListedTotals`) so the
 * subscribed read is one point read, not a walk:
 *
 *   - `listingDrain.finishVariant` calls `applyListedDelta` on every ok finish,
 *     with the record's `counts.listed` before and after.
 *   - `startListedRecount` rebuilds the total from the records when it is
 *     missing, or when a delta would take it below zero (it has drifted). It
 *     runs its first page inline, so a small owner finishes in the same
 *     transaction; a bigger one pages itself with the scheduler.
 *   - `recountListedTotals` is the armed backfill for deployments that already
 *     hold records (run once after the merge).
 *
 * The records are the truth; the total is a user-facing number and never feeds
 * a decision. Nothing here reads a marketplace value.
 *
 * ## A recount racing a finish
 *
 * The walk reads the owner's records in `variantId` order, a page at a time,
 * with the cursor and the running sum saved on the total row between pages
 * (`recount`). A finish landing between two pages changes one record:
 *   - at or before the cursor: the walk has already summed the old value, so
 *     the delta is added to the running `sum` as well as to `listed`;
 *   - after the cursor: the walk will read the new value itself, so only
 *     `listed` moves.
 * Either way the finished walk's `sum` equals the records' sum at that moment.
 *
 * ## Operator command (backfill)
 *
 *   # 1. dry run, reports what an armed run would start, writes nothing
 *   npx convex run listedTotals:recountListedTotals '{}'
 *
 *   # 2. arm the deployment, then run for real
 *   npx convex env set ALLOW_LISTED_TOTAL_BACKFILL 1
 *   npx convex run listedTotals:recountListedTotals '{"confirm":"BACKFILL"}'
 *   npx convex env remove ALLOW_LISTED_TOTAL_BACKFILL
 *
 *   # optional: one collector and platform only
 *   npx convex run listedTotals:recountListedTotals '{"ownerId":"<id>","platform":"bsc"}'
 *
 *   # optional: also rebuild the totals that are already set (they may have drifted)
 *   npx convex run listedTotals:recountListedTotals '{"confirm":"BACKFILL","force":true}'
 *
 * The same two arming steps as every backfill here: `confirm` per invocation,
 * the env flag per deployment. A started recount whose continuation died is
 * restarted by the next armed run once it is an hour old.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { newToken, type ListingPlatform } from "./listingOutbox";
import { listingPlatformValidator } from "./schema";

/** Records one recount page reads. */
export const RECOUNT_PAGE = 100;

/** A recount that began longer ago than this has lost its continuation; the backfill restarts it. */
export const RECOUNT_STALE_MS = 60 * 60 * 1000;

/** Total rows (owner, platform) one backfill page looks at. */
export const BACKFILL_PAGE = 100;

/** The string an armed run must carry. */
const CONFIRM_TOKEN = "BACKFILL";

/** The deployment-level arm. Absent, an armed invocation is refused. */
export const ENV_FLAG = "ALLOW_LISTED_TOTAL_BACKFILL";

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

async function totalOf(
  ctx: MutationCtx,
  ownerId: string,
  platform: ListingPlatform,
): Promise<Doc<"marketplaceListedTotals"> | null> {
  return await ctx.db
    .query("marketplaceListedTotals")
    .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", platform))
    .unique();
}

/**
 * Moves the owner's listed total by one record's change (`after - before`).
 * Called inside `finishVariant`, after the record's patch, on an ok finish.
 * No total row yet, or a total the change would take below zero: a recount
 * from the records, which already hold `after`.
 */
export async function applyListedDelta(
  ctx: MutationCtx,
  args: {
    ownerId: string;
    platform: ListingPlatform;
    variantId: Doc<"marketplaceListingSyncs">["variantId"];
    before: number;
    after: number;
  },
): Promise<void> {
  const total = await totalOf(ctx, args.ownerId, args.platform);
  if (!total) {
    await startListedRecount(ctx, args.ownerId, args.platform);
    return;
  }
  const delta = args.after - args.before;
  if (delta === 0) return;
  const next = total.listed === undefined ? undefined : total.listed + delta;
  if (next !== undefined && next < 0) {
    await startListedRecount(ctx, args.ownerId, args.platform);
    return;
  }
  const recount = total.recount;
  // A record at or before the walk's cursor was summed at its old value.
  const counted =
    recount !== undefined && recount.afterVariantId !== undefined && args.variantId <= recount.afterVariantId;
  await ctx.db.patch(total._id, {
    ...(next !== undefined ? { listed: next } : {}),
    ...(recount !== undefined && counted ? { recount: { ...recount, sum: recount.sum + delta } } : {}),
    lastUpdated: Date.now(),
  });
}

/**
 * Starts a recount of one (owner, platform): a fresh token, the sum from zero,
 * `listed` left as it is (the tab keeps showing it until the walk finishes).
 * The first page runs here, so a small owner is exact when this returns.
 */
export async function startListedRecount(
  ctx: MutationCtx,
  ownerId: string,
  platform: ListingPlatform,
): Promise<void> {
  const now = Date.now();
  const token = newToken();
  const recount = { token, sum: 0, startedAt: now };
  const existing = await totalOf(ctx, ownerId, platform);
  let id;
  if (existing) {
    id = existing._id;
    await ctx.db.patch(id, { recount, lastUpdated: now });
  } else {
    id = await ctx.db.insert("marketplaceListedTotals", { ownerId, platform, recount, lastUpdated: now });
  }
  const total = await ctx.db.get(id);
  if (total) await recountPage(ctx, total, token);
}

/**
 * One page of a recount. A stale token (a newer recount took over) stops.
 * A short page ends the walk and stores the sum; a full one saves the cursor
 * and sum and schedules the next page.
 */
export async function recountPage(
  ctx: MutationCtx,
  total: Doc<"marketplaceListedTotals">,
  token: string,
): Promise<void> {
  const recount = total.recount;
  if (!recount || recount.token !== token) return;
  const after = recount.afterVariantId;
  const rows = await ctx.db
    .query("marketplaceListingSyncs")
    .withIndex("by_owner_platform_variant", (q) => {
      const base = q.eq("ownerId", total.ownerId).eq("platform", total.platform);
      return after !== undefined ? base.gt("variantId", after) : base;
    })
    .take(RECOUNT_PAGE);
  let sum = recount.sum;
  for (const row of rows) sum += row.counts?.listed ?? 0;
  const now = Date.now();
  if (rows.length < RECOUNT_PAGE) {
    await ctx.db.patch(total._id, { listed: sum, countedAt: now, recount: undefined, lastUpdated: now });
    return;
  }
  await ctx.db.patch(total._id, {
    recount: { ...recount, afterVariantId: rows[rows.length - 1].variantId, sum },
    lastUpdated: now,
  });
  await ctx.scheduler.runAfter(0, internal.listedTotals.recountListedPage, {
    ownerId: total.ownerId,
    platform: total.platform,
    token,
  });
}

/** The next page of a recount (scheduled by the page before it). */
export const recountListedPage = internalMutation({
  args: { ownerId: v.string(), platform: listingPlatformValidator, token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const total = await totalOf(ctx, args.ownerId, args.platform);
    if (total) await recountPage(ctx, total, args.token);
    return null;
  },
});

/** Starts one recount (scheduled by the backfill). */
export const startRecount = internalMutation({
  args: { ownerId: v.string(), platform: listingPlatformValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    await startListedRecount(ctx, args.ownerId, args.platform);
    return null;
  },
});

// ── Backfill ────────────────────────────────────────────────────────────────

/**
 * Does this (owner, platform) need a recount: no total row, no `listed` yet
 * (or, with `force`, a `listed` already set), or a recount that began more
 * than `RECOUNT_STALE_MS` ago (its continuation died). A recount still young
 * is left alone, forced or not.
 */
function needsRecount(total: Doc<"marketplaceListedTotals"> | null, now: number, force = false): boolean {
  if (!total) return true;
  if (total.recount !== undefined) return now - total.recount.startedAt > RECOUNT_STALE_MS;
  // `force` also takes the total that is set (a stored number thought to have drifted).
  return force || total.listed === undefined;
}

/**
 * One page of listing states (the (owner, platform) pairs that list), or, with
 * `ownerId`, that owner's states. Counts what needs a recount; when armed,
 * schedules a start for each.
 */
export const recountListedTotalsPage = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    armed: v.boolean(),
    force: v.optional(v.boolean()),
    ownerId: v.optional(v.string()),
    platform: v.optional(listingPlatformValidator),
  },
  returns: v.object({
    scanned: v.number(),
    needed: v.number(),
    started: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const ownerId = args.ownerId;
    const platform = args.platform;
    const query = ctx.db.query("marketplaceListingStates");
    const page =
      ownerId !== undefined
        ? await query
            .withIndex("by_owner_platform", (q) =>
              platform !== undefined ? q.eq("ownerId", ownerId).eq("platform", platform) : q.eq("ownerId", ownerId),
            )
            .paginate({ numItems: BACKFILL_PAGE, cursor: args.cursor })
        : await query.paginate({ numItems: BACKFILL_PAGE, cursor: args.cursor });
    const now = Date.now();
    let needed = 0;
    let started = 0;
    for (const state of page.page) {
      if (platform !== undefined && state.platform !== platform) continue;
      if (!needsRecount(await totalOf(ctx, state.ownerId, state.platform), now, args.force === true)) continue;
      needed += 1;
      if (!args.armed) continue;
      await ctx.scheduler.runAfter(0, internal.listedTotals.startRecount, {
        ownerId: state.ownerId,
        platform: state.platform,
      });
      started += 1;
    }
    return {
      scanned: page.page.length,
      needed,
      started,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Builds every owner's stored listed total once (see the header for the
 * command). Dry run by default: it reports how many (owner, platform) pairs
 * need a recount and writes nothing. Armed (`confirm` and the env flag), it
 * schedules a recount for each; the recounts run on their own after this
 * returns.
 */
export const recountListedTotals = internalAction({
  args: {
    /** `"BACKFILL"` states the intent to write; anything else is a dry run. */
    confirm: v.optional(v.string()),
    /** `true` also recounts the totals whose `listed` is already set (a stored number that has drifted). */
    force: v.optional(v.boolean()),
    /** Limit the run to one collector (and, with `platform`, one marketplace). */
    ownerId: v.optional(v.string()),
    platform: v.optional(listingPlatformValidator),
  },
  returns: v.object({
    armed: v.boolean(),
    message: v.string(),
    scanned: v.number(),
    needed: v.number(),
    started: v.number(),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const armed = intendsToWrite && !refusedForFlag;
    let cursor: string | null = null;
    let scanned = 0;
    let needed = 0;
    let started = 0;
    for (;;) {
      const page: { scanned: number; needed: number; started: number; isDone: boolean; continueCursor: string } =
        await ctx.runMutation(internal.listedTotals.recountListedTotalsPage, {
          cursor,
          armed,
          ...(args.force === true ? { force: true } : {}),
          ...(args.ownerId !== undefined ? { ownerId: args.ownerId } : {}),
          ...(args.platform !== undefined ? { platform: args.platform } : {}),
        });
      scanned += page.scanned;
      needed += page.needed;
      started += page.started;
      cursor = page.continueCursor;
      if (page.isDone) break;
    }
    const message = refusedForFlag
      ? `Refused: this deployment is not armed for the listed-total backfill. Set ${ENV_FLAG}=1 on it (npx convex env set ${ENV_FLAG} 1), re-run, and remove the flag afterwards. Nothing was written.`
      : armed
        ? "Applied. The recounts run on their own; re-run as a dry run to confirm none are left."
        : `Dry run, nothing written. Arm with ${ENV_FLAG}=1 on the deployment and re-run with {"confirm":"${CONFIRM_TOKEN}"} to start the recounts.`;
    // ONE audit line: counts and flags only.
    console.log(JSON.stringify({ msg: "recount_listed_totals", armed, refusedForFlag, scanned, needed, started }));
    return { armed, message, scanned, needed, started };
  },
});
