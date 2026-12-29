/**
 * NEO-831 — backfill: give every stored card without one the sticker caption
 * the generator writes today (`stickerCaptionFor`, `convex/lib/stickerCaption.ts`).
 * NEO-1056 — and rebuild the stored captions the old drop order made.
 *
 * Jason, 2026-12-14: "existing cards need a one-time backfill". New cards are
 * born with a caption (`insertCardRow`, `addCustomCard`) and every Tidy Up
 * write rebuilds it (`rebuildListingText`); this reaches the cards that were
 * built before the field existed, and the ones captioned before the last name
 * and the variant levels were given up ahead of the card number, and before the
 * dropped pieces were put back where they fit (Jason, 2026-12-28, on saved
 * captions: "Rebuild, keep hand edits").
 *
 * ## What happens to a card
 *
 * Both rules read the card today through `listingInputsForStoredCard` (the
 * reading the title and the walk's rebuild use) and the same caption words.
 *
 *  - no caption: it gets the generator's caption (`filled`);
 *  - the caption the generator writes today: left as it is (`current`);
 *  - any other caption the generator made (`isGeneratedStickerCaption`), where
 *    today's differs: replaced with today's (`rebuilt`). That is exactly the old
 *    drop order's, or either rule's for the card without its print run (a run
 *    typed in the card drawer does not rebuild the stored caption);
 *  - anything else: left as it is (`kept`). A stored caption may be an
 *    operator's own words, and nothing here rewrites those. A generated caption
 *    that no longer matches either rule (the card or the caption words changed
 *    since it was written, or an earlier generator wrote it) can't be told from
 *    a typed one, so it is kept too.
 *
 * A card with no caption that the generator has no piece for at all (`empty`)
 * is left as it is.
 *
 * `clean`, `blue` and `pink` count the captions this run writes (`filled` and
 * `rebuilt`; on a dry run, would write) by the generator's grade: up to 15
 * characters, 16 to 20, over 20, and blue for a fallback caption (number and
 * name, "Dual AU", a variant level and number, or the number alone) standing in
 * because the rest didn't fit. Pink is what joins Tidy Up's walk once the
 * caption is stored, so the dry run's pink count is how many of the written
 * captions are on that walk; blue is the note on the Caption field only.
 *
 * ## Operator commands
 *
 *   # 1. dry run — reports what it would do, writes nothing
 *   npx convex run backfillStickerCaptions:run
 *
 *   # 2. arm the deployment, run, disarm
 *   npx convex env set ALLOW_STICKER_CAPTION_BACKFILL 1
 *   npx convex run backfillStickerCaptions:run '{"confirm":"BACKFILL"}'
 *   #    a run stops after ~150 s with `continueCursor`; resume with
 *   npx convex run backfillStickerCaptions:run '{"confirm":"BACKFILL","cursor":"<continueCursor>"}'
 *   #    a page that fails on the transaction read limit wrote nothing (a page
 *   #    is one transaction): re-run from the last cursor with fewer cards a
 *   #    page, e.g. 50
 *   npx convex run backfillStickerCaptions:run '{"confirm":"BACKFILL","cursor":"<continueCursor>","numItems":50}'
 *   npx convex env remove ALLOW_STICKER_CAPTION_BACKFILL
 *
 *   # 3. verify the steady state: this dry run reports filled 0 and rebuilt 0
 *   npx convex run backfillStickerCaptions:run
 *
 *   # production: the same commands with --prod
 *
 * Two independent arms, the project rule for a scripted admin write (see
 * `backfillListingDescriptions.ts`): `confirm: "BACKFILL"` per invocation, and
 * the `ALLOW_STICKER_CAPTION_BACKFILL` flag per deployment. Dry run is the
 * default. An armed invocation on an unarmed deployment is REFUSED, not
 * thrown: the action returns the dry-run report with the refusal message, and
 * the page mutation re-checks both arms itself, so calling it directly cannot
 * write either. No `--identity`: internal functions, the deploy credential is
 * the gate.
 *
 * ## What it writes, and what it never touches
 *
 * Only `stickerCaption`. Never `lastUpdated` (the caption is derived from data
 * the card already holds, so a bump across every card would read as a mass
 * edit), never the title or description, never a dealer's own caption
 * (`stickerCaptions`), and nothing in `listingOutbox`: a caption is never a
 * listing retitle.
 *
 * Idempotent: the generator is pure and deterministic, and a rebuilt caption is
 * today's, so a second run reports it `current` and writes nothing.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  captionWordsForStoredCard,
  listingInputsForStoredCard,
  newStoredCardReadCache,
  type StoredCardReadCache,
} from "./storedCardTitle";
import {
  captionLevel,
  isGeneratedStickerCaption,
  stickerCaptionResult,
  type StickerCaptionLevel,
} from "./lib/stickerCaption";

/** The string an armed run must carry. */
export const CONFIRM_TOKEN = "BACKFILL";

