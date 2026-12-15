/**
 * NEO-831 — in-person sales: a buyer at the seller's table scans price
 * stickers, builds a stack of the seller's real cards at their live
 * whole-dollar prices, and taps a payment method. That tap records a PENDING
 * in-person sale (`marketplaceSales`, platform "inPerson", the cart id as its
 * order id); the seller confirms it in NB (`confirm`), which lowers the copies
 * and queues the marketplace takedowns exactly like an eBay or BSC sale
 * (`listingSales.applySaleLinesCore`). A tap from the seller's own signed-in
 * phone applies at once. An unconfirmed sale lapses after 24 hours: the row is
 * deleted and nothing was lowered (`expire`).
 *
 * The buyer is anonymous and nothing identifies them: the only buyer-made
 * values are the random cart id, the sticker tokens, the quantities, the
 * method and the offer (no name, handle, email, phone, IP or device id).
 *
 * Public, anonymous: `stickerOwner`, `stack`, `cartStatus`, `record`. A
 * sticker is "this card from this seller", read live (`lib/saleStickerResolve`),
 * so a scan never depends on `forSalePrivate` (D8) and shows only that card and
 * its whole-dollar price: never cents, cost, a box, a copy or any id. Every
 * miss reads the same ("No longer for sale").
 *
 * Owner only: `pending`, `confirm`, `cancel`. Internal: `expire`. This module
 * is the only writer of an "inPerson" sale (`inPersonSales.pin.test.ts`).
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { getCurrentUserId, requireSignedIn } from "./auth";
import { USERNAME_RE } from "../lib/collection/share-links";
import { variantWords } from "../lib/collection/variant-words";
import { cardFeatureValidator, CatalogReader } from "./lib/catalogView";
import {
  CART_ID_RE,
  foldUnitCents,
  IN_PERSON_SALE_STATUS,
  MAX_COPIES_PER_CART,
  MAX_OPEN_PENDING,
  MAX_STICKERS_PER_CART,
  newOrderNo,
  PENDING_TTL_MS,
  spreadAgreedCents,
  STICKER_TOKEN_RE,
  type SpreadRow,
} from "./lib/inPersonSales";
import { resolveSticker, StickerMemo, stickerByToken, type ResolvedSticker } from "./lib/saleStickerResolve";
import { isLapsedPendingSale } from "./listingSync";
import { applySaleLinesCore, SALE_ITEMS_PER_APPLY } from "./listingSales";
import { kickOwnerDrains } from "./listingOutbox";
import { inPersonPaymentMethodValidator } from "./schema";

type Sale = Doc<"marketplaceSales">;
type PaymentMethod = typeof inPersonPaymentMethodValidator.type;

/** The lowest agreed total the server takes, in cents ($1.00; Q4 default, no upper bound). */
export const MIN_AGREED_CENTS = 100;

// ── validators ──────────────────────────────────────────────────────────────

/** A scanned card as the buyer's stack row needs it: display fields only, shaped for the client label helpers. No id, no cents. */
const stackCardValidator = v.object({
  cardNumber: v.string(),
  players: v.array(v.object({ name: v.string() })),
  features: v.array(cardFeatureValidator),
  printRun: v.union(v.number(), v.null()),
  cardVariation: v.union(v.string(), v.null()),
  set: v.object({ season: v.string(), name: v.string() }),
  variant: v.object({
    kind: v.union(v.literal("base"), v.literal("insert"), v.literal("parallel"), v.literal("other")),
    name: v.union(v.string(), v.null()),
    insertName: v.union(v.string(), v.null()),
    displayName: v.union(v.string(), v.null()),
    insertDisplayName: v.union(v.string(), v.null()),
  }),
});

