/**
 * NEO-749 — the MySlabs half of the per-owner listing drainer.
 *
 * MySlabs is a SLAB-level platform: NB makes one live listing per (owner,
 * card, listing key) on the collector's own MySlabs account, keyed by the SKU
 * NB owns (`NB3-<owner>-<cardId>-<R-A..E | G-grader-grade[-cert]>`, sent as the slab's
 * `external_id`, `lib/myslabsListing`). A key is one listing at a time, however
 * many identical copies stand behind it (Jason). NB is the only truth: whether
 * to list at all is NB's count of the card in LISTED boxes, the price the
 * copy's own price (a slab never takes the common price), the text NB's stored
 * title (plus grader and grade on a slab), the photos NB's own copy photos
 * (MySlabs fetches NB's copy-photo URL and re-hosts it at create). Nothing
 * MySlabs says decides NB behaviour; what NB keeps of MySlabs is linkage
 * (`myslabsListingLinks`: the slab id, and what NB last sent).
 *
 * The drain shares NEO-370's machinery (`listingDrain`): the owner lease
 * (`claimDrain`, which for MySlabs also refuses an unwired deployment and a
 * throttled owner), the per-variant walk of the outbox, the variant's copies
 * and the sync record's counts and problems. Per variant it:
 *
 *   1. folds the owner's copies into targets (`foldMyslabsTargets`: listed
 *      boxes only, grouped per card and key) and holds back a card with no
 *      condition, no photo, a grader MySlabs does not take, no year or a
 *      too-long title; a card with no price of its own (MySlabs never takes the
 *      common price) is not listed and not reported (NEO-803), and a price under
 *      the owner's minimum is not listed and only counted (`belowMinimum`, one
 *      summary number);
 *   2. reads NB's link rows for the cards in play and decides per listing
 *      what changed: nothing, a full PUT (only when what NB last sent
 *      differs), a POST (a new listing, or one after a sale or a withdraw);
 *   3. POSTs a new slab behind a written `posting` intent, and after a crash
 *      (`posting` still on the row) first looks for the SKU on the seller's
 *      own slabs before posting again, so a slab made but never recorded is
 *      adopted, never duplicated;
 *   4. withdraws a live slab whose count went to 0, or whose card NB can no
 *      longer list (`DELETE`, offers rejected; the link goes `ended`);
 *   5. writes the link rows as each step lands and the variant's summary.
 *
 * A live slab whose card NB can no longer list at all (no price of its own,
 * under the minimum, no copy with a photo) is withdrawn like a count at zero,
 * and posts again once that is fixed (NEO-973). Every other hold leaves a live
 * slab as it is: a hold is "NB can't say", never "zero". A slab `pending`
 * payment is never PUT or DELETEd. A 429 parks the owner until MySlabs' own
 * time (`throttledUntil`) and schedules the drain for then. Errors are per
 * variant; a dead session, a pause, a non-seller account or a throttle stops
 * the whole drain.
 */
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { myslabsListingTargetValidator } from "./schema";
import { copyPhotoReadUrl } from "./copyPhotos";
import { getCurrentUserId } from "./auth";
import { enqueueListingCards, scheduleLinkedDrain } from "./listingOutbox";
import {
  DRAIN_BUDGET_MS,
  MAX_STORED_PROBLEMS,
  ProgressLedger,
  distinctCards,
  newToken,
  settleRows,
  type CopyOut,
  type DrainCtx,
  type DrainOptions,
  type DrainReport,
  type FinishOutcome,
  type StoredProblem,
} from "./listingDrain";
import {
  MYSLABS_IMAGE_URL_MAX,
  buildMyslabsSlabBody,
  myslabsMinimumOfferCents,
  copyPhotoTokenOfKey,
  foldMyslabsTargets,
  myslabsSkuOwnerPart,
  myslabsCategoryOf,
  myslabsContentHash,
  assignMyslabsKeys,
  myslabsListingKey,
  MYSLABS_TITLE_MAX,
  myslabsListingText,
  myslabsYearOf,
  type MyslabsHold,
  type MyslabsListingTarget,
  type MyslabsTarget,
} from "./lib/myslabsListing";
import { compareCopiesOldestFirst } from "./lib/listingCopyOrder";
import { copyListingTitles } from "./lib/copyListingTitle";
import { storedProblems } from "../lib/collection/sync-report";
import { myslabsSettingsOf } from "./lib/myslabsSettings";
import { dropMyslabsHold, hasMyslabsHold } from "./lib/myslabsHold";
import { refusalDetail } from "./lib/refusalDetail";
import { isStandingRefusal, refusedStatusOf } from "./lib/listingStuck";
import type { StuckSet } from "./stuckListings";
import {
  createSlab,
  deleteSlab,
  findSlabByExternalId,
  openMyslabsSellerSession,
  sayMyslabsFailure,
  updateSlab,
  type MyslabsFailure,
  type MyslabsSellerSession,
} from "./adapters/myslabsSeller";

// ── Limits ─────────────────────────────────────────────────────────────────

/** Cards one facts / links / photos read covers. */
const READ_CHUNK = 50;
/** Link rows one card may have (a graded copy each, plus the raw conditions). */
const LINKS_PER_CARD = 500;
/** Cards one links read covers: every card full is 8,000 rows, under the 8,192 a query may return. */
const LINK_CARD_CHUNK = 16;
const MAX_DETAIL = 160;
/** Links read to find a live one with a slab id, or a posting one (`ownerHasLiveOrPostingMyslabsSlab`). */
const LIVE_SLAB_PROBE = 20;

/** Earlier slab ids one link remembers (`myslabsListingLinks.previousSlabIds`). */
const MAX_PREVIOUS_SLAB_IDS = 5;

type Platform = "myslabs";

// ── Reads ──────────────────────────────────────────────────────────────────

/**
 * What one variant's MySlabs push reads from NB besides copies: its set (the
 * copy index's key), the owner's common price (raw copies only), the owner's
 * three settings with their defaults, and the account key NB binds the seller
 * account by.
 */
export const myslabsVariantInput = internalQuery({
  args: { ownerId: v.string(), variantId: v.id("selectorOptions") },
  returns: v.union(
    v.object({ kind: v.literal("gone") }),
    v.object({
      kind: v.literal("ok"),
      setId: v.union(v.id("selectorOptions"), v.null()),
      settings: v.object({
        minimumCents: v.number(),
        allowOffers: v.boolean(),
        shippingCents: v.number(),
        minimumOfferPercent: v.number(),
      }),
      accountKey: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const leaf = await ctx.db.get(args.variantId);
    if (!leaf) return { kind: "gone" as const };
    let setId: Id<"selectorOptions"> | null = null;
    let cursor: Doc<"selectorOptions"> | null = leaf;
    for (let depth = 0; cursor && depth < 16; depth += 1) {
      if (cursor.level === "setName") {
        setId = cursor._id;
        break;
      }
      cursor = cursor.parentId ? await ctx.db.get(cursor.parentId) : null;
    }
    const row = await ctx.db
      .query("myslabsSellerSettings")
      .withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId))
      .unique();
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", args.ownerId))
      .unique();
    return {
      kind: "ok" as const,
      setId,
      settings: myslabsSettingsOf(row),
      accountKey: profile?.marketplaceAccountIds?.myslabsAccountKey ?? null,
    };
  },
});

const pushedValidator = v.object({
  priceCents: v.number(),
  shippingCents: v.number(),
  allowOffer: v.boolean(),
  minimumOfferCents: v.optional(v.number()),
  contentHash: v.string(),
});

const statusValidator = v.union(
  v.literal("posting"),
  v.literal("live"),
  v.literal("pending"),
  v.literal("ended"),
  v.literal("sold"),
);

const linkOutValidator = v.object({
  linkId: v.id("myslabsListingLinks"),
  cardId: v.id("cardChecklist"),
  listingKey: v.string(),
  target: myslabsListingTargetValidator,
  sku: v.string(),
  slabId: v.union(v.string(), v.null()),
  copyId: v.union(v.id("collectionCopies"), v.null()),
  photoCopyId: v.union(v.id("collectionCopies"), v.null()),
  status: statusValidator,
  pushed: v.union(pushedValidator, v.null()),
  /** NEO-982: the photo tokens last sent; null on a row from before they were recorded. */
  photoTokens: v.union(v.array(v.string()), v.null()),
  /** NEO-982: flagged as stuck (`stuckListings`). */
  stuck: v.boolean(),
});
type LinkOut = typeof linkOutValidator.type;