/** The deployment-level arm. Absent, an armed invocation is refused. */
export const ENV_FLAG = "ALLOW_STICKER_CAPTION_BACKFILL";

/** Cards per page mutation (the most `numItems` may ask for). */
export const CARDS_PER_PAGE = 200;

/** The action stops starting new pages after this long and hands back a cursor. */
export const RUN_BUDGET_MS = 150_000;

/** Sample cards reported per run. Counts are always exact. */
export const MAX_SAMPLES = 5;

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

const NOT_ARMED_MESSAGE =
  `Refused: this deployment is not armed for the sticker caption backfill. ` +
  `Set ${ENV_FLAG}=1 on it (npx convex env set ${ENV_FLAG} 1), re-run, and ` +
  `remove the flag afterwards. Nothing was written; the report below is what ` +
  `an armed run would have done.`;

const APPLIED_MESSAGE = "Applied. Re-run as a dry run to confirm the steady state.";

const DRY_RUN_MESSAGE =
  `Dry run — nothing written. Arm with ${ENV_FLAG}=1 on the deployment and ` +
  `re-run with {"confirm":"${CONFIRM_TOKEN}"} to fill missing captions and rebuild old-order ones.`;

const UNFINISHED_NOTE =
  " Stopped before the end of the table (time budget or maxPages): resume with the returned continueCursor.";

export type CaptionAction = "filled" | "rebuilt" | "current" | "kept" | "empty";

export type CaptionPlan = {
  action: CaptionAction;
  /** The stored caption a `rebuilt` card had. */
  was?: string;
  /** The card's caption after the run; written only for `filled` and `rebuilt`. */
  next: string;
  level: StickerCaptionLevel;
};

/**
 * ONE planner, shared by the dry run and the armed run, so they can only
 * differ in whether the write is applied.
 */
export async function planCaption(
  ctx: { db: QueryCtx["db"] },
  card: Doc<"cardChecklist">,
  cache: StoredCardReadCache,
): Promise<CaptionPlan> {
  const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
  const words = await captionWordsForStoredCard(ctx, card, cache);
  const generated = stickerCaptionResult(inputs, words);
  const stored = card.stickerCaption;
  // The generator's own grade, so a fallback caption counts blue.
  const today = { next: generated.caption, level: generated.level };
  if (stored === undefined) {
    return generated.caption ? { action: "filled", ...today } : { action: "empty", next: "", level: "clean" };
  }
  if (stored === generated.caption) return { action: "current", ...today };
  if (isGeneratedStickerCaption(stored, inputs, words)) return { action: "rebuilt", was: stored, ...today };
  return { action: "kept", next: stored, level: captionLevel(stored) };
}

const countsValidator = v.object({
  scanned: v.number(),
  filled: v.number(),
  rebuilt: v.number(),
  current: v.number(),
  kept: v.number(),
  empty: v.number(),
  clean: v.number(),
  blue: v.number(),
  pink: v.number(),
});
type Counts = {
  scanned: number;
  filled: number;
  rebuilt: number;
  current: number;
  kept: number;
  empty: number;
  clean: number;
  blue: number;
  pink: number;
};

const sampleValidator = v.object({
  cardId: v.id("cardChecklist"),
  /** The stored caption being replaced; absent for a card that had none. */
  oldCaption: v.optional(v.string()),
  /** The caption the generator writes (on a dry run: would write). */
  caption: v.string(),
  level: v.union(v.literal("clean"), v.literal("check"), v.literal("fix")),
});
type Sample = {
  cardId: Id<"cardChecklist">;
  oldCaption?: string;
  caption: string;
  level: StickerCaptionLevel;
};

