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
 *   - Box run: `runCommonPrices`, the checklists of the run's unsaved matches,
 *     each with its common price or none (`listingGate.ts` needs it before a
 *     card without a price of its own is boxed). A price is set with
 *     `commonPrices.set`, one checklist per call. `checklistCommonPrice` is
 *     the same line for one checklist, for a single-checklist run or pick,
 *     before there is a run too.
 *
 * Every read is the caller's own run and rows. Signed out, or a run that is
 * not the caller's, answers with nothing (`state: "gone"`), as the run's
 * other reads do (`intakeRuns.getIntakeRun`). The four lists are paged: the
 * client loads until done. NB data only.
 *
 * WHAT TO SUBSCRIBE TO. A save writes the home's own counts, so a read of the
 * home runs again on every save. `runCommonPrices` reads it on its first page
 * only and may be subscribed, as `checklistCommonPrice` may (it reads no
 * home). The other three lists read it throughout: read
 * them once, page by page, and after a save read again only what the save
 * touched (`stockChecklist`, `stockCard`, `savedRunCard`).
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
import { rowTitle } from "./intakeRuns";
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
/** A pinned page grown past these box lines asks to be split. */
export const PANEL_PINNED_PAGE_LINES = 4 * PANEL_PAGE_LINES;
/** Box lines counted for one checklist; past it the counts are "at least". */
export const PANEL_COUNT_LINES = 500;
/** Copy lines one `stockSectionCards` page walks, at most. */
export const PANEL_SECTION_LINES = 50;
/** Match rows one `savedRunCards` page walks, at most. */
export const PANEL_SAVED_ROWS = 50;
/** Match rows one `runCommonPrices` page walks, at most. */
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

/**
 * The caller's wide run whose home is of the panel's kind, or why not.
 * `checkHome` false leaves the home unread, for a later page of a list whose
 * first page checked it: a run never changes sides.
 */
async function panelRun(
  ctx: QueryCtx,
  runId: Id<"intakeRuns">,
  panel: "box" | "binder",
  checkHome = true,
) {
  const ownerId: string | null = await getCurrentUserId(ctx);
  if (!ownerId) return { state: "gone" as const };
  const run = await ctx.db.get(runId);
  if (!run || run.userId !== ownerId) return { state: "gone" as const };
  if (run.variantId !== undefined || run.scope === undefined) return { state: "notWide" as const };
  if (checkHome) {
    const home = await ctx.db.get(run.homeId);
    if (!home || home.ownerId !== ownerId) return { state: "gone" as const };
    if ((home.kind === "box") !== (panel === "box")) return { state: "wrongHome" as const };
  }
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
  /** The checklist as a match tile names it ("2024 Topps Chrome Base"). */
  title: v.optional(v.string()),
  /** Distinct cards of the checklist in the caller's boxes. */
  cards: v.number(),
  /** Physical copies of them. */
  copies: v.number(),
  /** More lines than one read counts: both numbers are "at least". */
  countCapped: v.boolean(),
});

/** The caller's boxes, Unsorted included. */
async function boxesOf(ctx: QueryCtx, ownerId: string): Promise<Doc<"collectionContainers">[]> {
  return (
    await ctx.db
      .query("collectionContainers")
      .withIndex("by_owner_and_system", (q) => q.eq("ownerId", ownerId))
      .take(MAX_CONTAINERS + MAX_SYSTEM_CONTAINERS)
  ).filter((home) => sideOfContainer(home) === "inventory");
}

/**
 * One checklist as the in-stock list shows it, or a null entry when it is
 * outside the pick or has nothing boxed. `lines` is how many box lines it read.
 */
