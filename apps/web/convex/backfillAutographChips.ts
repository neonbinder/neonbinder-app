/**
 * NEO-978 — repair: put the AU chip on SAVED cards that hold a known autograph
 * type (On Card, Sticker/Label) without it.
 *
 * A known type always means the card is signed (`lib/autographRule.ts`). Cards
 * saved before that rule could hold the type alone, when a row's Autographed
 * reached them and nothing added the chip: they read as unsigned everywhere, and
 * their titles say no AUTO. Every such card is wrong, so there is no review step.
 *
 * ## What it writes
 *
 * On those cards only: `attributes` gains AU; a title and caption still the
 * builder's own are rebuilt (`refreshGeneratedTitle`); an unedited description
 * follows (`refreshedListingDescription`); and the card is queued for every
 * platform its owners list on. A title or description somebody typed stays, and
 * a kept title with no AUTO in it is reported. Teams, players, print runs and
 * `lastUpdated` are never touched.
 *
 * A card with AU and no type is never touched either: it waits for an answer.
 * Those are counted in `signedNoType`.
 *
 * ADD-ONLY and idempotent: a repaired card no longer matches, so a second run,
 * or one resumed from an older cursor, changes nothing.
 *
 * ## Operator commands
 *
 *   # 1. dry run, the default: cards and sets affected, by set
 *   npx convex run backfillAutographChips:run '{}'
 *
 *   # 2. arm the deployment, run, disarm
 *   npx convex env set ALLOW_AUTOGRAPH_CHIPS_BACKFILL 1
 *   npx convex run backfillAutographChips:run '{"confirm":"BACKFILL"}'
 *   #    a run stops after ~150 s with `continueCursor`; resume with
 *   npx convex run backfillAutographChips:run '{"confirm":"BACKFILL","cursor":"<continueCursor>"}'
 *   npx convex env remove ALLOW_AUTOGRAPH_CHIPS_BACKFILL
 *
 *   # 3. recount: this dry run reports 0 cards to change
 *   npx convex run backfillAutographChips:run '{}'
 *
 * Two independent arms, the project rule for a scripted admin write:
 * `confirm: "BACKFILL"` per invocation, and the env flag per deployment. The
 * page mutation re-checks both itself, so calling it directly cannot write.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { refreshedListingDescription } from "./cardDescriptionRefresh";
import { autographChipMissing, autographTypeMissing, withAutographChip } from "./lib/autographRule";
import { findSetForSelectorOption } from "./lib/selectorAncestry";
import { queueCardEverywhereLater } from "./listingTitleRequeue";
import { newStoredCardReadCache } from "./storedCardTitle";
import { refreshGeneratedTitle } from "./tidyListingText";

/** The string an armed run must carry. */
export const CONFIRM_TOKEN = "BACKFILL";

/** The deployment-level arm. Absent, an armed invocation is refused. */
export const ENV_FLAG = "ALLOW_AUTOGRAPH_CHIPS_BACKFILL";

/** Cards one page READS (the most `numItems` may ask for). */
export const CARDS_PER_PAGE = 50;

/** The action stops starting new pages after this long and hands back a cursor. */
export const RUN_BUDGET_MS = 150_000;

/** Kept titles without AUTO named in the report. The count is always exact. */
export const MAX_KEPT_TITLES = 50;

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

const NOT_ARMED_MESSAGE =
  `Refused: this deployment is not armed for the autograph repair. ` +
  `Set ${ENV_FLAG}=1 on it (npx convex env set ${ENV_FLAG} 1), re-run, and ` +
  `remove the flag afterwards. Nothing was written; the report below is what ` +
  `an armed run would have done.`;
const APPLIED_MESSAGE = "Applied. Re-run as a dry run: it should report 0 cards to change.";
const DRY_RUN_MESSAGE =
  `Dry run, nothing written. Arm with ${ENV_FLAG}=1 on the deployment and ` +
  `re-run with {"confirm":"${CONFIRM_TOKEN}"} to repair the cards.`;
