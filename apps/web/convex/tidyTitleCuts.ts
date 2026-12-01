/**
 * NEO-711 — why a cut-short card is waiting in Tidy Up, and which of the
 * walk's two toggles would let it go.
 *
 * A card's `listingTitleTruncated` flag is stored; the row does not say WHICH
 * cut left something out. The walk asks this query, once, for the cards whose
 * attention carries the blue "cut short" item, and holds the answer in memory
 * while it is open ("Drop Team when necessary" / "Drop Number when
 * necessary"). Nothing is stored and no title is rewritten.
 *
 * Read once on demand (`useConvex().query`), never subscribed (NEO-392): a
 * call reads up to `MAX_TITLE_CUT_REASON_CARDS` cards and their inputs.
 *
 * A card is answered only when its stored title is the one the generator
 * writes today and the generator's own flag is set. A hand-typed title, a title
 * written under an older cut order, or a stale flag gets no answer, and so is
 * never released (plan D5).
 */

import { ConvexError, v } from "convex/values";
import { query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { assessListingTitle, type AssessListingTitleOptions } from "./features/generateListing";
import { generatedTitleTruncatedFlag } from "./features/listingInputs";
import { LISTING_TITLE_MAX } from "./features/listingLimits";
import { newStoredCardReadCache, titleForStoredCard } from "./storedCardTitle";

/** Card ids one call may ask about: the walk asks in chunks of this size. */
export const MAX_TITLE_CUT_REASON_CARDS = 100;

type Quiet = NonNullable<AssessListingTitleOptions["quiet"]>;

export const titleCutReasonValidator = v.object({
  cardId: v.id("cardChecklist"),
  /** The title the answer was judged against; the walk drops a stale answer. */
  title: v.string(),
  /** The Tidy Up cut steps still out of the title (14 team, 15 number, ...). */
  steps: v.array(v.number()),
  /** Whether the card stops waiting with that step quiet: team, number, or both. */
  releasedBy: v.object({ team: v.boolean(), number: v.boolean(), both: v.boolean() }),
});

export const titleCutReasons = query({
  args: { cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(titleCutReasonValidator),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    if (args.cardIds.length > MAX_TITLE_CUT_REASON_CARDS) {
      throw new ConvexError(
        `Ask about at most ${MAX_TITLE_CUT_REASON_CARDS} cards at a time.`,
      );
    }
    const cache = newStoredCardReadCache();
    const seen = new Set<Id<"cardChecklist">>();
    const out: Array<{
      cardId: Id<"cardChecklist">;
      title: string;
      steps: number[];
      releasedBy: { team: boolean; number: boolean; both: boolean };
    }> = [];
    for (const cardId of args.cardIds) {
      if (seen.has(cardId)) continue;
      seen.add(cardId);
      const card = await ctx.db.get(cardId);
      if (!card || card.listingTitleTruncated !== true) continue;
      if (card.listingTitle.length > LISTING_TITLE_MAX) continue;
      const stored = await titleForStoredCard(ctx, card, cache);
      if (stored.title !== card.listingTitle) continue;
      // `stored` is the plain (nothing quiet) assessment of those inputs.
      if (generatedTitleTruncatedFlag(stored) !== true) continue;
      const releasedWith = (quiet: Quiet) =>
        generatedTitleTruncatedFlag(assessListingTitle(stored.inputs, { quiet })) === undefined;
      out.push({
        cardId,
        title: card.listingTitle,
        steps: [...stored.tidyUpSteps],
        releasedBy: {
          team: releasedWith({ team: true }),
          number: releasedWith({ number: true }),
          both: releasedWith({ team: true, number: true }),
        },
      });
    }
    return out;
  },
});