function emptyCounts(): Counts {
  return { scanned: 0, filled: 0, rebuilt: 0, current: 0, kept: 0, empty: 0, clean: 0, blue: 0, pink: 0 };
}

const LEVEL_COUNT = { clean: "clean", check: "blue", fix: "pink" } as const;

/**
 * One page of cards in `by_selector_option_and_sort` order, so a page is
 * mostly one variant's cards and the shared cache walks its chain once.
 * Writes only when BOTH arms are present; otherwise reports.
 */
export const backfillStickerCaptionsPage = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    confirm: v.optional(v.string()),
    /** Cards to read, 1..`CARDS_PER_PAGE` (default the max). */
    numItems: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    counts: countsValidator,
    samples: v.array(sampleValidator),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const armed = args.confirm === CONFIRM_TOKEN && deploymentIsArmed();
    const requested = Number.isFinite(args.numItems) ? Math.floor(args.numItems as number) : CARDS_PER_PAGE;
    const numItems = Math.max(1, Math.min(CARDS_PER_PAGE, requested));
    const page = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option_and_sort")
      .paginate({ numItems, cursor: args.cursor });

    const cache = newStoredCardReadCache();
    const counts = emptyCounts();
    const samples: Sample[] = [];
    for (const card of page.page) {
      counts.scanned += 1;
      const plan = await planCaption(ctx, card, cache);
      counts[plan.action] += 1;
      if (plan.action !== "filled" && plan.action !== "rebuilt") continue;
      counts[LEVEL_COUNT[plan.level]] += 1;
      if (samples.length < MAX_SAMPLES) {
        samples.push({
          cardId: card._id,
          ...(plan.was !== undefined ? { oldCaption: plan.was } : {}),
          caption: plan.next,
          level: plan.level,
        });
      }
      // ONLY the caption: never `lastUpdated`, the title or the outbox (see the header).
      if (armed) await ctx.db.patch(card._id, { stickerCaption: plan.next });
    }
    return {
      armed,
      counts,
      samples,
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
    /** Up to `MAX_SAMPLES` cards the run wrote (or would write). */
    samples: v.array(sampleValidator),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const startedAt = Date.now();
    const totals = emptyCounts();
    const samples: Sample[] = [];
    let cursor: string | null = args.cursor ?? null;
    let pages = 0;
    let isDone = false;
    let armed = false;
    const maxPages =
      args.maxPages !== undefined && Number.isFinite(args.maxPages)
        ? Math.max(1, Math.floor(args.maxPages))
        : Number.POSITIVE_INFINITY;
    for (;;) {
      const page: {
        armed: boolean;
        counts: Counts;
        samples: Sample[];
        isDone: boolean;
        continueCursor: string;
      } = await ctx.runMutation(internal.backfillStickerCaptions.backfillStickerCaptionsPage, {
        cursor,
        // A refused run never hands the token on: the page is a dry run.
        ...(intendsToWrite && !refusedForFlag ? { confirm: CONFIRM_TOKEN } : {}),
        ...(args.numItems !== undefined ? { numItems: args.numItems } : {}),
      });
      pages += 1;
      armed = armed || page.armed;
      for (const key of Object.keys(totals) as Array<keyof Counts>) totals[key] += page.counts[key];
      for (const sample of page.samples) if (samples.length < MAX_SAMPLES) samples.push(sample);
      cursor = page.continueCursor;
      if (page.isDone) {
        isDone = true;
        break;
      }
      if (pages >= maxPages || Date.now() - startedAt >= RUN_BUDGET_MS) break;
    }

    // ONE audit line: counts and flags only, never card text.
    console.log(
      JSON.stringify({
        msg: "backfill_sticker_captions",
        armed,
        refusedForFlag,
        resumed: args.cursor !== undefined,
        pages,
        isDone,
        ...totals,
      }),
    );

    const base = refusedForFlag ? NOT_ARMED_MESSAGE : armed ? APPLIED_MESSAGE : DRY_RUN_MESSAGE;
    return {
      armed,
      message: isDone ? base : base + UNFINISHED_NOTE,
      pages,
      isDone,
      ...(!isDone && cursor !== null ? { continueCursor: cursor } : {}),
      counts: totals,
      samples,
    };
  },
});