/** The owner's MySlabs link rows for some cards (every key). */
export const myslabsLinksForCards = internalQuery({
  args: { ownerId: v.string(), cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(linkOutValidator),
  handler: async (ctx, args) => {
    const out: LinkOut[] = [];
    for (const cardId of args.cardIds.slice(0, LINK_CARD_CHUNK)) {
      const rows = await ctx.db
        .query("myslabsListingLinks")
        .withIndex("by_owner_card_key", (q) => q.eq("ownerId", args.ownerId).eq("cardId", cardId))
        .take(LINKS_PER_CARD);
      for (const row of rows) {
        out.push({
          linkId: row._id,
          cardId: row.cardId,
          listingKey: row.listingKey,
          target: row.target,
          sku: row.sku,
          slabId: row.slabId ?? null,
          copyId: row.copyId ?? null,
          photoCopyId: row.photoCopyId ?? null,
          status: row.status,
          pushed: row.pushed ?? null,
          photoTokens: row.photoTokens ?? null,
          stuck: row.stuck !== undefined,
        });
      }
    }
    return out;
  },
});

/**
 * NEO-819 (Jason, 2026-12-13) — whether NB has a MySlabs slab for this owner
 * (any card, any set) that is, or may be, live: a `live` link carrying a slab
 * id, or a `posting` link (a create whose answer may have been lost). An empty
 * for-sale list read back while this is true is not believed
 * (`findSlabByExternalId` answers `unconfirmed`); with neither, the empty list
 * is trusted.
 */
export const ownerHasLiveOrPostingMyslabsSlab = internalQuery({
  args: { ownerId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const live = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_status", (q) => q.eq("ownerId", args.ownerId).eq("status", "live"))
      .take(LIVE_SLAB_PROBE);
    if (live.some((l) => l.slabId !== undefined)) return true;
    const posting = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_status", (q) => q.eq("ownerId", args.ownerId).eq("status", "posting"))
      .first();
    return posting !== null;
  },
});

// ── Writes ─────────────────────────────────────────────────────────────────

/**
 * NEO-979 — says which copy each slab is for, once. It writes `copyId` and
 * nothing else: the run's read of status and times may be behind.
 */
export const claimMyslabsLinkCopies = internalMutation({
  args: {
    ownerId: v.string(),
    claims: v.array(v.object({ linkId: v.id("myslabsListingLinks"), copyId: v.id("collectionCopies") })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const claim of args.claims.slice(0, 200)) {
      const row = await ctx.db.get(claim.linkId);
      if (row && row.ownerId === args.ownerId && row.copyId === undefined) {
        await ctx.db.patch(row._id, { copyId: claim.copyId });
      }
    }
    return null;
  },
});

const linkWriteValidator = v.object({
  cardId: v.id("cardChecklist"),
  listingKey: v.string(),
  target: myslabsListingTargetValidator,
  sku: v.string(),
  status: statusValidator,
  /** NEO-979: the distinct copy the slab is for; set once, never cleared. */
  copyId: v.optional(v.id("collectionCopies")),
  /** NEO-979: the copy whose photos this POST or PUT sends. Absent keeps the stored value. */
  photoCopyId: v.optional(v.id("collectionCopies")),
  /** NEO-982: the photo tokens it sends. Absent keeps the stored value. */
  photoTokens: v.optional(v.array(v.string())),
  /** The id MySlabs gave the slab. Absent keeps the stored one, except on `posting` (see below). */
  slabId: v.optional(v.string()),
  /** What NB just sent. Absent keeps the stored value. */
  pushed: v.optional(pushedValidator),
});
type LinkWrite = typeof linkWriteValidator.type;

/**
 * Upserts link rows (one per owner, card, key). Only the run holding the
 * owner's drain lease may create a row from nothing; a slab NB made on
 * MySlabs stays linked even if the run lost its lease mid-step (product
 * invariant 5), so a write that carries a slab id is recorded regardless. A
 * field absent on a write keeps the stored value, except that a `posting`
 * write clears the slab id (nothing is made yet) and moves the old one into
 * `previousSlabIds`, so a late sale on it still routes.
 */
export const recordMyslabsLinks = internalMutation({
  args: { ownerId: v.string(), leaseToken: v.string(), links: v.array(linkWriteValidator) },
  returns: v.object({ written: v.number() }),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", args.ownerId).eq("platform", "myslabs"))
      .unique();
    const leaseHeld = state?.drainLeaseToken === args.leaseToken;
    const now = Date.now();
    let written = 0;
    for (const link of args.links.slice(0, 200)) {
      const existing = await ctx.db
        .query("myslabsListingLinks")
        .withIndex("by_owner_card_key", (q) =>
          q.eq("ownerId", args.ownerId).eq("cardId", link.cardId).eq("listingKey", link.listingKey),
        )
        .unique();
      const previous = existing?.previousSlabIds ?? [];
      // A new id replaces the old: the old one is remembered, never lost.
      const replaced =
        existing?.slabId !== undefined &&
        (link.status === "posting" || (link.slabId !== undefined && link.slabId !== existing.slabId))
          ? existing.slabId
          : undefined;
      const remembered =
        replaced !== undefined && !previous.includes(replaced)
          ? { previousSlabIds: [replaced, ...previous].slice(0, MAX_PREVIOUS_SLAB_IDS) }
          : {};
      const fields = {
        sku: link.sku,
        status: link.status,
        ...(link.copyId !== undefined ? { copyId: link.copyId } : {}),
        ...(link.photoCopyId !== undefined ? { photoCopyId: link.photoCopyId } : {}),
        ...(link.photoTokens !== undefined ? { photoTokens: link.photoTokens } : {}),
        ...remembered,
        ...(link.status === "posting" ? { slabId: undefined } : link.slabId !== undefined ? { slabId: link.slabId } : {}),
        ...(link.pushed !== undefined ? { pushed: link.pushed } : {}),
        lastPushedAt: now,
        lastUpdated: now,
      };
      if (existing) {
        // NEO-982: a push, a take-down or the sale path taking over ends the "stuck" mark.
        const landed = link.status !== "live" || link.pushed !== undefined;
        await ctx.db.patch(existing._id, { ...fields, ...(landed ? { stuck: undefined } : {}) });
      } else if (leaseHeld || link.slabId !== undefined) {
        await ctx.db.insert("myslabsListingLinks", {
          ownerId: args.ownerId,
          cardId: link.cardId,
          listingKey: link.listingKey,
          target: link.target,
          sku: link.sku,
          status: link.status,
          ...(link.copyId !== undefined ? { copyId: link.copyId } : {}),
          ...(link.photoCopyId !== undefined ? { photoCopyId: link.photoCopyId } : {}),
          ...(link.photoTokens !== undefined ? { photoTokens: link.photoTokens } : {}),
          ...(link.slabId !== undefined && link.status !== "posting" ? { slabId: link.slabId } : {}),
          ...(link.pushed !== undefined ? { pushed: link.pushed } : {}),
          lastPushedAt: now,
          lastUpdated: now,
        });
      } else {
        continue;
      }
      written += 1;
    }
    return { written };
  },
});

/**
 * MySlabs answered 429 and named a wait: parks the owner (`throttledUntil`;
 * `claimDrain` and the poll refuse until then) and schedules the drain for
 * that moment. Only the run holding the lease writes. Returns the time, or
 * null when it did not write.
 */
export const recordMyslabsThrottle = internalMutation({
  args: { ownerId: v.string(), leaseToken: v.string(), waitMs: v.number() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", args.ownerId).eq("platform", "myslabs"))
      .unique();
    if (!state || state.drainLeaseToken !== args.leaseToken) return null;
    const now = Date.now();
    // A second past MySlabs' own time, so the claim finds the stamp in the past.
    const delayMs = Math.max(0, args.waitMs) + 1000;
    const until = now + delayMs;
    const link = await scheduleLinkedDrain(ctx, { ownerId: args.ownerId, platform: "myslabs", delayMs });
    await ctx.db.patch(state._id, { throttledUntil: until, drainScheduledAt: now, ...link, lastUpdated: now });
    return until;
  },
});

