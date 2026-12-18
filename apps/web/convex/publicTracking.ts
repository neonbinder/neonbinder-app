/**
 * NEO-764 — the buyer's scan page: the one anonymous read of a label's scans.
 *
 * PUBLIC BY INTENT. The anonymous caller is a buyer who was sent
 * `/track/<token>` by a seller and will never sign in. Nothing here loosens a
 * caller-scoped module, and nothing here writes.
 *
 * ## What a visitor can reach
 *
 *   - The status and the USPS scans of ONE `labelPurchases` row, the one whose
 *     `scanPageToken` they hold. The token is a bearer credential: 16 random
 *     bytes, 22 base64url characters (128 bits), minted at purchase.
 *   - The date the label was bought (`purchasedAt`) and the seller's public
 *     store identity, so a buyer waiting on several envelopes can tell which
 *     one a link is for: the name (`displayName`, else `username`) and logo
 *     (`photoUrl`) from the seller's `publicProfiles` row, which is public on
 *     `/u/<username>` already. Nothing else of the profile, and the username is never rendered as a link.
 *   - Never the zip, country, recipient name or address, tracking code,
 *     postage cost, weight, owner, estimated delivery or any other date, and
 *     never EasyPost's `publicTrackingUrl` (it arrives in a webhook body, so
 *     a seller can forge it).
 *
 * ## The steps the handler takes
 *
 *  1. Check the token's shape against `SCAN_PAGE_TOKEN_RE` before any read. A
 *     bad shape reads as not found.
 *  2. Look the row up through `by_scan_page_token` with `.first()`, never
 *     `.unique()`, so a duplicate could never turn into a throw.
 *  3. Answer the SAME `null` for a bad shape, an empty string and an unknown
 *     token. No throw and no `console.*`: the token never reaches a log or an
 *     error message.
 *  4. Build the answer field by field from an allowlist (`scanPageValidator`).
 *     Never a spread row.
 *  5. Filter the free text at THIS read, never at storage. A scan's message,
 *     city and state come from a webhook body a seller can forge, so each is
 *     normalised and held to a closed character set, and a message that looks
 *     like a link, an address or a phone number is replaced by the words for
 *     its scan status. The status is mapped onto a closed set of literals, so
 *     a forged one reads as absent.
 *
 * Only stored scans are read: a buyer's view never triggers a refresh. The
 * live query picks up whatever the webhooks write.
 *
 * ## An order's own token (NEO-810)
 *
 * `scanPage` also answers a second kind of token: `marketplaceSales.
 * trackPageToken`, printed as a QR sticker INSIDE the order's envelope. The
 * steps are the same (shape first, `.first()`, the one `null` for every miss,
 * nothing logged, an allowlisted answer); the label table is looked up first
 * and the sale table only on a miss, never with an absent token. A label token
 * answers exactly as before. An order token answers with `order`: the
 * platform, the order number and date, the ship state, the tracking number
 * (and carrier) the marketplace reported, and the cards in that ONE order, never
 * the other orders on its label. When the order sits on a label of the same
 * owner, the answer also carries that label's status, purchase date and scans
 * through the one projection above; the label's token is never returned, and a
 * label of another owner reads as no label. No address, buyer or price field
 * exists on the sale answer.
 *
 * ## The packing list (NEO-800): `packingList`, a second read
 *
 * A buyer who holds the token AND names one of the label's orders by its
 * number sees the cards in that order: season, set, number, players, variant
 * and a photo of the copy sold, per line. It is a separate query from
 * `scanPage` so a wrong order number never turns the tracking page into a not
 * found. The same rules hold: the token's shape is checked first, a miss of
 * any kind (bad token, unknown token, bad order, order not on this label, an
 * order of someone else's) answers the SAME `null`, nothing is logged, and
 * the answer is built field by field from an allowlist. It carries no order
 * id, platform, owner, status, price, condition, serial, team or Convex id.
 * No rate limiter exists in the repo. The token is the credential for the
 * tracking page, and the order number is a second input a buyer is told on the
 * packing slip; together they do NOT stop someone who only holds the envelope
 * (the link a seller prints on it) from guessing order numbers. A future
 * QR-on-envelope ticket needs a real second factor or a rate-limited path
 * before it puts the token where a stranger can read it.
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { ownerPhotoUrlsByCopyId } from "./copyPhotos";
import { saleDisposition } from "./listingSales";
import { CatalogReader, catalogLevelValidator, variantKindValidator } from "./lib/catalogView";
import { orderShipped } from "./lib/pickLines";
import { shipGroupOf } from "./lib/saleGroups";
import { resolveCarrier } from "../lib/shipping/carrier-links";
import { SCAN_PAGE_TOKEN_RE, normalisePackingOrder } from "../lib/shipping/scan-page-link";
import { describeTrackingStatus } from "../lib/shipping/tracking-status";

/**
 * The statuses a buyer's page can be told: the keys of `STATUS_WORDS` in
 * `lib/shipping/tracking-status.ts`, which the page maps to words. Anything
 * else the row holds reads as absent.
 */
