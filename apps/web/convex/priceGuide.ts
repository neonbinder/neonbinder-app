/**
 * NEO-1098 — price guidance: reading an owner's sale values for a checklist
 * from their own seller sheet, and saving them.
 *
 * An Add Cards run queues the checklists it uses (`queueRead`, one row per
 * owner, checklist and condition), and `readQueued` works the owner's queue one
 * sheet at a time. The listing drain saves the same values from the sheets it
 * already reads (`saveSheetValues`). The screens read them back with `forCards`
 * and `forChecklists`, each only ever the caller's own rows.
 *
 * Two sheet reads for one seller must never overlap (BSC answers them with two
 * rows per card, NEO-415), so a price read holds the owner's drain lease
 * (`claimPriceRead`, marked `drainLeaseFor: "prices"`) and gives it back
 * through `listingDrain.releaseDrain`, which runs any drain asked for
 * meanwhile. Listing comes first: before each sheet call a price read asks
 * whether a drain is wanted, and if one is it stops, saves nothing of the
 * checklist it was part way through and puts that back on the queue. It refuses
 * quietly while a drain runs or is scheduled, and never writes anything a drain
 * reads. A marketplace that is failing or pacing stops the whole read, and no
 * price read for that seller calls it again for a minute, or after a second
 * failure in a row until the call gate has forgotten both (`priceHold`). A
 * sign-in that fails holds reads the same way. No price read starts, and none
 * makes another sheet call, while the shared call gate is open, half-open or
 * counting `PRICE_READ_GATE_FAILURE_LIMIT` failures, from whichever seller: a
 * read is scheduled for later. A read that dies holding the lease is let go once the lease runs out
 * (`watchPriceRead`).
 *
 * Guidance only: nothing here writes `minPriceCents` or `variantCommonPrices`.
 * The public queries' arguments, fields and errors name no marketplace and
 * return no marketplace condition key.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalMutation, query } from "./_generated/server";
import { requireSignedIn } from "./auth";
import { collectionCopyConditionValidator } from "./schema";
import { COLLECTION_ERRORS, defaultConditionOf, refuse } from "./collection";
import {
  DRAIN_SCHEDULE_STALE_MS,
  listingCredentialOf,
  listingStateOf,
  newToken,
  pushesCounts,
  pushesCountsNow,
} from "./listingOutbox";
import { DRAIN_CONTINUE_MS, isColdSheetAnswer, readSheets } from "./listingDrain";
import { bscCallDomainFor } from "./bscCallGate";
import {
  BSC_SELLER_TIMEOUTS_MS,
  closeBscSellerSession,
  openBscSellerSession,
  type BscSellerFailure,
  type BscSellerSession,
} from "./adapters/bscSeller";
import { BROWSER_FETCH_TIMEOUT_MS, BROWSER_LOGIN_WORST_MS } from "./lib/browserLoginTimeouts";
import {
  FAILURE_RUN_IDLE_RESET_MS as BSC_FAILURE_RUN_IDLE_RESET_MS,
  MAX_WAIT_MS as BSC_GATE_MAX_WAIT_MS,
} from "./lib/bscCallGatePolicy";
import { bscConditionFor, isBscConditionOfEra, type NbCondition } from "./lib/bscConditions";
import type { NbVariantCard } from "./lib/bscSheetPlan";
import { eraOfVariant } from "./lib/eraOfVariant";
import {
  logSheetPrices,
  MAX_PRICE_CARDS_READ,
  MAX_PRICE_CHECKLISTS_READ,
  sheetPriceValues,
  suggestedPriceCents,
  suggestedPriceOffer,
} from "./lib/priceGuide";
import { clearPriceGuidePage, PRICE_GUIDE_CLEAR_ROWS } from "./lib/priceGuideWrites";

// ── Limits ─────────────────────────────────────────────────────────────────

/**
 * The longest one sheet call can take (`adapters/bscSeller`'s `send`): the call
 * gate's wait and the read, then after a 401 a sign-in that keeps finding the
 * browser service busy, the token read, and the gate's wait and the read again.
 */
export const PRICE_SHEET_CALL_WORST_MS =
  2 * (BSC_GATE_MAX_WAIT_MS + BSC_SELLER_TIMEOUTS_MS.sheet) + BROWSER_LOGIN_WORST_MS + BROWSER_FETCH_TIMEOUT_MS;
/**
 * The lease is extended before a sheet call when less than this remains, so it
 * outlasts the call: a drain must never read beside one still in flight.
 */
export const PRICE_READ_EXTEND_UNDER_MS = PRICE_SHEET_CALL_WORST_MS + 30 * 1000;
/** A price read's hold on the owner's drain lease. A killed read holds it this long. */
export const PRICE_READ_LEASE_MS = PRICE_READ_EXTEND_UNDER_MS + 60 * 1000;
/** How long one run of `readQueued` may start new checklists for. */
export const PRICE_READ_BUDGET_MS = 60 * 1000;
/** A `queuedAt` this old belongs to a read that never ran: queue it again. */
export const PRICE_QUEUED_STALE_MS = 10 * 60 * 1000;
/** A checklist tried this recently is not queued again. */
export const PRICE_TRIED_RECENT_MS = 3 * 60 * 1000;
/**
 * The wait before the one retry on a held lease or a scheduled drain, before
 * leftovers when a drain goes first, and the hold after a first failure.
 */
