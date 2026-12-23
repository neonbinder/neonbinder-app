/**
 * NEO-939 — the read-only lists beside a wide-pick Add Cards run: a run whose
 * pick is above one checklist (`intakeRuns.scope`, no `variantId`). A
 * single-checklist run keeps the panel it has, so every read here answers it
 * with `state: "notWide"` and nothing else.
 *
 *   - Box run: `stockChecklists`, the checklists the collector has cards in
 *     stock from inside the pick, and `stockSectionCards`, one checklist's
 *     cards in stock. "In stock" is any of the caller's boxes (Unsorted
 *     included), never a binder, as on the Inventory checklist.
 *   - Binder run: `savedRunCards`, the cards this run saved.
 *   - Box run: `pricesNeeded`, the run's unsaved matches whose checklist has
 *     no common price, which `listingGate.ts` needs before a card is boxed.
 *     A price is set with `commonPrices.set`, one checklist per call.
 *
 * Every read is the caller's own run and rows. Signed out, or a run that is
 * not the caller's, answers with nothing (`state: "gone"`), as the run's
 * other reads do (`intakeRuns.getIntakeRun`). All four are paged: the client
 * loads until done. NB data only.
 */

import { paginationOptsValidator } from "convex/server";
import { v, type Validator } from "convex/values";
import { stream } from "convex-helpers/server/stream";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { getCurrentUserId } from "./auth";
import {
  copyOut,
  copyValidator,
  HomeSides,
  MAX_CONTAINERS,
  MAX_LINES_PER_CARD,
  MAX_SYSTEM_CONTAINERS,
  sideOfContainer,
} from "./collection";
import {
  CatalogReader,
  catalogCardWithPathValidator,
  setRefValidator,
  variantRefValidator,
} from "./lib/catalogView";
import { ListingGate } from "./listingGate";
import schema from "./schema";

/** Checklists one `stockChecklists` page returns, at most. */
export const PANEL_PAGE_CHECKLISTS = 20;
/** Checklists one `stockChecklists` page looks at, inside the pick or not. */
export const PANEL_PAGE_SCAN = 50;
/** Index ranges a page may spend on boxes: many boxes means fewer checklists a page. */
const PANEL_PAGE_RANGES = 1000;
/** A page ends after the checklist that takes its box lines past this. */
export const PANEL_PAGE_LINES = 500;
/** Box lines counted for one checklist; past it the counts are "at least". */
export const PANEL_COUNT_LINES = 500;
/** Copy lines one `stockSectionCards` page walks, at most. */
export const PANEL_SECTION_LINES = 50;
/** Match rows one `savedRunCards` page walks, at most. */
export const PANEL_SAVED_ROWS = 50;
/** Match rows one `pricesNeeded` page walks, at most. */
export const PANEL_PRICE_ROWS = 100;

/**
 * `ok`: the list is the caller's. `notWide`: a single-checklist run. `gone`:
 * signed out, or not the caller's run. `wrongHome`: a box read on a binder
 * run, or the reverse.
 */
const panelStateValidator = v.union(
  v.literal("ok"),
  v.literal("notWide"),
  v.literal("gone"),
  v.literal("wrongHome"),
);

function panelPage<Item extends Validator<any, "required", any>>(item: Item) {
  return v.object({
    page: v.array(item),
    isDone: v.boolean(),
    continueCursor: v.string(),
    state: panelStateValidator,
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null()),
    ),
  });
}

const nothing = (state: typeof panelStateValidator.type) => ({
  page: [],
  isDone: true,
  continueCursor: "",
  state,
});

/** The caller's wide run whose home is of the panel's kind, or why not. */
async function panelRun(ctx: QueryCtx, runId: Id<"intakeRuns">, panel: "box" | "binder") {
  const ownerId: string | null = await getCurrentUserId(ctx);
  if (!ownerId) return { state: "gone" as const };
  const run = await ctx.db.get(runId);
  if (!run || run.userId !== ownerId) return { state: "gone" as const };
  if (run.variantId !== undefined || run.scope === undefined) return { state: "notWide" as const };
  const home = await ctx.db.get(run.homeId);
  if (!home || home.ownerId !== ownerId) return { state: "gone" as const };
  if ((home.kind === "box") !== (panel === "box")) return { state: "wrongHome" as const };
  return { state: "ok" as const, ownerId, run, scope: run.scope };
}

