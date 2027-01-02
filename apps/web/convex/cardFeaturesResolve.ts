/**
 * NEO-773 — "Update Cards": the operator's explicit run that re-evaluates the
 * attributes of the cards that already exist beneath a row.
 *
 * Jason, 2026-12-09: "What we really need to do is just trigger re-evaluation
 * of all of the attributes on all of the cards under whatever we have set";
 * "copy does not copy values down but rather retriggers attribute resolution
 * on all cards below it"; "if the Insert level set 20 but the specific insert
 * variant set it to 130 then the card should resolve to 130".
 *
 * An attribute set on a set, variant type, insert or parallel reaches NEW
 * cards on its own (they are born with it) and the rows beneath it follow an
 * edit (`setSelectorOptionFeature`). It never touches a card that already
 * exists; those change only through this run, which the Set Builder's
 * attributes panel offers.
 *
 *   - `updateCardsPlan` (read once, on demand) lists the rows the run walks,
 *     for the progress ledger, and counts the cards that would change, so the
 *     confirm dialog can say how many;
 *   - `updateCardsPage` does one page of one row: patches each card the rules
 *     (`features/cardFeatureResolution.ts`) say to patch, and hands back a cursor until
 *     it is null.
 *
 * Each card resolves from the row it hangs from (`cardResolutionSource` of the
 * target row), never from the row the operator pressed the button on: that row
 * only sets which cards are re-checked. A value the card's row holds REPLACES
 * the card's own; a value it does not hold leaves the card alone. The write is
 * `setCardFeature`'s: signedBy is seeded when Autographed flips on
 * (`seedSignedByOnAutograph`), an unedited listing description is rebuilt
 * (`refreshedListingDescription`). The title is left alone, except on a card the
 * run signs (NEO-978: a row's On Card or Sticker/Label adds AU with it): there a
 * title that is still the builder's own is rebuilt (`refreshGeneratedTitle`; a
 * typed one stays) and the card is queued for eBay, as is a
 * card whose autograph type the run answers. No selector row is written.
 *
 * NEO-1016 — `rebuildTitles` rebuilds the title of every card the run changes,
 * on the same rule (a typed title stays, and is counted in `typedTitlesKept`),
 * and queues the card for eBay when the title moves. The screen does not send
 * it; `updateCards`, the run over several rows of one set that an agent calls,
 * always does. `updateCards` previews by default: it counts with the plan and
 * takes its sample titles from one page of the run that is rolled back.
 *
 * NEO-992 — `pageSize` lets a caller ask again for fewer cards: a page of cards
 * with long names can pass Convex's per-mutation time. The same cursor at 10,
 * then 1, on any error that is not a `ConvexError`.
 *
 * Which rows: every variant type, insert and parallel at or beneath the row
 * asked about that holds cards (`cardCount` not 0; a row never counted is
 * visited), in `children` order, each reached through its own parent. Client-paged like
 * `cardNoTeamBulk`: a page's cursor is bound to the row the run started from
 * and to the target row it was handed out for, so a checklist whose rows
 * changed between pages is refused rather than walked as the wrong row.
 */

import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { api, internal } from "./_generated/api";
import { requireAdmin } from "./auth";
import { findSetForSelectorOption } from "./lib/selectorAncestry";
import { refreshedListingDescription } from "./cardDescriptionRefresh";
import { resolvedCardPatch, cardResolutionSource } from "./features/cardFeatureResolution";
import { autographTypeMissing, carriesAutographToken } from "./lib/autographRule";
import { queueRetitledCardLater } from "./listingTitleRequeue";
import { refreshGeneratedTitle } from "./tidyListingText";
import { seedSignedByOnAutograph } from "./selectorOptions";
import { newStoredCardReadCache } from "./storedCardTitle";

type ReadCtx = Pick<QueryCtx, "db">;
type SelectorRow = Doc<"selectorOptions">;

/**
 * Cards one page reads and patches. One paginated range, then at most one
 * patch per card plus the description's lookups (shared across the page by one
 * cache), plus the walk's node reads (at most `UPDATE_CARDS_WALK` rows) —
 * inside the ~900 operations the house treats as comfortable. 50, not 100
 * (NEO-978): a card the page signs also has its title re-assessed, and that is
 * CPU time, which a page of long names would run out of first.
 */