export const PRICE_READ_BACKOFF_MS = 60 * 1000;
/** Cards one `saveSheetValues` transaction writes; the rest follow on the scheduler. */
export const PRICE_SAVE_CARDS = 500;
/** A drain that changed nothing stamps `readAt` again only after this long. */
export const PRICE_SYNC_RESTAMP_MS = 60 * 60 * 1000;

/**
 * The hold after a second failure in a row: just past the call gate's idle
 * reset, so one seller's reads never reach its run of failures
 * (`FAILURE_RUN_OPENS_AT`), which opens the gate for every seller.
 */
export const PRICE_READ_REPEAT_HOLD_MS = BSC_FAILURE_RUN_IDLE_RESET_MS + 1000;
/**
 * The call gate's run of failures at which no price read starts: what is left
 * below `FAILURE_RUN_OPENS_AT` is for listing calls.
 */
export const PRICE_READ_GATE_FAILURE_LIMIT = 3;
/** How long after its expiry a read's lease is looked at (`watchPriceRead`). */
const PRICE_WATCH_AFTER_MS = 1000;

const SOURCE = "bsc" as const;

// ── Rows ───────────────────────────────────────────────────────────────────

async function checklistRowOf(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  checklistId: Id<"selectorOptions">,
  conditionKey: string,
): Promise<Doc<"priceGuideChecklists"> | null> {
  return await ctx.db
    .query("priceGuideChecklists")
    .withIndex("by_owner_checklist_source_condition", (q) =>
      q.eq("ownerId", ownerId).eq("checklistId", checklistId).eq("source", SOURCE).eq("conditionKey", conditionKey),
    )
    .first();
}

async function firstQueued(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
): Promise<Doc<"priceGuideChecklists"> | null> {
  // An absent `queuedAt` sorts below every number, so this is the queue alone.
  return await ctx.db
    .query("priceGuideChecklists")
    .withIndex("by_owner_queued", (q) => q.eq("ownerId", ownerId).gt("queuedAt", 0))
    .first();
}

/** True when anything still waiting was queued after `at`. */
async function queuedSince(ctx: Pick<QueryCtx, "db">, ownerId: string, at: number): Promise<boolean> {
  const row = await ctx.db
    .query("priceGuideChecklists")
    .withIndex("by_owner_queued", (q) => q.eq("ownerId", ownerId).gt("queuedAt", at))
    .first();
  return row !== null;
}

/** When a seller's hold lets price reads call the marketplace again. */
function holdEndsAt(hold: NonNullable<Doc<"marketplaceListingStates">["priceHold"]>): number {
  return hold.failedAt + (hold.again ? PRICE_READ_REPEAT_HOLD_MS : PRICE_READ_BACKOFF_MS);
}

// ── Queueing ───────────────────────────────────────────────────────────────

interface QueueArgs {
  ownerId: string;
  checklistId: Id<"selectorOptions">;
  /** The run's condition; absent = the owner's default. */
  condition?: NbCondition;
  /** The run's start: a checklist already tried or read since is left alone. */
  since: number;
  /** A condition change: one tried since `since` but not read is queued again. */
  retryUnread?: boolean;
}

/** True when the checklist was put on the owner's queue. */
async function queueChecklist(ctx: MutationCtx, args: QueueArgs): Promise<boolean> {
  const state = await listingStateOf(ctx, args.ownerId, "bsc");
  if (!state || !pushesCountsNow(state)) return false;
  const era = await eraOfVariant(ctx, args.checklistId, new Map());
  if (era === null) return false;
  const conditionKey = bscConditionFor(args.condition ?? (await defaultConditionOf(ctx, args.ownerId)), era);
  const now = Date.now();
  const row = await checklistRowOf(ctx, args.ownerId, args.checklistId, conditionKey);
  if (!row) {
    await ctx.db.insert("priceGuideChecklists", {
      ownerId: args.ownerId,
      source: SOURCE,
      checklistId: args.checklistId,
      conditionKey,
      queuedAt: now,
    });
    return true;
  }
  if (row.queuedAt !== undefined && now - row.queuedAt < PRICE_QUEUED_STALE_MS) {
    // Left waiting by a read the marketplace failed: a run started since asks again.
    if (!state.priceHold || row.queuedAt >= args.since) return false;
    await ctx.db.patch(row._id, { queuedAt: now });
    return true;
  }
  if (row.triedAt !== undefined && now - row.triedAt < PRICE_TRIED_RECENT_MS) return false;
  const triedAt = args.retryUnread ? 0 : (row.triedAt ?? 0);
  if (triedAt >= args.since || (row.readAt ?? 0) >= args.since) return false;
  await ctx.db.patch(row._id, { queuedAt: now });
  return true;
}

/**
 * Starts a reader for what was just queued. While the marketplace is held after
 * a failure, one read is scheduled for the end of the hold instead, and only one.
 */
async function startReader(ctx: MutationCtx, ownerId: string): Promise<void> {
  const state = await listingStateOf(ctx, ownerId, "bsc");
  const hold = state?.priceHold;
  if (!state || !hold || Date.now() >= holdEndsAt(hold)) {
    await ctx.scheduler.runAfter(0, internal.priceGuide.readQueued, { ownerId });
    return;
  }
  if (hold.readDue) return;
  await ctx.scheduler.runAt(holdEndsAt(hold), internal.priceGuide.readQueued, { ownerId });
  await ctx.db.patch(state._id, { priceHold: { ...hold, readDue: true } });
}

/**
 * Put one checklist on the owner's queue and start the reader. Writes nothing
 * unless the owner lists on BuySportsCards now, nor for a checklist already
 * queued, tried in the last few minutes, or tried or read since `since` (with
 * `retryUnread`, read since).
 */