/**
 * NEO-774 — "Not on MySlabs? List it". A card whose slab-create answer was lost
 * is held `mayBeListed` only when MySlabs' for-sale list came back empty while
 * NB has a slab on the account that is, or may be, live (NEO-819: that is the
 * account's vacation mode; any other list is believed, and a SKU missing from
 * it, and from the sold list, is posted). The
 * drain never POSTs a second slab on that unreliable list. The collector,
 * who can look at MySlabs, says it is not there: this ends the card's `posting`
 * link (no slab id) so the next Sync lists it afresh, clears the hold, and
 * queues the card as an edit does. Safe to press twice (the second finds
 * nothing held and refuses). Refuses a card that is not the caller's, one with
 * no `mayBeListed` hold, and any link that is live, pending, sold or carries a
 * slab id (those are never touched).
 */
export const releaseMyslabsPosting = mutation({
  args: { cardId: v.id("cardChecklist") },
  returns: v.union(v.object({ ok: v.literal(true) }), v.object({ ok: v.literal(false), error: v.string() })),
  handler: async (ctx, args) => {
    const ownerId = await getCurrentUserId(ctx);
    if (!ownerId) return { ok: false as const, error: "Sign in to do that." };
    const refuse = { ok: false as const, error: "NeonBinder is not holding this card for MySlabs." };
    // A run holds the owner's lease: it reads and writes these same links and
    // the sync record, so a release now would race it. Nothing renews the lease,
    // so a long run outlives its expiry: refuse for as long as the token is held
    // and the run is not known dead. The watcher (`watchDrainRun`) stamps
    // `drainRunDeadAt` when the run ends and clears the token after its grace,
    // so a crashed run cannot block a release forever.
    const ownerState = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", "myslabs"))
      .unique();
    if (ownerState?.drainLeaseToken !== undefined && ownerState.drainRunDeadAt === undefined) {
      return { ok: false as const, error: "A sync is running. Try again in a moment." };
    }
    // The caller's own links only: the index prefix is the owner.
    const links = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", ownerId).eq("cardId", args.cardId))
      .take(LINKS_PER_CARD);
    const unconfirmed = links.filter((l) => l.status === "posting" && l.slabId === undefined);
    if (unconfirmed.length === 0) return refuse;
    // The hold: the variant's last MySlabs sync record names this card `mayBeListed`.
    const card = await ctx.db.get(args.cardId);
    if (!card) return refuse;
    const sync = await ctx.db
      .query("marketplaceListingSyncs")
      .withIndex("by_owner_variant_platform", (q) =>
        q.eq("ownerId", ownerId).eq("variantId", card.selectorOptionId).eq("platform", "myslabs"),
      )
      .unique();
    if (!sync || !hasMyslabsHold(sync, args.cardId)) return refuse;
    const now = Date.now();
    for (const link of unconfirmed) await ctx.db.patch(link._id, { status: "ended", lastUpdated: now });
    await dropMyslabsHold(ctx, sync, args.cardId, now);
    await enqueueListingCards(ctx, { ownerId, cardIds: [args.cardId], platforms: ["myslabs"] });
    return { ok: true as const };
  },
});

// ── The drain ──────────────────────────────────────────────────────────────

type VariantResult =
  | { kind: "ok" }
  | { kind: "error" }
  | { kind: "skipped" }
  | { kind: "stop"; failure: MyslabsFailure }
  | { kind: "off" }
  | { kind: "sellerConflict" };

/** What one run learns once and reuses across variants. */
interface RunState {
  session: MyslabsSellerSession | null;
  sessionFailure: MyslabsFailure | null;
  boundAccount: string | null;
}

/** A failure that ends the whole drain: every later call would fail the same way (or the owner is parked). */
const STOPPING: ReadonlySet<MyslabsFailure["kind"]> = new Set([
  "signed_out",
  "paused",
  "no_token",
  "notConfigured",
  "notSeller",
  "throttled",
]);

/** The MySlabs steps a variant run takes, in order (`marketplaceListingSyncs.progress`): PUT, POST, DELETE. */
type MyslabsStep = "offers" | "publish" | "withdraw";

/**
 * What the Sync status tab says when MySlabs stops a whole step: which step,
 * and what the seller can do. `refused` is MySlabs saying no (a 4xx); `busy`
 * is MySlabs busy, slow, unreachable or unreadable. MySlabs' status stays in
 * the structured log lines.
 */
export const MYSLABS_STEP_SAYS: Record<MyslabsStep, { refused: string; busy: string }> = {
  offers: {
    refused: "MySlabs turned down this set's price and detail changes. Press Sync to try again; if it keeps happening, let us know.",
    busy: "MySlabs wasn't taking changes just now. This set catches up on the next sync, or press Sync.",
  },
  publish: {
    refused: "MySlabs wouldn't put this set's slabs up. Check your MySlabs seller account, then press Sync.",
    busy: "MySlabs wasn't taking new slabs just now. They go up on the next sync, or press Sync.",
  },
  withdraw: {
    refused: "MySlabs wouldn't take down the slabs that sold out here. Press Sync to try again, or end them on MySlabs.",
    busy: "MySlabs wasn't taking slabs down just now. NeonBinder tries again on the next sync, or press Sync.",
  },
};

/** One card MySlabs turned down, by step. The fallback: shown only when MySlabs' refusal carried no readable reason (NEO-762). */
export const MYSLABS_CARD_REJECTED: Record<MyslabsStep, string> = {
  offers: "Its price or details didn't go through. Check the card, then press Sync.",
  publish: "It didn't go up. Check the card's photos and details, then press Sync.",
  withdraw: "MySlabs didn't take NeonBinder's zero for this listing.",
};

/** A step's failure in NB words: the adapter's own sentences for a session, seller or throttle; the step's for the rest. */
export function sayMyslabsStepFailure(step: MyslabsStep, failure: MyslabsFailure): string {
  const says = MYSLABS_STEP_SAYS[step];
  if (failure.kind === "timeout" || failure.kind === "network") return says.busy;
  return sayMyslabsFailure(failure, says.refused, says.busy);
}

const SELLER_CONFLICT_ERROR =
  "This MySlabs seller account already lists from another NeonBinder account, so NeonBinder stopped listing from this one.";
const STOPPED_ERROR = "Listing on MySlabs stopped part-way through (MySlabs was disconnected).";
const UNKNOWN_ACCOUNT_ERROR =
  "NeonBinder doesn't know which MySlabs account this is. Add your MySlabs key again in Profile → Credentials → MySlabs.";

/**
 * The MySlabs drain (`listingDrain.drainOwnerImpl` dispatches here). Same
 * shape as the eBay one: claim the owner, walk variants until the budget runs
 * out, release (rescheduling when work remains).
 */
export async function drainMyslabsOwnerImpl(
  ctx: DrainCtx,
  args: { ownerId: string; platform: Doc<"listingOutbox">["platform"]; fullVariantIds?: Array<Id<"selectorOptions">>; kickToken?: string },
  opts: DrainOptions = {},
): Promise<DrainReport> {
  const platform: Platform = "myslabs";
  const now = opts.now ?? Date.now;
  const budgetMs = opts.budgetMs ?? DRAIN_BUDGET_MS;
  const startedAt = now();
  const leaseToken = newToken();
  const report: DrainReport = { claimed: false, variants: [], stoppedFor: "done" };

  const claim = await ctx.runMutation(internal.listingDrain.claimDrain, {
    ownerId: args.ownerId,
    platform,
    leaseToken,
    ...(args.fullVariantIds ? { fullVariantIds: args.fullVariantIds } : {}),
    ...(args.kickToken !== undefined ? { kickToken: args.kickToken } : {}),
  });
  if (!claim.claimed) {
    report.stoppedFor =
      claim.reason === "noCredentials"
        ? "noCredentials"
        : claim.reason === "needsReauth"
          ? "needsReauth"
          : claim.reason === "throttled"
            ? "throttled"
            : "notClaimed";
    return report;
  }
  report.claimed = true;

  const run: RunState = { session: null, sessionFailure: null, boundAccount: null };
  let next: "continue" | "done" | "stop" = "done";
  const fullQueue = [...new Set(args.fullVariantIds ?? [])];
  try {
    const done = new Set<string>();
    let afterVariantId: Id<"selectorOptions"> | undefined;
    for (;;) {
      if (now() - startedAt >= budgetMs) {
        report.stoppedFor = "budget";
        next = "continue";
        break;
      }
      let variantId: Id<"selectorOptions"> | null;
      let full = false;
      if (fullQueue.length > 0) {
        variantId = fullQueue.shift() ?? null;
        full = true;
      } else {
        variantId = await ctx.runQuery(internal.listingDrain.nextOutboxVariant, {
          ownerId: args.ownerId,
          platform,
          ...(afterVariantId ? { afterVariantId } : {}),
        });
        if (variantId === null) break;
        afterVariantId = variantId;
        if (done.has(variantId)) continue;
      }
      if (variantId === null) continue;
      done.add(variantId);
      const result = await syncMyslabsVariant(ctx, { ownerId: args.ownerId, variantId, full, leaseToken }, run, opts);
      report.variants.push({ variantId, result: result.kind === "stop" ? "stop" : result.kind });
      if (result.kind === "sellerConflict") {
        report.stoppedFor = "sellerConflict";
        next = "stop";
        fullQueue.length = 0;
        break;
      }
      if (result.kind === "off") {
        report.stoppedFor = "listingOff";
        fullQueue.length = 0;
        break;
      }
      if (result.kind === "stop") {
        report.stoppedFor =
          result.failure.kind === "paused"
            ? "paused"
            : result.failure.kind === "no_token"
              ? "noToken"
              : result.failure.kind === "notConfigured"
                ? "notConfigured"
                : result.failure.kind === "throttled"
                  ? "throttled"
                  : result.failure.kind === "notSeller"
                    ? "notSeller"
                    : "signedOut";
        next = "stop";
        if (full) fullQueue.unshift(variantId);
        break;
      }
    }
  } finally {
    await ctx.runMutation(internal.listingDrain.releaseDrain, {
      ownerId: args.ownerId,
      platform,
      leaseToken,
      next,
      ...(fullQueue.length > 0 ? { leftoverFullVariantIds: fullQueue } : {}),
    });
  }
  console.log(
    JSON.stringify({
      msg: "listing_drain",
      platform,
      operation: "drainOwner",
      variants: report.variants.length,
      stoppedFor: report.stoppedFor,
      durationMs: now() - startedAt,
    }),
  );
  return report;
}