export const PUBLIC_TRACKING_STATUSES = [
  "unknown",
  "pre_transit",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "available_for_pickup",
  "return_to_sender",
  "failure",
  "error",
  "cancelled",
] as const;

export type PublicTrackingStatus = (typeof PUBLIC_TRACKING_STATUSES)[number];

export const publicTrackingStatusValidator = v.union(
  v.literal("unknown"),
  v.literal("pre_transit"),
  v.literal("in_transit"),
  v.literal("out_for_delivery"),
  v.literal("delivered"),
  v.literal("available_for_pickup"),
  v.literal("return_to_sender"),
  v.literal("failure"),
  v.literal("error"),
  v.literal("cancelled"),
);

function toPublicStatus(status: string | undefined): PublicTrackingStatus | undefined {
  const key = status?.trim().toLowerCase();
  return PUBLIC_TRACKING_STATUSES.find((known) => known === key);
}

/** A dotted domain-shape: `evil.com`. The message and the city both refuse it. */
const DOMAIN_SHAPE_RE = /[A-Za-z0-9-]{2,}\.[A-Za-z]{2,}(?![A-Za-z])/;

/**
 * A domain spaced out to dodge DOMAIN_SHAPE_RE. Two branches:
 *
 * - ` \.` (a space before a dot, "evil .com") is complete: any such text is refused.
 * - `\.\s*<ending>` (a dot, optional spaces, a TLD word, "evil. com") is a best-effort
 *   list of common endings, not a closed class. A spaced domain on an ending not listed
 *   here gets through. That leftover risk is accepted: refused text falls back to the
 *   status label, the character allowlist is closed (no `@`, `/` runs into a scheme,
 *   etc.), `://` and `www` are refused, and the page renders text only, never a link.
 *
 * The full TLD list is deliberately not used: it would refuse ordinary text after a
 * period ("Hub. In", "Left. To"). `to` and `me` are left off for the same reason, since
 * they refuse real USPS sentences such as "Delivery Attempted. To schedule redelivery".
 * The list is not to keep growing.
 */
const SPACED_DOMAIN_RE = / \.|\.\s*(?:com|net|org|io|co|us|info|biz|xyz|app|site|online|shop|link|ly|ru|cn|tk|top|click|ai|gg|cc|pw|de)\b/i;

/** A dotted-quad address: `192.168.0.1`. */
const IP_ADDRESS_RE = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;

const normalise = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();

/**
 * A message is kept only if, once normalised, it is plain USPS wording: a
 * closed character set, no link, no domain (spaced out or not), no IP address,
 * no run of seven or more digits (a phone number or a tracking code). Otherwise the status's own words stand
 * in for it.
 */