export const queueRead = internalMutation({
  args: {
    ownerId: v.string(),
    checklistId: v.id("selectorOptions"),
    condition: v.optional(collectionCopyConditionValidator),
    since: v.number(),
    retryUnread: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await queueChecklist(ctx, args)) await startReader(ctx, args.ownerId);
    return null;
  },
});

/**
 * `queueRead` for every checklist a run's matched cards are on: a wide run's
 * cards name their own. Scheduled by the run's match sync, apart from it.
 */
export const queueRunReads = internalMutation({
  args: { runId: v.id("intakeRuns"), retryUnread: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.defaults?.grading !== undefined) return null;
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .collect();
    const cardIds = new Set(rows.flatMap((row) => (row.cardId ? [row.cardId] : [])));
    const checklistIds = new Set<Id<"selectorOptions">>();
    for (const cardId of cardIds) {
      const card = await ctx.db.get(cardId);
      if (card) checklistIds.add(card.selectorOptionId);
    }
    let queued = false;
    for (const checklistId of checklistIds) {
      const added = await queueChecklist(ctx, {
        ownerId: run.userId,
        checklistId,
        condition: run.defaults?.condition,
        since: run.createdAt,
        retryUnread: args.retryUnread,
      });
      queued ||= added;
    }
    if (queued) await startReader(ctx, run.userId);
    return null;
  },
});

// ── The lease ──────────────────────────────────────────────────────────────

/** The owner's BSC state when this price read holds its lease and they still list. */
async function heldState(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  leaseToken: string,
): Promise<Doc<"marketplaceListingStates"> | null> {
  const state = await listingStateOf(ctx, ownerId, "bsc");
  return state && pushesCounts(state) && state.drainLeaseToken === leaseToken && state.drainLeaseFor === "prices"
    ? state
    : null;
}

/**
 * The price read's half of `listingDrain.claimDrain`: the owner's drain lease,
 * marked `drainLeaseFor: "prices"`. Refuses quietly, changing nothing (the call
 * gate's case below aside), when the owner does not list on BuySportsCards now,
 * has no sign-in or one that needs renewing (`off`), while the marketplace is
 * held after failing (`held`), when another run holds the lease or a drain is
 * scheduled and about to take it (`busy`), or when nothing is queued (`empty`).
 * It never makes the row dormant, never clears a kick or a `drainRequested`,
 * and never logs anyone in.
 * A claim schedules `watchPriceRead` for the lease's end. `afterFailure`: the
 * last read ended in a failure, so the first answer clears the hold.
 *
 * `gateQuietUntil` (`bscCallGate.quietState`, read by the caller) also answers
 * `held`. It is stored as a hold until then, with one read due at its end, so
 * nothing else is scheduled meanwhile. That read says `afterGate` and schedules
 * no further one, so an outage cannot keep it going: what is still queued waits
 * for the next run's reader.
 *
 * `extend`: asked before each sheet call by the run already holding the lease.
 * It says when a drain is wanted (`drainWanted`), and the run then starts no
 * sheet call. Otherwise it only ever lengthens that lease, and only when not
 * enough of it is left for one more call.
 */