const stackEntryValidator = v.union(
  v.object({
    token: v.string(),
    state: v.literal("card"),
    card: stackCardValidator,
    /** The sticker's live whole-dollar price. */
    dollars: v.number(),
    /** Copies the seller holds across the sticker's group right now (at least 1). */
    available: v.number(),
    /** The first kept copy's own front photo, when it has one. */
    thumbUrl: v.optional(v.string()),
  }),
  /** The token is another seller's card: send the buyer to that seller's page. */
  v.object({ token: v.string(), state: v.literal("elsewhere"), username: v.string() }),
  /** Every miss: unknown token, card gone, no copy in a box, no price. */
  v.object({ token: v.string(), state: v.literal("gone") }),
);

const recordLineValidator = v.object({ token: v.string(), quantity: v.number() });

const refusalValidator = v.union(
  v.literal("prices_changed"),
  v.literal("too_many_waiting"),
  v.literal("gone"),
  v.literal("bad_method"),
  v.literal("too_big"),
);
type Refusal = typeof refusalValidator.type;

const recordResultValidator = v.union(
  v.object({
    state: v.union(v.literal("pending"), v.literal("paid")),
    /** The short code the seller sees on the Sales screen. */
    orderNo: v.string(),
  }),
  v.object({ state: v.literal("refused"), reason: refusalValidator }),
);

// ── helpers ─────────────────────────────────────────────────────────────────

async function profileByUsername(ctx: Pick<QueryCtx, "db">, username: string): Promise<Doc<"publicProfiles"> | null> {
  if (!USERNAME_RE.test(username)) return null;
  return await ctx.db
    .query("publicProfiles")
    .withIndex("by_username", (q) => q.eq("username", username))
    .first();
}

async function profileOfUser(ctx: Pick<QueryCtx, "db">, userId: string): Promise<Doc<"publicProfiles"> | null> {
  return await ctx.db
    .query("publicProfiles")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
}

async function cartRow(ctx: Pick<QueryCtx, "db">, ownerId: string, cartId: string): Promise<Sale | null> {
  return await ctx.db
    .query("marketplaceSales")
    .withIndex("by_owner_platform_order", (q) => q.eq("ownerId", ownerId).eq("platform", "inPerson").eq("orderId", cartId))
    .unique();
}

/** Whether the seller has a handle for the method (cash always: no handle needed). */
function sellerTakes(profile: Doc<"publicProfiles">, method: PaymentMethod): boolean {
  switch (method) {
    case "cash":
      return true;
    case "paypal_ff":
      return Boolean(profile.paypalUsername?.trim());
    case "paypal_gs":
      return Boolean(profile.paypalEmail?.trim());
    case "venmo":
      return Boolean(profile.venmoUsername?.trim());
    case "cashapp":
      return Boolean(profile.cashAppUsername?.trim());
  }
}

/** Waiting sales that have not lapsed, newest first, at most the cap plus one (so a caller can tell "at the cap"). */
async function livePending(ctx: Pick<QueryCtx, "db">, ownerId: string, now: number): Promise<Sale[]> {
  const rows = await ctx.db
    .query("marketplaceSales")
    .withIndex("by_owner_platform_status_date", (q) =>
      q.eq("ownerId", ownerId).eq("platform", "inPerson").eq("status", IN_PERSON_SALE_STATUS.pending),
    )
    .order("desc")
    .take(MAX_OPEN_PENDING + 1);
  return rows.filter((row) => !isLapsedPendingSale(row, now));
}

/** The sale line's condition words: "" for a raw sticker (the confirm fills the lowered copy's), "PSA 10" for a slab. */
function lineCondition(resolved: ResolvedSticker): string {
  if (resolved.sticker.grader === undefined) return "";
  const grading = resolved.kept[0]?.grading;
  return grading ? `${grading.grader} ${grading.grade}` : "";
}

/** What a stack's lines resolved to, live; or why the stack cannot be recorded. */
type Resolved = { line: { token: string; quantity: number }; resolved: ResolvedSticker; priceCents: number };

/**
 * Lowers a sale's copies: every line, in chunks of `SALE_ITEMS_PER_APPLY` in
 * this one transaction (the core re-reads the patched row each call and
 * re-checks each line's `applied`, so a double run lowers once).
 */