type Scope = NonNullable<Doc<"intakeRuns">["scope"]>;

/** Is `rowId` the picked row or beneath it (any row, for "any sport")? A row that is gone is not. */
async function insidePick(
  reader: CatalogReader,
  scope: Scope,
  rowId: Id<"selectorOptions">,
): Promise<boolean> {
  const chain = await reader.chain(rowId);
  if (!chain) return false;
  return scope.kind === "any" || [...chain.values()].some((row) => row._id === scope.rowId);
}

const stockChecklistValidator = v.object({
  set: setRefValidator,
  variant: variantRefValidator,
  /** Distinct cards of the checklist in the caller's boxes. */
  cards: v.number(),
  /** Physical copies of them. */
  copies: v.number(),
  /** More lines than one read counts: both numbers are "at least". */
  countCapped: v.boolean(),
});

/**
 * A box run's checklists: those inside the pick with a card in one of the
 * caller's boxes, walked from the caller's own lines (one step per checklist,
 * never the catalog). In index order, which means nothing to a reader: the
 * client sorts. A page can be empty and not done.
 *
 * Page it with `usePaginatedQuery` from `convex-helpers/react`, which pins
 * each page's end, so a checklist stocked mid-read is never skipped.
 */
export const stockChecklists = query({
  args: { runId: v.id("intakeRuns"), paginationOpts: paginationOptsValidator },
  returns: panelPage(stockChecklistValidator),
  handler: async (ctx, args) => {
    const access = await panelRun(ctx, args.runId, "box");
    if (access.state !== "ok") return nothing(access.state);
    const { ownerId, scope } = access;
    const reader = new CatalogReader(ctx);

    // A pick at or below a set walks that set's lines only.
    let pickSetId: Id<"selectorOptions"> | undefined;
    if (scope.kind === "row") {
      const chain = await reader.chain(scope.rowId);
      if (!chain) return nothing("ok");
      pickSetId = chain.get("setName")?._id;
    }

    const boxes = (
      await ctx.db
        .query("collectionContainers")
        .withIndex("by_owner_and_system", (q) => q.eq("ownerId", ownerId))
        .take(MAX_CONTAINERS + MAX_SYSTEM_CONTAINERS)
    ).filter((home) => sideOfContainer(home) === "inventory");
    if (boxes.length === 0) return nothing("ok");

    let scanned = 0;
    let linesRead = 0;
    const found = new Map<Id<"collectionCopies">, typeof stockChecklistValidator.type>();

    /** The checklist this line stands for, if it is inside the pick and boxed. */
    const describe = async (first: Doc<"collectionCopies">) => {
      const { setId, variantId } = first;
      // Neither on a line of the collector's own private card.
      if (!setId || !variantId) return null;
      if (!(await insidePick(reader, scope, variantId))) return null;
      const lines: Doc<"collectionCopies">[] = [];
      for (const box of boxes) {
        if (lines.length > PANEL_COUNT_LINES) break;
        lines.push(
          ...(await ctx.db
            .query("collectionCopies")
            .withIndex("by_owner_home_set_variant", (q) =>
              q.eq("ownerId", ownerId).eq("homeId", box._id).eq("setId", setId).eq("variantId", variantId),
            )
            .take(PANEL_COUNT_LINES + 1 - lines.length)),
        );
      }
      linesRead += lines.length;
      const counted = lines.slice(0, PANEL_COUNT_LINES).filter((line) => line.quantity > 0);
      if (counted.length === 0) return null;
      const set = await reader.setRef(variantId);
      const variant = await reader.variantRef(variantId);
      if (!set || !variant) return null;
      return {
        set,
        variant,
        cards: new Set(counted.map((line) => line.cardId)).size,
        copies: counted.reduce((sum, line) => sum + line.quantity, 0),
        countCapped: lines.length > PANEL_COUNT_LINES,
      };
    };

    const lines = stream(ctx.db, schema).query("collectionCopies");
    const groups = (
      pickSetId
        ? lines
            .withIndex("by_owner_set_variant", (q) => q.eq("ownerId", ownerId).eq("setId", pickSetId))
            .distinct(["variantId"])
        : lines
            .withIndex("by_owner_set_variant", (q) => q.eq("ownerId", ownerId))
            .distinct(["setId", "variantId"])
    ).filterWith(async (first) => {
      scanned += 1;
      const entry = await describe(first);
      if (entry) found.set(first._id, entry);
      return entry !== null;
    });

    const scanLimit = Math.max(5, Math.min(PANEL_PAGE_SCAN, Math.floor(PANEL_PAGE_RANGES / boxes.length)));
    const entries = (rows: Doc<"collectionCopies">[]) => rows.map((row) => found.get(row._id)!);
    const { cursor, endCursor, numItems } = args.paginationOpts;

    // A pinned page reads up to its own end again, however many are in it now;
    // grown past twice the walk, it asks the client to split it.
    if (endCursor) {
      const pinned = await groups.paginate({
        cursor,
        endCursor,
        numItems: PANEL_PAGE_CHECKLISTS,
        maximumRowsRead: scanLimit * 2,
      });
      return { ...pinned, page: entries(pinned.page), state: "ok" as const };
    }

    // One checklist at a time, so the page can end on the lines it has read.
    const want = Math.max(1, Math.min(numItems, PANEL_PAGE_CHECKLISTS));
    const page: (typeof stockChecklistValidator.type)[] = [];
    let at = cursor;
    for (;;) {
      const step = await groups.paginate({ cursor: at, numItems: 1, maximumRowsRead: scanLimit - scanned });
      page.push(...entries(step.page));
      at = step.continueCursor;
      if (step.isDone || page.length >= want || scanned >= scanLimit || linesRead >= PANEL_PAGE_LINES) {
        return { page, isDone: step.isDone, continueCursor: at, state: "ok" as const };
      }
    }
  },
});

