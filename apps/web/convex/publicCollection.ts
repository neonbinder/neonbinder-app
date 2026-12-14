/**
 * NEO-360 — public share links: every anonymous read of a collection.
 *
 * PUBLIC BY INTENT. The anonymous caller is someone opening a link a collector
 * posted (a binder, the Want List, Up for Trade, the for-sale stock) who will
 * never sign in: a trade partner on a forum, a buyer from a group chat. Every
 * other collection module stays caller-scoped (`requireSignedIn`); nothing
 * here loosens them, and nothing here writes.
 *
 * ## What a visitor can reach
 *
 *   - A binder the collector made AND switched public, by its link name
 *     (`/u/<username>/binders/<slug>`). Binders start private; a private
 *     binder's link reads as not found.
 *   - NEO-804: a box the collector made AND switched public, the same way
 *     (`/u/<username>/boxes/<slug>`). Boxes start private. The box's own
 *     switch rules its link, whatever the for-sale switch says.
 *   - The Want List, once switched public. It starts private.
 *   - Up for Trade and the for-sale stock (every copy whose home is a box)
 *     unless the collector switched them private. They start public.
 *   - The profile's shelf (`shelves`): the PUBLIC binders' and boxes' names
 *     and links, and which public shelves have anything on them. Never a
 *     private one.
 *   - Never Main, Unsorted, a private box or a set.
 *
 * ## The steps every handler takes
 *
 *  1. Check `username` (and a binder's or box's `path`) against their shapes before any
 *     read. A bad value reads as not found.
 *  2. Resolve the username to its owner inside the handler. The owner's Clerk
 *     subject never leaves it; no returned field carries `ownerId`.
 *  3. Answer the SAME not-found (null, or an empty page) for a missing user, a
 *     private page, a wrong link name, Main, a binder link asked as a box (and
 *     the reverse) and a system row, so probing a link cannot tell a private
 *     binder or box from a missing one.
 *  4. Read with the owner's indexes only, at most `MAX_PUBLIC_PAGE` lines a
 *     page whatever the client asks.
 *  5. Map every copy through `publicCopyOut`, built field by field from an
 *     allowlist (`publicCopyValidator`). Never a spread row.
 *
 * NEO-361: a copy of the collector's own card (one NB doesn't have) shows
 * as `unlisted` (its number, player and where it belongs), never its notes,
 * photos or request.
 *
 * NEO-444: `upForTrade` follows the collector's Up for Trade switch on every
 * list that carries it. With the shelf private, no answer says which copies are
 * on it.
 *
 * Never public: cost, acquired date, location, notes, grading cert, serial
 * number, a copy's home, a box's name (except a box its owner
 * switched public, through `box` and `shelves`; `trade` and `forSale` still
 * never name a box), any other binder's or box's link, and timestamps, a
 * private binder's or box's name or link. A copy's id is never shown either,
 * with one exception: the box-page cursor for private lines carries the id of
 * the last private line the visitor already read, and `privateAfterOf`
 * (convex/boxPages.ts) checks it against owner, box, set, variant and row
 * before using it. Everything else on that page still goes through
 * `opaqueKey`. Counts are the stored ones only (null when absent): a visitor
 * can never trigger a recount.
 */

