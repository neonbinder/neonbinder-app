/**
 * NEO-645 T3 — "“It Takes Two CPC”, Lindor as a cameo" on the Sources disagree
 * tile.
 *
 * A players disagreement of two single names where one side is exactly one NB
 * player and the other is not a player at all is usually a card that PICTURES
 * the player and is NAMED for something else: BSC says "It Takes Two CPC", the
 * checklist says "Francisco Lindor". One button settles it:
 *
 *   1. the card's name becomes the non-player side's name, through the pick
 *      path every "Use ..." button takes (`tidyPickSource.applyPickToCard`), so
 *      it behaves exactly like "Use “It Takes Two CPC”";
 *   2. the player is added to "Also on this card" (NEO-528), through the
 *      cameo writer;
 *   3. the disagreement is settled (the pick removes its entry from the card);
 *   4. the card's own player stays empty, and the picked name is answered "not
 *      a player" on THIS card in the same call (`tidyNames.applyAnswer`, the
 *      answer the Player tile's own button gives), so nothing is left to ask:
 *      the card has its cameo, no main player and no stop from this tile;
 *   5. the title and description are rebuilt (T4), with the cameo in them.
 *
 * `cameoOfferFor` is the one reading of "when does the button show": the
 * client shows it from `cardContext.cameoOffer` and the mutation re-reads it,
 * so a stale tab can never write what the server would not offer.
 *
 * "Exactly one NB player" for THIS offer is the player's own PRIMARY name:
 * exactly ONE player answers to the name and its own name is the name (an
 * alias-only or tied match offers nothing). The pick itself (`resolveName` in
 * `tidyPickSource`) links a lone alias match too (NEO-680); the cameo offer
 * keeps its own-name-only rule.
 * "Not a player" is the strict reading: a name nobody answers to (no primary,
 * sport or alias match). A name that might be a player
 * (an alias match, a tie, an unanswered lookup that found one) offers nothing.
 * A name that is a near spelling of the player's own (`nearSpellingDistance`)
 * is the same person misspelled,
 * never a title, and offers nothing either.
 */