export const UPDATE_CARDS_PAGE = 50;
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
/** NEO-992 — the smaller pages a failed page is asked for again, in order. */
export const UPDATE_CARDS_RETRY_PAGE_SIZES = [10, 1] as const;
/** The most rows one `updateCards` call names. */
export const UPDATE_CARDS_MAX_ROWS = 20;
/** Titles one `updateCards` call shows, before and after. */
export const UPDATE_CARDS_TITLE_SAMPLES = 20;
/** `updateCards` stops starting new work past this, and hands back a cursor. */
export const UPDATE_CARDS_ACTION_BUDGET_MS = 20_000;
/** Depth cutoff of the walks; the hierarchy is seven levels. */
const MAX_WALK_DEPTH = 16;

/** Levels a card can sit on (`cardChecklist.selectorOptionId`). */
const CARD_LEVELS: ReadonlySet<string> = new Set(["variantType", "insert", "parallel"]);
/** Levels the panel's button is offered at: a set and the parts of one. */
const UPDATE_CARDS_LEVELS: ReadonlySet<string> = new Set(["setName", "variantType", "insert", "parallel"]);

/** The row asked about is gone. */
export const UPDATE_CARDS_ROW_MISSING = "That part of the set isn't in Neon Binder anymore.";
/** The row asked about is a sport, year or manufacturer. */
export const UPDATE_CARDS_WRONG_LEVEL = "Update Cards works on a set or a part of one.";
/**
 * A cursor this run's checklist no longer matches (a row was added, removed or
 * emptied), or one no page handed out. The same sentence as
 * `cardNoTeamBulk.NO_TEAM_CHECKLIST_CHANGED`.
 */