import { v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { MAX_CONTAINERS, MAX_LINES_PER_CARD } from "./collection";
import {
  BIG_BOX_LINES,
  startSortIfNeeded,
} from "./collectionBoxSections";
import {
  BOX_PAGE_LINES,
  BOX_PAGE_LINES_FALLBACK,
  MAX_PAGE_BYTES,
  boxSectionListValidator,
  boxSectionsStateValidator,
  pileValidator,
  readBoxPage,
  readBoxSectionList,
  readBoxSectionsState,
} from "./boxPages";
import { MAX_SECTION_LABELS, sectionLabelValidator, sectionLabelsOf } from "./collectionCatalog";
import { photoUrlsOf } from "./copyPhotos";
import { liveCatalogPhotoUrls } from "./lib/catalogPhotoRows";
import { binderNeeds as readBinderNeeds, needsResultValidator } from "./binderRules";
import {
  collectionCopyConditionValidator,
  collectionCopyGradingValidator,
  collectionCountValidator,
  collectionLabelValidator,
} from "./schema";
import {
  CatalogReader,
  catalogCardWithPathValidator,
  pathNodeValidator,
  setRefValidator,
  variantRefValidator,
} from "./lib/catalogView";
import { USERNAME_RE, isSlug } from "../lib/collection/share-links";

type ContainerRow = Doc<"collectionContainers">;
type CopyRow = Doc<"collectionCopies">;
type Count = typeof collectionCountValidator.type;

/** Lines one public page returns at most. */
export const MAX_PUBLIC_PAGE = 60;

/**
 * NEO-815 — lines one public BOX page returns at most: `boxCopies` only, so a
 * visitor's whole-box desk loads in a few pages (a box auto-loads to 5,000
 * lines) instead of eighty. Every other list keeps `MAX_PUBLIC_PAGE`.
 *
 * Read cost of a full 200-line page, measured in convex-test by bisecting
 * `transactionLimits`: ~410 `db.get`/`db.query` calls and ~410 documents when
 * the page's cards share a variant, players and teams (the reader caches rows,
 * chains, players and teams per page); ~1,610 of each when every line is a
 * distinct card with its own variant, 3 players and 2 teams (the worst the
 * catalog really produces). Convex allows 4,096 calls and 32,000 documents per
 * function, so even that is under 40% of the call budget. A page returns about
 * 0.6 MB (limit 16 MiB). Beyond that the path is the same one the 60-line
 * pages took, so 200 stays; past ~400 lines a pathological page would near the
 * call limit.
 */
export const MAX_PUBLIC_BOX_PAGE = 200;

const EMPTY_PAGE = { page: [], isDone: true, continueCursor: "" };

// ───────────────────────────────────────────────────────────────────────────
// Validators: what may leave
// ───────────────────────────────────────────────────────────────────────────

/** A grade without its cert number: the cert pins down one exact slab. */
const publicGradingValidator = v.object({
  grader: collectionCopyGradingValidator.fields.grader,
  grade: v.string(),
});

/**
 * NEO-361 — a collector's own card (one NB doesn't have) as a visitor sees
 * it: what is printed on it and where it belongs. Never its notes, photos or
 * request, nor any id.
 */
export const publicUnlistedCardValidator = v.object({
  cardNumber: v.string(),
  player: v.string(),
  /** The checklist as the collector typed it, when it is not one of the set's. */
  variantName: v.optional(v.string()),
  set: v.union(setRefValidator, v.null()),
  variant: v.union(variantRefValidator, v.null()),
  /** The set the collector asked us to add, when it is not an NB set. */
  requestedSet: v.union(
    v.object({ sport: v.union(pathNodeValidator, v.null()), year: v.string(), brand: v.string(), name: v.string() }),
    v.null(),
  ),
});

/** One line item as a visitor sees it. An allowlist, not a trimmed `copyValidator`. */
export const publicCopyValidator = v.object({
  /** Opaque and stable per line, for list keys. Not the copy's id. */
  key: v.string(),
  quantity: v.number(),
  condition: v.optional(collectionCopyConditionValidator),
  grading: v.optional(publicGradingValidator),
  /** Binder and box pages only: `page * 9 + pocket`. */
  slot: v.optional(v.number()),
  /** On the collector's Up for Trade shelf. */
  upForTrade: v.optional(v.literal(true)),
  /** Up for Trade only: this copy also sits in a box, so it's for sale too. */
  forSale: v.optional(v.literal(true)),
  /** The NB card. Exactly one of `card` and `unlisted` is present. */
  card: v.optional(catalogCardWithPathValidator),
  /** NEO-361 — the collector's own card, one NB doesn't have (Jason: shown, marked). */
  unlisted: v.optional(publicUnlistedCardValidator),
  /**
   * NEO-377 — photos of this very copy, when the collector took them. Public
   * like the copy itself (they will go on marketplace listings too).
   * NEO-381 — else the catalog card's stock photo. `source` says which:
   * `own` (this copy's) or `catalog` (the card's stock photo, not this copy).
   */
  photos: v.optional(
    v.object({
      front: v.optional(v.object({ imageUrl: v.string(), thumbUrl: v.string() })),
      back: v.optional(v.object({ imageUrl: v.string(), thumbUrl: v.string() })),
      source: v.union(v.literal("own"), v.literal("catalog")),
    }),
  ),
});

/** A wanted card as a visitor sees it: the card only, never the binder it's for. */
export const publicWantValidator = v.object({
  key: v.string(),
  card: catalogCardWithPathValidator,
});

export const publicBinderValidator = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  label: v.optional(collectionLabelValidator),
  /** The stored count; null when it was never counted. */
  count: v.union(collectionCountValidator, v.null()),
  /**
   * NEO-362 — how the owner lays it out: a sort (drawn on read, so the page
   * draws it too) and whether visitors see its empty slots (only when the
   * owner switched that on). Absent: pockets as stored.
   */
  layout: v.optional(
    v.object({
      sort: v.optional(v.union(v.literal("checklist"), v.literal("player"), v.literal("team"))),
      emptySlots: v.boolean(),
      smart: v.boolean(),
    }),
  ),
});