const UNFINISHED_NOTE =
  " Stopped before the end of the table (time budget, maxPages or an error): resume with the returned continueCursor.";

const countsValidator = v.object({
  scanned: v.number(),
  /** Cards with a known type and no AU: the ones repaired. */
  changed: v.number(),
  titlesRebuilt: v.number(),
  /** Repaired cards whose title was left as it is and does not say AUTO. */
  keptTitlesWithoutAuto: v.number(),
  descriptionsRefreshed: v.number(),
  /** Cards handed to the listing queue, for every owner who lists them (an armed run only). */
  queued: v.number(),
  /** Cards with AU and no known type: untouched, waiting for an answer. */
  signedNoType: v.number(),
});
type Counts = typeof countsValidator.type;

const setCountValidator = v.object({
  setId: v.union(v.id("selectorOptions"), v.null()),
  name: v.string(),
  cards: v.number(),
});
type SetCount = typeof setCountValidator.type;

const keptTitleValidator = v.object({ cardId: v.id("cardChecklist"), title: v.string() });
type KeptTitle = typeof keptTitleValidator.type;

function emptyCounts(): Counts {
  return {
    scanned: 0,
    changed: 0,
    titlesRebuilt: 0,
    keptTitlesWithoutAuto: 0,
    descriptionsRefreshed: 0,
    queued: 0,
    signedNoType: 0,
  };
}

/** A title that already tells a buyer the card is signed. */
const SAYS_AUTO = /\bauto(s|graph(s|ed)?)?\b/i;

/**
 * One page of cards in `by_selector_option_and_sort` order. Writes only when
 * BOTH arms are present; otherwise reports.
 */
