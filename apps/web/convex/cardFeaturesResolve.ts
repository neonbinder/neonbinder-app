/**
 * NEO-773 — "Copy to Cards": the operator's explicit run that puts a row's
 * attributes on the cards that already exist beneath it.
 *
 * An attribute set on a set, variant type, insert or parallel reaches NEW
 * cards on its own (they are born with it). It never touches a card that
 * already exists; those change only through this run, which the Set Builder's
 * attributes panel offers (Jason: "We should update the attribute panel to add
 * a button that says "Copy to Cards" that copies all attributes to cards.").
 *
 *   - `updateCardsPlan` (read once, on demand) lists the rows the run walks,
 *     for the progress ledger, and counts the cards that would change, so the
 *     confirm dialog can say how many;
 *   - `updateCardsPage` does one page of one row: patches each card the rules
 *     (`features/cardFeatureResolution.ts`) say to patch, and hands back a cursor until
 *     it is null.
 *
 * What a card becomes is `resolvedCardPatch`: a value the row holds REPLACES the
 * card's own, a value it does not hold leaves the card alone (Jason,
 * 2026-12-09). The write is `setCardFeature`'s: signedBy is seeded when
 * Autographed flips on (`seedSignedByOnAutograph`), an unedited listing
 * description is rebuilt (`refreshedListingDescription`), the title is not
 * regenerated and no eBay listing is queued.
 *
 * Rows beneath follow too (Jason, 2026-12-09): on a row's first page the run
 * patches the row's own `features` with the same keys and values, so a card
 * added there later matches. Never the row's node-only keys (its own Autograph
 * format, its default Print run).
 *
 * Which rows: the row asked about (skipped when known to hold no cards,
 * `cardCount` 0) and every variant type, insert and parallel beneath it in
 * `children` order. A row beneath with no cards yet is still a target, so its
 * own attributes follow (a card added there later is born with them); it costs
 * no card page (`scanned` 0). Client-paged like `cardNoTeamBulk`: a
 * page's cursor is bound to the row the run started from and to the target
 * row it was handed out for, so a checklist whose rows changed between pages
 * is refused rather than walked as the wrong row.
 */

import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { refreshedListingDescription } from "./cardDescriptionRefresh";
import {
  resolvedCardPatch,
  cardResolutionSource,
  copyToRowFeatures,
  type CardResolutionSource,
} from "./features/cardFeatureResolution";
import { seedSignedByOnAutograph } from "./selectorOptions";
import { newStoredCardReadCache } from "./storedCardTitle";

type ReadCtx = Pick<QueryCtx, "db">;
type SelectorRow = Doc<"selectorOptions">;

/**
 * Cards one page reads and patches. One paginated range, then at most one
 * patch per card plus the description's lookups (shared across the page by one
 * cache), plus the walk's node reads (at most `UPDATE_CARDS_WALK` rows) —
 * inside the ~900 operations the house treats as comfortable.
 */
export const UPDATE_CARDS_PAGE = 100;
/**
 * Rows the walk down reads at most (card-holding or not); past it,
 * `walkTruncated`. The run walks the same way, so a row past this cap is
 * neither counted nor ever visited by the run.
 */
export const UPDATE_CARDS_WALK = 500;
/**
 * Cards `updateCardsPlan` reads before it stops counting. A confirm dialog
 * wants a number, not a walk of the catalogue; past this the counts are a floor
 * (`countTruncated`) and the run, which pages, still visits every card. The same
 * 2,000 as `NO_TEAM_COUNT_CAP`.
 */
export const UPDATE_CARDS_COUNT_CAP = 2000;
/** Depth cutoff of the walks; the hierarchy is seven levels. */
const MAX_WALK_DEPTH = 16;

/** Levels a card can sit on (`cardChecklist.selectorOptionId`). */
const CARD_LEVELS: ReadonlySet<string> = new Set(["variantType", "insert", "parallel"]);
/** Levels the panel's button is offered at: a set and the parts of one. */
const UPDATE_CARDS_LEVELS: ReadonlySet<string> = new Set(["setName", "variantType", "insert", "parallel"]);

/** The row asked about is gone. */
export const UPDATE_CARDS_ROW_MISSING = "That part of the set isn't in Neon Binder anymore.";
/** The row asked about is a sport, year or manufacturer. */
export const UPDATE_CARDS_WRONG_LEVEL = "Copy to Cards works on a set or a part of one.";
/**
 * A cursor this run's checklist no longer matches (a row was added, removed or
 * emptied), or one no page handed out. The same sentence as
 * `cardNoTeamBulk.NO_TEAM_CHECKLIST_CHANGED`.
 */
