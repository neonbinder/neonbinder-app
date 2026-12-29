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
 * meanwhile. Listing comes first: a price read stops between sheets as soon as
 * a drain is wanted, refuses quietly while one runs, and never writes anything
 * a drain reads.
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
import { listingCredentialOf, listingStateOf, newToken, pushesCounts, pushesCountsNow } from "./listingOutbox";
import { DRAIN_CONTINUE_MS, readSheets } from "./listingDrain";
import {
  closeBscSellerSession,
  openBscSellerSession,
  type BscSellerSession,
} from "./adapters/bscSeller";
import { bscConditionFor, isBscConditionOfEra, type NbCondition } from "./lib/bscConditions";
import type { NbVariantCard } from "./lib/bscSheetPlan";
import { eraOfVariant } from "./lib/eraOfVariant";
import { logSheetPrices, sheetPriceValues, suggestedPriceCents } from "./lib/priceGuide";
import { clearPriceGuidePage, PRICE_GUIDE_CLEAR_ROWS } from "./lib/priceGuideWrites";

// ── Limits ─────────────────────────────────────────────────────────────────

/** A price read's hold on the owner's drain lease. */
export const PRICE_READ_LEASE_MS = 3 * 60 * 1000;
/** Extended before a sheet call only when less than this remains (past one call's 90 s). */
export const PRICE_READ_EXTEND_UNDER_MS = 100 * 1000;
/** How long one run of `readQueued` may start new sheets for. */
export const PRICE_READ_BUDGET_MS = 60 * 1000;
/** A `queuedAt` this old belongs to a read that never ran: queue it again. */
export const PRICE_QUEUED_STALE_MS = 10 * 60 * 1000;
/** A checklist tried this recently may still be in flight. */
export const PRICE_TRIED_RECENT_MS = 3 * 60 * 1000;
/** The wait before the one retry on a held lease, and before leftovers when a drain goes first. */
export const PRICE_READ_BACKOFF_MS = 60 * 1000;
/** Cards one `saveSheetValues` transaction writes; the rest follow on the scheduler. */
export const PRICE_SAVE_CARDS = 500;
/** A drain that changed nothing stamps `readAt` again only after this long. */
export const PRICE_SYNC_RESTAMP_MS = 60 * 60 * 1000;
/** Cards one `forCards` call may ask about. */
export const MAX_PRICE_CARDS_READ = 100;
/** Checklists one `forChecklists` call may ask about. */
export const MAX_PRICE_CHECKLISTS_READ = 200;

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

// ── Queueing ───────────────────────────────────────────────────────────────

interface QueueArgs {
  ownerId: string;
  checklistId: Id<"selectorOptions">;
  /** The run's condition; absent = the owner's default. */
  condition?: NbCondition;
  /** The run's start: a checklist already tried or read since is left alone. */
  since: number;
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
  if (row.queuedAt !== undefined && now - row.queuedAt < PRICE_QUEUED_STALE_MS) return false;
  if (row.triedAt !== undefined && now - row.triedAt < PRICE_TRIED_RECENT_MS) return false;
  if ((row.triedAt ?? 0) >= args.since || (row.readAt ?? 0) >= args.since) return false;
  await ctx.db.patch(row._id, { queuedAt: now });
  return true;
}

/**
 * Put one checklist on the owner's queue and start the reader. Writes nothing
 * unless the owner lists on BuySportsCards now, nor for a checklist already
 * queued, in flight, or tried or read since `since`.
 */
export const queueRead = internalMutation({
  args: {
    ownerId: v.string(),
    checklistId: v.id("selectorOptions"),
    condition: v.optional(collectionCopyConditionValidator),
    since: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await queueChecklist(ctx, args)) {
      await ctx.scheduler.runAfter(0, internal.priceGuide.readQueued, { ownerId: args.ownerId });
    }
    return null;
  },
});

/**
 * `queueRead` for every checklist a run's matched cards are on: a wide run's
 * cards name their own. Scheduled by the run's match sync, apart from it.
 */
export const queueRunReads = internalMutation({
  args: { runId: v.id("intakeRuns") },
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
      });
      queued ||= added;
    }
    if (queued) await ctx.scheduler.runAfter(0, internal.priceGuide.readQueued, { ownerId: run.userId });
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
 * marked `drainLeaseFor: "prices"`. Refuses quietly and changes nothing when the
 * owner does not list on BuySportsCards now, has no sign-in or one that needs
 * renewing (`off`), when another run holds the lease (`busy`), or when nothing
 * is queued (`empty`). It never makes the row dormant, never clears a kick or a
 * `drainRequested`, and never logs anyone in.
 *
 * `extend`: asked before each sheet call by the run already holding the lease.
 * It only ever lengthens that lease, and only when little of it is left.
 */