export const claimPriceRead = internalMutation({
  args: {
    ownerId: v.string(),
    leaseToken: v.string(),
    extend: v.optional(v.boolean()),
    gateQuietUntil: v.optional(v.number()),
    afterGate: v.optional(v.boolean()),
  },
  returns: v.union(
    v.object({
      claimed: v.literal(true),
      drainWanted: v.optional(v.literal(true)),
      afterFailure: v.optional(v.literal(true)),
    }),
    v.object({
      claimed: v.literal(false),
      reason: v.union(
        v.literal("off"),
        v.literal("held"),
        v.literal("busy"),
        v.literal("empty"),
        v.literal("lost"),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const now = Date.now();
    if (args.extend) {
      const state = await heldState(ctx, args.ownerId, args.leaseToken);
      if (!state) return { claimed: false as const, reason: "lost" as const };
      if (state.drainRequested === true) return { claimed: true as const, drainWanted: true as const };
      if ((state.drainLeaseExpiresAt ?? 0) - now < PRICE_READ_EXTEND_UNDER_MS) {
        await ctx.db.patch(state._id, { drainLeaseExpiresAt: now + PRICE_READ_LEASE_MS, lastUpdated: now });
      }
      return { claimed: true as const };
    }
    const state = await listingStateOf(ctx, args.ownerId, "bsc");
    if (!state || !pushesCountsNow(state)) return { claimed: false as const, reason: "off" as const };
    const credential = await listingCredentialOf(ctx, args.ownerId, "bsc");
    if (!credential.hasCredentials || credential.needsReauth) return { claimed: false as const, reason: "off" as const };
    const hold = state.priceHold;
    if (hold) {
      if (now < holdEndsAt(hold)) return { claimed: false as const, reason: "held" as const };
      // Two failures in a row: only something queued since asks again.
      if (hold.again && !(await queuedSince(ctx, args.ownerId, hold.failedAt))) {
        return { claimed: false as const, reason: "held" as const };
      }
    }
    const leaseHeld = state.drainLeaseToken !== undefined && (state.drainLeaseExpiresAt ?? 0) > now;
    // A kicked or continuing drain not yet running: it goes first.
    const drainDue = state.drainScheduledAt !== undefined && now - state.drainScheduledAt < DRAIN_SCHEDULE_STALE_MS;
    if (leaseHeld || drainDue) return { claimed: false as const, reason: "busy" as const };
    if (!(await firstQueued(ctx, args.ownerId))) return { claimed: false as const, reason: "empty" as const };
    const quiet = args.gateQuietUntil;
    if (quiet !== undefined && quiet > now) {
      if (args.afterGate !== true) {
        await ctx.scheduler.runAt(quiet, internal.priceGuide.readQueued, { ownerId: args.ownerId, afterGate: true });
        // `holdEndsAt` of this is `quiet`.
        await ctx.db.patch(state._id, {
          priceHold: { failedAt: quiet - PRICE_READ_BACKOFF_MS, again: false, readDue: true },
        });
      }
      return { claimed: false as const, reason: "held" as const };
    }
    await ctx.db.patch(state._id, {
      drainLeaseToken: args.leaseToken,
      drainLeaseExpiresAt: now + PRICE_READ_LEASE_MS,
      drainLeaseFor: "prices",
      drainRunDeadAt: undefined,
      lastUpdated: now,
    });
    await ctx.scheduler.runAt(now + PRICE_READ_LEASE_MS + PRICE_WATCH_AFTER_MS, internal.priceGuide.watchPriceRead, {
      ownerId: args.ownerId,
      leaseToken: args.leaseToken,
    });
    return { claimed: true as const, ...(hold ? { afterFailure: true as const } : {}) };
  },
});

/**
 * A price read that was killed holds its lease with nobody to let it go, and a
 * listing kicked meanwhile only sets `drainRequested`. Scheduled by the claim
 * for the lease's end: a lease extended since is looked at again at its new end,
 * one that ran out is released as the read would have, which starts a waiting
 * drain, and one someone else holds or nobody holds is left alone.
 */
export const watchPriceRead = internalMutation({
  args: { ownerId: v.string(), leaseToken: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await listingStateOf(ctx, args.ownerId, "bsc");
    if (!state || state.drainLeaseToken !== args.leaseToken) return null;
    const expiresAt = state.drainLeaseExpiresAt ?? 0;
    if (expiresAt > Date.now()) {
      await ctx.scheduler.runAt(expiresAt + PRICE_WATCH_AFTER_MS, internal.priceGuide.watchPriceRead, args);
      return null;
    }
    await ctx.runMutation(internal.listingDrain.releaseDrain, {
      ownerId: args.ownerId,
      platform: "bsc",
      leaseToken: args.leaseToken,
      next: "done",
    });
    console.warn(JSON.stringify({ msg: "price_guide_read_died", platform: "bsc", operation: "watchPriceRead" }));
    return null;
  },
});

/**
 * Takes the owner's next queued checklist off the queue and stamps `triedAt`.
 * `yield`: a drain was asked for while this read held the lease, so it gives
 * the lease up first. `none`: nothing queued, or the lease is no longer ours.
 */
export const nextRead = internalMutation({
  args: { ownerId: v.string(), leaseToken: v.string() },
  returns: v.union(
    v.object({ kind: v.literal("read"), checklistId: v.id("selectorOptions"), conditionKey: v.string() }),
    v.object({ kind: v.literal("yield") }),
    v.object({ kind: v.literal("none") }),
  ),
  handler: async (ctx, args) => {
    const state = await heldState(ctx, args.ownerId, args.leaseToken);
    const row = state ? await firstQueued(ctx, args.ownerId) : null;
    if (!state || !row) return { kind: "none" as const };
    if (state.drainRequested === true) return { kind: "yield" as const };
    await ctx.db.patch(row._id, { queuedAt: undefined, triedAt: Date.now() });
    return { kind: "read" as const, checklistId: row.checklistId, conditionKey: row.conditionKey };
  },
});

/**
 * Puts a checklist this run took but did not read back on the queue, with no
 * `triedAt`, so nothing skips it as already tried.
 */
async function requeue(
  ctx: MutationCtx,
  ownerId: string,
  checklistId: Id<"selectorOptions">,
  conditionKey: string,
  now: number,
): Promise<void> {
  const row = await checklistRowOf(ctx, ownerId, checklistId, conditionKey);
  if (row) await ctx.db.patch(row._id, { queuedAt: now, triedAt: undefined });
}

const takenArgs = {
  ownerId: v.string(),
  leaseToken: v.string(),
  checklistId: v.id("selectorOptions"),
  conditionKey: v.string(),
};

/** A drain wanted the lease part-way through a checklist. */
export const requeueRead = internalMutation({
  args: takenArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await heldState(ctx, args.ownerId, args.leaseToken)) {
      await requeue(ctx, args.ownerId, args.checklistId, args.conditionKey, Date.now());
    }
    return null;
  },
});

/**
 * The marketplace did not answer a checklist's sheet read, or the sign-in for
 * it failed: holds this seller's price reads (`holdEndsAt`). `cold` (a 503)
 * puts the checklist back for one more try, `unsent` (NB's own gate held the
 * call) puts it back as never read, and `failed` leaves it tried. A first
 * failure schedules one read for the end of
 * the hold when anything is waiting; a second in a row (the call gate's own
 * sense: within its idle reset) schedules none and requeues no `cold` one.
 * `afterGate`: the read the gate deferred failed with nothing answered, which
 * counts as a second.
 */
export const readFailed = internalMutation({
  args: {
    ...takenArgs,
    how: v.union(v.literal("cold"), v.literal("unsent"), v.literal("failed")),
    afterGate: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await heldState(ctx, args.ownerId, args.leaseToken);
    if (!state) return null;
    const now = Date.now();
    const again =
      args.afterGate === true ||
      (state.priceHold !== undefined && now - state.priceHold.failedAt <= BSC_FAILURE_RUN_IDLE_RESET_MS);
    if (args.how === "unsent" || (args.how === "cold" && !again)) {
      await requeue(ctx, args.ownerId, args.checklistId, args.conditionKey, now);
    }
    const readDue = !again && (await firstQueued(ctx, args.ownerId)) !== null;
    if (readDue) {
      await ctx.scheduler.runAt(now + PRICE_READ_BACKOFF_MS, internal.priceGuide.readQueued, { ownerId: args.ownerId });
    }
    await ctx.db.patch(state._id, { priceHold: { failedAt: now, again, readDue } });
    return null;
  },
});

/** The marketplace answered again: the hold is over. */
export const readAnswered = internalMutation({
  args: { ownerId: v.string(), leaseToken: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await heldState(ctx, args.ownerId, args.leaseToken);
    if (state?.priceHold) await ctx.db.patch(state._id, { priceHold: undefined });
    return null;
  },
});

// ── Saving ─────────────────────────────────────────────────────────────────

const sheetPriceValidator = v.object({
  cardId: v.id("cardChecklist"),
  lastSoldCents: v.optional(v.number()),
  lowestListedCents: v.optional(v.number()),
});

/**
 * Saves one condition sheet's values for one checklist
 * (`lib/priceGuide.sheetPriceValues`), from a price read or from the drain.
 * Dropped when the owner is no longer connected. Only the cards in `values`
 * change, and only when a value differs: an absent or zero last sold keeps the
 * stored one, an absent or zero lowest listed (nothing is listed) clears it, and
 * a card with neither gets no row. `PRICE_SAVE_CARDS` cards a transaction, the rest on the scheduler. The
 * last one drops the rows of cards no longer in `cardIds` (the whole
 * checklist), works out the suggestion and stamps the checklist row: a price
 * read always, a drain only on a change or after `PRICE_SYNC_RESTAMP_MS`.
 */
export const saveSheetValues = internalMutation({
  args: {
    ownerId: v.string(),
    checklistId: v.id("selectorOptions"),
    conditionKey: v.string(),
    from: v.union(v.literal("priceRead"), v.literal("drain")),
    values: v.array(sheetPriceValidator),
    cardIds: v.array(v.id("cardChecklist")),
    /** An earlier transaction of this save changed something. */
    changed: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await listingStateOf(ctx, args.ownerId, "bsc");
    if (!state || !pushesCounts(state)) return null;
    const { ownerId, checklistId, conditionKey } = args;
    const now = Date.now();
    let changed = args.changed === true;

    for (const value of args.values.slice(0, PRICE_SAVE_CARDS)) {
      const stored = await ctx.db
        .query("priceGuideValues")
        .withIndex("by_owner_card", (q) => q.eq("ownerId", ownerId).eq("cardId", value.cardId))
        .order("desc")
        .collect();
      const row = stored.find((r) => r.source === SOURCE && r.conditionKey === conditionKey);
      const lastSoldCents = value.lastSoldCents ? value.lastSoldCents : row?.lastSoldCents;
      // A lowest listed of 0 is BuySportsCards saying nothing is listed.
      const lowestListedCents = value.lowestListedCents || undefined;
      if (!row) {
        if (lastSoldCents === undefined && lowestListedCents === undefined) continue;
        await ctx.db.insert("priceGuideValues", {
          ownerId,
          source: SOURCE,
          checklistId,
          conditionKey,
          cardId: value.cardId,
          lastSoldCents,
          lowestListedCents,
        });
        changed = true;
      } else if (
        row.lastSoldCents !== lastSoldCents ||
        row.lowestListedCents !== lowestListedCents ||
        row.checklistId !== checklistId
      ) {
        await ctx.db.patch(row._id, { checklistId, lastSoldCents, lowestListedCents });
        changed = true;
      }
    }

    if (args.values.length > PRICE_SAVE_CARDS) {
      await ctx.scheduler.runAfter(0, internal.priceGuide.saveSheetValues, {
        ...args,
        values: args.values.slice(PRICE_SAVE_CARDS),
        changed,
      });
      return null;
    }

    const rows = await ctx.db
      .query("priceGuideValues")
      .withIndex("by_owner_source_checklist_condition", (q) =>
        q.eq("ownerId", ownerId).eq("source", SOURCE).eq("checklistId", checklistId).eq("conditionKey", conditionKey),
      )
      .order("desc")
      .collect();
    const inChecklist = new Set<string>(args.cardIds);
    const counted = new Set<string>();
    const lastSold: number[] = [];
    for (const row of rows) {
      if (!inChecklist.has(row.cardId)) {
        await ctx.db.delete(row._id);
        changed = true;
        continue;
      }
      // Newest first, so a card's newest row is the one counted.
      if (counted.has(row.cardId)) continue;
      counted.add(row.cardId);
      if (row.lastSoldCents !== undefined) lastSold.push(row.lastSoldCents);
    }
    const suggestedCents = suggestedPriceCents(lastSold);

    const checklist = await checklistRowOf(ctx, ownerId, checklistId, conditionKey);
    if (!checklist) {
      await ctx.db.insert("priceGuideChecklists", {
        ownerId,
        source: SOURCE,
        checklistId,
        conditionKey,
        readAt: now,
        suggestedCents,
      });
      return null;
    }
    const fresh = checklist.readAt !== undefined && now - checklist.readAt <= PRICE_SYNC_RESTAMP_MS;
    if (args.from === "drain" && !changed && fresh && checklist.suggestedCents === suggestedCents) return null;
    await ctx.db.patch(checklist._id, { readAt: now, suggestedCents });
    return null;
  },
});

// ── The screens' reads ─────────────────────────────────────────────────────

/**
 * The keys an NB condition's values are saved under, the modern and the vintage
 * one. The two vocabularies share no key, so either match is exact and neither
 * needs the card's year read.
 */
function conditionKeysOf(condition: NbCondition): ReadonlySet<string> {
  return new Set([bscConditionFor(condition, "modern"), bscConditionFor(condition, "vintage")]);
}

export const cardPriceValidator = v.object({
  cardId: v.id("cardChecklist"),
  /** As asked; absent when the caller gave none and the default was used. */
  condition: v.optional(collectionCopyConditionValidator),
  lastSoldCents: v.optional(v.number()),
  lowestListedCents: v.optional(v.number()),
  readAt: v.optional(v.number()),
});

/**
 * The caller's saved values for up to `MAX_PRICE_CARDS_READ` cards, each in the
 * condition given, else the caller's default, and in no other. A card with no
 * value in it, and an id that is not a card id, are left out, as is an entry
 * marked `graded` (the values are raw sales). The same card may be asked about
 * in two conditions; the same pair is answered once.
 */
export const forCards = query({
  args: {
    cards: v.array(
      v.object({
        cardId: v.string(),
        condition: v.optional(collectionCopyConditionValidator),
        graded: v.optional(v.boolean()),
      }),
    ),
  },
  returns: v.array(cardPriceValidator),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    if (args.cards.length > MAX_PRICE_CARDS_READ) {
      refuse(COLLECTION_ERRORS.limit, `Ask for at most ${MAX_PRICE_CARDS_READ} cards at once.`);
    }
    if (args.cards.length === 0) return [];
    const fallback = await defaultConditionOf(ctx, ownerId);
    const readAtByChecklist = new Map<string, number | undefined>();
    const asked = new Set<string>();
    const out: (typeof cardPriceValidator.type)[] = [];
    for (const { cardId: raw, condition, graded } of args.cards) {
      if (graded === true) continue;
      const cardId = ctx.db.normalizeId("cardChecklist", raw);
      if (!cardId) continue;
      const pair = `${cardId}|${condition ?? ""}`;
      if (asked.has(pair)) continue;
      asked.add(pair);
      const keys = conditionKeysOf(condition ?? fallback);
      // Newest first, so a card's newest row is the one read.
      const stored = await ctx.db
        .query("priceGuideValues")
        .withIndex("by_owner_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
        .order("desc")
        .collect();
      const row = stored.find((r) => r.source === SOURCE && keys.has(r.conditionKey));
      if (!row || (row.lastSoldCents === undefined && row.lowestListedCents === undefined)) continue;
      const checklist = `${row.checklistId}|${row.conditionKey}`;
      if (!readAtByChecklist.has(checklist)) {
        const read = await checklistRowOf(ctx, ownerId, row.checklistId, row.conditionKey);
        readAtByChecklist.set(checklist, read?.readAt);
      }
      const readAt = readAtByChecklist.get(checklist);
      out.push({
        cardId,
        ...(condition !== undefined ? { condition } : {}),
        ...(row.lastSoldCents !== undefined ? { lastSoldCents: row.lastSoldCents } : {}),
        ...(row.lowestListedCents !== undefined ? { lowestListedCents: row.lowestListedCents } : {}),
        ...(readAt !== undefined ? { readAt } : {}),
      });
    }
    return out;
  },
});

export const checklistPriceValidator = v.object({
  checklistId: v.id("selectorOptions"),
  suggestedCents: v.number(),
  /** What to show for it, against the caller's common price (`suggestedPriceOffer`). */
  offer: v.union(v.literal("none"), v.literal("line"), v.literal("button")),
  readAt: v.number(),
});

/**
 * The suggested common price of up to `MAX_PRICE_CHECKLISTS_READ` of the
 * caller's checklists: the caller's default condition's, else that of the most
 * recently read condition that has one. A checklist with no suggestion, and an
 * id that is not one, are left out. Each says what to offer beside it, against
 * the common price the caller has saved for that checklist.
 */
export const forChecklists = query({
  args: { checklistIds: v.array(v.string()) },
  returns: v.array(checklistPriceValidator),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    if (args.checklistIds.length > MAX_PRICE_CHECKLISTS_READ) {
      refuse(COLLECTION_ERRORS.limit, `Ask for at most ${MAX_PRICE_CHECKLISTS_READ} checklists at once.`);
    }
    if (args.checklistIds.length === 0) return [];
    const keys = conditionKeysOf(await defaultConditionOf(ctx, ownerId));
    const out: (typeof checklistPriceValidator.type)[] = [];
    for (const raw of new Set(args.checklistIds)) {
      const checklistId = ctx.db.normalizeId("selectorOptions", raw);
      if (!checklistId) continue;
      const rows = await ctx.db
        .query("priceGuideChecklists")
        .withIndex("by_owner_checklist_source_condition", (q) =>
          q.eq("ownerId", ownerId).eq("checklistId", checklistId).eq("source", SOURCE),
        )
        .collect();
      const suggested = rows
        .flatMap((row) =>
          row.suggestedCents !== undefined && row.readAt !== undefined
            ? [{ conditionKey: row.conditionKey, suggestedCents: row.suggestedCents, readAt: row.readAt }]
            : [],
        )
        .sort((a, b) => b.readAt - a.readAt);
      const best = suggested.find((row) => keys.has(row.conditionKey)) ?? suggested[0];
      if (!best) continue;
      const common = await ctx.db
        .query("variantCommonPrices")
        .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", ownerId).eq("variantId", checklistId))
        .unique();
      out.push({
        checklistId,
        suggestedCents: best.suggestedCents,
        offer: suggestedPriceOffer(best.suggestedCents, common?.priceCents ?? null),
        readAt: best.readAt,
      });
    }
    return out;
  },
});