export const UPDATE_CARDS_CHECKLIST_CHANGED = "This checklist changed mid-way. Give it another go.";

const targetValidator = v.object({
  _id: v.id("selectorOptions"),
  /** The row's own NB name. */
  name: v.string(),
  level: v.union(v.literal("variantType"), v.literal("insert"), v.literal("parallel")),
  /** Home cards on the row (`selectorOptions.cardCount`); absent = never counted. */
  cardCount: v.optional(v.number()),
});
type Target = typeof targetValidator.type;

/** The row asked about, checked: present and at a level the button is offered at. */
async function requireCopyRoot(ctx: ReadCtx, rootId: Id<"selectorOptions">): Promise<SelectorRow> {
  const root = await ctx.db.get(rootId);
  if (!root) throw new ConvexError(UPDATE_CARDS_ROW_MISSING);
  if (!UPDATE_CARDS_LEVELS.has(root.level)) throw new ConvexError(UPDATE_CARDS_WRONG_LEVEL);
  return root;
}

/** The sport's value above `row`, or undefined (an orphaned chain). */
async function sportOf(ctx: ReadCtx, row: SelectorRow): Promise<string | undefined> {
  let cursor: Id<"selectorOptions"> | undefined = row.parentId;
  for (let depth = 0; cursor && depth < MAX_WALK_DEPTH; depth++) {
    const node: SelectorRow | null = await ctx.db.get(cursor);
    if (!node) return undefined;
    if (node.level === "sport") return node.value;
    cursor = node.parentId;
  }
  return undefined;
}

/**
 * The rows the run walks, in walk order (the root first unless it is known to
 * hold no cards, then every row beneath it depth first through `children` in
 * stored order, empty ones included: they take the row patch and no card
 * page). Exported for the tests.
 */
export async function updateCardsTargets(
  ctx: ReadCtx,
  root: SelectorRow,
): Promise<{ rows: SelectorRow[]; walkTruncated: boolean }> {
  const rows: SelectorRow[] = [];
  let walkTruncated = false;
  let read = 0;
  const seen = new Set<string>([root._id as string]);
  const stack: Array<{ row: SelectorRow; depth: number }> = [{ row: root, depth: 0 }];
  while (stack.length > 0) {
    const { row, depth } = stack.pop()!;
    if (CARD_LEVELS.has(row.level) && (row.cardCount !== 0 || row._id !== root._id)) rows.push(row);
    if (row.level === "parallel" || depth >= MAX_WALK_DEPTH) continue;
    const kids: SelectorRow[] = [];
    for (const childId of row.children ?? []) {
      if (seen.has(childId as string)) continue;
      seen.add(childId as string);
      if (read >= UPDATE_CARDS_WALK) {
        walkTruncated = true;
        break;
      }
      read++;
      const child = await ctx.db.get(childId);
      if (child) kids.push(child);
    }
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ row: kids[i], depth: depth + 1 });
  }
  return { rows, walkTruncated };
}

function toTarget(row: SelectorRow): Target {
  return {
    _id: row._id,
    name: row.value,
    level: row.level as Target["level"],
    ...(row.cardCount !== undefined ? { cardCount: row.cardCount } : {}),
  };
}

/** The row's own Autograph format, which an AU card under it keeps `autographed` for. */
function autographFormatOf(row: SelectorRow): string | undefined {
  return row.features?.autographFormat;
}

/**
 * What the run would do under one row, for the confirm dialog and the progress
 * ledger. Read ONCE, on demand (`useConvex().query`), never subscribed: it
 * reads up to `UPDATE_CARDS_COUNT_CAP` cards.
 *
 * Refuses exactly what `updateCardsPage` refuses (a row gone, above a set),
 * with the same sentence.
 */