async function applyAllLines(ctx: MutationCtx, ownerId: string, saleId: Id<"marketplaceSales">, count: number): Promise<void> {
  for (let start = 0; start < count; start += SALE_ITEMS_PER_APPLY) {
    const indexes = Array.from({ length: Math.min(SALE_ITEMS_PER_APPLY, count - start) }, (_, i) => start + i);
    await applySaleLinesCore(ctx, { ownerId, saleId, indexes });
  }
}

/** What a confirmed sale reports: copies that came off, copies NB held none for, lines it could not match. */
function applySummary(sale: Sale): { lowered: number; shortBy: number; unmatched: number } {
  let lowered = 0;
  let shortBy = 0;
  let unmatched = 0;
  for (const item of sale.items) {
    if (item.problem === "oversold") {
      shortBy += item.shortBy ?? 0;
      lowered += Math.max(0, item.quantity - (item.shortBy ?? 0));
    } else if (item.problem !== undefined) {
      unmatched += 1;
    } else if (item.applied) {
      lowered += item.quantity;
    }
  }
  return { lowered, shortBy, unmatched };
}

// ── public, anonymous ───────────────────────────────────────────────────────

/**
 * Whose sticker a token is: the owner's CURRENT username, so a sticker printed
 * under an old username still reaches the seller (the redirect). Null for
 * every miss (malformed, unknown, or a seller with no public profile).
 */
export const stickerOwner = query({
  args: { token: v.string() },
  returns: v.union(v.object({ username: v.string() }), v.null()),
  handler: async (ctx, args) => {
    const sticker = await stickerByToken(ctx, args.token);
    if (sticker === null) return null;
    const profile = await profileOfUser(ctx, sticker.ownerId);
    return profile === null ? null : { username: profile.username };
  },
});

/**
 * The buyer's stack, live: per token (in the order given) the card with its
 * whole-dollar price and how many the seller holds, or "elsewhere" (another
 * seller's sticker, with that seller's username), or "gone". Works whatever
 * `forSalePrivate` says (D8). At most `MAX_STICKERS_PER_CART` tokens.
 *
 * Reads, per distinct token: its sticker row, then per distinct card (shared
 * across the stickers of one card): the card, the owner's lines of it, one
 * read per box of the sticker's own lines, one per variant price, at most one
 * photo read pass; and the catalog path (shared across tokens of one set). A
 * stack of 25 stickers of a few copies each reads a few hundred documents.
 */
export const stack = query({
  args: { username: v.string(), tokens: v.array(v.string()) },
  returns: v.array(stackEntryValidator),
  handler: async (ctx, args) => {
    if (args.tokens.length > MAX_STICKERS_PER_CART) {
      throw new Error(`A stack holds at most ${MAX_STICKERS_PER_CART} stickers.`);
    }
    const urlOwner = (await profileByUsername(ctx, args.username))?.userId ?? null;
    const reader = new CatalogReader(ctx);
    // Stickers of one card (a dealer's many slabs) share its lines, boxes, prices and photo.
    const memo = new StickerMemo();
    const seen = new Map<string, typeof stackEntryValidator.type>();
    const out: (typeof stackEntryValidator.type)[] = [];
    for (const token of args.tokens) {
      const known = seen.get(token);
      if (known !== undefined) {
        out.push(known);
        continue;
      }
      const entry = await stackEntry(ctx, reader, urlOwner, token, memo);
      seen.set(token, entry);
      out.push(entry);
    }
    return out;
  },
});