async function stockEntry(
  ctx: QueryCtx,
  reader: CatalogReader,
  { ownerId, scope }: { ownerId: string; scope: Scope },
  boxes: ReadonlyArray<Doc<"collectionContainers">>,
  setId: Id<"selectorOptions">,
  variantId: Id<"selectorOptions">,
): Promise<{ entry: typeof stockChecklistValidator.type | null; lines: number }> {
  if (!(await insidePick(reader, scope, variantId))) return { entry: null, lines: 0 };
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
  const counted = lines.slice(0, PANEL_COUNT_LINES).filter((line) => line.quantity > 0);
  if (counted.length === 0) return { entry: null, lines: lines.length };
  const set = await reader.setRef(variantId);
  const variant = await reader.variantRef(variantId);
  if (!set || !variant) return { entry: null, lines: lines.length };
  return {
    entry: {
      set,
      variant,
      title: await rowTitle(reader, variantId),
      cards: new Set(counted.map((line) => line.cardId)).size,
      copies: counted.reduce((sum, line) => sum + line.quantity, 0),
      countCapped: lines.length > PANEL_COUNT_LINES,
    },
    lines: lines.length,
  };
}

/**
 * A box run's checklists: those inside the pick with a card in one of the
 * caller's boxes, walked from the caller's own lines (one step per checklist,
 * never the catalog). In index order, which means nothing to a reader: the
 * client sorts. A page can be empty and not done.
 *
 * Read it on demand, page by page; after a save, read the one checklist again
 * (`stockChecklist`). A subscriber must page it with `usePaginatedQuery` from
 * `convex-helpers/react`, which pins each page's end, so a checklist stocked
 * mid-read is never skipped.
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

    const boxes = await boxesOf(ctx, ownerId);
    if (boxes.length === 0) return nothing("ok");

    let scanned = 0;
    let linesRead = 0;
    const found = new Map<Id<"collectionCopies">, typeof stockChecklistValidator.type>();

    /** The checklist this line stands for, if it is inside the pick and boxed. */
    const describe = async (first: Doc<"collectionCopies">) => {
      const { setId, variantId } = first;
      // Neither on a line of the collector's own private card.
      if (!setId || !variantId) return null;
      const { entry, lines } = await stockEntry(ctx, reader, access, boxes, setId, variantId);
      linesRead += lines;
      return entry;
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

    // A pinned page reads up to its own end again, however many are in it now,
    // one checklist at a time. Grown past twice the walk or its lines, it asks
    // the client to split it at the middle of what it read.
    if (endCursor) {
      const page: (typeof stockChecklistValidator.type)[] = [];
      const passed: string[] = [];
      let at = cursor;
      for (;;) {
        const step = await groups.paginate({ cursor: at, endCursor, numItems: 1, maximumRowsRead: 1 });
        page.push(...entries(step.page));
        at = step.continueCursor;
        passed.push(at);
        const done = step.isDone || at === endCursor;
        const full = !done && (passed.length >= scanLimit * 2 || linesRead >= PANEL_PINNED_PAGE_LINES);
        if (!done && !full) continue;
        const split = full || page.length > PANEL_PAGE_CHECKLISTS + 1;
        return {
          page,
          isDone: step.isDone,
          continueCursor: endCursor,
          state: "ok" as const,
          ...(split
            ? {
                pageStatus: full ? ("SplitRequired" as const) : ("SplitRecommended" as const),
                splitCursor: passed[Math.floor((passed.length - 1) / 2)],
              }
            : {}),
        };
      }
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

/**
 * One checklist of `stockChecklists`, read again after a save or an edit. A
 * null entry: outside the pick, or nothing of it boxed any more.
 */
export const stockChecklist = query({
  args: { runId: v.id("intakeRuns"), variantId: v.string() },
  returns: v.object({ state: panelStateValidator, entry: v.union(stockChecklistValidator, v.null()) }),
  handler: async (ctx, args) => {
    const access = await panelRun(ctx, args.runId, "box");
    if (access.state !== "ok") return { state: access.state, entry: null };
    const none = { state: "ok" as const, entry: null };
    const reader = new CatalogReader(ctx);
    const variantId = ctx.db.normalizeId("selectorOptions", args.variantId);
    const setId = variantId ? (await reader.chain(variantId))?.get("setName")?._id : undefined;
    if (!variantId || !setId) return none;
    const boxes = await boxesOf(ctx, access.ownerId);
    const { entry } = await stockEntry(ctx, reader, access, boxes, setId, variantId);
    return { state: "ok" as const, entry };
  },
});

/** A card and the caller's lines of it, as a checklist row takes them. */
const panelCardValidator = v.object({
  card: catalogCardWithPathValidator,
  copies: v.array(copyValidator),
});

/** A saved card also carries its checklist's title, as a match tile names it. */
const savedCardValidator = v.object({ ...panelCardValidator.fields, title: v.optional(v.string()) });

/** Every line the caller holds of a card. */
async function linesOfCard(ctx: QueryCtx, ownerId: string, cardId: Id<"cardChecklist">) {
  return await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
    .take(MAX_LINES_PER_CARD + 1);
}

/** A card's lines of one checklist in the caller's boxes, oldest first. */
async function boxedLines(
  ctx: QueryCtx,
  sides: HomeSides,
  ownerId: string,
  cardId: Id<"cardChecklist">,
  variantId: Id<"selectorOptions">,
): Promise<Doc<"collectionCopies">[]> {
  const held = (await linesOfCard(ctx, ownerId, cardId)).filter(
    (row) => row.variantId === variantId && row.quantity > 0,
  );
  return (await sides.keep(held, "inventory")).sort((a, b) => a._creationTime - b._creationTime);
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
      const boxed = await boxedLines(ctx, sides, ownerId, cardId, variantId);
      if (boxed[0]?._id !== line._id) continue;
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      page.push({ card: await reader.cardWithPath(card), copies: boxed.map(copyOut) });
    }
    return { ...walked, page, state: "ok" as const };
  },
});