function publicMessage(message: string, status: string): string {
  const text = normalise(message);
  if (
    /^[A-Za-z0-9 ,.'&()\/:-]{1,200}$/.test(text) &&
    !/:\/\/|\bwww\b/i.test(text) &&
    !DOMAIN_SHAPE_RE.test(text) &&
    !SPACED_DOMAIN_RE.test(text) &&
    !IP_ADDRESS_RE.test(text) &&
    !/\d(?:[\s().-]*\d){6,}/.test(text)
  ) {
    return text;
  }
  return describeTrackingStatus(status).label;
}

function publicCity(city: string | undefined): string | undefined {
  if (city === undefined) return undefined;
  const text = normalise(city);
  return /^[A-Za-z .'-]{1,40}$/.test(text) && !DOMAIN_SHAPE_RE.test(text) && !SPACED_DOMAIN_RE.test(text)
    ? text : undefined;
}

function publicState(state: string | undefined): string | undefined {
  if (state === undefined) return undefined;
  const text = state.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(text) ? text : undefined;
}

/** The scans, oldest first: the order Label History's timeline reads in (and the order the row stores them). */
const publicScanValidator = v.object({
  at: v.number(),
  message: v.string(),
  city: v.optional(v.string()),
  state: v.optional(v.string()),
});

/**
 * The seller's store identity: a name and, when the profile has one a page can
 * show, a logo. Never the userId, the username as a link, or any other field.
 */
const publicSellerValidator = v.object({
  name: v.string(),
  photoUrl: v.optional(v.string()),
});

/**
 * A logo is returned only in a shape `/u/<username>` would render: an uploaded
 * image (`https:`) or a staged one (`data:image/`). Anything else is omitted.
 */
export function publicPhotoUrl(photoUrl: string | undefined): string | undefined {
  const url = photoUrl?.trim();
  return url !== undefined && /^(?:https:\/\/|data:image\/)/i.test(url) ? url : undefined;
}

/** Orders one label may carry (`shipping.MAX_ORDERS_PER_LABEL`), the most this read looks at. */
const PACKING_ORDERS_READ = 20;
/** Lines one answer carries; the rest are counted in `more`. */
export const MAX_PACKING_LINES = 300;

/**
 * A card as the buyer sees it, from NB's own catalog data and never an id.
 * `variant` holds the row's raw words (its level, its type's kind, its own
 * name and the insert above it) for the page to turn into a label, the way the
 * collection screens do.
 */
const packingCardValidator = v.object({
  season: v.string(),
  setName: v.string(),
  cardNumber: v.string(),
  players: v.array(v.object({ name: v.string(), nameOnCard: v.optional(v.string()) })),
  cardName: v.optional(v.string()),
  variant: v.object({
    level: catalogLevelValidator,
    kind: variantKindValidator,
    name: v.string(),
    insertName: v.union(v.string(), v.null()),
    /** NEO-816 — the operator-typed Display Names; absent when none was typed. */
    displayName: v.optional(v.string()),
    insertDisplayName: v.optional(v.string()),
  }),
});

/** The sale's own words for a card NB has none for: no sport fields. */
const packingListedValidator = v.object({
  year: v.optional(v.string()),
  setName: v.optional(v.string()),
  players: v.optional(v.string()),
  cardNo: v.optional(v.string()),
  variant: v.optional(v.string()),
  variantName: v.optional(v.string()),
  title: v.optional(v.string()),
});

const packingLineValidator = v.object({
  quantity: v.number(),
  /** NB's card: the line is tied to a card NB still holds. */
  card: v.optional(packingCardValidator),
  /** The sale's words: only when the line has no NB card. */
  listed: v.optional(packingListedValidator),
  /** The front photo of the copy sold (else its back); absent draws the card. */
  photo: v.optional(v.object({ thumbUrl: v.string(), imageUrl: v.string() })),
});

export const packingListValidator = v.union(
  v.null(),
  v.object({
    orderNo: v.string(),
    lines: v.array(packingLineValidator),
    /** Lines past the cap, not carried. */
    more: v.number(),
  }),
);

type SaleItem = Doc<"marketplaceSales">["items"][number];
type PackingLine = typeof packingLineValidator.type;

const LISTED_KEYS = ["year", "setName", "players", "cardNo", "variant", "variantName", "title"] as const;

/** The listed words a buyer may see, or undefined when the sale said none of them. */
function packingListed(listed: SaleItem["listed"]): typeof packingListedValidator.type | undefined {
  if (!listed) return undefined;
  const out: typeof packingListedValidator.type = {};
  for (const key of LISTED_KEYS) {
    const text = listed[key];
    if (text !== undefined) out[key] = text;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}


/**
 * The lines of the given orders as the buyer sees them. Shared by the label
 * page's packing list (the orders of one label) and an order's own page (that
 * one order). `ownerId` is whose copies' photos are read.
 *
 * Same decision as the Pick List's `toSaleLines`: NB's card, unless the
 * line is unmatched (not applied), has no card, or its card is gone; only
 * then the sale's own words.
 */
async function packingLines(
  ctx: QueryCtx,
  ownerId: string,
  sales: ReadonlyArray<Doc<"marketplaceSales">>,
): Promise<{ lines: PackingLine[]; more: number }> {
  const reader = new CatalogReader(ctx);
  const photos = new Map<string, PackingLine["photo"]>();
  const photoOf = async (copyId: Id<"collectionCopies"> | undefined): Promise<PackingLine["photo"]> => {
    if (copyId === undefined) return undefined;
    if (!photos.has(copyId)) {
      const urls = await ownerPhotoUrlsByCopyId(ctx, ownerId, copyId);
      const side = urls.front ?? urls.back;
      photos.set(copyId, side ? { thumbUrl: side.thumbUrl, imageUrl: side.imageUrl } : undefined);
    }
    return photos.get(copyId);
  };
  const lines: PackingLine[] = [];
  let more = 0;
  // Every pushed line counts against the cap; past it, lines are only counted.
  const push = (line: PackingLine) => {
    if (lines.length >= MAX_PACKING_LINES) more += 1;
    else lines.push(line);
  };
  for (const sale of sales) {
    for (const item of sale.items) {
      if (lines.length >= MAX_PACKING_LINES) {
        // Past the cap a line is only counted: one per copy entry when the
        // item is split (as `push` would), else one.
        more += item.from && item.from.length >= 2 ? item.from.length : 1;
        continue;
      }
      const row = item.applied && item.cardId !== undefined ? await ctx.db.get(item.cardId) : null;
      const card = row ? await reader.cardWithPath(row) : null;
      if (card && card.set && card.variant) {
        const { set, variant } = card;
        const cardName = card.cardName.trim();
        const cardOf = () => ({
          season: set.season,
          setName: set.name,
          cardNumber: card.cardNumber,
          players: card.players.map((p) => ({
            name: p.name,
            ...(p.nameOnCard ? { nameOnCard: p.nameOnCard } : {}),
          })),
          ...(cardName ? { cardName } : {}),
          variant: {
            level: variant.level,
            kind: variant.kind,
            name: variant.name,
            insertName: variant.insert?.name ?? null,
            ...(variant.displayName ? { displayName: variant.displayName } : {}),
            ...(variant.insertDisplayName
              ? { insertDisplayName: variant.insertDisplayName }
              : {}),
          },
        });
        if (item.from && item.from.length >= 2) {
          // Same as the Pick List's `toSaleLines`: one line per copy sold,
          // each with its own quantity and its own copy's photo.
          for (const entry of item.from) {
            if (lines.length >= MAX_PACKING_LINES) {
              more += 1;
              continue;
            }
            const photo = await photoOf(entry.copyId);
            push({ quantity: entry.quantity, card: cardOf(), ...(photo ? { photo } : {}) });
          }
          continue;
        }
        const photo = await photoOf(item.from?.[0]?.copyId);
        push({ quantity: item.quantity, card: cardOf(), ...(photo ? { photo } : {}) });
        continue;
      }
      const listed = packingListed(item.listed);
      push({ quantity: item.quantity, ...(listed ? { listed } : {}) });
    }
  }
  return { lines, more };
}

/** The carriers a buyer's page can link to: the closed set `lib/shipping/carrier-links` names. */
const publicCarrierValidator = v.union(
  v.literal("usps"),
  v.literal("ups"),
  v.literal("fedex"),
  v.literal("dhl"),
);

/** Where an order stands, in NB's own words, never the marketplace's status. */
export const ORDER_SHIP_STATES = ["preparing", "shipped", "cancelled"] as const;
export type OrderShipState = (typeof ORDER_SHIP_STATES)[number];

const orderShipStateValidator = v.union(
  v.literal("preparing"),
  v.literal("shipped"),
  v.literal("cancelled"),
);

export const scanPageValidator = v.union(
  v.null(),
  v.object({
    status: v.optional(publicTrackingStatusValidator),
    /**
     * When the label was bought. Absent on an order page whose order is on no
     * label (the page's cue that there is no label to show).
     */
    purchasedAt: v.optional(v.number()),
    seller: v.optional(publicSellerValidator),
    scans: v.array(publicScanValidator),
    /** Present only for an order's own token. */
    order: v.optional(
      v.object({
        orderNo: v.string(),
        orderDate: v.number(),
        shipState: orderShipStateValidator,
        shippedAt: v.optional(v.number()),
        tracking: v.optional(
          v.object({ number: v.string(), carrier: v.optional(publicCarrierValidator) }),
        ),
        lines: v.array(packingLineValidator),
        more: v.number(),
        /**
         * NEO-903 — every eBay order that ships on the same tracking number
         * (this one included), newest first, the order the Sales tab names
         * them in whichever sticker was scanned; their lines are in `lines`.
         * Absent when the order ships alone.
         */
        groupOrderNos: v.optional(v.array(v.string())),
      }),
    ),
  }),
);

type ScanPageAnswer = NonNullable<typeof scanPageValidator.type>;

/** A label's status, purchase date and scans: the one projection both token kinds use. */
function labelProjection(row: Doc<"labelPurchases">) {
  const scans = [...(row.scans ?? [])]
    .sort((a, b) => a.at - b.at)
    .map((scan) => {
      const city = publicCity(scan.city);
      const state = publicState(scan.state);
      return {
        at: scan.at,
        message: publicMessage(scan.message, scan.status),
        ...(city !== undefined ? { city } : {}),
        ...(state !== undefined ? { state } : {}),
      };
    });
  const status = toPublicStatus(row.trackingStatus);
  return { status, purchasedAt: row.purchasedAt, scans };
}

/** The seller's store identity: name and, when a page can show it, logo. */
async function publicSeller(ctx: QueryCtx, userId: string): Promise<{ name: string; photoUrl?: string } | undefined> {
  const profile = await ctx.db
    .query("publicProfiles")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
  const name = profile?.displayName?.trim() || profile?.username?.trim() || "";
  if (name === "") return undefined;
  const photoUrl = publicPhotoUrl(profile?.photoUrl);
  return { name, ...(photoUrl !== undefined ? { photoUrl } : {}) };
}

/**
 * Where an order stands. Cancelled is the platform's own cancelled status
 * (`saleDisposition`); shipped is `orderShipped` (the same word the Sales tab
 * and Pick List read) or a shipment the marketplace reported; else preparing.
 */
function orderShipState(sale: Doc<"marketplaceSales">): OrderShipState {
  if (saleDisposition(sale.platform, sale.status) === "cancelled") return "cancelled";
  if (orderShipped(sale.platform, sale.status, sale.items)) return "shipped";
  if ((sale.shipments?.length ?? 0) > 0) return "shipped";
  return "preparing";
}

/**
 * The order half of the answer: ship state and the first reported shipment of
 * the scanned order, and the lines of that order plus (NEO-903) every eBay
 * order of the same owner on the same tracking number (within the date window).
 */
async function orderAnswer(ctx: QueryCtx, sale: Doc<"marketplaceSales">) {
  const shipment = sale.shipments?.[0];
  const carrier = shipment ? resolveCarrier(shipment.carrier, shipment.trackingNumber) : undefined;
  const members = (await shipGroupOf(ctx, sale)) ?? [sale];
  const { lines, more } = await packingLines(ctx, sale.ownerId, members);
  return {
    orderNo: sale.orderNo,
    orderDate: sale.orderDate,
    shipState: orderShipState(sale),
    ...(shipment?.shippedAt !== undefined ? { shippedAt: shipment.shippedAt } : {}),
    ...(shipment
      ? { tracking: { number: shipment.trackingNumber, ...(carrier !== undefined ? { carrier } : {}) } }
      : {}),
    lines,
    more,
    ...(members.length > 1 ? { groupOrderNos: members.map((member) => member.orderNo) } : {}),
  };
}

export const scanPage = query({
  args: { token: v.string() },
  returns: scanPageValidator,
  handler: async (ctx, args): Promise<ScanPageAnswer | null> => {
    if (!SCAN_PAGE_TOKEN_RE.test(args.token)) return null;

    const row = await ctx.db
      .query("labelPurchases")
      .withIndex("by_scan_page_token", (q) => q.eq("scanPageToken", args.token))
      .first();
    if (row) {
      const { status, purchasedAt, scans } = labelProjection(row);
      const seller = await publicSeller(ctx, row.userId);
      return {
        ...(status !== undefined ? { status } : {}),
        purchasedAt,
        ...(seller ? { seller } : {}),
        scans,
      };
    }

    // The token is shape-checked, so it is never empty or absent here.
    const sale = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_track_page_token", (q) => q.eq("trackPageToken", args.token))
      .first();
    if (!sale) return null;

    // The label's owner is checked here, never trusted from the link.
    const linked = sale.labelPurchaseId !== undefined ? await ctx.db.get(sale.labelPurchaseId) : null;
    const label = linked && linked.userId === sale.ownerId ? linked : null;
    const projection = label ? labelProjection(label) : null;
    const seller = await publicSeller(ctx, sale.ownerId);
    return {
      ...(projection?.status !== undefined ? { status: projection.status } : {}),
      ...(projection ? { purchasedAt: projection.purchasedAt } : {}),
      ...(seller ? { seller } : {}),
      scans: projection?.scans ?? [],
      order: await orderAnswer(ctx, sale),
    };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// packingList (NEO-800)
// ───────────────────────────────────────────────────────────────────────────

export const packingList = query({
  args: { token: v.string(), order: v.string() },
  returns: packingListValidator,
  handler: async (ctx, args) => {
    if (!SCAN_PAGE_TOKEN_RE.test(args.token)) return null;
    const order = normalisePackingOrder(args.order);
    if (order === null) return null;

    const label = await ctx.db
      .query("labelPurchases")
      .withIndex("by_scan_page_token", (q) => q.eq("scanPageToken", args.token))
      .first();
    if (!label) return null;

    const wanted = order.toLowerCase();
    const linked = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_label", (q) => q.eq("labelPurchaseId", label._id))
      .take(PACKING_ORDERS_READ);
    // The owner is checked here, never trusted from the index.
    const sales = linked.filter(
      (sale) => sale.ownerId === label.userId && sale.orderNo.toLowerCase() === wanted,
    );
    if (sales.length === 0) return null;

    const { lines, more } = await packingLines(ctx, label.userId, sales);
    return { orderNo: sales[0].orderNo, lines, more };
  },
});