async function stackEntry(
  ctx: QueryCtx,
  reader: CatalogReader,
  urlOwner: string | null,
  token: string,
  memo: StickerMemo,
): Promise<typeof stackEntryValidator.type> {
  const gone = { token, state: "gone" as const };
  const sticker = await stickerByToken(ctx, token);
  if (sticker === null) return gone;
  if (sticker.ownerId !== urlOwner) {
    const owner = await profileOfUser(ctx, sticker.ownerId);
    return owner === null ? gone : { token, state: "elsewhere", username: owner.username };
  }
  const resolved = await resolveSticker(ctx, sticker, memo);
  if (resolved === null || resolved.priceCents === null) return gone;
  const card = await reader.cardWithPath(resolved.card);
  if (card.set === null || card.variant === null) return gone;
  const words = variantWords({
    level: card.variant.level,
    kind: card.variant.kind,
    name: card.variant.name,
    insertName: card.variant.insert?.name ?? null,
    displayName: card.variant.displayName ?? null,
    insertDisplayName: card.variant.insertDisplayName ?? null,
  });
  return {
    token,
    state: "card",
    card: {
      cardNumber: card.cardNumber,
      players: card.players.map((p) => ({ name: p.name })),
      features: card.features,
      printRun: card.printRun ?? null,
      cardVariation: card.cardVariation ?? null,
      set: { season: card.set.season, name: card.set.name },
      variant: {
        kind: words.kind,
        name: words.name,
        insertName: words.insertName,
        displayName: words.displayName,
        insertDisplayName: words.insertDisplayName,
      },
    },
    dollars: resolved.priceCents / 100,
    // Both ship to an anonymous buyer on purpose, and only these two. Jason: "show
    // the actual cards in the cart" (the photo's thumbnail), and decision 2, "each
    // scan adds one, up to the quantity held" (the count the stack stops at).
    available: resolved.quantity,
    ...(resolved.frontPhoto !== undefined ? { thumbUrl: resolved.frontPhoto.thumbUrl } : {}),
  };
}

/**
 * Where the buyer's sale stands: waiting for the seller, confirmed, or gone
 * (the seller never saw it, or it lapsed). Read by the receipt.
 */
export const cartStatus = query({
  args: { username: v.string(), cartId: v.string() },
  returns: v.union(v.literal("pending"), v.literal("paid"), v.literal("gone")),
  handler: async (ctx, args) => {
    if (!CART_ID_RE.test(args.cartId)) return "gone";
    const owner = await profileByUsername(ctx, args.username);
    if (owner === null) return "gone";
    const row = await cartRow(ctx, owner.userId, args.cartId);
    if (row === null || isLapsedPendingSale(row, Date.now())) return "gone";
    return row.status === IN_PERSON_SALE_STATUS.paid ? "paid" : "pending";
  },
});

/**
 * The buyer's tap: records (or updates) their cart as a PENDING in-person sale.
 *
 * Refused (nothing written), never thrown: `gone` (a malformed cart or token,
 * an unknown seller, a token that is not this seller's, a sticker that no
 * longer resolves or has no price, an empty stack), `too_big` (more than 25
 * stickers or 100 copies), `prices_changed` (the live list total differs from
 * `expectedListCents`, or a line asks for more copies than the seller holds),
 * `bad_method` (the seller has no handle for it; cash is always allowed),
 * `too_many_waiting` (20 sales already wait on the seller). A malformed
 * `agreedCents` throws.
 *
 * The same cart id again is the same sale: a PENDING one has its lines and
 * method replaced (a buyer who tried Venmo then Cash App), a PAID one is
 * returned as it is. The seller's own signed-in tap is PAID at once and
 * applies, and bypasses the waiting cap.
 */
