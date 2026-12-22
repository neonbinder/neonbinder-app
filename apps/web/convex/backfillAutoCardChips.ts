/**
 * NEO-923 — backfill: put on SAVED cards the chips NB now gives a new card by
 * itself (`autoCardChips`): TC for a card named after its team, STAD for a
 * stadium, and the tags a card's name still ends in ("Leo / Lina MAS" gets MAS).
 *
 * Jason, 2026-12-21: "yes lets automate what we can there and update the old
 * cards with the automation." And, asked whether the saved titles of the
 * tagged team cards should be rebuilt: "No, tag only".
 *
 * ## What it reads, and what it writes
 *
 * Each card's name is read with its trailing run of tags taken off
 * (`takeTrailingStaffCodes`, over the tags in force plus STAD), so
 * "Hawks Field STAD" ends in Field. The run's codes become chips, and the rule
 * (`autoCardChips`) adds TC / STAD. The stored name is never changed.
 *
 * ADD-ONLY and idempotent: a chip a card already holds is left where it is,
 * nothing is ever removed, and a second run reports 0.
 *
 * Writes `attributes`, and `listingDescription` through
 * `refreshedListingDescription` (an unedited description follows the chips, an
 * operator's own words stay). Never `listingTitle*`, `stickerCaption`,
 * `lastUpdated` or the listing outbox: nothing about the card changed, and the
 * saved titles are not rebuilt. A card whose players its sources still dispute
 * gets no TC / STAD (NEO-915); it is counted in `skippedDispute`.
 *
 * ## Operator commands
 *
 *   # 1. dry run, the default: counts per chip and up to 20 examples each
 *   npx convex run backfillAutoCardChips:run '{}'
 *
 *   # 2. arm the deployment, run once, disarm
 *   npx convex env set ALLOW_AUTO_CARD_CHIPS_BACKFILL 1
 *   npx convex run backfillAutoCardChips:run '{"confirm":"BACKFILL"}'
 *   #    a run stops after ~150 s with `continueCursor`; resume with
 *   npx convex run backfillAutoCardChips:run '{"confirm":"BACKFILL","cursor":"<continueCursor>"}'
 *   npx convex env remove ALLOW_AUTO_CARD_CHIPS_BACKFILL
 *
 *   # 3. verify the steady state: this dry run reports 0 cards to change
 *   npx convex run backfillAutoCardChips:run '{}'
 *
 * Two independent arms, the project rule for a scripted admin write:
 * `confirm: "BACKFILL"` per invocation, and the env flag per deployment. The
 * page mutation re-checks both itself, so calling it directly cannot write.
 * No `--identity`: internal functions, the deploy credential is the gate.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { refreshedListingDescription } from "./cardDescriptionRefresh";
import {
  autoChipsOfCard,
  newTeamFormsCache,
  playersAreDisputed,
  withAddedChips,
} from "./cardAutoChips";
import { loadNameTags } from "./lib/attributeTagStore";
import { newStoredCardReadCache } from "./storedCardTitle";
import { takeTrailingStaffCodes } from "../lib/cards/staff-code-tokens";

/** The string an armed run must carry. */
export const CONFIRM_TOKEN = "BACKFILL";

/** The deployment-level arm. Absent, an armed invocation is refused. */
export const ENV_FLAG = "ALLOW_AUTO_CARD_CHIPS_BACKFILL";

/** Cards per page mutation (the most `numItems` may ask for). */
export const CARDS_PER_PAGE = 200;

/** The action stops starting new pages after this long and hands back a cursor. */
export const RUN_BUDGET_MS = 150_000;

/** Examples reported per chip. Counts are always exact. */
export const MAX_EXAMPLES_PER_CHIP = 20;

/** The stadium tag a name's end may hold, read whether or not the Tags list holds it. */
const STADIUM_TAG = "STAD";

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

const NOT_ARMED_MESSAGE =
  `Refused: this deployment is not armed for the auto-chip backfill. ` +
  `Set ${ENV_FLAG}=1 on it (npx convex env set ${ENV_FLAG} 1), re-run, and ` +
  `remove the flag afterwards. Nothing was written; the report below is what ` +
  `an armed run would have done.`;

const APPLIED_MESSAGE = "Applied. Re-run as a dry run to confirm the steady state.";

const DRY_RUN_MESSAGE =
  `Dry run — nothing written. Arm with ${ENV_FLAG}=1 on the deployment and ` +
  `re-run with {"confirm":"${CONFIRM_TOKEN}"} to add the chips.`;

const UNFINISHED_NOTE =
  " Stopped before the end of the table (time budget or maxPages): resume with the returned continueCursor.";

const chipCountValidator = v.object({ chip: v.string(), cards: v.number() });
type ChipCount = { chip: string; cards: number };

const exampleValidator = v.object({
  chip: v.string(),
  cardId: v.id("cardChecklist"),
  cardName: v.string(),
});
type Example = { chip: string; cardId: Id<"cardChecklist">; cardName: string };