// ── Reading ────────────────────────────────────────────────────────────────

/** The lease went to someone else, or the owner stopped listing, mid-read. */
class LeaseLost extends Error {}
/** A drain is waiting for the lease: no further sheet call is made. */
class DrainWanted extends Error {}
/** The shared call gate is no longer clear: no further sheet call is made. */
class GateQuiet extends Error {}

/**
 * What one checklist's read means for the rest of the queue. `yield`: a drain
 * is waiting, and the checklist is back on the queue.
 */
type ReadOutcome = "next" | "stop" | "yield";

/** One run's session, and whether a hold is still to be cleared. */
interface Held {
  session?: BscSellerSession;
  afterFailure: boolean;
  /** This is the read the gate deferred, and nothing has answered it yet. */
  afterGate: boolean;
}

/**
 * True for a failure that says nothing about BSC itself: an answer NB cannot
 * read for this checklist, or a 4xx that is not a rate limit. Everything else
 * (a timeout, no connection, a 429 or 5xx, NB's own pacing, no sign-in) would
 * meet the next checklist too, and repeated failures open the call gate that
 * every seller shares.
 */
function isThisChecklistsFailure(failure: BscSellerFailure): boolean {
  if (failure.kind === "bad_response") return true;
  const status = failure.httpStatus;
  return failure.kind === "http" && status !== undefined && status < 500 && status !== 429;
}