export const backfillAutographChipsPage = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    confirm: v.optional(v.string()),
    /** Cards to read, 1..`CARDS_PER_PAGE` (default the max). */
    numItems: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    counts: countsValidator,
    sets: v.array(setCountValidator),
    keptTitles: v.array(keptTitleValidator),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const armed = args.confirm === CONFIRM_TOKEN && deploymentIsArmed();
    const requested = Number.isFinite(args.numItems) ? Math.floor(args.numItems as number) : CARDS_PER_PAGE;
    const page = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option_and_sort")
      .paginate({ numItems: Math.max(1, Math.min(CARDS_PER_PAGE, requested)), cursor: args.cursor });

    const cache = newStoredCardReadCache();
    const counts = emptyCounts();
    const keptTitles: KeptTitle[] = [];
    const cardsByLeaf = new Map<Id<"selectorOptions">, number>();
    for (const card of page.page) {
      counts.scanned += 1;
      if (autographTypeMissing(card)) counts.signedNoType += 1;
      if (!autographChipMissing(card)) continue;
      counts.changed += 1;
      cardsByLeaf.set(card.selectorOptionId, (cardsByLeaf.get(card.selectorOptionId) ?? 0) + 1);

      const patch: Partial<Doc<"cardChecklist">> = {
        attributes: withAutographChip(card.attributes, card.features?.autographed),
      };
      const listingDescription = await refreshedListingDescription(ctx, card, patch, cache);
      if (listingDescription !== undefined) {
        patch.listingDescription = listingDescription;
        counts.descriptionsRefreshed += 1;
      }
      const { titleChanged } = await refreshGeneratedTitle(ctx, card, patch, cache);
      if (titleChanged) counts.titlesRebuilt += 1;
      else if (!SAYS_AUTO.test(card.listingTitle)) {
        counts.keptTitlesWithoutAuto += 1;
        keptTitles.push({ cardId: card._id, title: card.listingTitle });
      }
      if (armed) {
        await ctx.db.patch(card._id, patch);
        await queueCardEverywhereLater(ctx, card._id);
        counts.queued += 1;
      }
    }

    const sets = new Map<string, SetCount>();
    for (const [leafId, cards] of cardsByLeaf) {
      const setId = (await findSetForSelectorOption(ctx, leafId)) ?? null;
      const set = setId ? await ctx.db.get(setId) : null;
      const row = sets.get(setId ?? "") ?? { setId, name: set?.value ?? "(no set above it)", cards: 0 };
      row.cards += cards;
      sets.set(setId ?? "", row);
    }
    return {
      armed,
      counts,
      sets: [...sets.values()],
      keptTitles,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

export const run = internalAction({
  args: {
    /** `"BACKFILL"` states the intent to write; anything else is a dry run. */
    confirm: v.optional(v.string()),
    /** A previous run's `continueCursor`; absent starts at the first card. */
    cursor: v.optional(v.string()),
    /** Cards per page, 1..`CARDS_PER_PAGE`. */
    numItems: v.optional(v.number()),
    /** Stop after this many pages (and hand back the cursor); default no cap but the time budget. */
    maxPages: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    message: v.string(),
    pages: v.number(),
    isDone: v.boolean(),
    continueCursor: v.optional(v.string()),
    counts: countsValidator,
    /** Every affected set, most cards first. */
    sets: v.array(setCountValidator),
    /** Up to `MAX_KEPT_TITLES` titles left alone that do not say AUTO. */
    keptTitles: v.array(keptTitleValidator),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const startedAt = Date.now();
    const totals = emptyCounts();
    const sets = new Map<string, SetCount>();
    const keptTitles: KeptTitle[] = [];
    let cursor: string | null = args.cursor ?? null;
    let pages = 0;
    let isDone = false;
    let armed = false;
    let failure: string | null = null;
    const maxPages =
      args.maxPages !== undefined && Number.isFinite(args.maxPages)
        ? Math.max(1, Math.floor(args.maxPages))
        : Number.POSITIVE_INFINITY;
    for (;;) {
      const page: {
        armed: boolean;
        counts: Counts;
        sets: SetCount[];
        keptTitles: KeptTitle[];
        isDone: boolean;
        continueCursor: string;
      } | null = await ctx
        .runMutation(internal.backfillAutographChips.backfillAutographChipsPage, {
          cursor,
          // A refused run never hands the token on: the page is a dry run.
          ...(intendsToWrite && !refusedForFlag ? { confirm: CONFIRM_TOKEN } : {}),
          ...(args.numItems !== undefined ? { numItems: args.numItems } : {}),
        })
        .catch((error: unknown) => {
          // The pages before this one are already saved: report them and the cursor to resume from.
          if (pages === 0) throw error;
          failure = error instanceof Error ? error.message : String(error);
          return null;
        });
      if (page === null) break;
      pages += 1;
      armed = armed || page.armed;
      for (const key of Object.keys(totals) as Array<keyof Counts>) totals[key] += page.counts[key];
      for (const set of page.sets) {
        const known = sets.get(set.setId ?? "");
        if (known) known.cards += set.cards;
        else sets.set(set.setId ?? "", { ...set });
      }
      keptTitles.push(...page.keptTitles.slice(0, MAX_KEPT_TITLES - keptTitles.length));
      cursor = page.continueCursor;
      if (page.isDone) {
        isDone = true;
        break;
      }
      if (pages >= maxPages || Date.now() - startedAt >= RUN_BUDGET_MS) break;
    }

    // ONE audit line: counts and flags only, never card or set text.
    console.log(
      JSON.stringify({
        msg: "backfill_autograph_chips",
        armed,
        refusedForFlag,
        resumed: args.cursor !== undefined,
        pages,
        isDone,
        failed: failure !== null,
        sets: sets.size,
        ...totals,
      }),
    );

    const base = refusedForFlag ? NOT_ARMED_MESSAGE : armed ? APPLIED_MESSAGE : DRY_RUN_MESSAGE;
    return {
      armed,
      message: failure !== null ? `Stopped on an error: ${failure}.${UNFINISHED_NOTE}` : isDone ? base : base + UNFINISHED_NOTE,
      pages,
      isDone,
      ...(!isDone && cursor !== null ? { continueCursor: cursor } : {}),
      counts: totals,
      sets: [...sets.values()].sort((a, b) => b.cards - a.cards),
      keptTitles,
    };
  },
});