import { ConvexError, v } from "convex/values";
import { internalQuery, mutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { findSportForSelectorOption } from "./cardChecklist";
import { sameNamePlayers } from "./players";
import { applyPickToCard, entryFor } from "./tidyPickSource";
import { applyAnswer } from "./tidyNames";
import { newNameWriteCache } from "./tidyCardWrites";
import { addCardCameo, cameoIdsOf } from "./cardSecondaryPlayers";
import { playerSurname } from "../lib/players/surname";
import { nearSpellingDistance } from "../lib/players/near-spelling";
import { normalizeEntityName } from "../lib/entities/normalize-name";

type Card = Doc<"cardChecklist">;
type ReadCtx = Pick<QueryCtx, "db"> | Pick<MutationCtx, "db">;

/** What the shortcut would do, as the tile words it. */
export const cameoOfferValidator = v.object({
  /** The NB player the card would carry as a cameo. */
  playerId: v.id("players"),
  /** The player's surname as NB stores it (the whole name for one word). */
  surname: v.string(),
  /** The non-player side's name: the card's name once picked. */
  name: v.string(),
});

export type CameoOffer = {
  playerId: Id<"players">;
  surname: string;
  name: string;
};

type Side = { kind: "player"; playerId: Id<"players"> } | { kind: "none" } | { kind: "unclear" };

/** What one printed name is, by the pick path's own rules. */
async function sideOf(ctx: ReadCtx, sportId: Id<"selectorOptions">, name: string): Promise<Side> {
  const key = normalizeEntityName(name);
  const same = await sameNamePlayers(ctx as MutationCtx, key, sportId);
  if (same.length === 0) return { kind: "none" };
  if (same.length === 1 && same[0].nameNormalized === key) {
    return { kind: "player", playerId: same[0]._id };
  }
  return { kind: "unclear" };
}

/**
 * The rule itself, on the disagreement's values: exactly two values of one
 * name each, exactly one of which is exactly one NB player and the other is
 * not a player, that player not already one of `own` (the card's player and
 * cameo ids), and the other name not a near spelling of the player's own.
 *
 * ONE reading, two callers: `cameoOfferFor` (a stored card's Tidy Up
 * disagreement) and `cameoShapedForSet` (NEO-736: a card still in Match Cards,
 * which has no stored disagreement yet, so Match Cards shows no name pills for
 * it and Tidy Up gets it).
 */
export async function cameoOfferForValues(
  ctx: ReadCtx,
  sportId: Id<"selectorOptions">,
  values: ReadonlyArray<ReadonlyArray<string>>,
  own: ReadonlySet<string>,
): Promise<CameoOffer | null> {
  if (values.length !== 2 || values.some((value) => value.length !== 1)) return null;
  const [a, b] = [values[0][0], values[1][0]];
  if (normalizeEntityName(a) === normalizeEntityName(b)) return null;
  const sideA = await sideOf(ctx, sportId, a);
  const sideB = await sideOf(ctx, sportId, b);
  let playerId: Id<"players">;
  let name: string;
  if (sideA.kind === "player" && sideB.kind === "none") {
    playerId = sideA.playerId;
    name = b;
  } else if (sideB.kind === "player" && sideA.kind === "none") {
    playerId = sideB.playerId;
    name = a;
  } else {
    return null;
  }
  if (own.has(String(playerId))) return null;
  const player = await ctx.db.get(playerId);
  if (!player) return null;
  // A near spelling of the player's own name is the same person misspelled
  // ("Jackson Merril" against "Jackson Merrill"), not a title to name the card for.
  if (nearSpellingDistance(name, player.name) !== null) return null;
  return { playerId, surname: playerSurname(player.name), name };
}

/**
 * The offer for `card`, or null: the card has an unsettled-or-settled players
 * disagreement of exactly two single-name values, exactly one of which is
 * exactly one NB player and the other is not a player, and that player is not
 * already the card's own player or a cameo.
 */
export async function cameoOfferFor(ctx: ReadCtx, card: Card): Promise<CameoOffer | null> {
  const found = entryFor(card, "players");
  if (!found) return null;
  const own = new Set<string>([
    ...(card.playerIds ?? []).map(String),
    ...(card.playerLinks ?? []).map((l) => String(l.playerId)),
    ...cameoIdsOf(card).map(String),
  ]);
  return cameoOfferForValues(
    ctx,
    card.sportId,
    found.entry.values.map((o) => o.value),
    own,
  );
}

/**
 * NEO-736 — which of these players disagreements (the two single-name values a
 * card's sources leave, in the order `buildDisagreements` makes them) the Tidy
 * Up cameo button would offer, by `cameoOfferForValues`. Answers in the order
 * asked.
 *
 * Match Cards shows no name pills for such a card: the question is Tidy Up's
 * cameo button, not a pick between two names. Read at fetch by
 * `markCameoShapedConflicts`, which builds the values from the checklist
 * conflict alone, exactly what the commit stores and this button reads (the
 * BSC-versus-SportLots roster is settled in the dialog and never stored), so the
 * dialog holds a plain boolean and runs no player lookup of its own. The set
 * has no stored card yet, so there are no own players to exclude.
 *
 * Internal; bounded by `MAX_CAMEO_SHAPED_PAIRS` (the caller batches).
 */
export const MAX_CAMEO_SHAPED_PAIRS = 40;
export const cameoShapedForSet = internalQuery({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    pairs: v.array(v.object({ first: v.array(v.string()), second: v.array(v.string()) })),
  },
  returns: v.array(v.boolean()),
  handler: async (ctx, args) => {
    if (args.pairs.length > MAX_CAMEO_SHAPED_PAIRS) {
      throw new ConvexError(`At most ${MAX_CAMEO_SHAPED_PAIRS} disagreements per call.`);
    }
    const sportId = await findSportForSelectorOption(ctx, args.selectorOptionId);
    if (!sportId) return args.pairs.map(() => false);
    const none: ReadonlySet<string> = new Set();
    const out: boolean[] = [];
    for (const pair of args.pairs) {
      out.push(
        (await cameoOfferForValues(ctx, sportId, [pair.first, pair.second], none)) !== null,
      );
    }
    return out;
  },
});

/**
 * Settle a players disagreement by naming the card for the non-player side and
 * adding the player as a cameo, in one transaction.
 *
 * Refused (`ConvexError`) when the card is gone or `cameoOfferFor` offers
 * nothing: the server re-reads the whole condition, nothing the client says
 * picks the player or the name. The cameo is written first so the title and
 * description the pick rebuilds already carry it.
 *
 * Returns the player added and the name the card now carries.
 */
export const pickSourceAsCameo = mutation({
  args: { cardId: v.id("cardChecklist") },
  returns: v.object({ playerId: v.id("players"), name: v.string() }),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const card = await ctx.db.get(args.cardId);
    if (!card) throw new ConvexError("That card is gone. Refresh and try again.");
    const offer = await cameoOfferFor(ctx, card);
    if (!offer) throw new ConvexError("That card has no cameo to offer. Refresh and try again.");

    const cache = newNameWriteCache(ctx);
    await addCardCameo(ctx, card, offer.playerId, cache.titles);
    const fresh = await ctx.db.get(card._id);
    if (!fresh) throw new ConvexError("That card is gone. Refresh and try again.");
    const result = await applyPickToCard(ctx, fresh, {
      field: "players",
      names: [offer.name],
      typed: false,
      userId,
      cache,
    });
    // The picked name is not a player: say so now, so the card is done in one
    // click. The ordinary operator answer (`tidyNames.applyAnswer`), so it takes
    // the name off THIS card and rebuilds the text. A name the pick did not
    // leave pending has nothing to answer.
    if (result.pending) {
      await applyAnswer(ctx, userId, {
        cardId: card._id,
        kind: "player",
        name: offer.name,
        sportId: undefined,
        input: { kind: "notEntity" },
      });
    }
    return { playerId: offer.playerId, name: offer.name };
  },
});