export const record = mutation({
  args: {
    username: v.string(),
    cartId: v.string(),
    lines: v.array(recordLineValidator),
    method: inPersonPaymentMethodValidator,
    expectedListCents: v.number(),
    agreedCents: v.optional(v.number()),
  },
  returns: recordResultValidator,
  handler: async (ctx, args) => {
    const refuse = (reason: Refusal) => ({ state: "refused" as const, reason });

    // 1. Shapes, before any index read, and the seller.
    if (!CART_ID_RE.test(args.cartId)) return refuse("gone");
    // The line count is bounded before any read (a line is at least one copy).
    if (args.lines.length > MAX_COPIES_PER_CART) return refuse("too_big");
    const profile = await profileByUsername(ctx, args.username);
    if (profile === null) return refuse("gone");
    const ownerId = profile.userId;
    if (args.lines.length === 0) return refuse("gone");

    // A cart that is already PAID is returned as it is, before anything is re-read.
    const now = Date.now();
    let existing = await cartRow(ctx, ownerId, args.cartId);
    if (existing !== null && existing.status === IN_PERSON_SALE_STATUS.paid) {
      return { state: "paid" as const, orderNo: existing.orderNo };
    }
    // A waiting sale whose time is up and whose job has not run yet is gone: same as after `expire`.
    if (existing !== null && isLapsedPendingSale(existing, now)) {
      await ctx.db.delete(existing._id);
      existing = null;
    }

    // 2. The stack: distinct tokens (a repeated token adds up), and its limits.
    const wanted = new Map<string, number>();
    for (const line of args.lines) {
      if (!STICKER_TOKEN_RE.test(line.token)) return refuse("gone");
      if (!Number.isInteger(line.quantity) || line.quantity < 1) return refuse("gone");
      wanted.set(line.token, (wanted.get(line.token) ?? 0) + line.quantity);
    }
    let copies = 0;
    for (const quantity of wanted.values()) copies += quantity;
    if (wanted.size > MAX_STICKERS_PER_CART || copies > MAX_COPIES_PER_CART) return refuse("too_big");

    // 3. Re-resolve every line live: this seller's, in stock, priced.
    const resolvedLines: Resolved[] = [];
    for (const [token, quantity] of wanted) {
      const sticker = await stickerByToken(ctx, token);
      if (sticker === null || sticker.ownerId !== ownerId) return refuse("gone");
      const resolved = await resolveSticker(ctx, sticker);
      if (resolved === null || resolved.priceCents === null) return refuse("gone");
      if (quantity > resolved.quantity) return refuse("prices_changed");
      resolvedLines.push({ line: { token, quantity }, resolved, priceCents: resolved.priceCents });
    }
    let listCents = 0;
    for (const r of resolvedLines) listCents += r.priceCents * r.line.quantity;
    if (listCents !== args.expectedListCents) return refuse("prices_changed");

    // 4. The agreed total (an offer lower, or extras higher: A6) and the method.
    const agreedCents = args.agreedCents ?? listCents;
    if (!Number.isSafeInteger(agreedCents) || agreedCents < MIN_AGREED_CENTS) {
      throw new Error("The agreed total must be a whole number of cents, at least $1.00.");
    }
    if (!sellerTakes(profile, args.method)) return refuse("bad_method");

    // 5. The lines: the agreed total spread over every copy, at most two lines per sticker.
    const rows: SpreadRow[] = resolvedLines.map((r) => ({ listCents: r.priceCents, quantity: r.line.quantity }));
    const spread = spreadAgreedCents(rows, agreedCents);
    const items: Sale["items"] = [];
    resolvedLines.forEach((r, i) => {
      for (const part of foldUnitCents(spread[i])) {
        items.push({
          platformCardId: r.line.token,
          cardId: r.resolved.cardId,
          condition: lineCondition(r.resolved),
          quantity: part.quantity,
          priceCents: part.priceCents,
          applied: false,
        });
      }
    });

    const self = (await getCurrentUserId(ctx)) === ownerId;

    // 6. The cart's row.
    if (existing !== null) {
      // Still waiting: the same sale, its lines and method replaced; `orderDate` and `expiresAt` kept.
      await ctx.db.patch(existing._id, {
        items,
        totals: { subtotalCents: agreedCents, totalCents: agreedCents },
        inPerson: {
          method: args.method,
          listCents,
          ...(self || existing.inPerson?.expiresAt === undefined ? {} : { expiresAt: existing.inPerson.expiresAt }),
        },
        ...(self ? { status: IN_PERSON_SALE_STATUS.paid } : {}),
        lastUpdated: now,
      });
      if (self) await settle(ctx, ownerId, existing._id, items.length);
      return { state: self ? ("paid" as const) : ("pending" as const), orderNo: existing.orderNo };
    }

    const waiting = await livePending(ctx, ownerId, now);
    if (!self && waiting.length >= MAX_OPEN_PENDING) return refuse("too_many_waiting");

    // NEO-831: the server mints the code (never the buyer's cart id); redraw while it matches a live waiting sale of this seller's.
    const taken = new Set(waiting.map((row) => row.orderNo));
    let orderNo = newOrderNo();
    while (taken.has(orderNo)) orderNo = newOrderNo();
    const expiresAt = now + PENDING_TTL_MS;
    const saleId = await ctx.db.insert("marketplaceSales", {
      ownerId,
      platform: "inPerson",
      orderId: args.cartId,
      orderNo,
      orderDate: now,
      status: self ? IN_PERSON_SALE_STATUS.paid : IN_PERSON_SALE_STATUS.pending,
      totals: { subtotalCents: agreedCents, totalCents: agreedCents },
      items,
      inPerson: { method: args.method, listCents, ...(self ? {} : { expiresAt }) },
      firstSeenAt: now,
      lastUpdated: now,
    });
    if (self) {
      await settle(ctx, ownerId, saleId, items.length);
      return { state: "paid" as const, orderNo };
    }
    await ctx.scheduler.runAfter(PENDING_TTL_MS, internal.inPersonSales.expire, { saleId });
    return { state: "pending" as const, orderNo };
  },
});