export const claimPriceRead = internalMutation({
  args: { ownerId: v.string(), leaseToken: v.string(), extend: v.optional(v.boolean()) },
  returns: v.union(
    v.object({ claimed: v.literal(true) }),
    v.object({
      claimed: v.literal(false),
      reason: v.union(v.literal("off"), v.literal("busy"), v.literal("empty"), v.literal("lost")),
    }),
  ),
  handler: async (ctx, args) => {
    const now = Date.now();
    if (args.extend) {
      const state = await heldState(ctx, args.ownerId, args.leaseToken);
      if (!state) return { claimed: false as const, reason: "lost" as const };
      if ((state.drainLeaseExpiresAt ?? 0) - now < PRICE_READ_EXTEND_UNDER_MS) {
        await ctx.db.patch(state._id, { drainLeaseExpiresAt: now + PRICE_READ_LEASE_MS, lastUpdated: now });
      }
      return { claimed: true as const };
    }
    const state = await listingStateOf(ctx, args.ownerId, "bsc");
    if (!state || !pushesCountsNow(state)) return { claimed: false as const, reason: "off" as const };
    const credential = await listingCredentialOf(ctx, args.ownerId, "bsc");
    if (!credential.hasCredentials || credential.needsReauth) return { claimed: false as const, reason: "off" as const };
    if (state.drainLeaseToken !== undefined && (state.drainLeaseExpiresAt ?? 0) > now) {
      return { claimed: false as const, reason: "busy" as const };
    }
    if (!(await firstQueued(ctx, args.ownerId))) return { claimed: false as const, reason: "empty" as const };
    await ctx.db.patch(state._id, {
      drainLeaseToken: args.leaseToken,
      drainLeaseExpiresAt: now + PRICE_READ_LEASE_MS,
      drainLeaseFor: "prices",
      drainRunDeadAt: undefined,
      lastUpdated: now,
    });
    return { claimed: true as const };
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
 * value in it, and an id that is not a card id, are left out. The same card may
 * be asked about in two conditions; the same pair is answered once.
 */
export const forCards = query({
  args: {
    cards: v.array(v.object({ cardId: v.string(), condition: v.optional(collectionCopyConditionValidator) })),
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
    for (const { cardId: raw, condition } of args.cards) {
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
  readAt: v.number(),
});

/**
 * The suggested common price of up to `MAX_PRICE_CHECKLISTS_READ` of the
 * caller's checklists: the caller's default condition's, else that of the most
 * recently read condition that has one. A checklist with no suggestion, and an
 * id that is not one, are left out.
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
      if (best) out.push({ checklistId, suggestedCents: best.suggestedCents, readAt: best.readAt });
    }
    return out;
  },
});

// ── Reading ────────────────────────────────────────────────────────────────

/** The lease went to someone else, or the owner stopped listing, mid-read. */
class LeaseLost extends Error {}

/**
 * Works the owner's queue: claims the lease once, then reads one checklist's
 * sheet at a time until the queue is empty, `PRICE_READ_BUDGET_MS` is spent or a
 * drain is wanted, and reschedules what is left. A lease held elsewhere is
 * retried once after `PRICE_READ_BACKOFF_MS`, then left: the rows go stale and
 * a later run queues them again. Each sheet is tried once; nothing waits out a
 * cold BSC (the next run asks again).
 */
export const readQueued = internalAction({
  args: { ownerId: v.string(), retried: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const startedAt = Date.now();
    const { ownerId } = args;
    const leaseToken = newToken();
    const claim = await ctx.runMutation(internal.priceGuide.claimPriceRead, { ownerId, leaseToken });
    if (!claim.claimed) {
      if (claim.reason === "busy" && args.retried !== true) {
        await ctx.scheduler.runAfter(PRICE_READ_BACKOFF_MS, internal.priceGuide.readQueued, { ownerId, retried: true });
      }
      return null;
    }

    const held: { session?: BscSellerSession } = {};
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
          const outcome = await readOne(ctx, { ownerId, leaseToken, ...next }, held);
          if (outcome === "stop") break;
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
    // A drain just scheduled takes the lease first.
    if (leftover) {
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
 * once, saved. `stop` when no later read could do better (no session, signed
 * out, paused).
 */
async function readOne(
  ctx: ActionCtx,
  args: { ownerId: string; leaseToken: string; checklistId: Id<"selectorOptions">; conditionKey: string },
  held: { session?: BscSellerSession },
): Promise<"next" | "stop"> {
  const { ownerId, leaseToken, checklistId, conditionKey } = args;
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

  if (!held.session) {
    const opened = await openBscSellerSession(ctx, ownerId, { op: "priceRead" });
    if (!opened.ok) return "stop";
    held.session = opened.value;
  }
  const sheet = await readSheets(ctx, held.session, input.requests, [conditionKey], undefined, undefined, async () => {
    const extended = await ctx.runMutation(internal.priceGuide.claimPriceRead, { ownerId, leaseToken, extend: true });
    if (!extended.claimed) throw new LeaseLost();
  });
  if (!sheet.ok) {
    const { kind } = sheet.failure;
    return kind === "signed_out" || kind === "paused" || kind === "no_token" ? "stop" : "next";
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
 * sign-in is removed. Stands down once the owner lists again, as
 * `listingSync.clearOutboxPage` does.
 */
export const clearOwner = internalMutation({
  args: { ownerId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await listingStateOf(ctx, args.ownerId, "bsc");
    if (state && pushesCounts(state)) return null;
    if ((await clearPriceGuidePage(ctx, args.ownerId)) === PRICE_GUIDE_CLEAR_ROWS) {
      await ctx.scheduler.runAfter(0, internal.priceGuide.clearOwner, { ownerId: args.ownerId });
    }
    return null;
  },
});
