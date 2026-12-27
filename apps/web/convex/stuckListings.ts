/**
 * NEO-982 — listings that may sell twice: NB asked a marketplace to take one
 * down, or to lower it, and was refused (`stuck` on the link row,
 * `lib/listingStuck`). The dashboard and the card panel show each to its
 * seller with a link to fix it by hand, and `markFixed` takes the seller's
 * word for it.
 *
 * Every function is the caller's own: the indexes are prefixed with the owner,
 * and a link id is checked against the owner before it is read further. NB
 * data only, plus the marketplace's own sanitised refusal line and a link to
 * the seller's listing.
 */
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import { getCurrentUserId, requireSignedIn } from "./auth";
import { enqueueListingCards } from "./listingOutbox";
import { ebayConfig } from "./lib/ebayEnv";
import { dropCardProblems } from "./lib/syncProblemDrop";

/** Stuck listings `mine` returns, oldest first. */
export const STUCK_LISTINGS_SHOWN = 20;
/** Link rows of one card `forCard` reads per platform (the drains' own bound). */
const LINKS_PER_CARD = 500;

const EBAY_WEB_FALLBACK = "https://www.ebay.com";
const MYSLABS_WEB = "https://myslabs.com";

const stuckPlatformValidator = v.union(v.literal("ebay"), v.literal("myslabs"));
export type StuckPlatform = Infer<typeof stuckPlatformValidator>;

const stuckKindValidator = v.union(v.literal("up"), v.literal("over"));

export const stuckListingValidator = v.object({
  platform: stuckPlatformValidator,
  linkId: v.string(),
  /** `up`: the marketplace would not take it down. `over`: it offers more than NB holds. */
  kind: stuckKindValidator,
  /** null: the card is no longer in NB's catalog. */
  cardId: v.union(v.id("cardChecklist"), v.null()),
  /** The card's `listingTitle`; null with the card gone. */
  title: v.union(v.string(), v.null()),
  /** `over` only: how many NB last sent it (not the marketplace's count: a sale since has lowered that). */
  offered: v.optional(v.number()),
  /** `over` only: how many NB asked for. */
  wanted: v.optional(v.number()),
  /** The marketplace's own sanitised line, when it gave one. */
  reason: v.optional(v.string()),
  /** The listing on the marketplace, else the marketplace's site. */
  url: v.string(),
  /** `url` is this listing; false: NB has no id for it, so `url` is the site's front page. */
  urlIsListing: v.boolean(),
});
export type StuckListing = Infer<typeof stuckListingValidator>;

type EbayRow = Doc<"marketplaceListingLinks">;
type MyslabsRow = Doc<"myslabsListingLinks">;
type StuckRow = { platform: "ebay"; row: EbayRow } | { platform: "myslabs"; row: MyslabsRow };

/** Only a live link is stuck: an ended, pending or sold one is not up to be bought. */
function isStuck(row: EbayRow | MyslabsRow): boolean {
  return row.status === "live" && row.stuck !== undefined;
}

function urlOf({ platform, row }: StuckRow, ebayWebBase: string): { url: string; urlIsListing: boolean } {
  if (platform === "ebay") {
    const id = row.listingId;
    return id !== undefined && /^\d+$/.test(id)
      ? { url: `${ebayWebBase}/itm/${id}`, urlIsListing: true }
      : { url: ebayWebBase, urlIsListing: false };
  }
  return row.slabId !== undefined
    ? { url: `${MYSLABS_WEB}/slab/view/${encodeURIComponent(row.slabId)}/`, urlIsListing: true }
    : { url: MYSLABS_WEB, urlIsListing: false };
}

/** Oldest first refusal first. */
function oldestFirst(rows: StuckRow[]): StuckRow[] {
  return [...rows].sort(
    (a, b) => (a.row.stuck?.at ?? 0) - (b.row.stuck?.at ?? 0) || a.row._creationTime - b.row._creationTime,
  );
}