export const updateCardsPlan = query({
  args: { selectorOptionId: v.id("selectorOptions") },
  returns: v.object({
    /** The ledger's rows, in the order the pages walk them. */
    targets: v.array(
      v.object({
        ...targetValidator.fields,
        /** Cards on this row the run would change (a floor when `countTruncated`). */
        toChange: v.number(),
      }),
    ),
    /** Cards the run would change, across every target. */
    cardsToChange: v.number(),
    /** Cards already carrying every value, across every target. */
    cardsMatching: v.number(),
    /** Rows (the root excepted) whose own attributes the run would update. */
    rowsToChange: v.number(),
    /**
     * The walk hit `UPDATE_CARDS_WALK`: rows past it are left out of these
     * numbers AND the run will not visit them.
     */
    walkTruncated: v.boolean(),
    /**
     * The count hit `UPDATE_CARDS_COUNT_CAP`: the card numbers are a floor,
     * and the run, which pages, still visits every card on the listed rows.
     */
    countTruncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const root = await requireCopyRoot(ctx, args.selectorOptionId);
    const source = cardResolutionSource(root, await sportOf(ctx, root));
    const walk = await updateCardsTargets(ctx, root);
    let countTruncated = false;
    let cardsToChange = 0;
    let cardsMatching = 0;
    let rowsToChange = 0;
    let examined = 0;
    const targets: Array<Target & { toChange: number }> = [];
    for (const row of walk.rows) {
      let toChange = 0;
      const room = Math.max(0, UPDATE_CARDS_COUNT_CAP - examined);
      const hasNoCards = row.cardCount === 0;
      // Once a card past the cap has been seen the numbers are a floor and
      // nothing more is read. Until then a full count still asks each later
      // row for one card (`take(room + 1)` is `take(1)` at room 0), so a cap
      // reached exactly, with nothing beneath it, is not reported as a floor.
      if (!hasNoCards && !(room === 0 && countTruncated)) {
        // One over the room, so "exactly at the cap" and "past it" differ.
        const cards = await ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", row._id))
          .take(room + 1);
        if (cards.length > room) countTruncated = true;
        for (const card of cards.slice(0, room)) {
          examined++;
          if (resolvedCardPatch(card, source, autographFormatOf(row)) === null) cardsMatching++;
          else toChange++;
        }
      }
      cardsToChange += toChange;
      if (row._id !== root._id && copyToRowFeatures(row.features, source) !== null) rowsToChange++;
      targets.push({ ...toTarget(row), toChange });
    }
    return {
      targets,
      cardsToChange,
      cardsMatching,
      rowsToChange,
      walkTruncated: walk.walkTruncated,
      countTruncated,
    };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The run
// ───────────────────────────────────────────────────────────────────────────

/**
 * Where a run is: `i` the target's index in `updateCardsTargets` order, `t`
 * that target's id, `c` the page cursor inside it, and `r` the row the run
 * started from. Null for the first page.
 */
type CopyCursor = { i: number; t: string | null; c: string | null };

export function parseUpdateCardsCursor(raw: string | null, rootId: Id<"selectorOptions">): CopyCursor {
  if (raw === null) return { i: 0, t: null, c: null };
  try {
    const parsed = JSON.parse(raw) as { i?: unknown; t?: unknown; c?: unknown; r?: unknown };
    if (
      typeof parsed.i === "number" &&
      Number.isInteger(parsed.i) &&
      parsed.i >= 0 &&
      typeof parsed.t === "string" &&
      (parsed.c === null || typeof parsed.c === "string") &&
      parsed.r === rootId
    ) {
      return { i: parsed.i, t: parsed.t, c: parsed.c };
    }
  } catch {
    // fall through
  }
  throw new ConvexError(UPDATE_CARDS_CHECKLIST_CHANGED);
}

function formatCopyCursor(
  at: { i: number; t: string; c: string | null },
  rootId: Id<"selectorOptions">,
): string {
  return JSON.stringify({ ...at, r: rootId });
}

const copyPageValidator = v.object({
  /** The row this page worked in; null when the run has no rows to walk. */
  targetId: v.union(v.id("selectorOptions"), v.null()),
  targetIndex: v.number(),
  targetCount: v.number(),
  /** Cards this page read. */
  scanned: v.number(),
  /** Cards this page wrote. */
  copied: v.number(),
  /** Cards this page found already carrying every value (not written). */
  alreadyMatched: v.number(),
  /** True when this page updated the row's own attributes (its first page only). */
  rowUpdated: v.boolean(),
  /** Pass back for the next page; null when every row is done. */
  cursor: v.union(v.string(), v.null()),
});

export type UpdateCardsPage = typeof copyPageValidator.type;

/** One page of the run, with no auth check: `updateCardsPage` checks it first. Exported for the tests. */
export async function runUpdateCardsPage(
  ctx: MutationCtx,
  args: { selectorOptionId: Id<"selectorOptions">; cursor: string | null },
): Promise<UpdateCardsPage> {
  const at = parseUpdateCardsCursor(args.cursor, args.selectorOptionId);
  const root = await requireCopyRoot(ctx, args.selectorOptionId);
  const { rows } = await updateCardsTargets(ctx, root);
  if (rows.length === 0 && args.cursor === null) {
    return {
      targetId: null,
      targetIndex: 0,
      targetCount: 0,
      scanned: 0,
      copied: 0,
      alreadyMatched: 0,
      rowUpdated: false,
      cursor: null,
    };
  }
  // The cursor names the row it was handed out for; a checklist whose rows
  // moved under the run would otherwise send this page into a different
  // row's cards with another row's page cursor.
  if (at.i >= rows.length || (at.t !== null && (rows[at.i]._id as string) !== at.t)) {
    throw new ConvexError(UPDATE_CARDS_CHECKLIST_CHANGED);
  }
  const target = rows[at.i];
  // The root's attributes are read on every page, so an edit between pages
  // is the one the next page copies.
  const source: CardResolutionSource = cardResolutionSource(root, await sportOf(ctx, root));
  const now = Date.now();

  // Rows beneath follow too: on the target's first page its own attributes
  // take the same keys and values (the root already holds them).
  let rowUpdated = false;
  if (at.c === null && target._id !== root._id) {
    const features = copyToRowFeatures(target.features, source);
    if (features !== null) {
      await ctx.db.patch(target._id, { features, lastUpdated: now });
      rowUpdated = true;
    }
  }

  // A row known to hold no cards takes the row patch above and no card page.
  const page =
    target.cardCount === 0
      ? { page: [] as Doc<"cardChecklist">[], isDone: true, continueCursor: "" }
      : await ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", target._id))
          .paginate({ cursor: at.c, numItems: UPDATE_CARDS_PAGE });
  // One lookup cache per page, so the description's chain, teams and players
  // are read once.
  const descriptionCache = newStoredCardReadCache();
  const autographFormat = autographFormatOf(target);
  let scanned = 0;
  let copied = 0;
  let alreadyMatched = 0;
  for (const card of page.page) {
    scanned++;
    const patch = resolvedCardPatch(card, source, autographFormat);
    if (patch === null) {
      alreadyMatched++;
      continue;
    }
    // `setCardFeature`'s own seed: Signed By follows the first real Autographed.
    if (patch.features) await seedSignedByOnAutograph(ctx, card, patch.features);
    const listingDescription = await refreshedListingDescription(ctx, card, patch, descriptionCache);
    await ctx.db.patch(card._id, {
      ...patch,
      ...(listingDescription !== undefined ? { listingDescription } : {}),
      lastUpdated: now,
    });
    copied++;
  }
  const cursor = !page.isDone
    ? formatCopyCursor({ i: at.i, t: target._id, c: page.continueCursor }, args.selectorOptionId)
    : at.i + 1 < rows.length
      ? formatCopyCursor({ i: at.i + 1, t: rows[at.i + 1]._id, c: null }, args.selectorOptionId)
      : null;
  return {
    targetId: target._id,
    targetIndex: at.i,
    targetCount: rows.length,
    scanned,
    copied,
    alreadyMatched,
    rowUpdated,
    cursor,
  };
}

/**
 * Copy the row's attributes onto the cards beneath it, `UPDATE_CARDS_PAGE`
 * cards per call. Call again with the returned `cursor` until it is null.
 * Idempotent: a card already carrying every value is counted
 * (`alreadyMatched`), never rewritten.
 */
export const updateCardsPage = mutation({
  args: {
    /** The row whose attributes are copied: a set, variant type, insert or parallel. */
    selectorOptionId: v.id("selectorOptions"),
    /** Null for the first page; then the `cursor` the last page returned. */
    cursor: v.union(v.string(), v.null()),
  },
  returns: copyPageValidator,
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const result = await runUpdateCardsPage(ctx, args);
    // Ids and counts only.
    console.log(
      JSON.stringify({
        msg: "card_features_resolve_page",
        selectorOptionId: args.selectorOptionId,
        targetId: result.targetId,
        targetIndex: result.targetIndex,
        targetCount: result.targetCount,
        scanned: result.scanned,
        copied: result.copied,
        alreadyMatched: result.alreadyMatched,
        rowUpdated: result.rowUpdated,
        done: result.cursor === null,
        userId,
      }),
    );
    return result;
  },
});