/** A confirmed sale's copies come off and the takedowns start now, not on the next cron. */
async function settle(ctx: MutationCtx, ownerId: string, saleId: Id<"marketplaceSales">, count: number): Promise<void> {
  await applyAllLines(ctx, ownerId, saleId, count);
  await kickOwnerDrains(ctx, ownerId);
}

// ── owner only ──────────────────────────────────────────────────────────────

/**
 * Copies already gone from each waiting sale, read live: per sale, how many of
 * its copies the boxes no longer hold (`gone`) of how many it asks for
 * (`copies`). A line counts per sticker's group, the same copies `confirm`
 * lowers, so this matches the "already gone" the confirm will report. A sticker
 * is read once however many sales name it (and a card once across its stickers,
 * `StickerMemo`). At most `MAX_OPEN_PENDING + 1` sales of at most
 * `MAX_COPIES_PER_CART` copies each.
 */
async function goneCounts(
  ctx: QueryCtx,
  ownerId: string,
  sales: readonly Sale[],
): Promise<{ saleId: Id<"marketplaceSales">; gone: number; copies: number }[]> {
  const memo = new StickerMemo();
  const held = new Map<string, number>();
  const heldOf = async (token: string): Promise<number> => {
    const known = held.get(token);
    if (known !== undefined) return known;
    const sticker = await stickerByToken(ctx, token);
    const resolved = sticker !== null && sticker.ownerId === ownerId ? await resolveSticker(ctx, sticker, memo) : null;
    const quantity = resolved?.quantity ?? 0;
    held.set(token, quantity);
    return quantity;
  };
  const out: { saleId: Id<"marketplaceSales">; gone: number; copies: number }[] = [];
  for (const sale of sales) {
    // A sticker can sit on two lines (a changed total folds into two prices): its copies add up.
    const wanted = new Map<string, number>();
    for (const item of sale.items) wanted.set(item.platformCardId, (wanted.get(item.platformCardId) ?? 0) + item.quantity);
    let gone = 0;
    let copies = 0;
    for (const [token, quantity] of wanted) {
      copies += quantity;
      gone += Math.max(0, quantity - (await heldOf(token)));
    }
    out.push({ saleId: sale._id, gone, copies });
  }
  return out;
}

/**
 * How many sales wait for the caller (capped at the open-sale cap plus one),
 * for the dashboard's action (subscribed, so it stays small). The Sales tab
 * reads it once with `withGone`, on demand and never subscribed: each waiting
 * sale's copies already gone, so the seller sees it before they confirm.
 */
export const pending = query({
  args: { withGone: v.optional(v.boolean()) },
  returns: v.object({
    count: v.number(),
    sales: v.array(v.object({ saleId: v.id("marketplaceSales"), gone: v.number(), copies: v.number() })),
  }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const waiting = await livePending(ctx, ownerId, Date.now());
    return { count: waiting.length, sales: args.withGone === true ? await goneCounts(ctx, ownerId, waiting) : [] };
  },
});