/** Stuck rows as the screens read them, oldest first refusal first. Reads each row's card. */
async function stuckListingsOf(ctx: QueryCtx, rows: StuckRow[]): Promise<StuckListing[]> {
  const sorted = oldestFirst(rows);
  const ebayWebBase = sorted.some((r) => r.platform === "ebay")
    ? (ebayConfig()?.webBase ?? EBAY_WEB_FALLBACK)
    : EBAY_WEB_FALLBACK;
  const cards = new Map<Id<"cardChecklist">, Doc<"cardChecklist"> | null>();
  const items: StuckListing[] = [];
  for (const entry of sorted) {
    const { platform, row } = entry;
    const stuck = row.stuck;
    if (stuck === undefined) continue;
    let card = cards.get(row.cardId);
    if (card === undefined) {
      card = await ctx.db.get(row.cardId);
      cards.set(row.cardId, card);
    }
    // Only an eBay link offers a count (a slab is one).
    const offered = platform === "ebay" ? row.pushed?.quantity : undefined;
    items.push({
      platform,
      linkId: row._id,
      kind: stuck.kind,
      cardId: card ? card._id : null,
      title: card?.listingTitle ?? null,
      ...(stuck.kind === "over" && offered !== undefined ? { offered } : {}),
      ...(stuck.kind === "over" && stuck.quantity !== undefined ? { wanted: stuck.quantity } : {}),
      ...(stuck.reason !== undefined ? { reason: stuck.reason } : {}),
      ...urlOf(entry, ebayWebBase),
    });
  }
  return items;
}

/**
 * The caller's stuck listings for the dashboard, oldest first, at most
 * `STUCK_LISTINGS_SHOWN` (`more`: there are others). Subscribed: it reads only
 * the stuck rows (`stuck.at > 0`), so a drain's writes to every other link do
 * not re-run it.
 */
export const mine = query({
  args: {},
  returns: v.object({ items: v.array(stuckListingValidator), more: v.boolean() }),
  handler: async (ctx) => {
    const ownerId = await requireSignedIn(ctx);
    const ebay = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_stuck", (q) => q.eq("ownerId", ownerId).eq("platform", "ebay").gt("stuck.at", 0))
      .filter((q) => q.eq(q.field("status"), "live"))
      .take(STUCK_LISTINGS_SHOWN + 1);
    const myslabs = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_stuck", (q) => q.eq("ownerId", ownerId).gt("stuck.at", 0))
      .filter((q) => q.eq(q.field("status"), "live"))
      .take(STUCK_LISTINGS_SHOWN + 1);
    const rows: StuckRow[] = [
      ...ebay.map((row): StuckRow => ({ platform: "ebay", row })),
      ...myslabs.map((row): StuckRow => ({ platform: "myslabs", row })),
    ];
    // Cut before the cards are read: only the shown rows cost a read.
    const items = await stuckListingsOf(ctx, oldestFirst(rows).slice(0, STUCK_LISTINGS_SHOWN));
    return { items, more: rows.length > STUCK_LISTINGS_SHOWN };
  },
});

/** The caller's stuck listings of one card, one per link, oldest first. */
export const forCard = query({
  args: { cardId: v.id("cardChecklist") },
  returns: v.array(stuckListingValidator),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const ebay = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_card_condition", (q) =>
        q.eq("ownerId", ownerId).eq("platform", "ebay").eq("cardId", args.cardId),
      )
      .take(LINKS_PER_CARD);
    const myslabs = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", ownerId).eq("cardId", args.cardId))
      .take(LINKS_PER_CARD);
    return await stuckListingsOf(ctx, [
      ...ebay.filter(isStuck).map((row): StuckRow => ({ platform: "ebay", row })),
      ...myslabs.filter(isStuck).map((row): StuckRow => ({ platform: "myslabs", row })),
    ]);
  },
});

const NOT_FOUND = "NeonBinder can't find that listing.";
const SYNC_RUNNING = "A sync is running. Try again in a moment.";

/**
 * The seller's button ("I took it down on eBay", "It's at 1 on eBay now"):
 * takes their word that the listing is now as NB asked, and records it so:
 *
 * - eBay `up`: the link is `ended`, offering 0.
 * - MySlabs `up`: the link is `ended`; its slab id stays, so a late sale on it
 *   still routes.
 * - eBay `over`: the listing stays live, offering what NB asked for.
 * - A card that's gone from NB: always as `up`, since NB holds none of it.
 *
 * The card's stuck line leaves its sync record and the card is queued (only
 * while the seller still syncs there), so the next Sync reads it again. It
 * never starts one. Safe to press twice: a link no longer stuck writes nothing.
 */