/** A card and the caller's lines of it, as a checklist row takes them. */
const panelCardValidator = v.object({
  card: catalogCardWithPathValidator,
  copies: v.array(copyValidator),
});

/** Every line the caller holds of a card. */
async function linesOfCard(ctx: QueryCtx, ownerId: string, cardId: Id<"cardChecklist">) {
  return await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
    .take(MAX_LINES_PER_CARD + 1);
}

/**
 * One checklist's cards in the caller's boxes, for a section of
 * `stockChecklists`: each card once, with ALL its box lines of the checklist
 * (what `collection.copiesInVariant` would give for it), so a row's count is
 * never a part count. A card comes on the page that walks its oldest box line.
 * Cards arrive in line order: sort by `card.sortOrder` once done. A page can
 * be empty and not done. A checklist outside the pick reads as empty.
 */
export const stockSectionCards = query({
  args: {
    runId: v.id("intakeRuns"),
    variantId: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  returns: panelPage(panelCardValidator),
  handler: async (ctx, args) => {
    const access = await panelRun(ctx, args.runId, "box");
    if (access.state !== "ok") return nothing(access.state);
    const { ownerId, scope } = access;
    const reader = new CatalogReader(ctx);
    const variantId = ctx.db.normalizeId("selectorOptions", args.variantId);
    if (!variantId || !(await insidePick(reader, scope, variantId))) return nothing("ok");
    const setId = (await reader.chain(variantId))?.get("setName")?._id;
    if (!setId) return nothing("ok");

    const walked = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_set_variant", (q) =>
        q.eq("ownerId", ownerId).eq("setId", setId).eq("variantId", variantId),
      )
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(args.paginationOpts.numItems, PANEL_SECTION_LINES),
      });

    const sides = new HomeSides(ctx, ownerId);
    const page: (typeof panelCardValidator.type)[] = [];
    for (const line of walked.page) {
      if (line.quantity <= 0 || !(await sides.is(line.homeId, "inventory"))) continue;
      const cardId = ctx.db.normalizeId("cardChecklist", line.cardId);
      if (!cardId) continue;
      const held = (await linesOfCard(ctx, ownerId, cardId)).filter(
        (row) => row.variantId === variantId && row.quantity > 0,
      );
      const boxed = (await sides.keep(held, "inventory")).sort((a, b) => a._creationTime - b._creationTime);
      if (boxed[0]?._id !== line._id) continue;
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      page.push({ card: await reader.cardWithPath(card), copies: boxed.map(copyOut) });
    }
    return { ...walked, page, state: "ok" as const };
  },
});