/**
 * A failure of BSC or the way to it. A failed sign-in holds the next read too
 * (`readOne`); a pause does not.
 */
function isMarketplaceDown(failure: BscSellerFailure): boolean {
  if (failure.kind === "timeout" || failure.kind === "network" || failure.kind === "paced") return true;
  return failure.kind === "http" && (failure.httpStatus === 429 || (failure.httpStatus ?? 0) >= 500);
}

/**
 * Works the owner's queue: claims the lease once, then reads one checklist at a
 * time, one sheet call after another, until the queue is empty, a drain is
 * wanted, BSC stops answering, or `PRICE_READ_BUDGET_MS` is spent (checked
 * between checklists), and reschedules what is left. A lease held elsewhere is
 * retried once after `PRICE_READ_BACKOFF_MS`, then left: the rows go stale and
 * a later run queues them again. Each sheet is tried once per run; nothing
 * waits out a cold BSC. Any sign BSC is not answering, or a sign-in that fails,
 * ends the run at once; `readFailed` says what is read after the hold. The call
 * gate is asked before the claim (`claimPriceRead`) and again before each sheet
 * call, where a gate no longer clear ends the run as an unsent call does;
 * `afterGate` marks the read scheduled for when it should be clear.
 */
export const readQueued = internalAction({
  args: { ownerId: v.string(), retried: v.optional(v.boolean()), afterGate: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const startedAt = Date.now();
    const { ownerId } = args;
    const leaseToken = newToken();
    const gate = await ctx.runQuery(internal.bscCallGate.quietState, {
      key: bscCallDomainFor(ownerId).gateKey,
      failureLimit: PRICE_READ_GATE_FAILURE_LIMIT,
    });
    const afterGate = args.afterGate === true ? { afterGate: true } : {};
    const claim = await ctx.runMutation(internal.priceGuide.claimPriceRead, {
      ownerId,
      leaseToken,
      ...(gate.quietUntil !== null ? { gateQuietUntil: gate.quietUntil } : {}),
      ...afterGate,
    });
    if (!claim.claimed) {
      if (claim.reason === "busy" && args.retried !== true) {
        await ctx.scheduler.runAfter(PRICE_READ_BACKOFF_MS, internal.priceGuide.readQueued, {
          ownerId,
          retried: true,
          ...afterGate,
        });
      }
      return null;
    }

    const held: Held = {
      afterFailure: "afterFailure" in claim && claim.afterFailure === true,
      afterGate: args.afterGate === true,
    };
    let leftover = false;
    let sheets = 0;
    let drainScheduled = false;
    try {
      for (;;) {
        if (Date.now() - startedAt >= PRICE_READ_BUDGET_MS) {
          leftover = true;
          break;
        }
        const next = await ctx.runMutation(internal.priceGuide.nextRead, { ownerId, leaseToken });
        if (next.kind === "yield") {
          leftover = true;
          break;
        }
        if (next.kind === "none") break;
        sheets += 1;
        try {
          const { checklistId, conditionKey } = next;
          const outcome = await readOne(ctx, { ownerId, leaseToken, checklistId, conditionKey }, held);
          if (outcome === "yield") leftover = true;
          if (outcome !== "next") break;
        } catch (err) {
          if (err instanceof LeaseLost) break;
          // One checklist's failure is its own: the queue goes on.
          logReadFailed(err);
        }
      }
    } finally {
      try {
        const released = await ctx.runMutation(internal.listingDrain.releaseDrain, {
          ownerId,
          platform: "bsc",
          leaseToken,
          next: "done",
        });
        drainScheduled = released.scheduledInMs !== null;
      } finally {
        if (held.session) await closeBscSellerSession(ctx, held.session);
      }
    }
    if (leftover) {
      // A drain just scheduled takes the lease first.
      await ctx.scheduler.runAfter(
        drainScheduled ? PRICE_READ_BACKOFF_MS : DRAIN_CONTINUE_MS,
        internal.priceGuide.readQueued,
        { ownerId },
      );
    }
    console.log(
      JSON.stringify({
        msg: "price_guide_read",
        platform: "bsc",
        operation: "readQueued",
        sheets,
        durationMs: Date.now() - startedAt,
      }),
    );
    return null;
  },
});