const confirmResultValidator = v.object({
  /**
   * `confirmed`: this call confirmed it; `already_paid`: it was already confirmed; `gone`: no such waiting sale;
   * `changed`: the buyer re-sent the stack since the seller saw it, so nothing was written.
   */
  result: v.union(v.literal("confirmed"), v.literal("already_paid"), v.literal("gone"), v.literal("changed")),
  /** Copies that came off the seller's boxes. */
  lowered: v.number(),
  /** Copies sold that NB held none for (the last copy went between the tap and the confirm: oversold). */
  shortBy: v.number(),
  /** Lines NB could not match to a sticker or card (deleted since): nothing came off for them. */
  unmatched: v.number(),
});

/**
 * The seller confirms a waiting sale: it becomes PAID, the copies come off
 * (in-person boxes first, then oldest first), and the card is queued for a
 * takedown on every listing platform. Exactly once: a second confirm changes
 * nothing and reports the same counts. A sale that is not the caller's, is not
 * an in-person sale, is gone or has lapsed is "gone". The seller hands back the
 * `lastUpdated` they saw: a waiting sale that changed since (the buyer sent the
 * stack again) is "changed" and nothing is written, so a confirm only ever binds
 * to the lines the seller looked at.
 */
export const confirm = mutation({
  args: { saleId: v.id("marketplaceSales"), expectedLastUpdated: v.number() },
  returns: confirmResultValidator,
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const none = { result: "gone" as const, lowered: 0, shortBy: 0, unmatched: 0 };
    const sale = await ctx.db.get(args.saleId);
    if (sale === null || sale.ownerId !== ownerId || sale.platform !== "inPerson") return none;
    if (sale.status === IN_PERSON_SALE_STATUS.paid) return { result: "already_paid" as const, ...applySummary(sale) };
    if (isLapsedPendingSale(sale, Date.now())) return none;
    if (sale.lastUpdated !== args.expectedLastUpdated) return { ...none, result: "changed" as const };

    await ctx.db.patch(sale._id, {
      status: IN_PERSON_SALE_STATUS.paid,
      ...(sale.inPerson !== undefined ? { inPerson: { method: sale.inPerson.method, listCents: sale.inPerson.listCents } } : {}),
      lastUpdated: Date.now(),
    });
    await settle(ctx, ownerId, sale._id, sale.items.length);
    const after = await ctx.db.get(sale._id);
    return { result: "confirmed" as const, ...(after !== null ? applySummary(after) : { lowered: 0, shortBy: 0, unmatched: 0 }) };
  },
});

/** "Not paid": the seller drops a waiting sale. Nothing was lowered, so nothing else changes. */
export const cancel = mutation({
  args: { saleId: v.id("marketplaceSales") },
  returns: v.object({
    /** `cancelled`: deleted; `already_paid`: it was confirmed, left alone; `gone`: no such waiting sale. */
    result: v.union(v.literal("cancelled"), v.literal("already_paid"), v.literal("gone")),
  }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const sale = await ctx.db.get(args.saleId);
    if (sale === null || sale.ownerId !== ownerId || sale.platform !== "inPerson") return { result: "gone" as const };
    if (sale.status === IN_PERSON_SALE_STATUS.paid) return { result: "already_paid" as const };
    await ctx.db.delete(sale._id);
    return { result: "cancelled" as const };
  },
});

// ── internal ────────────────────────────────────────────────────────────────

/**
 * Lapses a waiting sale nobody confirmed (D5): the row is deleted and nothing
 * was lowered, so the cards stay listed. Tolerates a missing row (a "Not paid",
 * a confirm or a test reset got there first) and leaves a PAID or not-yet-due
 * row alone.
 */
export const expire = internalMutation({
  args: { saleId: v.id("marketplaceSales") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const sale = await ctx.db.get(args.saleId);
    if (sale === null) return null;
    if (isLapsedPendingSale(sale, Date.now())) await ctx.db.delete(sale._id);
    return null;
  },
});