/**
 * NEO-804 — a public box's header: the allowlist. Never `listedOnMarketplaces`
 * or its queue stamp, the link name, an id or a timestamp.
 */
export const publicBoxValidator = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  /** The stored count; null when it was never counted. */
  count: v.union(collectionCountValidator, v.null()),
  /** The owner sorts it by set (the page draws the same flow). Absent otherwise. */
  sortBySet: v.optional(v.literal(true)),
});

const shelfValidator = v.union(v.literal("want"), v.literal("trade"), v.literal("forSale"));

// ───────────────────────────────────────────────────────────────────────────
// Access checks
// ───────────────────────────────────────────────────────────────────────────

/** The profile a username names, or null for a bad or unknown one. */
async function profileOf(ctx: QueryCtx, username: string): Promise<Doc<"publicProfiles"> | null> {
  if (!USERNAME_RE.test(username)) return null;
  return await ctx.db
    .query("publicProfiles")
    .withIndex("by_username", (q) => q.eq("username", username))
    .first();
}

/**
 * The binder or box a public path names, or null: unknown user, malformed or
 * unknown link name, private, or not a `kind` the collector made (Main, the
 * other kind, a system shelf, Unsorted, even one with `visibility` written on
 * it by hand). Every one of those is the same null.
 */
async function publicContainer(
  ctx: QueryCtx,
  username: string,
  path: string,
  kind: "binder" | "box",
): Promise<{ ownerId: string; row: ContainerRow; tradePublic: boolean } | null> {
  if (!isSlug(path)) return null;
  const profile = await profileOf(ctx, username);
  if (!profile) return null;
  const ownerId = profile.userId;
  const row = await ctx.db
    .query("collectionContainers")
    .withIndex("by_owner_and_slug", (q) => q.eq("ownerId", ownerId).eq("slug", path))
    .first();
  if (!row || row.ownerId !== ownerId) return null;
  if (row.system !== undefined || row.kind !== kind) return null;
  if (row.visibility !== "public") return null;
  return { ownerId, row, tradePublic: !profile.tradePrivate };
}

/** The public binder a path names, or null (see `publicContainer`). */
async function publicBinder(ctx: QueryCtx, username: string, path: string) {
  return await publicContainer(ctx, username, path, "binder");
}

/** NEO-804 — the public box a path names, or null (see `publicContainer`). */
async function publicBox(ctx: QueryCtx, username: string, path: string) {
  return await publicContainer(ctx, username, path, "box");
}

async function systemRow(
  ctx: QueryCtx,
  ownerId: string,
  system: "want" | "trade",
): Promise<ContainerRow | null> {
  return await ctx.db
    .query("collectionContainers")
    .withIndex("by_owner_and_system", (q) => q.eq("ownerId", ownerId).eq("system", system))
    .first();
}

/** The collector's boxes, oldest first: the for-sale stock's homes. */
async function boxesOf(ctx: QueryCtx, ownerId: string): Promise<ContainerRow[]> {
  const own = await ctx.db
    .query("collectionContainers")
    .withIndex("by_owner_and_system", (q) => q.eq("ownerId", ownerId).eq("system", undefined))
    .take(MAX_CONTAINERS);
  return own.filter((row) => row.kind === "box");
}

/**
 * The owner of a public shelf, or null when the user is unknown or the shelf
 * is private: the Want List until switched public, Up for Trade and for-sale
 * once switched private.
 */
async function shelfOwner(
  ctx: QueryCtx,
  username: string,
  shelf: typeof shelfValidator.type,
): Promise<string | null> {
  const profile = await profileOf(ctx, username);
  if (!profile) return null;
  if (shelf === "trade") return profile.tradePrivate ? null : profile.userId;
  if (shelf === "forSale") return profile.forSalePrivate ? null : profile.userId;
  const want = await systemRow(ctx, profile.userId, "want");
  return want?.visibility === "public" ? profile.userId : null;
}