/** One planned listing write: a full PUT onto a slab NB holds, or a POST of a new one. */
/** What a live slab carries, as NB last sent it; `minimumOfferCents` only with offers on. */
interface PushedValues {
  priceCents: number;
  shippingCents: number;
  allowOffer: boolean;
  minimumOfferCents?: number;
  contentHash: string;
}

interface Plan {
  target: MyslabsTarget;
  link: LinkOut | null;
  /** The key and target the link row is written under. */
  listingKey: string;
  slabTarget: MyslabsListingTarget;
  action: "post" | "put";
  /** The slab id a PUT names (a POST's, once made). */
  slabId: string | null;
  /** A `posting` intent is already on the row: look for the SKU on MySlabs before posting again. */
  adoptFirst: boolean;
  pushed: PushedValues;
  /** NEO-982: the photo tokens the body sends. */
  photoTokens: string[];
  /** The slab body: the same for a POST and a PUT but for the raw PUT's `card_type` (`lib/myslabsListing`). */
  bodyFor: (method: "POST" | "PUT") => Record<string, unknown>;
}

/** NEO-982: MySlabs' own sanitised line for a flagged slab; nothing when it gave none (never NB's sentence). */
function stuckReasonOf(failure: MyslabsFailure): { reason?: string } {
  const reason = refusalDetail(failure.detail, MAX_DETAIL);
  return reason === null ? {} : { reason };
}

/** NEO-982: writes and takes off `stuck`, 100 links a call. */
export async function recordStuck(ctx: DrainCtx, ownerId: string, set: StuckSet[], clear: string[] = []): Promise<void> {
  for (let i = 0; i < Math.max(set.length, clear.length); i += 100) {
    await ctx.runMutation(internal.stuckListings.record, {
      ownerId,
      platform: "myslabs",
      set: set.slice(i, i + 100),
      clear: clear.slice(i, i + 100),
    });
  }
}

/**
 * Takes down the owner's live slabs for some cards (a gone variant's queued
 * cards) and records each one ended. Best effort per slab; a 404 is already
 * down. `failedCards` are cards whose slab MySlabs would not take down.
 */
async function withdrawLiveForCards(
  ctx: DrainCtx,
  run: RunState,
  args: { ownerId: string; leaseToken: string },
  cardIds: ReadonlyArray<Id<"cardChecklist">>,
): Promise<{ kind: "done" | "off"; failedCards: string[] } | { kind: "stop"; failure: MyslabsFailure; failedCards: string[] }> {
  const live: LinkOut[] = [];
  for (let i = 0; i < cardIds.length; i += LINK_CARD_CHUNK) {
    const page = await ctx.runQuery(internal.listingDrainMyslabs.myslabsLinksForCards, {
      ownerId: args.ownerId,
      cardIds: cardIds.slice(i, i + LINK_CARD_CHUNK),
    });
    for (const link of page) if (link.status === "live" && link.slabId) live.push(link);
  }
  if (live.length === 0) return { kind: "done", failedCards: [] };
  if (!run.session && !run.sessionFailure) {
    const opened = await openMyslabsSellerSession(ctx, args.ownerId);
    if (opened.ok) run.session = opened.value;
    else run.sessionFailure = opened.failure;
  }
  const failedCards = new Set<string>();
  if (!run.session) {
    for (const link of live) failedCards.add(link.cardId);
    return { kind: "stop", failure: run.sessionFailure as MyslabsFailure, failedCards: [...failedCards] };
  }
  for (const link of live) {
    const held = await ctx.runQuery(internal.listingDrain.drainHeld, {
      ownerId: args.ownerId,
      platform: "myslabs",
      leaseToken: args.leaseToken,
    });
    if (!held) return { kind: "off", failedCards: [...failedCards] };
    const r = await deleteSlab(ctx, run.session, link.slabId as string);
    if (!r.ok && STOPPING.has(r.failure.kind)) {
      if (r.failure.kind === "throttled") {
        await ctx.runMutation(internal.listingDrainMyslabs.recordMyslabsThrottle, {
          ownerId: args.ownerId,
          leaseToken: args.leaseToken,
          waitMs: r.failure.retryAfterMs ?? 0,
        });
      }
      for (const l of live) failedCards.add(l.cardId);
      return { kind: "stop", failure: r.failure, failedCards: [...failedCards] };
    }
    if (!r.ok) {
      // A sold or payment-flow slab (403) is the sale path's; anything else is not down.
      if (r.failure.httpStatus === 403) {
        await ctx.runMutation(internal.listingDrainMyslabs.recordMyslabsLinks, {
          ownerId: args.ownerId,
          leaseToken: args.leaseToken,
          links: [linkWriteOf(link, "pending")],
        });
      } else {
        failedCards.add(link.cardId);
        if (isStandingRefusal(refusedStatusOf(r.failure))) {
          await recordStuck(ctx, args.ownerId, [{ linkId: link.linkId, kind: "up", ...stuckReasonOf(r.failure) }]);
        }
      }
      continue;
    }
    await ctx.runMutation(internal.listingDrainMyslabs.recordMyslabsLinks, {
      ownerId: args.ownerId,
      leaseToken: args.leaseToken,
      links: [linkWriteOf(link, "ended")],
    });
  }
  return { kind: "done", failedCards: [...failedCards] };
}

/** A link row rewritten with a new status, nothing else changed. */
function linkWriteOf(link: LinkOut, status: LinkWrite["status"]): LinkWrite {
  return { cardId: link.cardId, listingKey: link.listingKey, target: link.target, sku: link.sku, status };
}

/** The photo URLs MySlabs fetches (front first), from NB's own copy-photo route; a URL MySlabs cannot take is dropped. */
function photoPlan(photos: ReadonlyArray<{ side: "front" | "back"; key: string }>): { tokens: string[]; urls: string[] } {
  const ordered = [...photos].sort((a, b) => (a.side === b.side ? 0 : a.side === "front" ? -1 : 1));
  const tokens: string[] = [];
  const urls: string[] = [];
  for (const photo of ordered) {
    const token = copyPhotoTokenOfKey(photo.key);
    if (token === null) continue;
    const url = copyPhotoReadUrl(token, "image");
    if (!/^https:\/\/\S+$/.test(url) || url.length > MYSLABS_IMAGE_URL_MAX) continue;
    tokens.push(token);
    urls.push(url);
  }
  return { tokens: tokens.slice(0, 2), urls: urls.slice(0, 2) };
}