const countsValidator = v.object({
  scanned: v.number(),
  /** Cards that gain at least one chip. */
  changed: v.number(),
  /** Cards whose description was rebuilt to name the new chips. */
  descriptionsRefreshed: v.number(),
  /** Cards the rule would tag, left alone because their players are still in dispute. */
  skippedDispute: v.number(),
});
type Counts = {
  scanned: number;
  changed: number;
  descriptionsRefreshed: number;
  skippedDispute: number;
};

function emptyCounts(): Counts {
  return { scanned: 0, changed: 0, descriptionsRefreshed: 0, skippedDispute: 0 };
}

/**
 * One page of cards in `by_selector_option_and_sort` order. Writes only when
 * BOTH arms are present; otherwise reports.
 */
export const backfillAutoCardChipsPage = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    confirm: v.optional(v.string()),
    /** Cards to read, 1..`CARDS_PER_PAGE` (default the max). */
    numItems: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    counts: countsValidator,
    chips: v.array(chipCountValidator),
    examples: v.array(exampleValidator),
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

    // The tags in force, read once for the page, plus the stadium tag.
    const nameTags = new Set([...(await loadNameTags(ctx)), STADIUM_TAG]);
    const teams = newTeamFormsCache();
    const cache = newStoredCardReadCache();
    const counts = emptyCounts();
    const tally = new Map<string, number>();
    const examples: Example[] = [];
    const exampleCount = new Map<string, number>();
    for (const card of page.page) {
      counts.scanned += 1;
      const disputed = playersAreDisputed(card.sourceDisagreements);
      const input = {
        cardName: card.cardName,
        linkedPlayerCount: card.playerIds?.length ?? 0,
        pendingPlayerNames: card.pendingPlayerNames,
        teamOnCardIds: card.teamOnCardIds,
        pendingTeamNames: card.pendingTeamNames,
        nameTags,
      };
      const earned = await autoChipsOfCard(ctx, { ...input, playersInDispute: disputed }, teams);
      if (disputed && (await autoChipsOfCard(ctx, input, teams)).length > 0) {
        counts.skippedDispute += 1;
      }
      const codes = takeTrailingStaffCodes(card.cardName, nameTags).codes;
      const wanted = [...earned, ...codes];
      const next = withAddedChips(card.attributes, wanted);
      if (!next) continue;
      const added = next.slice(card.attributes?.length ?? 0);
      counts.changed += 1;
      for (const chip of added) {
        tally.set(chip, (tally.get(chip) ?? 0) + 1);
        const seen = exampleCount.get(chip) ?? 0;
        if (seen < MAX_EXAMPLES_PER_CHIP) {
          exampleCount.set(chip, seen + 1);
          examples.push({ chip, cardId: card._id, cardName: card.cardName });
        }
      }
      const listingDescription = await refreshedListingDescription(
        ctx,
        card,
        { attributes: next },
        cache,
      );
      if (listingDescription !== undefined) counts.descriptionsRefreshed += 1;
      if (armed) {
        // ONLY the chips and the description that names them: never
        // `lastUpdated`, `listingTitle*` or the outbox (see the header).
        await ctx.db.patch(card._id, {
          attributes: next,
          ...(listingDescription !== undefined ? { listingDescription } : {}),
        });
      }
    }
    return {
      armed,
      counts,
      chips: [...tally].map(([chip, cards]) => ({ chip, cards })),
      examples,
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
    /** Cards per chip added (or that would be). */
    chips: v.array(chipCountValidator),
    /** Up to `MAX_EXAMPLES_PER_CHIP` cards per chip. */
    examples: v.array(exampleValidator),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const startedAt = Date.now();
    const totals = emptyCounts();
    const chipTotals = new Map<string, number>();
    const examples: Example[] = [];
    const exampleCount = new Map<string, number>();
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
        chips: ChipCount[];
        examples: Example[];
        isDone: boolean;
        continueCursor: string;
      } = await ctx.runMutation(internal.backfillAutoCardChips.backfillAutoCardChipsPage, {
        cursor,
        // A refused run never hands the token on: the page is a dry run.
        ...(intendsToWrite && !refusedForFlag ? { confirm: CONFIRM_TOKEN } : {}),
        ...(args.numItems !== undefined ? { numItems: args.numItems } : {}),
      });
      pages += 1;
      armed = armed || page.armed;
      for (const key of Object.keys(totals) as Array<keyof Counts>) totals[key] += page.counts[key];
      for (const { chip, cards } of page.chips) chipTotals.set(chip, (chipTotals.get(chip) ?? 0) + cards);
      for (const example of page.examples) {
        const seen = exampleCount.get(example.chip) ?? 0;
        if (seen >= MAX_EXAMPLES_PER_CHIP) continue;
        exampleCount.set(example.chip, seen + 1);
        examples.push(example);
      }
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
        msg: "backfill_auto_card_chips",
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
      chips: [...chipTotals].map(([chip, cards]) => ({ chip, cards })),
      examples,
    };
  },
});