/**
 * One queued checklist: the drain's own query scope (`variantSyncInput`), read
 * once, saved. Nothing of a checklist that was not read whole is saved.
 */
async function readOne(
  ctx: ActionCtx,
  args: { ownerId: string; leaseToken: string; checklistId: Id<"selectorOptions">; conditionKey: string },
  held: Held,
): Promise<ReadOutcome> {
  const { ownerId, leaseToken, checklistId, conditionKey } = args;
  const taken = { ownerId, leaseToken, checklistId, conditionKey };
  const input = await ctx.runQuery(internal.listingDrain.variantSyncInput, { ownerId, variantId: checklistId });
  // Only BSC's own condition keys of the set's era ever reach it.
  if (input.kind !== "ok" || !isBscConditionOfEra(conditionKey, input.era)) return "next";

  const cards: NbVariantCard[] = [];
  for (let cursor: string | null = null; ; ) {
    const page: { cards: NbVariantCard[]; cursor: string; isDone: boolean } = await ctx.runQuery(
      internal.listingDrain.variantCardsPage,
      { variantId: checklistId, cursor },
    );
    cards.push(...page.cards);
    if (page.isDone) break;
    cursor = page.cursor;
  }

  const holdReads = async (how: "cold" | "unsent" | "failed") => {
    await ctx.runMutation(internal.priceGuide.readFailed, {
      ...taken,
      how,
      ...(held.afterGate ? { afterGate: true } : {}),
    });
  };
  if (!held.session) {
    const opened = await openBscSellerSession(ctx, ownerId, { op: "priceRead" });
    if (!opened.ok) {
      // Or every checklist queued after this one would try the sign-in again.
      if (opened.failure.kind === "no_token") await holdReads("failed");
      return "stop";
    }
    held.session = opened.value;
  }
  let sheet: Awaited<ReturnType<typeof readSheets>>;
  try {
    sheet = await readSheets(ctx, held.session, input.requests, [conditionKey], undefined, undefined, async () => {
      const extended = await ctx.runMutation(internal.priceGuide.claimPriceRead, { ownerId, leaseToken, extend: true });
      if (!extended.claimed) throw new LeaseLost();
      if (extended.drainWanted) throw new DrainWanted();
      // Another seller's calls can open the gate part way through a run.
      const gate = await ctx.runQuery(internal.bscCallGate.quietState, {
        key: bscCallDomainFor(ownerId).gateKey,
        failureLimit: PRICE_READ_GATE_FAILURE_LIMIT,
      });
      if (gate.quietUntil !== null) throw new GateQuiet();
    });
  } catch (err) {
    if (err instanceof GateQuiet) {
      await holdReads("unsent");
      return "stop";
    }
    if (!(err instanceof DrainWanted)) throw err;
    await ctx.runMutation(internal.priceGuide.requeueRead, taken);
    return "yield";
  }
  const answered = sheet.ok || isThisChecklistsFailure(sheet.failure);
  if (answered) held.afterGate = false;
  if (answered && held.afterFailure) {
    await ctx.runMutation(internal.priceGuide.readAnswered, { ownerId, leaseToken });
    held.afterFailure = false;
  }
  if (!sheet.ok) {
    if (answered) return "next";
    if (sheet.failure.kind === "signed_out" || isMarketplaceDown(sheet.failure)) {
      await holdReads(isColdSheetAnswer(sheet.failure) ? "cold" : sheet.failure.kind === "paced" ? "unsent" : "failed");
    }
    return "stop";
  }

  const { values, counts } = sheetPriceValues({ rows: sheet.sheet.rows, cards, condition: conditionKey });
  await ctx.runMutation(internal.priceGuide.saveSheetValues, {
    ownerId,
    checklistId,
    conditionKey,
    from: "priceRead",
    values,
    cardIds: cards.map((card) => card.cardId),
  });
  logSheetPrices("priceRead", counts);
  return "next";
}

function logReadFailed(err: unknown): void {
  console.warn(
    JSON.stringify({
      msg: "price_guide_read_failed",
      platform: "bsc",
      operation: "readQueued",
      error: err instanceof Error ? err.name : "unknown",
    }),
  );
}

// ── Clearing ───────────────────────────────────────────────────────────────

/**
 * One more page of the clear `listingOutbox.stopListingForSite` starts when the
 * sign-in is removed. It deletes every row created before the removal
 * (`before`), even once the owner has connected again; rows made since stay. An
 * older row updated since goes too, and the next read saves it again.
 */
export const clearOwner = internalMutation({
  args: { ownerId: v.string(), before: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if ((await clearPriceGuidePage(ctx, args.ownerId, args.before)) === PRICE_GUIDE_CLEAR_ROWS) {
      await ctx.scheduler.runAfter(0, internal.priceGuide.clearOwner, args);
    }
    return null;
  },
});