/**
 * A binder run's saved cards, in scan order, each with the caller's binder
 * lines of it (every binder: the screen scopes to the run's). A card is here
 * while the line this run saved is still in a binder, so one removed, sold or
 * moved to a box is not. Read off that line, so a card whose version was
 * changed shows as what it is now. A card saved twice can come on two pages:
 * the client keys by `card._id` and groups by `card.variant`.
 */
export const savedRunCards = query({
  args: { runId: v.id("intakeRuns"), paginationOpts: paginationOptsValidator },
  returns: panelPage(panelCardValidator),
  handler: async (ctx, args) => {
    const access = await panelRun(ctx, args.runId, "binder");
    if (access.state !== "ok") return nothing(access.state);
    const { ownerId, run } = access;

    const walked = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(args.paginationOpts.numItems, PANEL_SAVED_ROWS),
      });

    const reader = new CatalogReader(ctx);
    const sides = new HomeSides(ctx, ownerId);
    const seen = new Set<Id<"cardChecklist">>();
    const page: (typeof panelCardValidator.type)[] = [];
    for (const row of walked.page) {
      if (row.savedAt === undefined || !row.savedCopyId) continue;
      const copy = await ctx.db.get(row.savedCopyId);
      if (!copy || copy.ownerId !== ownerId || !(await sides.is(copy.homeId, "collection"))) continue;
      const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
      if (!cardId || seen.has(cardId)) continue;
      seen.add(cardId);
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      const lines = await sides.keep(await linesOfCard(ctx, ownerId, cardId), "collection");
      page.push({ card: await reader.cardWithPath(card), copies: lines.map(copyOut) });
    }
    return { ...walked, page, state: "ok" as const };
  },
});

const priceNeededValidator = v.object({
  /** What `commonPrices.set` takes. */
  variantId: v.id("selectorOptions"),
  set: setRefValidator,
  variant: variantRefValidator,
  /** Cards of this page's matches in the checklist; the client sums the pages. */
  cards: v.number(),
});

/**
 * A box run's checklists still needing a common price: those of its matched
 * pairs not yet saved or set aside. A checklist can come on several pages, so
 * the client adds `cards` up by `variantId`. One with a price is left out, so
 * it drops off as soon as `commonPrices.set` lands. Empty for a binder run,
 * which holds no cards for sale.
 */
export const pricesNeeded = query({
  args: { runId: v.id("intakeRuns"), paginationOpts: paginationOptsValidator },
  returns: panelPage(priceNeededValidator),
  handler: async (ctx, args) => {
    const access = await panelRun(ctx, args.runId, "box");
    if (access.state !== "ok") return nothing(access.state);
    const { ownerId, run } = access;

    const walked = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(args.paginationOpts.numItems, PANEL_PRICE_ROWS),
      });

    const counts = new Map<Id<"selectorOptions">, number>();
    for (const row of walked.page) {
      if (!row.cardId || row.savedAt !== undefined || row.setAside) continue;
      const card = await ctx.db.get(row.cardId);
      if (!card) continue;
      counts.set(card.selectorOptionId, (counts.get(card.selectorOptionId) ?? 0) + 1);
    }

    const reader = new CatalogReader(ctx);
    const gate = new ListingGate(ctx, ownerId);
    const page: (typeof priceNeededValidator.type)[] = [];
    for (const [variantId, cards] of counts) {
      if ((await gate.commonPrice(variantId)) !== null) continue;
      const set = await reader.setRef(variantId);
      const variant = await reader.variantRef(variantId);
      if (set && variant) page.push({ variantId, set, variant, cards });
    }
    return { ...walked, page, state: "ok" as const };
  },
});