/**
 * One card of `stockSectionCards`, read again after a save or an edit. A null
 * row: its checklist is outside the pick, or nothing of it is boxed any more.
 */
export const stockCard = query({
  args: { runId: v.id("intakeRuns"), cardId: v.string() },
  returns: v.object({ state: panelStateValidator, row: v.union(panelCardValidator, v.null()) }),
  handler: async (ctx, args) => {
    const access = await panelRun(ctx, args.runId, "box");
    if (access.state !== "ok") return { state: access.state, row: null };
    const none = { state: "ok" as const, row: null };
    const { ownerId, scope } = access;
    const reader = new CatalogReader(ctx);
    const cardId = ctx.db.normalizeId("cardChecklist", args.cardId);
    const card = cardId ? await ctx.db.get(cardId) : null;
    if (!card || !(await insidePick(reader, scope, card.selectorOptionId))) return none;
    const boxed = await boxedLines(ctx, new HomeSides(ctx, ownerId), ownerId, card._id, card.selectorOptionId);
    if (boxed.length === 0) return none;
    return { state: "ok" as const, row: { card: await reader.cardWithPath(card), copies: boxed.map(copyOut) } };
  },
});

/**
 * The card one saved pair put in a binder, as it stands: null once its line is
 * not in a binder. Read off the line, so a card whose version was changed
 * shows as what it is now. NEO-974: a split save made two lines; the first of
 * them still in a binder answers.
 */
async function savedCardOf(
  ctx: QueryCtx,
  sides: HomeSides,
  ownerId: string,
  row: Doc<"intakeMatches">,
): Promise<Id<"cardChecklist"> | null> {
  if (row.savedAt === undefined || !row.savedCopyId) return null;
  for (const copyId of [row.savedCopyId, row.savedRestCopyId]) {
    const copy = copyId ? await ctx.db.get(copyId) : null;
    if (!copy || copy.ownerId !== ownerId || !(await sides.is(copy.homeId, "collection"))) continue;
    return ctx.db.normalizeId("cardChecklist", copy.cardId);
  }
  return null;
}

/** A saved card with every binder line of it. */
async function savedCardRow(
  ctx: QueryCtx,
  reader: CatalogReader,
  sides: HomeSides,
  ownerId: string,
  cardId: Id<"cardChecklist">,
): Promise<typeof savedCardValidator.type | null> {
  const card = await ctx.db.get(cardId);
  if (!card) return null;
  const lines = await sides.keep(await linesOfCard(ctx, ownerId, cardId), "collection");
  return {
    card: await reader.cardWithPath(card),
    copies: lines.map(copyOut),
    title: await rowTitle(reader, card.selectorOptionId),
  };
}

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
  returns: panelPage(savedCardValidator),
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
    const page: (typeof savedCardValidator.type)[] = [];
    for (const row of walked.page) {
      const cardId = await savedCardOf(ctx, sides, ownerId, row);
      if (!cardId || seen.has(cardId)) continue;
      seen.add(cardId);
      const saved = await savedCardRow(ctx, reader, sides, ownerId, cardId);
      if (saved) page.push(saved);
    }
    return { ...walked, page, state: "ok" as const };
  },
});