export const UPDATE_CARDS_CHECKLIST_CHANGED = "This checklist changed mid-way. Give it another go.";
/** `updateCards` was given a row of some other set. */
export const UPDATE_CARDS_ROW_NOT_IN_SET = "That part isn't in this set.";
/** `updateCards` was given no row, or too many. */
export const UPDATE_CARDS_ROW_COUNT = `Name 1 to ${UPDATE_CARDS_MAX_ROWS} parts of this set.`;
/** A page `updateCards` could not run, even one card at a time. */
export const updateCardsStoppedMessage = (rowName: string) =>
  `Something went sideways at ${rowName}. Give it another go.`;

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
async function requireUpdateRoot(ctx: ReadCtx, rootId: Id<"selectorOptions">): Promise<SelectorRow> {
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
 * The rows the run walks, in walk order: the root when it is a card level, then
 * every row beneath it depth first through `children` in stored order, each
 * only when it holds cards (`cardCount` not 0). A child is followed only
 * through its own parent (`parentId`), never through a stale `children` entry.
 * Exported for the tests.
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
    if (CARD_LEVELS.has(row.level) && row.cardCount !== 0) rows.push(row);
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
      if (child && child.parentId === row._id) kids.push(child);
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
    const root = await requireUpdateRoot(ctx, args.selectorOptionId);
    const sport = await sportOf(ctx, root);
    const walk = await updateCardsTargets(ctx, root);
    let countTruncated = false;
    let cardsToChange = 0;
    let cardsMatching = 0;
    let examined = 0;
    const targets: Array<Target & { toChange: number }> = [];
    for (const row of walk.rows) {
      let toChange = 0;
      const room = Math.max(0, UPDATE_CARDS_COUNT_CAP - examined);
      const source = cardResolutionSource(row, sport);
      // Once a card past the cap has been seen the numbers are a floor and
      // nothing more is read. Until then a full count still asks each later
      // row for one card (`take(room + 1)` is `take(1)` at room 0), so a cap
      // reached exactly, with nothing beneath it, is not reported as a floor.
      if (!(room === 0 && countTruncated)) {
        // One over the room, so "exactly at the cap" and "past it" differ.
        const cards = await ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", row._id))
          .take(room + 1);
        if (cards.length > room) countTruncated = true;
        for (const card of cards.slice(0, room)) {
          examined++;
          if (resolvedCardPatch(card, source) === null) cardsMatching++;
          else toChange++;
        }
      }
      cardsToChange += toChange;
      targets.push({ ...toTarget(row), toChange });
    }
    return {
      targets,
      cardsToChange,
      cardsMatching,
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
type UpdateCursor = { i: number; t: string | null; c: string | null };

export function parseUpdateCardsCursor(raw: string | null, rootId: Id<"selectorOptions">): UpdateCursor {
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

function formatUpdateCursor(
  at: { i: number; t: string; c: string | null },
  rootId: Id<"selectorOptions">,
): string {
  return JSON.stringify({ ...at, r: rootId });
}

const updatePageValidator = v.object({
  /** The row this page worked in; null when the run has no rows to walk. */
  targetId: v.union(v.id("selectorOptions"), v.null()),
  targetIndex: v.number(),
  targetCount: v.number(),
  /** Cards this page read. */
  scanned: v.number(),
  /** Cards this page wrote. */
  updated: v.number(),
  /** Cards this page found already carrying every value (not written). */
  alreadyMatched: v.number(),
  /** Pass back for the next page; null when every row is done. */
  cursor: v.union(v.string(), v.null()),
  /**
   * NEO-1016 — changed cards whose title somebody typed, so it stayed. Sent
   * only with `rebuildTitles`.
   */
  typedTitlesKept: v.optional(v.number()),
});

export type UpdateCardsPage = typeof updatePageValidator.type;

const titleChangeValidator = v.object({
  cardId: v.id("cardChecklist"),
  number: v.string(),
  before: v.string(),
  after: v.string(),
});
type TitleChange = typeof titleChangeValidator.type;

/** What `updateCards` reads from a page beside its counts. */
type UpdatePageNotes = { titles: TitleChange[]; walkTruncated: boolean };

/** One page of the run, with no auth check: `updateCardsPage` checks it first. Exported for the tests. */
export async function runUpdateCardsPage(
  ctx: MutationCtx,
  args: {
    selectorOptionId: Id<"selectorOptions">;
    cursor: string | null;
    pageSize?: number;
    rebuildTitles?: boolean;
  },
  /** Filled in as the page runs; absent when nobody reads it. */
  notes?: UpdatePageNotes,
): Promise<UpdateCardsPage> {
  const at = parseUpdateCardsCursor(args.cursor, args.selectorOptionId);
  const root = await requireUpdateRoot(ctx, args.selectorOptionId);
  const { rows, walkTruncated } = await updateCardsTargets(ctx, root);
  if (notes) notes.walkTruncated = walkTruncated;
  if (rows.length === 0 && args.cursor === null) {
    return {
      targetId: null,
      targetIndex: 0,
      targetCount: 0,
      scanned: 0,
      updated: 0,
      alreadyMatched: 0,
      cursor: null,
      ...(args.rebuildTitles ? { typedTitlesKept: 0 } : {}),
    };
  }
  // The cursor names the row it was handed out for; a checklist whose rows
  // moved under the run would otherwise send this page into a different
  // row's cards with another row's page cursor.
  if (at.i >= rows.length || (at.t !== null && (rows[at.i]._id as string) !== at.t)) {
    throw new ConvexError(UPDATE_CARDS_CHECKLIST_CHANGED);
  }
  const target = rows[at.i];
  // The target row's attributes are read on every page, so an edit between
  // pages is the one the next page resolves; each card resolves from the row
  // it hangs from, never from the row the run started at.
  const source = cardResolutionSource(target, await sportOf(ctx, root));
  const now = Date.now();

  const page = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", target._id))
    .paginate({ cursor: at.c, numItems: updatePageSize(args.pageSize) });
  // One lookup cache per page, so the description's chain, teams and players
  // are read once.
  const descriptionCache = newStoredCardReadCache();
  let scanned = 0;
  let updated = 0;
  let alreadyMatched = 0;
  let typedTitlesKept = 0;
  for (const card of page.page) {
    scanned++;
    const patch: Partial<Doc<"cardChecklist">> | null = resolvedCardPatch(card, source);
    if (patch === null) {
      alreadyMatched++;
      continue;
    }
    // `setCardFeature`'s own seed: Signed By follows the first real Autographed.
    if (patch.features) await seedSignedByOnAutograph(ctx, card, patch.features);
    const listingDescription = await refreshedListingDescription(ctx, card, patch, descriptionCache);
    const signs = !carriesAutographToken(card.attributes) && carriesAutographToken(patch.attributes);
    let titleChanged = false;
    if (signs || args.rebuildTitles) {
      const title = await refreshGeneratedTitle(ctx, card, patch, descriptionCache);
      titleChanged = title.titleChanged;
      if (title.handTyped) typedTitlesKept++;
      if (titleChanged) {
        notes?.titles.push({
          cardId: card._id,
          number: card.cardNumber,
          before: card.listingTitle,
          after: patch.listingTitle!,
        });
      }
    }
    await ctx.db.patch(card._id, {
      ...patch,
      ...(listingDescription !== undefined ? { listingDescription } : {}),
      lastUpdated: now,
    });
    if (
      signs ||
      titleChanged ||
      (autographTypeMissing(card) && !autographTypeMissing({ ...card, ...patch }))
    ) {
      await queueRetitledCardLater(ctx, card._id);
    }
    updated++;
  }
  const cursor = !page.isDone
    ? formatUpdateCursor({ i: at.i, t: target._id, c: page.continueCursor }, args.selectorOptionId)
    : at.i + 1 < rows.length
      ? formatUpdateCursor({ i: at.i + 1, t: rows[at.i + 1]._id, c: null }, args.selectorOptionId)
      : null;
  return {
    targetId: target._id,
    targetIndex: at.i,
    targetCount: rows.length,
    scanned,
    updated,
    alreadyMatched,
    cursor,
    ...(args.rebuildTitles ? { typedTitlesKept } : {}),
  };
}

/** `pageSize` held to 1..`UPDATE_CARDS_PAGE`; absent, the full page. */
function updatePageSize(asked: number | undefined): number {
  if (asked === undefined || !Number.isFinite(asked)) return UPDATE_CARDS_PAGE;
  return Math.min(UPDATE_CARDS_PAGE, Math.max(1, Math.floor(asked)));
}

/**
 * Re-evaluate the attributes of the cards beneath the row, `pageSize` (at most
 * `UPDATE_CARDS_PAGE`) cards per call. Call again with the returned `cursor` until it is null.
 * Idempotent: a card already carrying every value is counted
 * (`alreadyMatched`), never rewritten.
 */
export const updateCardsPage = mutation({
  args: {
    /** The row whose cards are re-checked: a set, variant type, insert or parallel. */
    selectorOptionId: v.id("selectorOptions"),
    /** Null for the first page; then the `cursor` the last page returned. */
    cursor: v.union(v.string(), v.null()),
    /** NEO-992 — cards this call reads, 1 to `UPDATE_CARDS_PAGE` (the default). */
    pageSize: v.optional(v.number()),
    /** NEO-1016 — also rebuild the title of every card the run changes. */
    rebuildTitles: v.optional(v.boolean()),
  },
  returns: updatePageValidator,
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
        updated: result.updated,
        alreadyMatched: result.alreadyMatched,
        done: result.cursor === null,
        userId,
      }),
    );
    return result;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-1016 — the run over several rows of one set, previewed or applied
// ───────────────────────────────────────────────────────────────────────────

const runPageValidator = v.object({
  page: updatePageValidator,
  titles: v.array(titleChangeValidator),
  walkTruncated: v.boolean(),
});
type RunPage = typeof runPageValidator.type;

/** The row, checked: present, part of `setId`, and at a level the run takes. */
async function requireRowInSet(
  ctx: ReadCtx,
  setId: Id<"selectorOptions">,
  rowId: Id<"selectorOptions">,
): Promise<SelectorRow> {
  const row = await ctx.db.get(rowId);
  if (!row) throw new ConvexError(UPDATE_CARDS_ROW_MISSING);
  if ((await findSetForSelectorOption(ctx, rowId)) !== setId) {
    throw new ConvexError(UPDATE_CARDS_ROW_NOT_IN_SET);
  }
  return requireUpdateRoot(ctx, rowId);
}

/** The names of `rowIds`, each checked against `setId` before anything runs. */
export const updateCardsRows = internalQuery({
  args: { setId: v.id("selectorOptions"), rowIds: v.array(v.id("selectorOptions")) },
  returns: v.array(v.object({ rowId: v.id("selectorOptions"), name: v.string() })),
  handler: async (ctx, args) => {
    const rows: Array<{ rowId: Id<"selectorOptions">; name: string }> = [];
    for (const rowId of args.rowIds) {
      const row = await requireRowInSet(ctx, args.setId, rowId);
      rows.push({ rowId, name: row.value });
    }
    return rows;
  },
});

/**
 * One page of `updateCards`, titles rebuilt. A dry run does every write and
 * then throws `ConvexError({dryRunResult})`, which rolls the page and its
 * scheduled calls back (`tidyAnswers.applyAnswerPage`'s pattern), so a preview
 * is the apply's own answer.
 */
export const updateCardsRunPage = internalMutation({
  args: {
    setId: v.id("selectorOptions"),
    selectorOptionId: v.id("selectorOptions"),
    cursor: v.union(v.string(), v.null()),
    pageSize: v.optional(v.number()),
    dryRun: v.boolean(),
  },
  returns: runPageValidator,
  handler: async (ctx, args): Promise<RunPage> => {
    await requireRowInSet(ctx, args.setId, args.selectorOptionId);
    const notes: UpdatePageNotes = { titles: [], walkTruncated: false };
    const page = await runUpdateCardsPage(
      ctx,
      {
        selectorOptionId: args.selectorOptionId,
        cursor: args.cursor,
        pageSize: args.pageSize,
        rebuildTitles: true,
      },
      notes,
    );
    const out: RunPage = { page, titles: notes.titles, walkTruncated: notes.walkTruncated };
    if (args.dryRun) throw new ConvexError({ dryRunResult: out });
    return out;
  },
});

/** `updateCardsRunPage`, asked again for fewer cards when it fails (NEO-992). */
async function runPageRetrying(
  ctx: ActionCtx,
  args: {
    setId: Id<"selectorOptions">;
    selectorOptionId: Id<"selectorOptions">;
    cursor: string | null;
    dryRun: boolean;
  },
): Promise<RunPage> {
  let failure: unknown;
  for (const pageSize of [undefined, ...UPDATE_CARDS_RETRY_PAGE_SIZES]) {
    try {
      return await ctx.runMutation(internal.cardFeaturesResolve.updateCardsRunPage, {
        ...args,
        ...(pageSize !== undefined ? { pageSize } : {}),
      });
    } catch (error) {
      if (error instanceof ConvexError) {
        const data = error.data as { dryRunResult?: RunPage } | string | undefined;
        if (typeof data === "object" && data?.dryRunResult) return data.dryRunResult;
        throw error;
      }
      failure = error;
    }
  }
  throw failure;
}

/** Where an `updateCards` call stopped: the row, and the page inside it. */
type RunAt = { i: number; c: string | null };
/** The call a cursor was handed out for; it continues no other. */
type RunInputs = { setId: string; rowIds: string[]; apply: boolean };

function formatRunCursor(at: RunAt, inputs: RunInputs): string {
  return JSON.stringify({ s: inputs.setId, r: inputs.rowIds.join(","), a: inputs.apply, ...at });
}

function parseRunCursor(raw: string | undefined, inputs: RunInputs): RunAt {
  if (raw === undefined) return { i: 0, c: null };
  try {
    const parsed = JSON.parse(raw) as { s?: unknown; r?: unknown; a?: unknown; i?: unknown; c?: unknown };
    if (
      parsed.s === inputs.setId &&
      parsed.r === inputs.rowIds.join(",") &&
      parsed.a === inputs.apply &&
      typeof parsed.i === "number" &&
      Number.isInteger(parsed.i) &&
      parsed.i >= 0 &&
      parsed.i < inputs.rowIds.length &&
      (parsed.c === null || typeof parsed.c === "string")
    ) {
      return { i: parsed.i, c: parsed.c };
    }
  } catch {
    // fall through
  }
  throw new ConvexError(UPDATE_CARDS_CHECKLIST_CHANGED);
}

const runRowValidator = v.object({
  rowId: v.id("selectorOptions"),
  name: v.string(),
  /** Preview: cards the run would change (a floor when `countTruncated`). */
  toChange: v.optional(v.number()),
  /** Apply: cards this call wrote. */
  updated: v.optional(v.number()),
  /** Cards already carrying every value. */
  alreadyMatched: v.number(),
  /**
   * Changed cards whose typed title stayed. Absent from a preview of a row
   * longer than the one page it runs: the number would be a part of the row's.
   */
  typedTitlesKept: v.optional(v.number()),
});
type RunRow = typeof runRowValidator.type;

const runResultValidator = v.object({
  ok: v.boolean(),
  message: v.optional(v.string()),
  /** This call wrote (`apply`); false for a preview and for a refused call. */
  applied: v.boolean(),
  /** Every named row has been through. */
  complete: v.boolean(),
  /** Pass back with the same `setId`, `rowIds` and `apply` while not complete. */
  continueCursor: v.union(v.string(), v.null()),
  /** The rows this call worked on; an apply's counts are this call's. */
  rows: v.array(runRowValidator),
  titles: v.array(titleChangeValidator),
  countTruncated: v.boolean(),
  walkTruncated: v.boolean(),
});
type RunResult = typeof runResultValidator.type;

/**
 * NEO-1016 — Update Cards over 1 to `UPDATE_CARDS_MAX_ROWS` rows of one set,
 * titles rebuilt. A preview unless `apply` is true. Call again with
 * `continueCursor` until `complete`. A refusal is `ok: false` with our own
 * sentence, never an upstream one.
 */
export const updateCards = action({
  args: {
    setId: v.id("selectorOptions"),
    rowIds: v.array(v.id("selectorOptions")),
    apply: v.optional(v.boolean()),
    cursor: v.optional(v.string()),
  },
  returns: runResultValidator,
  handler: async (ctx, args): Promise<RunResult> => {
    const userId = await requireAdmin(ctx);
    const deadline = Date.now() + UPDATE_CARDS_ACTION_BUDGET_MS;
    const apply = args.apply === true;
    const out: RunResult = {
      ok: true,
      applied: apply,
      complete: false,
      continueCursor: null,
      rows: [],
      titles: [],
      countTruncated: false,
      walkTruncated: false,
    };
    const refused = (message: string): RunResult => ({ ...out, ok: false, applied: false, message });

    const rowIds = [...new Set(args.rowIds)];
    if (rowIds.length === 0 || rowIds.length > UPDATE_CARDS_MAX_ROWS) {
      return refused(UPDATE_CARDS_ROW_COUNT);
    }
    const inputs: RunInputs = { setId: args.setId, rowIds, apply };
    let rows: Array<{ rowId: Id<"selectorOptions">; name: string }>;
    let at: RunAt;
    try {
      at = parseRunCursor(args.cursor, inputs);
      rows = await ctx.runQuery(internal.cardFeaturesResolve.updateCardsRows, {
        setId: args.setId,
        rowIds,
      });
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data === "string") return refused(error.data);
      throw error;
    }

    const takeTitles = (titles: TitleChange[]) =>
      out.titles.push(...titles.slice(0, UPDATE_CARDS_TITLE_SAMPLES - out.titles.length));
    let started = false;
    let { i, c } = at;
    for (; i < rows.length; i++, c = null) {
      const row = rows[i];
      const counts = { updated: 0, alreadyMatched: 0, typedTitlesKept: 0, pages: 0 };
      const done = () => {
        if (!apply || counts.pages === 0) return;
        out.rows.push({
          ...row,
          updated: counts.updated,
          alreadyMatched: counts.alreadyMatched,
          typedTitlesKept: counts.typedTitlesKept,
        });
      };
      try {
        do {
          // The first page of a call always runs, so every call moves on.
          if (started && Date.now() >= deadline) {
            done();
            out.continueCursor = formatRunCursor({ i, c }, inputs);
            return out;
          }
          started = true;
          const request = { setId: args.setId, selectorOptionId: row.rowId, cursor: c };
          if (apply) {
            const { page, titles, walkTruncated } = await runPageRetrying(ctx, { ...request, dryRun: false });
            counts.pages++;
            counts.updated += page.updated;
            counts.alreadyMatched += page.alreadyMatched;
            counts.typedTitlesKept += page.typedTitlesKept ?? 0;
            out.walkTruncated ||= walkTruncated;
            takeTitles(titles);
            c = page.cursor;
          } else {
            const plan: {
              cardsToChange: number;
              cardsMatching: number;
              walkTruncated: boolean;
              countTruncated: boolean;
            } = await ctx.runQuery(api.cardFeaturesResolve.updateCardsPlan, {
              selectorOptionId: row.rowId,
            });
            const { page, titles } = await runPageRetrying(ctx, { ...request, dryRun: true });
            out.rows.push({
              ...row,
              toChange: plan.cardsToChange,
              alreadyMatched: plan.cardsMatching,
              ...(page.cursor === null ? { typedTitlesKept: page.typedTitlesKept ?? 0 } : {}),
            });
            out.countTruncated ||= plan.countTruncated;
            out.walkTruncated ||= plan.walkTruncated;
            takeTitles(titles);
            c = null;
          }
        } while (c !== null);
        done();
      } catch (error) {
        done();
        const ours = error instanceof ConvexError && typeof error.data === "string";
        // Ids only: the error's own text is never logged or returned.
        console.warn(
          JSON.stringify({ msg: "card_features_resolve_run_stopped", setId: args.setId, rowId: row.rowId, userId }),
        );
        return {
          ...out,
          ok: false,
          message: ours ? (error.data as string) : updateCardsStoppedMessage(row.name),
          // Our own refusal means the cursor's place is gone; start over.
          continueCursor: ours ? null : formatRunCursor({ i, c }, inputs),
        };
      }
    }
    console.log(
      JSON.stringify({
        msg: "card_features_resolve_run",
        setId: args.setId,
        rowCount: rows.length,
        apply,
        updated: out.rows.reduce((n, r) => n + (r.updated ?? 0), 0),
        userId,
      }),
    );
    out.complete = true;
    return out;
  },
});