async function syncMyslabsVariant(
  ctx: DrainCtx,
  args: { ownerId: string; variantId: Id<"selectorOptions">; full: boolean; leaseToken: string },
  run: RunState,
  opts: DrainOptions,
): Promise<VariantResult> {
  const platform: Platform = "myslabs";
  const { ownerId, variantId, leaseToken } = args;
  const snapshot = await ctx.runQuery(internal.listingDrain.outboxSnapshot, { ownerId, platform, variantId });
  const rows = settleRows(snapshot, variantId);
  const claim = await ctx.runMutation(internal.listingDrain.claimVariant, { ownerId, platform, variantId, leaseToken });
  if (!claim.claimed && claim.reason === "listingOff") return { kind: "off" };
  if (!claim.claimed) {
    await ctx.runMutation(internal.listingDrain.finishVariant, {
      ownerId,
      platform,
      variantId,
      leaseToken,
      outcome: { kind: "error", error: "busy" },
      clear: rows.gone,
      repoint: rows.repoint,
    });
    return { kind: "skipped" };
  }
  // Cards whose queued rows must survive this run (a call that did not finish).
  const keepQueued = new Set<string>();
  const mineCards = new Map(snapshot.map((r) => [r.rowId as string, r.cardId as string]));
  const ledger = new ProgressLedger(ctx, { ownerId, platform, variantId, leaseToken }, opts.now);
  ledger.plan([{ key: "check", kind: "check" }]);
  await ledger.start("check");
  const finish = async (outcome: FinishOutcome, clearMine: boolean): Promise<void> => {
    const kept = (r: { rowId: string }) => !keepQueued.has(mineCards.get(r.rowId) ?? "");
    const mine = clearMine ? rows.mine.filter(kept) : [];
    await ctx.runMutation(internal.listingDrain.finishVariant, {
      ownerId,
      platform,
      variantId,
      leaseToken,
      outcome,
      clear: [...mine, ...rows.gone.filter(kept)],
      repoint: rows.repoint,
      progress: ledger.steps(),
    });
  };

  const input = await ctx.runQuery(internal.listingDrainMyslabs.myslabsVariantInput, { ownerId, variantId });
  if (input.kind === "gone") {
    // Nothing can be listed under a gone variant, but a live slab NB made for
    // one of its queued cards still comes down.
    const goneCards = [...new Set(snapshot.map((r) => r.cardId))];
    const left = await withdrawLiveForCards(ctx, run, { ownerId, leaseToken }, goneCards);
    if (left.kind === "off") {
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    for (const cardId of left.failedCards) keepQueued.add(cardId);
    await finish({ kind: "error", error: "This variant is gone from NeonBinder." }, true);
    return left.kind === "stop" ? { kind: "stop", failure: left.failure } : { kind: "error" };
  }
  const settings = input.settings;

  // NB's side: the owner's copies of the variant.
  const copies: CopyOut[] = [];
  if (input.setId !== null) {
    for (let cursor: string | null = null; ; ) {
      const page: { copies: CopyOut[]; cursor: string; isDone: boolean } = await ctx.runQuery(
        internal.listingDrain.variantCopiesPage,
        { ownerId, setId: input.setId, variantId, cursor },
      );
      copies.push(...page.copies);
      if (page.isDone) break;
      cursor = page.cursor;
    }
  }
  const skuOwnerPart = await myslabsSkuOwnerPart(ownerId);
  // Oldest first, so of two distinct copies with one title the older keeps it (NEO-979).
  copies.sort((a, b) => compareCopiesOldestFirst(a, b));
  const fold = foldMyslabsTargets({
    skuOwnerPart,
    copies,
    minimumCents: settings.minimumCents,
  });

  // Which cards are in play: the targets, the queued cards, and on a full read
  // (first run, a Sync press, an explicit full) every card of the variant.
  const fullRead = args.full || claim.lastSuccessAt === null || claim.fullReadRequested;
  const inPlay = new Set<string>(fold.targets.map((t) => t.cardId as string));
  for (const r of snapshot) if (r.currentVariantId === variantId) inPlay.add(r.cardId);
  // A card gone from the catalog with a queued row: its live slab is not a
  // target, so it is taken down below like any count at zero.
  const goneCardIds = new Set<string>(snapshot.filter((r) => r.currentVariantId === null).map((r) => r.cardId as string));
  for (const id of goneCardIds) inPlay.add(id);
  for (const h of fold.holds) inPlay.add(h.cardId);
  if (fullRead) {
    for (let cursor: string | null = null; ; ) {
      const page: { cardIds: Array<Id<"cardChecklist">>; cursor: string; isDone: boolean } = await ctx.runQuery(
        internal.listingDrainEbay.ebayVariantCardIdsPage,
        { variantId, cursor },
      );
      for (const id of page.cardIds) inPlay.add(id);
      if (page.isDone) break;
      cursor = page.cursor;
    }
  }
  const cardIds = [...inPlay] as Array<Id<"cardChecklist">>;
  const links = new Map<string, LinkOut>();
  for (let i = 0; i < cardIds.length; i += LINK_CARD_CHUNK) {
    const page = await ctx.runQuery(internal.listingDrainMyslabs.myslabsLinksForCards, {
      ownerId,
      cardIds: cardIds.slice(i, i + LINK_CARD_CHUNK),
    });
    for (const link of page) links.set(link.sku, link);
  }
  // NEO-979: a slab that stood for the card now belongs to one distinct copy.
  assignMyslabsKeys({ skuOwnerPart, targets: fold.targets, linkOf: (sku) => links.get(sku) ?? null, copies });

  const problems: StoredProblem[] = [];
  const addHold = (h: MyslabsHold) => {
    problems.push({
      cardId: h.cardId,
      reason: h.reason,
      ...(h.detail ? { detail: h.detail.slice(0, MAX_DETAIL) } : {}),
      ...(h.copyId ? { copyId: h.copyId } : {}),
    });
  };
  for (const h of fold.holds) addHold(h);

  // A live or half-made slab with no target left is taken down, and so is a
  // live slab whose target NB can no longer list (`held`: no price, under the
  // minimum, no copy with a photo; NEO-973). A held card's `posting` slab may
  // or may not exist, so it waits. Later holds (the photo URL, the year, the
  // title) keep a live slab.
  const targetSkus = new Set(fold.targets.map((t) => t.sku));
  const readySkus = new Set(fold.ready.map((t) => t.sku));
  const toWithdraw = [...links.values()].filter((l) =>
    l.status === "live" ? l.slabId !== null && !readySkus.has(l.sku) : l.status === "posting" && !targetSkus.has(l.sku),
  );
  const belowMinimum = fold.belowMinimum > 0 ? { belowMinimum: fold.belowMinimum } : {};
  const liveCount = () => [...links.values()].filter((l) => l.status === "live").length;

  // NB facts and photos for the targets that may be sent.
  const facts = new Map<string, Awaited<ReturnType<typeof readFacts>>[number]>();
  const readyCards = [...new Set(fold.ready.map((t) => t.cardId))];
  for (let i = 0; i < readyCards.length; i += READ_CHUNK) {
    for (const f of await readFacts(ctx, readyCards.slice(i, i + READ_CHUNK))) facts.set(f.cardId, f);
  }
  const photosByCopy = new Map<string, Array<{ side: "front" | "back"; key: string }>>();
  const photoCopies = [...new Set(fold.ready.map((t) => t.photoCopyId as Id<"collectionCopies">))];
  for (let i = 0; i < photoCopies.length; i += READ_CHUNK) {
    const page = await ctx.runQuery(internal.listingDrainEbay.ebayCopyPhotos, { ownerId, copyIds: photoCopies.slice(i, i + READ_CHUNK) });
    for (const p of page) {
      const list = photosByCopy.get(p.copyId) ?? [];
      list.push({ side: p.side, key: p.key });
      photosByCopy.set(p.copyId, list);
    }
  }

  // NEO-979: each distinct copy's own title, no two the same. A live slab that
  // is held back this run is still up under its title; one coming down
  // (NEO-973) frees it.
  const withdrawing = new Set(toWithdraw.map((l) => l.sku));
  const isLive = (t: MyslabsTarget) => links.get(t.sku)?.status === "live" && !withdrawing.has(t.sku);
  const { titles, shared: sharedTitle } = copyListingTitles({
    targets: fold.targets.filter((t) => isLive(t) || fold.ready.includes(t)),
    scope: fold.targets,
    isLive,
    cardOf: (cardId) => facts.get(cardId),
    max: MYSLABS_TITLE_MAX,
  });
  // A slab just handed to a copy is recorded as that copy's before anything is
  // sent, so a sale on it takes that copy whatever happens next.
  const claims = fold.targets.flatMap((t) => {
    const link = links.get(t.sku);
    return t.copy && link && link.copyId === null ? [{ linkId: link.linkId, copyId: t.copy.copyId }] : [];
  });
  for (let i = 0; i < claims.length; i += 200) {
    await ctx.runMutation(internal.listingDrainMyslabs.claimMyslabsLinkCopies, { ownerId, claims: claims.slice(i, i + 200) });
  }

  // Plan each listing.
  const plans: Plan[] = [];
  for (const t of fold.ready) {
    const link = links.get(t.sku) ?? null;
    // Never touch a slab that sold and awaits payment (or any slab NB cannot change).
    if (link?.status === "pending") continue;
    const f = facts.get(t.cardId);
    if (!f) continue; // the card left the catalog under the run
    const { tokens, urls } = photoPlan(photosByCopy.get(t.photoCopyId as Id<"collectionCopies">) ?? []);
    if (urls.length === 0) {
      addHold({ cardId: t.cardId, reason: "noPhoto", listingKey: t.listingKey, copyId: t.copy?.copyId });
      continue;
    }
    const year = myslabsYearOf(f.facts.season);
    if (year === null) {
      addHold({ cardId: t.cardId, reason: "missingAspect", listingKey: t.listingKey, detail: "Year" });
      continue;
    }
    if (sharedTitle.has(t.sku)) {
      addHold({ cardId: t.cardId, reason: "sharedTitle", listingKey: t.listingKey, copyId: t.copy?.copyId });
      continue;
    }
    const text = t.copy ? { ...f, listingTitle: titles.get(t.sku) ?? f.listingTitle } : f;
    const said = myslabsListingText(text, t.target.kind === "graded" ? { grader: t.target.grader, grade: t.target.grade } : undefined);
    if (!said.ok) {
      // Never cut a title to fit (a cut would chop the print run): NB's own hold.
      console.log(
        JSON.stringify({
          msg: "myslabs_title_over_limit",
          platform: "myslabs",
          operation: "plan",
          cardId: t.cardId,
          titleLength: said.titleLength,
        }),
      );
      addHold({ cardId: t.cardId, reason: "titleTooLong", listingKey: t.listingKey });
      continue;
    }
    const priceCents = t.priceCents as number;
    const content = {
      target: t.target,
      text: said.text,
      category: myslabsCategoryOf(f.facts.sport),
      year,
      photoTokens: tokens,
    };
    const contentHash = myslabsContentHash(content);
    const pushed: PushedValues = {
      priceCents,
      shippingCents: settings.shippingCents,
      allowOffer: settings.allowOffers,
      ...(settings.allowOffers
        ? { minimumOfferCents: myslabsMinimumOfferCents(priceCents, settings.minimumOfferPercent) }
        : {}),
      contentHash,
    };
    const live = link?.status === "live" && link.slabId !== null;
    if (live && link.pushed !== null && sameValues(link.pushed, pushed)) continue; // nothing changed
    const bodyInput = {
      ...content,
      sku: t.sku,
      priceCents,
      shippingCents: settings.shippingCents,
      allowOffer: settings.allowOffers,
      minimumOfferPercent: settings.minimumOfferPercent,
      imageUrls: urls,
    };
    plans.push({
      target: t,
      link,
      listingKey: t.listingKey,
      slabTarget: t.target,
      action: live ? "put" : "post",
      slabId: live ? (link.slabId as string) : null,
      adoptFirst: link?.status === "posting",
      pushed,
      photoTokens: tokens,
      bodyFor: (method) => buildMyslabsSlabBody(bodyInput, method),
    });
  }

  // NEO-982: NB wants the slab again (a slab offers one, which NB holds): not stuck any more.
  await recordStuck(
    ctx,
    ownerId,
    [],
    fold.ready.flatMap((t) => {
      const link = links.get(t.sku);
      return link?.status === "live" && link.stuck ? [link.linkId] : [];
    }),
  );

  if (plans.length === 0 && toWithdraw.length === 0) {
    await finish(
      {
        kind: "ok",
        counts: { listed: liveCount(), pushed: 0, zeroed: 0, skipped: distinctCards(problems) },
        ...belowMinimum,
        problems: storedProblems(problems, MAX_STORED_PROBLEMS),
        problemsTotal: problems.length,
        conditionsPushed: [],
      },
      true,
    );
    return { kind: "ok" };
  }

  // MySlabs' side from here on: a session, the seller binding.
  if (!run.session && !run.sessionFailure) {
    const opened = await openMyslabsSellerSession(ctx, ownerId);
    if (opened.ok) run.session = opened.value;
    else run.sessionFailure = opened.failure;
  }
  /** The step a failure is said against (none: the adapter's own sentence, e.g. a dead session). */
  let failingStep: MyslabsStep | null = null;
  const fail = async (failure: MyslabsFailure): Promise<VariantResult> => {
    if (failure.kind === "throttled") {
      await ctx.runMutation(internal.listingDrainMyslabs.recordMyslabsThrottle, {
        ownerId,
        leaseToken,
        waitMs: failure.retryAfterMs ?? 0,
      });
    }
    await finish(
      {
        kind: "error",
        error: failingStep === null ? failure.message : sayMyslabsStepFailure(failingStep, failure),
        problems: storedProblems(problems, MAX_STORED_PROBLEMS),
        problemsTotal: problems.length,
      },
      false,
    );
    return STOPPING.has(failure.kind) ? { kind: "stop", failure } : { kind: "error" };
  };
  if (!run.session) return await fail(run.sessionFailure as MyslabsFailure);
  const session = run.session;

  if (input.accountKey === null) {
    return await fail({ kind: "bad_response", message: UNKNOWN_ACCOUNT_ERROR });
  }
  if (run.boundAccount !== input.accountKey) {
    const binding = await ctx.runMutation(internal.listingDrain.bindSellerAccount, {
      ownerId,
      platform,
      leaseToken,
      accountId: input.accountKey,
    });
    if (binding === "off") {
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    if (binding === "conflict") {
      await finish(
        { kind: "error", error: SELLER_CONFLICT_ERROR, problems: storedProblems(problems, MAX_STORED_PROBLEMS), problemsTotal: problems.length },
        false,
      );
      return { kind: "sellerConflict" };
    }
    run.boundAccount = input.accountKey;
  }

  const drainHeld = async (): Promise<boolean> =>
    await ctx.runQuery(internal.listingDrain.drainHeld, { ownerId, platform, leaseToken });
  const write = async (writes: LinkWrite[]): Promise<void> => {
    if (writes.length === 0) return;
    await ctx.runMutation(internal.listingDrainMyslabs.recordMyslabsLinks, { ownerId, leaseToken, links: writes });
  };
  const reject = (cardId: Id<"cardChecklist">, step: MyslabsStep, failure: MyslabsFailure) => {
    // MySlabs' status goes to the log line (the adapter wrote it). The card gets
    // MySlabs' own sanitised reason when it gave one (NEO-762), else NB's step sentence.
    console.log(
      JSON.stringify({
        msg: "myslabs_listing_rejected",
        platform: "myslabs",
        operation: step,
        ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
        ...(failure.detail ? { detail: failure.detail } : {}),
      }),
    );
    const problem: StoredProblem = {
      cardId,
      reason: "rejected",
      detail: refusalDetail(failure.detail, MAX_DETAIL) ?? MYSLABS_CARD_REJECTED[step].slice(0, MAX_DETAIL),
    };
    problems.push(problem);
    return problem;
  };
  /** A refusal (4xx) of one card's call; everything else (busy, unreadable, unknown outcome) ends the variant. */
  const isRefusal = (f: MyslabsFailure): boolean =>
    f.kind === "http" && f.httpStatus !== undefined && f.httpStatus >= 400 && f.httpStatus < 500;
  /**
   * MySlabs answered a create with a refusal of its own (a 429, a 403 not-a-seller,
   * a 401, any other 4xx): it made no slab. A timeout, a network failure, an
   * unreadable answer or a 5xx is not that: the slab may exist (NEO-774).
   */
  const madeNoSlab = (f: MyslabsFailure): boolean =>
    (f.kind === "throttled" || f.kind === "notSeller" || f.kind === "signed_out" || f.kind === "http") &&
    f.httpStatus !== undefined &&
    f.httpStatus >= 400 &&
    f.httpStatus < 500;
  const landed = (plan: Plan, slabId: string): LinkWrite => ({
    cardId: plan.target.cardId,
    listingKey: plan.listingKey,
    target: plan.slabTarget,
    sku: plan.target.sku,
    ...(plan.target.copy ? { copyId: plan.target.copy.copyId } : {}),
    ...sentPhotosOf(plan),
    status: "live",
    slabId,
    pushed: plan.pushed,
  });
  /** NEO-979: whose photos the plan's body carries, as the link records it; NEO-982: and which. */
  const sentPhotosOf = (plan: Plan) => ({
    ...(plan.target.photoCopyId === null ? {} : { photoCopyId: plan.target.photoCopyId }),
    photoTokens: plan.photoTokens,
  });

  const puts = plans.filter((p) => p.action === "put");
  const posts = plans.filter((p) => p.action === "post");
  // NEO-979: a slab that is out (live, or a POST whose answer was lost) and
  // still stands for a copy posted under another key this run comes down before
  // that post: a copy is never up twice. A claimed slab holds its own copy's
  // post, shared key or its own (NEO-973). One no copy owns holds the card's
  // copy slabs: those of its key, or all of them when nothing folds to it. A
  // graded one is its pictured copy's (NEO-982); one that records no such copy
  // holds the card's shared post too. A slab whose copy is gone holds a post
  // showing its photos: an Undo gives the line a new id (NEO-982).
  const distinctKeys = new Set(
    fold.targets.flatMap((t) => (t.copy ? [`${t.cardId}|${myslabsListingKey(t.target)}`] : [])),
  );
  // The ordinary copies' second key (`R-A-S`) is beside the copy slabs of `R-A` too.
  const cardKeyOf = (listingKey: string): string => listingKey.replace(/^(R-[A-E])-S$/, "$1");
  const copyById = new Map(copies.map((c) => [c.copyId as string, c]));
  /** NEO-982: whether the post shows what the slab does: a photo of it, else (a row from before NB recorded them) the same content. */
  const showsSame = (link: LinkOut, plan: Plan): boolean => {
    const tokens = link.photoTokens;
    if (tokens !== null) return plan.photoTokens.some((t) => tokens.includes(t));
    return link.pushed !== null && plan.pushed.contentHash === link.pushed.contentHash;
  };
  const postsBehind = (link: LinkOut): Plan[] => {
    const graded = link.listingKey.startsWith("G-");
    const ownerCopyId = link.copyId ?? (graded ? link.photoCopyId : null);
    if (ownerCopyId === null) {
      const nothingFolds = !targetSkus.has(link.sku);
      return posts.filter(
        (p) =>
          (graded || p.target.copy !== undefined) &&
          p.target.cardId === link.cardId &&
          (nothingFolds || myslabsListingKey(p.target.target) === cardKeyOf(link.listingKey)),
      );
    }
    const owner = copyById.get(ownerCopyId);
    if (!owner) return posts.filter((p) => p.target.cardId === link.cardId && showsSame(link, p));
    // The key the copy folds into now; none outside a listed box.
    const key = foldMyslabsTargets({ skuOwnerPart, copies: [owner], minimumCents: settings.minimumCents }).targets[0]?.listingKey;
    return posts.filter((p) =>
      p.target.copy
        ? p.target.copy.copyId === owner.copyId
        : p.target.cardId === owner.cardId && myslabsListingKey(p.target.target) === key,
    );
  };
  const behind = new Map(toWithdraw.map((l) => [l, postsBehind(l)]));
  const withdrawFirst = toWithdraw.filter(
    (l) => behind.get(l)!.length > 0 || (l.copyId === null && distinctKeys.has(`${l.cardId}|${cardKeyOf(l.listingKey)}`)),
  );
  const withdrawLast = toWithdraw.filter((l) => !withdrawFirst.includes(l));
  /** Posts whose copy may still be up elsewhere: they wait for the next run. */
  const waiting = new Set<Plan>();
  /** The cards of those slabs: read again next run, or the copy would be posted unseen. */
  const stuckCards = new Set<Id<"cardChecklist">>();

  ledger.add(
    (
      [
        ["offers", puts.length > 0 || withdrawFirst.length > 0],
        ["publish", posts.length > 0],
        ["withdraw", withdrawLast.length > 0],
      ] as Array<[MyslabsStep, boolean]>
    )
      .filter(([, wanted]) => wanted)
      .map(([kind]) => ({ key: kind, kind })),
  );
  const step = async (kind: MyslabsStep, needed: boolean): Promise<void> => {
    if (!needed) {
      ledger.drop(kind);
      return;
    }
    failingStep = kind;
    await ledger.start(kind);
  };

  const liveNow = new Set([...links.values()].filter((l) => l.status === "live").map((l) => l.sku));
  // NEO-819: an empty for-sale list is believed unless NB has a slab on this
  // account that is, or may be, live (then it is unreliable, e.g. vacation
  // mode; a `posting` link counts, its create answer may have been lost). Read fresh each
  // time, and only when a lookup sees an empty list: this run may have made
  // slabs since the last look.
  const lookupOptions = {
    nbHoldsLiveSlabs: (): Promise<boolean> => ctx.runQuery(internal.listingDrainMyslabs.ownerHasLiveOrPostingMyslabsSlab, { ownerId }),
  };
  let pushedCount = 0;
  let zeroed = 0;

  /** One full PUT. Returns a stop for a failure that ends the variant or the run, else null. */
  const putPlan = async (plan: Plan): Promise<VariantResult | null> => {
    const r = await updateSlab(ctx, session, plan.slabId as string, plan.bodyFor("PUT"));
    if (r.ok) {
      await write([landed(plan, plan.slabId as string)]);
      liveNow.add(plan.target.sku);
      pushedCount += 1;
      return null;
    }
    if (STOPPING.has(r.failure.kind)) return await fail(r.failure);
    // A refusal is that card's (the slab is pending, gone or its body refused); it stays linked as it was.
    reject(plan.target.cardId, "offers", r.failure);
    return null;
  };

  /**
   * NEO-973: the card read again right before a slab the plan still had a
   * target for (held for price, minimum or photo) comes down, its keys handed
   * out as the next run would (the same links, with the copies claimed above).
   * A photo or price added since the plan leaves it up.
   */
  const listableAgain = async (link: LinkOut): Promise<boolean> => {
    const now = await ctx.runQuery(internal.listingDrain.withdrawalRecheckInput, {
      ownerId,
      setId: input.setId,
      variantId,
      cardIds: [link.cardId],
    });
    const latest = await ctx.runQuery(internal.listingDrainMyslabs.myslabsVariantInput, { ownerId, variantId });
    const again = foldMyslabsTargets({
      skuOwnerPart,
      copies: now.copies,
      minimumCents: latest.kind === "ok" ? latest.settings.minimumCents : settings.minimumCents,
    });
    const claimed = new Map(claims.map((c) => [c.linkId, c.copyId]));
    assignMyslabsKeys({
      skuOwnerPart,
      targets: again.targets,
      linkOf: (sku) => {
        const found = links.get(sku);
        return found ? { ...found, copyId: found.copyId ?? claimed.get(found.linkId) ?? null } : null;
      },
      copies: now.copies,
    });
    return again.ready.some((t) => t.sku === link.sku);
  };

  /**
   * Takes one slab down (offers rejected), or looks for the one a crashed POST
   * may have made when nothing is left to list. `end` stops the variant;
   * `stillUp`: it is or may be up (MySlabs refused, it sold, the lookup was not
   * believed, or NB found it can list it after all). A count at 0 is not re-read.
   */
  const withdraw = async (link: LinkOut): Promise<{ end: VariantResult } | { stillUp: boolean }> => {
    if (!(await drainHeld())) {
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { end: { kind: "off" } };
    }
    let slabId = link.slabId;
    if (slabId === null) {
      // A `posting` intent with nothing to list: the slab, if it was made, comes down.
      const found = await findSlabByExternalId(ctx, session, link.sku, "for-sale", lookupOptions);
      if (!found.ok) {
        if (goneCardIds.has(link.cardId)) keepQueued.add(link.cardId);
        return { end: await fail(found.failure) };
      }
      if (found.value.kind === "unconfirmed") {
        // An empty list while NB has a live or posting slab is not believed (NEO-819,
        // vacation mode): the slab may be live, so the link is not ended. It
        // stays `posting`, held for the collector.
        addHold({ cardId: link.cardId, reason: "mayBeListed", listingKey: link.listingKey });
        return { stillUp: true };
      }
      if (found.value.kind === "absent") {
        // The for-sale list was read to its end without the SKU: no slab was made.
        await write([linkWriteOf(link, "ended")]);
        return { stillUp: false };
      }
      slabId = found.value.slab.id;
      await write([{ ...linkWriteOf(link, "live"), slabId }]);
    }
    // A `posting` slab with a target waits and is never here (`toWithdraw`).
    if (targetSkus.has(link.sku) && (await listableAgain(link))) return { stillUp: true };
    const r = await deleteSlab(ctx, session, slabId);
    if (!r.ok && STOPPING.has(r.failure.kind)) return { end: await fail(r.failure) };
    if (!r.ok && r.failure.httpStatus === 403) {
      // Sold or in the payment flow: the sale path's now. Never touched again here.
      await write([{ ...linkWriteOf(link, "pending"), slabId }]);
      liveNow.delete(link.sku);
      return { stillUp: true };
    }
    if (!r.ok) {
      if (isRefusal(r.failure)) {
        const problem = reject(link.cardId, "withdraw", r.failure);
        if (isStandingRefusal(refusedStatusOf(r.failure))) {
          problem.stillUp = true;
          await recordStuck(ctx, ownerId, [{ linkId: link.linkId, kind: "up", ...stuckReasonOf(r.failure) }]);
        }
        // A gone card has no other way back to this slab: keep its row queued.
        if (goneCardIds.has(link.cardId)) keepQueued.add(link.cardId);
        return { stillUp: true };
      }
      if (goneCardIds.has(link.cardId)) keepQueued.add(link.cardId);
      return { end: await fail(r.failure) };
    }
    zeroed += 1;
    liveNow.delete(link.sku);
    await write([{ ...linkWriteOf(link, "ended"), slabId }]);
    return { stillUp: false };
  };

  // 1. Changes to slabs NB already holds: one full PUT each, only when what NB
  //    last sent differs.
  await step("offers", puts.length > 0 || withdrawFirst.length > 0);
  for (const plan of puts) {
    if (!(await drainHeld())) {
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    const stop = await putPlan(plan);
    if (stop) return stop;
  }
  for (const link of withdrawFirst) {
    failingStep = "withdraw";
    const r = await withdraw(link);
    if ("end" in r) return r.end;
    const held = r.stillUp ? behind.get(link)! : [];
    if (held.length === 0) continue;
    for (const plan of held) waiting.add(plan);
    stuckCards.add(link.cardId);
    keepQueued.add(link.cardId);
  }
  // NEO-979: `keepQueued` holds only a row that is there. A card waiting with none
  // (a Sync press) is queued, so the next run posts it.
  const queuedCards = new Set(mineCards.values());
  const unqueued = [...new Set([...[...waiting].map((p) => p.target.cardId), ...stuckCards])].filter(
    (id) => !queuedCards.has(id),
  );
  for (let i = 0; i < unqueued.length; i += READ_CHUNK) {
    await ctx.runMutation(internal.listingOutbox.queueOwnerCards, {
      ownerId,
      cardIds: unqueued.slice(i, i + READ_CHUNK),
      platforms: [platform],
    });
  }

  // 2. New slabs: POST behind a written `posting` intent, after a look for the
  //    SKU when an earlier run left one.
  await step("publish", posts.length > 0);
  for (const plan of posts) {
    if (!(await drainHeld())) {
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    if (waiting.has(plan)) {
      keepQueued.add(plan.target.cardId);
      continue;
    }
    const base = {
      cardId: plan.target.cardId,
      listingKey: plan.listingKey,
      target: plan.slabTarget,
      sku: plan.target.sku,
      ...(plan.target.copy ? { copyId: plan.target.copy.copyId } : {}),
    };
    if (plan.adoptFirst) {
      const found = await findSlabByExternalId(ctx, session, plan.target.sku, "for-sale", lookupOptions);
      if (!found.ok) {
        if (STOPPING.has(found.failure.kind)) return await fail(found.failure);
        // The scan did not finish: posting now could make a second slab.
        keepQueued.add(plan.target.cardId);
        return await fail(found.failure);
      }
      /** A slab found sold: linked `pending` (this drain never touches it) and the sale path asked to read it now. */
      const handToSalePath = async (slabId: string): Promise<void> => {
        await write([{ ...base, status: "pending", slabId }]);
        await ctx.runMutation(internal.myslabsWebhook.requestCheck, { ownerId, slabId });
      };
      if (found.value.kind === "found") {
        const slab = found.value.slab;
        if (slab.sold && !slab.forSale) {
          // Sold already: the sale path owns it. Linked, left alone.
          await handToSalePath(slab.id);
          continue;
        }
        // Made before the crash: adopt it, and bring it to NB's values.
        plan.slabId = slab.id;
        plan.action = "put";
        await write([{ ...base, status: "live", slabId: slab.id }]);
        liveNow.add(plan.target.sku);
        const stop = await putPlan(plan);
        if (stop) return stop;
        continue;
      }
      // Not on the for-sale list: a slab that sold in the crash window is no
      // longer on it, so look at the sold list too. `unconfirmed` is MySlabs'
      // for-sale list coming back empty while NB has a slab on this account
      // that is, or may be, live (NEO-774 saw it empty for live slabs; NEO-819:
      // that was the account's vacation mode); `absent` is a list NB believes.
      const soldFound = await findSlabByExternalId(ctx, session, plan.target.sku, "sold");
      if (!soldFound.ok) {
        if (STOPPING.has(soldFound.failure.kind)) return await fail(soldFound.failure);
        keepQueued.add(plan.target.cardId);
        return await fail(soldFound.failure);
      }
      if (soldFound.value.kind === "found") {
        // Paid or awaiting payment alike stays `pending` until the sale path
        // has lowered the copy (`sold` would let the next run post a new slab
        // for a copy that is not lowered yet).
        await handToSalePath(soldFound.value.slab.id);
        continue;
      }
      if (found.value.kind === "unconfirmed") {
        // On the sold list too, no: the slab may still be live, so NB never
        // POSTs a second one. The `posting` link stays (the next drain looks
        // again) and the card is held for the collector (`releaseMyslabsPosting`).
        addHold({ cardId: plan.target.cardId, reason: "mayBeListed", listingKey: plan.listingKey });
        continue;
      }
      // `absent` from a list NB believes, and not sold: the earlier create made no slab, so fall
      // through to the normal POST.
    }
    // The intent, with whose photos this POST carries: an adopted slab keeps it.
    await write([{ ...base, ...sentPhotosOf(plan), status: "posting" }]);
    const r = await createSlab(ctx, session, plan.bodyFor("POST"));
    if (r.ok) {
      await write([landed(plan, r.value.id)]);
      liveNow.add(plan.target.sku);
      pushedCount += 1;
      continue;
    }
    // MySlabs answered and made no slab (429, 403, any 4xx): the intent is undone,
    // so the next run posts normally instead of holding the card as maybe listed.
    if (madeNoSlab(r.failure)) await write([{ ...base, status: "ended" }]);
    if (STOPPING.has(r.failure.kind)) {
      keepQueued.add(plan.target.cardId);
      return await fail(r.failure);
    }
    if (isRefusal(r.failure)) {
      // MySlabs refused this card's slab (the intent is ended above).
      reject(plan.target.cardId, "publish", r.failure);
      continue;
    }
    // Busy, slow or unreadable: whether the slab was made is not known. The
    // `posting` intent stays, so the next run looks for the SKU first.
    keepQueued.add(plan.target.cardId);
    return await fail(r.failure);
  }

  await step("withdraw", withdrawLast.length > 0);
  for (const link of withdrawLast) {
    const r = await withdraw(link);
    if ("end" in r) return r.end;
  }

  await finish(
    {
      kind: "ok",
      counts: { listed: liveNow.size, pushed: pushedCount + zeroed, zeroed, skipped: distinctCards(problems) },
      ...belowMinimum,
      problems: storedProblems(problems, MAX_STORED_PROBLEMS),
      problemsTotal: problems.length,
      conditionsPushed: [],
    },
    true,
  );
  return { kind: "ok" };
}

/** NB's facts for some cards (`ebayCardFacts` is the one reader of the card's chain, title and season). */
async function readFacts(ctx: DrainCtx, cardIds: ReadonlyArray<Id<"cardChecklist">>) {
  return await ctx.runQuery(internal.listingDrainEbay.ebayCardFacts, { cardIds: [...cardIds] });
}

function sameValues(a: PushedValues, b: PushedValues): boolean {
  return (
    a.priceCents === b.priceCents &&
    a.shippingCents === b.shippingCents &&
    a.allowOffer === b.allowOffer &&
    a.minimumOfferCents === b.minimumOfferCents &&
    a.contentHash === b.contentHash
  );
}