/**
 * One pair of `savedRunCards`, read again after it is saved or its line is
 * edited. A null row: the pair holds no line in a binder.
 */
export const savedRunCard = query({
  args: { runId: v.id("intakeRuns"), pairId: v.id("placeholderPairs") },
  returns: v.object({ state: panelStateValidator, row: v.union(savedCardValidator, v.null()) }),
  handler: async (ctx, args) => {
    const access = await panelRun(ctx, args.runId, "binder");
    if (access.state !== "ok") return { state: access.state, row: null };
    const { ownerId, run } = access;
    const none = { state: "ok" as const, row: null };
    const match = await ctx.db
      .query("intakeMatches")
      .withIndex("by_pair", (q) => q.eq("pairId", args.pairId))
      .first();
    if (!match || match.runId !== run._id) return none;
    const sides = new HomeSides(ctx, ownerId);
    const cardId = await savedCardOf(ctx, sides, ownerId, match);
    if (!cardId) return none;
    return {
      state: "ok" as const,
      row: await savedCardRow(ctx, new CatalogReader(ctx), sides, ownerId, cardId),
    };
  },
});

const commonPriceLineValidator = v.object({
  /** What `commonPrices.set` takes. */
  variantId: v.id("selectorOptions"),
  set: setRefValidator,
  variant: variantRefValidator,
  /** As a match tile names it. */
  title: v.optional(v.string()),
  /** The caller's common price of it, in cents; null for none. */
  priceCents: v.union(v.number(), v.null()),
});

const runPriceValidator = v.object({
  ...commonPriceLineValidator.fields,
  /** Cards of this page's matches in the checklist; the client sums the pages. */
  cards: v.number(),
});

/** One checklist as its common price line names it; null for a row that is no checklist. */
async function commonPriceLine(
  reader: CatalogReader,
  gate: ListingGate,
  variantId: Id<"selectorOptions">,
): Promise<typeof commonPriceLineValidator.type | null> {
  const set = await reader.setRef(variantId);
  const variant = await reader.variantRef(variantId);
  if (!set || !variant) return null;
  const priceCents = await gate.commonPrice(variantId);
  return { variantId, set, variant, title: await rowTitle(reader, variantId), priceCents };
}

/**
 * A box run's checklists and their common prices: those of its matched pairs
 * not yet saved or set aside, priced or not. A checklist can come on several
 * pages, so the client adds `cards` up by `variantId`. Empty for a binder
 * run, which holds no cards for sale.
 */
export const runCommonPrices = query({
  args: { runId: v.id("intakeRuns"), paginationOpts: paginationOptsValidator },
  returns: panelPage(runPriceValidator),
  handler: async (ctx, args) => {
    const access = await panelRun(ctx, args.runId, "box", args.paginationOpts.cursor === null);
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
    const page: (typeof runPriceValidator.type)[] = [];
    for (const [variantId, cards] of counts) {
      const line = await commonPriceLine(reader, gate, variantId);
      if (line) page.push({ ...line, cards });
    }
    return { ...walked, page, state: "ok" as const };
  },
});

/**
 * One checklist's common price line, for a single-checklist box run or pick.
 * Null signed out, or for an id that names no checklist.
 */
export const checklistCommonPrice = query({
  args: { variantId: v.string() },
  returns: v.union(commonPriceLineValidator, v.null()),
  handler: async (ctx, args) => {
    const ownerId: string | null = await getCurrentUserId(ctx);
    if (!ownerId) return null;
    const variantId = ctx.db.normalizeId("selectorOptions", args.variantId);
    if (!variantId) return null;
    return await commonPriceLine(new CatalogReader(ctx), new ListingGate(ctx, ownerId), variantId);
  },
});