export const markFixed = mutation({
  args: { platform: stuckPlatformValidator, linkId: v.string() },
  returns: v.union(v.object({ ok: v.literal(true) }), v.object({ ok: v.literal(false), error: v.string() })),
  handler: async (ctx, args) => {
    const ownerId = await getCurrentUserId(ctx);
    if (!ownerId) return { ok: false as const, error: "Sign in to do that." };
    let found: StuckRow | null = null;
    if (args.platform === "ebay") {
      const linkId = ctx.db.normalizeId("marketplaceListingLinks", args.linkId);
      const row = linkId ? await ctx.db.get(linkId) : null;
      if (row && row.ownerId === ownerId) found = { platform: "ebay", row };
    } else {
      const linkId = ctx.db.normalizeId("myslabsListingLinks", args.linkId);
      const row = linkId ? await ctx.db.get(linkId) : null;
      if (row && row.ownerId === ownerId) found = { platform: "myslabs", row };
    }
    if (!found) return { ok: false as const, error: NOT_FOUND };
    const stuck = found.row.stuck;
    if (stuck === undefined || found.row.status !== "live") return { ok: true as const };
    // A run holds the owner's lease: it reads and writes this link and the sync
    // record (`releaseMyslabsPosting`'s rule).
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", args.platform))
      .unique();
    if (state?.drainLeaseToken !== undefined && state.drainRunDeadAt === undefined) {
      return { ok: false as const, error: SYNC_RUNNING };
    }

    const now = Date.now();
    const cleared = { stuck: undefined, lastUpdated: now };
    const cardId = found.row.cardId;
    const card = await ctx.db.get(cardId);
    // NB holds none of a card that's gone, so its listing was taken down, not lowered.
    const kind = card ? stuck.kind : "up";
    if (found.platform === "ebay") {
      const { row } = found;
      if (kind === "up") {
        await ctx.db.patch(row._id, {
          ...cleared,
          status: "ended",
          ...(row.pushed ? { pushed: { ...row.pushed, quantity: 0 } } : {}),
        });
      } else {
        await ctx.db.patch(row._id, {
          ...cleared,
          ...(row.pushed && stuck.quantity !== undefined ? { pushed: { ...row.pushed, quantity: stuck.quantity } } : {}),
        });
      }
    } else {
      await ctx.db.patch(found.row._id, { ...cleared, ...(kind === "up" ? { status: "ended" as const } : {}) });
    }

    if (card) {
      // `.take(2)`, not `.unique()`: a duplicate row must never fail the press.
      const syncs = await ctx.db
        .query("marketplaceListingSyncs")
        .withIndex("by_owner_variant_platform", (q) =>
          q.eq("ownerId", ownerId).eq("variantId", card.selectorOptionId).eq("platform", args.platform),
        )
        .take(2);
      for (const sync of syncs) {
        if (sync.problems.some((p) => p.cardId === cardId && p.stillUp === true)) {
          await dropCardProblems(ctx, sync, cardId, (p) => p.stillUp === true, now);
        }
      }
      await enqueueListingCards(ctx, { ownerId, cardIds: [cardId], platforms: [args.platform] });
    }
    return { ok: true as const };
  },
});

const stuckSetValidator = v.object({
  linkId: v.string(),
  kind: stuckKindValidator,
  /** `over`: what NB asked the listing to offer. */
  quantity: v.optional(v.number()),
  /** The marketplace's own sanitised line. */
  reason: v.optional(v.string()),
});
export type StuckSet = Infer<typeof stuckSetValidator>;

/**
 * The drains' write: sets and clears `stuck` on the owner's own link rows, and
 * nothing else (never `lastPushedAt`: nothing was sent). Only a live link is
 * flagged; the first refusal's time stays; a row that already reads so is not
 * written.
 */
export const record = internalMutation({
  args: {
    ownerId: v.string(),
    platform: stuckPlatformValidator,
    set: v.array(stuckSetValidator),
    clear: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const rowOf = async (raw: string): Promise<EbayRow | MyslabsRow | null> => {
      const linkId =
        args.platform === "ebay"
          ? ctx.db.normalizeId("marketplaceListingLinks", raw)
          : ctx.db.normalizeId("myslabsListingLinks", raw);
      const row = linkId ? await ctx.db.get(linkId) : null;
      return row && row.ownerId === args.ownerId ? row : null;
    };
    for (const raw of args.clear) {
      const row = await rowOf(raw);
      if (row?.stuck !== undefined) await ctx.db.patch(row._id, { stuck: undefined });
    }
    const now = Date.now();
    for (const next of args.set) {
      const row = await rowOf(next.linkId);
      if (!row || row.status !== "live") continue;
      const was = row.stuck;
      if (was && was.kind === next.kind && was.quantity === next.quantity && was.reason === next.reason) continue;
      await ctx.db.patch(row._id, {
        stuck: {
          kind: next.kind,
          at: was?.at ?? now,
          ...(next.quantity !== undefined ? { quantity: next.quantity } : {}),
          ...(next.reason !== undefined ? { reason: next.reason } : {}),
        },
      });
    }
    return null;
  },
});
