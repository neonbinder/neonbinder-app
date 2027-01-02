/**
 * NEO-906 — what a built leaf's cards need from a person, counted on the
 * server so the web's Set Up rows and the native clients read one answer
 * (NEO-884: the rule runs in `convex/`, the client only displays it).
 *
 * `leafAttention` reads exactly the cards `getCardChecklist` reads for the leaf
 * (its home cards, then the guests cross-listed in: `loadLeafChecklistCards`)
 * and counts them with the rules the web already ran in
 * `LeafAttentionProbe` / `TidyRunCountProbe`: `deriveCardAttention`,
 * `blocksParallelBuild`, `isAwaitingTeamLookup`, `cardWaitsOnSettle` and
 * `walkOrder`. Nothing new is decided here and nothing is stored.
 *
 * `live: true` also reads what the Tidy Up walk reads live: the leaf row's
 * Print run and Drop Team / Drop Number settings, the card-tag vocabulary
 * (`loadTagMap`) and the career gaps of the leaf's single-player cards
 * (`careerGapPairs`, the same sort and 1,024 cut as `useLeafCareerGaps`,
 * answered by `careerGapsOf`, the body of the `careerGaps` query the walk
 * subscribes to). Without it the counts read no live data, as the Set Up row's
 * Tidy Up count always has.
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { careerGapsOf } from "./careerCoverage";
import { loadLeafChecklistCards } from "./selectorOptions";
import {
  blocksParallelBuild,
  deriveCardAttention,
  isAwaitingTeamLookup,
  titleDropsOf,
  type AttentionLevel,
} from "./features/cardAttention";
import { leafDefaultPrintRun } from "./features/cardAttentionLive";
import { careerGapPairs, careerGapsByCardFrom } from "./lib/careerGapPairs";
import { cardWaitsOnSettle } from "./lib/settleWaiting";
import { walkOrder, type CareerGapsByCard } from "./lib/tidyWalkOrder";
import { loadTagMap } from "./lib/attributeTagStore";
import { namesAwaitingLookupKeys } from "./lib/tidyQuestions";

/**
 * Most per-card projections one `leafAttention({cards: true})` call returns. A
 * leaf with more cards needing a person than this is refused, never cut short,
 * so a short list can never read as "the rest is fine".
 */
export const LEAF_ATTENTION_MAX_CARDS = 4000;

/** One card that needs a person, in walk order. */
export type LeafAttentionCard = {
  cardId: Id<"cardChecklist">;
  level: Exclude<AttentionLevel, "none">;
  /** The attention items' kinds, each once, in the order the rule raised them. */
  kinds: string[];
  /** The card's automatic team lookup has finished (`walkOrder`'s `ready`). */
  ready: boolean;
};

export type LeafAttentionResult = {
  /** Every card the leaf lists (home and guest), as `getCardChecklist` returns. */
  total: number;
  /** Cards `deriveCardAttention` calls pink. */
  fix: number;
  /** Cards it calls blue (and no pink). */
  check: number;
  /** Cards the Tidy Up walk opens (`walkOrder(...).length`: pink and blue). */
  walk: number;
  /** Some card holds the parallels back (`blocksParallelBuild`). */
  blocking: boolean;
  /** Cards still waiting on the automatic team lookup (`isAwaitingTeamLookup`). */
  awaitingTeamLookup: number;
  /** Cards the server can settle (`cardWaitsOnSettle`). */
  settleWaiting: number;
  /** NEO-1147: distinct names on the cards still waiting on the team lookup (`setWorklist`'s count). */
  namesAwaitingLookup: number;
  cards?: LeafAttentionCard[];
};

/**
 * The counts for one leaf. `live` reads the walk's live inputs (see the file
 * note); `withCards` adds the per-card projection of the walk's cards.
 *
 * With `live`, `fix`, `check` and `walk` all come from the live reading, so
 * `fix + check === walk`. Without it they are `LeafAttentionProbe`'s: pink
 * counted from the rows alone. `blocking` is always the row-only rule
 * (`blocksParallelBuild` takes no live input).
 */
export async function leafAttentionOf(
  ctx: QueryCtx,
  leafId: Id<"selectorOptions">,
  opts: { live: boolean; withCards?: boolean },
): Promise<LeafAttentionResult> {
  const cards = await loadLeafChecklistCards(ctx, leafId);

  let gapsByCard: CareerGapsByCard | undefined;
  let leaf: Parameters<typeof walkOrder>[3];
  if (opts.live) {
    // `TidyRunCountProbe`'s arguments, read here instead of by three subscriptions.
    const row = await ctx.db.get(leafId);
    const printRun = leafDefaultPrintRun(row?.features);
    const drops = row ? titleDropsOf(row.metadata) : undefined;
    const knownTags = await loadTagMap(ctx);
    const pairs = careerGapPairs(cards);
    const held = pairs.length > 0 ? await careerGapsOf(ctx, pairs) : [];
    gapsByCard = held.length > 0 ? careerGapsByCardFrom(cards, held) : undefined;
    leaf = { leafId: leafId as string, printRun, titleDrops: drops, knownTags };
  }
  const entries = walkOrder(cards, gapsByCard, undefined, leaf);

  const levels: AttentionLevel[] = opts.live
    ? entries.map((e) => e.attention.level)
    : cards.map((c) => deriveCardAttention(c).level);

  const result: LeafAttentionResult = {
    total: cards.length,
    fix: levels.filter((level) => level === "fix").length,
    check: levels.filter((level) => level === "check").length,
    walk: entries.length,
    blocking: cards.some((c) => blocksParallelBuild(c)),
    awaitingTeamLookup: cards.filter((c) => isAwaitingTeamLookup(c)).length,
    settleWaiting: cards.filter(cardWaitsOnSettle).length,
    namesAwaitingLookup: namesAwaitingLookupKeys(
      cards.map((c) => ({
        awaitingTeamLookup: isAwaitingTeamLookup(c),
        pendingPlayerNames: c.pendingPlayerNames,
      })),
    ).size,
  };
  if (opts.withCards) {
    if (entries.length > LEAF_ATTENTION_MAX_CARDS) {
      throw new Error(
        `leafAttention: ${entries.length} cards need attention, over the ${LEAF_ATTENTION_MAX_CARDS}-card limit`,
      );
    }
    result.cards = entries.map((e) => ({
      cardId: e.row._id,
      level: e.attention.level as Exclude<AttentionLevel, "none">,
      kinds: [...new Set(e.attention.items.map((item) => item.kind as string))],
      ready: e.ready,
    }));
  }
  return result;
}

/**
 * Admin read: one leaf's attention counts (`leafAttentionOf`). Subscribable:
 * a card write re-runs it, which is what the Set Up row's count wants; with
 * `live` a player or team change does too.
 */
export const leafAttention = query({
  args: {
    leafId: v.id("selectorOptions"),
    live: v.optional(v.boolean()),
    cards: v.optional(v.boolean()),
  },
  returns: v.object({
    total: v.number(),
    fix: v.number(),
    check: v.number(),
    walk: v.number(),
    blocking: v.boolean(),
    awaitingTeamLookup: v.number(),
    settleWaiting: v.number(),
    namesAwaitingLookup: v.number(),
    cards: v.optional(
      v.array(
        v.object({
          cardId: v.id("cardChecklist"),
          level: v.union(v.literal("fix"), v.literal("check")),
          kinds: v.array(v.string()),
          ready: v.boolean(),
        }),
      ),
    ),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await leafAttentionOf(ctx, args.leafId, {
      live: args.live === true,
      withCards: args.cards === true,
    });
  },
});