// ───────────────────────────────────────────────────────────────────────────
// Mapping
// ───────────────────────────────────────────────────────────────────────────

/** A short, stable, one-way key for a row, so the page never hands out its id. */
function opaqueKey(id: string): string {
  // Two FNV-1a passes with different offsets: 64 bits, plenty to stay unique
  // on one page, and nothing a visitor can feed back into another function.
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

type PublicCopy = typeof publicCopyValidator.type;

/**
 * NEO-361 — the card a copy is of, as a visitor sees it: the NB card, or the
 * collector's own card (`unlisted`). Null when it is gone, or (never in
 * practice) a private card that isn't the copy owner's.
 */
async function publicCardOf(
  reader: CatalogReader,
  ctx: QueryCtx,
  row: CopyRow,
): Promise<Pick<PublicCopy, "card" | "unlisted"> | null> {
  const ownId = ctx.db.normalizeId("privateCards", row.cardId);
  if (ownId) {
    const own = await ctx.db.get(ownId);
    if (!own || own.ownerId !== row.ownerId) return null;
    const requested = own.privateSetId ? await ctx.db.get(own.privateSetId) : null;
    const sport = requested ? await reader.row(requested.sportId) : null;
    return {
      unlisted: {
        cardNumber: own.cardNumber,
        player: own.player,
        ...(own.variantName ? { variantName: own.variantName } : {}),
        set: own.setId ? await reader.setRef(own.setId) : null,
        variant: own.variantId ? await reader.variantRef(own.variantId) : null,
        requestedSet: requested
          ? {
              sport: sport ? { _id: sport._id, name: sport.value } : null,
              year: requested.year,
              brand: requested.brand,
              name: requested.name,
            }
          : null,
      },
    };
  }
  const cardId = ctx.db.normalizeId("cardChecklist", row.cardId);
  const card = cardId ? await ctx.db.get(cardId) : null;
  return card ? { card: await reader.cardWithPath(card) } : null;
}

type CopyExtras = { slot?: boolean; forSale?: boolean; tradePublic: boolean };

/**
 * One copy as a visitor sees it, or null when its card left the catalog.
 * Built field by field; add a field here only after deciding it is public.
 * `tradePublic` has no default: each list says whether its answer may carry
 * the Trade flag.
 */
async function publicCopyOut(
  reader: CatalogReader,
  ctx: QueryCtx,
  row: CopyRow,
  extra: CopyExtras,
): Promise<PublicCopy | null> {
  const shown = await publicCardOf(reader, ctx, row);
  if (!shown) return null;
  const own = await photoUrlsOf(ctx, row);
  let photos: { front?: { imageUrl: string; thumbUrl: string }; back?: { imageUrl: string; thumbUrl: string }; source: "own" | "catalog" } = {
    ...own,
    source: "own",
  };
  // NEO-381 — a catalog card's copy with no photo of its own shows the card's stock photo.
  if (!own.front && !own.back && shown.card) photos = { ...(await liveCatalogPhotoUrls(ctx, shown.card._id)), source: "catalog" };
  return {
    key: opaqueKey(row._id),
    quantity: row.quantity,
    ...(row.condition ? { condition: row.condition } : {}),
    ...(row.grading ? { grading: { grader: row.grading.grader, grade: row.grading.grade } } : {}),
    ...(extra.slot && row.slot !== undefined ? { slot: row.slot } : {}),
    ...(extra.tradePublic && row.upForTrade === true ? { upForTrade: true as const } : {}),
    ...(extra.forSale ? { forSale: true as const } : {}),
    ...(photos.front || photos.back ? { photos } : {}),
    ...shown,
  };
}

async function mapCopies(
  ctx: QueryCtx,
  rows: CopyRow[],
  extra: (row: CopyRow) => Promise<CopyExtras>,
): Promise<PublicCopy[]> {
  const reader = new CatalogReader(ctx);
  const out: PublicCopy[] = [];
  for (const row of rows) {
    const copy = await publicCopyOut(reader, ctx, row, await extra(row));
    if (copy) out.push(copy);
  }
  return out;
}

function capped<T extends { numItems: number }>(opts: T, max: number = MAX_PUBLIC_PAGE): T {
  const n = Math.floor(opts.numItems);
  return { ...opts, numItems: Math.max(1, Math.min(Number.isFinite(n) ? n : 1, max)) };
}

function sumCounts(counts: Array<Count | undefined>): Count | null {
  let copies = 0;
  let lines = 0;
  for (const count of counts) {
    if (!count) return null;
    copies += count.copies;
    lines += count.lines;
  }
  return { copies, lines };
}

// ───────────────────────────────────────────────────────────────────────────
// Queries
// ───────────────────────────────────────────────────────────────────────────

/** A public binder's header, or null (see `publicBinder` for every reason). */
export const binder = query({
  args: { username: v.string(), path: v.string() },
  returns: v.union(publicBinderValidator, v.null()),
  handler: async (ctx, args) => {
    const found = await publicBinder(ctx, args.username, args.path);
    if (!found) return null;
    const { row } = found;
    const layout = publicLayout(row);
    return {
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
      ...(row.label ? { label: row.label } : {}),
      count: row.count ?? null,
      ...(layout ? { layout } : {}),
    };
  },
});

/** NEO-362 — what a visitor's page draws: the sort, and empty slots only when the owner shares them. */
function publicLayout(row: ContainerRow) {
  const sort = row.settings?.sort;
  const emptySlots =
    row.settings?.publicEmptySlots === true && row.settings?.emptySlots !== false && (!!sort || !!row.rule);
  if (!sort && !emptySlots) return null;
  return { ...(sort ? { sort } : {}), emptySlots, smart: !!row.rule };
}

/**
 * NEO-362 — a public binder's empty slots (`binderRules.binderNeeds`), only
 * when its owner shares them (`publicLayout`); otherwise none. Never says
 * whether the owner holds a card elsewhere.
 */
export const binderNeeds = query({
  args: { username: v.string(), path: v.string() },
  returns: needsResultValidator,
  handler: async (ctx, args) => {
    const found = await publicBinder(ctx, args.username, args.path);
    if (!found || !publicLayout(found.row)?.emptySlots) return { needs: [], supported: true, truncated: false };
    return await readBinderNeeds(ctx, found.row, null);
  },
});

/** A public binder's copies in pocket order (unplaced first), a page at a time. */
export const binderCopies = query({
  args: { username: v.string(), path: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(publicCopyValidator),
  handler: async (ctx, args) => {
    const found = await publicBinder(ctx, args.username, args.path);
    if (!found) return EMPTY_PAGE;
    const { ownerId, row, tradePublic } = found;
    const result = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_slot", (q) => q.eq("ownerId", ownerId).eq("homeId", row._id))
      .paginate(capped(args.paginationOpts));
    return { ...result, page: await mapCopies(ctx, result.page, async () => ({ slot: true, tradePublic })) };
  },
});

/**
 * NEO-804 — a public box's header, or null (see `publicContainer` for every
 * reason). Built field by field: never `listedOnMarketplaces`, its queue stamp,
 * the link name or an id.
 */
export const box = query({
  args: { username: v.string(), path: v.string() },
  returns: v.union(publicBoxValidator, v.null()),
  handler: async (ctx, args) => {
    const found = await publicBox(ctx, args.username, args.path);
    if (!found) return null;
    const { row } = found;
    return {
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
      count: row.count ?? null,
      ...(row.sortBySet === true ? { sortBySet: true as const } : {}),
    };
  },
});

/**
 * NEO-804 — a public box's copies in row order, a page at a time. No `forSale`
 * flag: the whole page is for sale. The Trade flag follows the Up for Trade
 * switch, as on every list. NEO-815: a page is at most `MAX_PUBLIC_BOX_PAGE`.
 */
export const boxCopies = query({
  args: { username: v.string(), path: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(publicCopyValidator),
  handler: async (ctx, args) => {
    const found = await publicBox(ctx, args.username, args.path);
    if (!found) return EMPTY_PAGE;
    const { ownerId, row, tradePublic } = found;
    const result = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_slot", (q) => q.eq("ownerId", ownerId).eq("homeId", row._id))
      .paginate(capped(args.paginationOpts, MAX_PUBLIC_BOX_PAGE));
    return { ...result, page: await mapCopies(ctx, result.page, async () => ({ slot: true, tradePublic })) };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-815 — a big public box (over `BIG_BOX_LINES` lines): piles, not a page run
// ───────────────────────────────────────────────────────────────────────────
//
// The visitor's twins of the collector's `boxPages` readers. Each takes the same
// `username` + `path` as `box` and answers the same not-found (null or an empty
// page) for every reason `publicContainer` lists, so probing cannot tell a
// private box from a missing one. They read the owner's index prefix only and
// map every line through `publicCopyOut`; a section row is built field by field
// (`readBoxSectionList`), never carrying the owner or box id.

/**
 * Where a public box's counts stand (`boxPages.readBoxSectionsState`),
 * subscribed by the visitor's big-box desk: how far the build is, or each
 * row's totals and the version to read the section list at. Reads the box
 * document only. Null for every reason `publicContainer` lists.
 */
export const boxSectionsState = query({
  args: { username: v.string(), path: v.string() },
  returns: v.union(boxSectionsStateValidator, v.null()),
  handler: async (ctx, args) => {
    const found = await publicBox(ctx, args.username, args.path);
    return found ? readBoxSectionsState(found.row) : null;
  },
});

/**
 * One page of a public box's section rows (counts only), READ ON DEMAND by the
 * visitor's desk for the sorted-by-set layout, never subscribed
 * (`boxPages.boxSectionList`). Null for every reason `publicContainer` lists.
 */
export const boxSectionList = query({
  args: { username: v.string(), path: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.union(boxSectionListValidator, v.null()),
  handler: async (ctx, args) => {
    const found = await publicBox(ctx, args.username, args.path);
    return found ? await readBoxSectionList(ctx, found.row, args.cursor) : null;
  },
});

/**
 * One page of one pile of a public box, in the order the small box draws it
 * (`boxPages.readBoxPage`): at most `BOX_PAGE_LINES` lines whatever the client
 * asks. Hand `cursor` back for the next page; it is null once the pile is read
 * to its end. A box whose sections are not built, and every not-found reason,
 * read as an empty finished page.
 */
export const boxSectionPage = query({
  args: {
    username: v.string(),
    path: v.string(),
    pile: pileValidator,
    fromSet: v.optional(v.string()),
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  returns: v.object({
    copies: v.array(publicCopyValidator),
    cursor: v.union(v.string(), v.null()),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const found = await publicBox(ctx, args.username, args.path);
    if (!found) return { copies: [], cursor: null, done: true };
    const { row, tradePublic } = found;
    const readAt = async (cap: number) => {
      const raw = await readBoxPage(
        ctx,
        row,
        { pile: args.pile, fromSet: args.fromSet ?? null, cursor: args.cursor, numItems: args.numItems, sealed: true },
        cap,
      );
      const copies = await mapCopies(
        ctx,
        raw.groups.flatMap((group) => group.copies),
        async () => ({ slot: true, tradePublic }),
      );
      return { copies, cursor: raw.cursor, done: raw.done };
    };
    const page = await readAt(BOX_PAGE_LINES);
    if (page.copies.length > BOX_PAGE_LINES_FALLBACK && JSON.stringify(page).length > MAX_PAGE_BYTES) {
      return await readAt(BOX_PAGE_LINES_FALLBACK);
    }
    return page;
  },
});

/**
 * What the sections of a public box sorted by set read as, by variant id (at
 * most 200): public catalog data, answered only for a box a visitor may open
 * and only for a variant the box holds a line of.
 */
export const boxSectionLabels = query({
  args: { username: v.string(), path: v.string(), variantIds: v.array(v.string()) },
  returns: v.array(sectionLabelValidator),
  handler: async (ctx, args) => {
    const found = await publicBox(ctx, args.username, args.path);
    if (!found) return [];
    if (args.variantIds.length > MAX_SECTION_LABELS) throw new Error(`At most ${MAX_SECTION_LABELS} variants per call`);
    // Only a variant this box holds a line of reads as a label: the box is not a way into the rest of the catalog.
    const reader = new CatalogReader(ctx);
    const here: string[] = [];
    for (const raw of args.variantIds) {
      const variantId = ctx.db.normalizeId("selectorOptions", raw);
      const set = variantId ? await reader.setRef(variantId) : null;
      if (!variantId || !set) continue;
      const line = await ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_home_set_variant", (q) =>
          q.eq("ownerId", found.ownerId).eq("homeId", found.row._id).eq("setId", set._id).eq("variantId", variantId),
        )
        .first();
      if (line) here.push(variantId);
    }
    return await sectionLabelsOf(ctx, here);
  },
});

/**
 * One line of a public big box, found from the card's catalog id and the
 * opaque `key` the line carries (`opaqueKey` is one-way, so a `card=` link to a
 * line that has not loaded cannot be resolved from the key alone). The caller's
 * card id is catalog data; the key must match a line of THIS box. Null for
 * every not-found reason and for a key that names no line here.
 */
export const boxCopy = query({
  args: { username: v.string(), path: v.string(), cardId: v.string(), key: v.string() },
  returns: v.union(publicCopyValidator, v.null()),
  handler: async (ctx, args) => {
    const found = await publicBox(ctx, args.username, args.path);
    if (!found) return null;
    const { ownerId, row, tradePublic } = found;
    const cardId = ctx.db.normalizeId("cardChecklist", args.cardId);
    if (!cardId) return null;
    const lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
      .take(MAX_LINES_PER_CARD + 1);
    const line = lines.find((l) => l.homeId === row._id && opaqueKey(l._id) === args.key);
    if (!line) return null;
    return await publicCopyOut(new CatalogReader(ctx), ctx, line, { slot: true, tradePublic });
  },
});

/**
 * Start sorting a public box's section rows, so a visitor opening a big box
 * does not wait for its owner to. Idempotent and writes nothing a visitor
 * chooses: it acts only on a public box that may be over `BIG_BOX_LINES` lines
 * (a count never taken counts as big: the server errs towards building) whose sections are
 * absent, or whose build has been stuck for more than two minutes
 * (`startSortIfNeeded`). Every other call, and every not-found reason, does
 * nothing.
 */
export const startBoxSort = mutation({
  args: { username: v.string(), path: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const found = await publicBox(ctx, args.username, args.path);
    if (!found) return null;
    const lines = found.row.count?.lines;
    if (lines !== undefined && lines <= BIG_BOX_LINES) return null;
    await startSortIfNeeded(ctx, found.row);
    return null;
  },
});

/**
 * Whether a shelf is public, and its stored count: null when it is private
 * or the user is unknown. `count` is null when never counted.
 */
export const shelf = query({
  args: { username: v.string(), shelf: shelfValidator },
  returns: v.union(v.object({ count: v.union(collectionCountValidator, v.null()) }), v.null()),
  handler: async (ctx, args) => {
    const ownerId = await shelfOwner(ctx, args.username, args.shelf);
    if (!ownerId) return null;
    if (args.shelf === "forSale") {
      const boxes = await boxesOf(ctx, ownerId);
      return { count: sumCounts(boxes.map((box) => box.count)) };
    }
    const row = await systemRow(ctx, ownerId, args.shelf);
    return { count: row?.count ?? null };
  },
});

const publicContainerLinkValidator = v.object({
  name: v.string(),
  slug: v.string(),
  count: v.union(collectionCountValidator, v.null()),
});

/**
 * The public profile's shelf: the collector's PUBLIC binders and (NEO-804)
 * PUBLIC boxes (name, link name, stored count), each by name, and each public
 * shelf that is not known to be empty. A private binder or box, Unsorted and
 * Up for Trade are never listed as one. A public box is listed whatever the
 * for-sale switch says. Null for an unknown user.
 */
export const shelves = query({
  args: { username: v.string() },
  returns: v.union(
    v.object({
      binders: v.array(publicContainerLinkValidator),
      boxes: v.array(publicContainerLinkValidator),
      wantList: v.boolean(),
      trade: v.boolean(),
      forSale: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const profile = await profileOf(ctx, args.username);
    if (!profile) return null;
    const ownerId = profile.userId;
    const hasAny = (count: Count | null | undefined) => count === null || count === undefined || count.lines > 0;
    const own = await ctx.db
      .query("collectionContainers")
      .withIndex("by_owner_and_system", (q) => q.eq("ownerId", ownerId).eq("system", undefined))
      .take(MAX_CONTAINERS);
    const binders = own
      .filter((row) => row.kind === "binder" && row.visibility === "public" && row.slug)
      .map((row) => ({ name: row.name, slug: row.slug!, count: row.count ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const publicBoxes = own
      .filter((row) => row.kind === "box" && row.visibility === "public" && row.slug)
      .map((row) => ({ name: row.name, slug: row.slug!, count: row.count ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const want = await systemRow(ctx, ownerId, "want");
    const trade = profile.tradePrivate ? null : await systemRow(ctx, ownerId, "trade");
    const boxes = profile.forSalePrivate ? [] : own.filter((row) => row.kind === "box");
    return {
      binders,
      boxes: publicBoxes,
      wantList: want?.visibility === "public" && hasAny(want.count),
      trade: !!trade && hasAny(trade.count),
      forSale: boxes.length > 0 && hasAny(sumCounts(boxes.map((box) => box.count))),
    };
  },
});

/** A public Want List's cards, a page at a time. Never says which binder a want is for. */
export const wantList = query({
  args: { username: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(publicWantValidator),
  handler: async (ctx, args) => {
    const ownerId = await shelfOwner(ctx, args.username, "want");
    if (!ownerId) return EMPTY_PAGE;
    const result = await ctx.db
      .query("collectionWants")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId))
      .paginate(capped(args.paginationOpts));
    const reader = new CatalogReader(ctx);
    const page: Array<typeof publicWantValidator.type> = [];
    for (const want of result.page) {
      const card = await ctx.db.get(want.cardId);
      if (card) page.push({ key: opaqueKey(want._id), card: await reader.cardWithPath(card) });
    }
    return { ...result, page };
  },
});

/**
 * Up for Trade's copies, a page at a time. A copy whose home is a box is
 * marked `forSale`, unless the collector switched for-sale private (then the
 * flag would leak what that switch hides); the box itself is never named.
 */
export const trade = query({
  args: { username: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(publicCopyValidator),
  handler: async (ctx, args) => {
    const ownerId = await shelfOwner(ctx, args.username, "trade");
    if (!ownerId) return EMPTY_PAGE;
    const forSalePublic = !(await profileOf(ctx, args.username))?.forSalePrivate;
    const result = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_trade", (q) => q.eq("ownerId", ownerId).eq("upForTrade", true))
      .paginate(capped(args.paginationOpts));
    const homes = new Map<string, ContainerRow | null>();
    const page = await mapCopies(ctx, result.page, async (row) => {
      const key = row.homeId as string;
      if (!homes.has(key)) homes.set(key, await ctx.db.get(row.homeId));
      const home = homes.get(key);
      return {
        // Only a public Up for Trade reaches here (`shelfOwner`).
        tradePublic: true,
        forSale: forSalePublic && !!home && home.ownerId === ownerId && !home.system && home.kind === "box",
      };
    });
    return { ...result, page };
  },
});

/**
 * The for-sale stock: every copy whose home is one of the collector's boxes,
 * box by box (oldest box first, in row order), a page at a time, at most
 * `MAX_CONTAINERS` boxes. One page never spans two boxes, so a cursor is the
 * box's place in that order and a cursor inside it: `<index>|<inner cursor>`
 * (never the box's id: a visitor learns nothing about which box). A place past
 * the last box reads as the end.
 */
export const forSale = query({
  args: { username: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(publicCopyValidator),
  handler: async (ctx, args) => {
    const ownerId = await shelfOwner(ctx, args.username, "forSale");
    if (!ownerId) return EMPTY_PAGE;
    const boxes = await boxesOf(ctx, ownerId);
    if (boxes.length === 0) return EMPTY_PAGE;
    const parse = (cursor: string | null | undefined) => {
      if (!cursor) return null;
      const at = cursor.indexOf("|");
      if (at < 0) return undefined;
      const place = cursor.slice(0, at);
      if (!/^\d{1,4}$/.test(place)) return undefined;
      const index = Number(place);
      if (index >= boxes.length) return undefined;
      const inner = cursor.slice(at + 1);
      return { index, inner: inner === "" ? null : inner };
    };
    const start = parse(args.paginationOpts.cursor);
    if (start === undefined) return EMPTY_PAGE;
    const index = start?.index ?? 0;
    const box = boxes[index];
    const end = parse(args.paginationOpts.endCursor);
    const innerEnd = end && end.index === index ? end.inner : undefined;
    const result = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_slot", (q) => q.eq("ownerId", ownerId).eq("homeId", box._id as Id<"collectionContainers">))
      .paginate({
        numItems: capped(args.paginationOpts).numItems,
        cursor: start?.inner ?? null,
        ...(innerEnd !== undefined && innerEnd !== null ? { endCursor: innerEnd } : {}),
      });
    const tradePublic = !(await profileOf(ctx, args.username))?.tradePrivate;
    const page = await mapCopies(ctx, result.page, async () => ({ tradePublic }));
    const next = boxes[index + 1];
    if (result.isDone && next && innerEnd === undefined) {
      return { page, isDone: false, continueCursor: `${index + 1}|` };
    }
    return { page, isDone: result.isDone && !next, continueCursor: `${index}|${result.continueCursor}` };
  },
});
