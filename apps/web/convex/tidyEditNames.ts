/**
 * NEO-706, NEO-742 — Tidy Up's "Edit names": the admin edits the names printed
 * on the card and the card takes them as if that text had just been given as
 * its players.
 *
 * Jason (NEO-706): "Just raw edit of the text and process as if a new name was
 * given. it could be a checklist or a player or both." and "edit should not
 * care about the "/", just give the user the raw text and let them edit it".
 * Jason (NEO-742): "the player edit on the tidy up screen is only for editing
 * the player". The card's own name (`cardName`) is a title text with its own
 * tile; this mutation never reads it and never writes it.
 *
 * ## Contract
 *
 * - `requireAdmin`. The card is re-read here; nothing about it comes from the client.
 * - `text` is the players' names. It is cleaned with the one card-name cleanse
 *   and 120-character cap (`cleanCardNameForWrite`), then split into names by
 *   the ingest splitter (`splitMarketplacePlayerNames`). This mutation has no
 *   separator logic of its own, and the card's `cardName` is left exactly as it
 *   was.
 * - The names are written as waiting names by the one name writer
 *   (`writeNameChange`), which clears the card's player links, brings the index,
 *   cameo, team-fill and title/description rebuild with it, and leaves teams,
 *   cameos, attributes and autograph as they are. Then the walk's own link step
 *   (`linkWaitingPlayerNames`, as `linkOnOpen` runs it) links every name one
 *   player answers to. `skip` is the names the operator has taken back this
 *   sitting; it only narrows the link step, and nothing is stored about it
 *   (CLAUDE.md invariant 9).
 * - This card only: parallels are not touched.
 * - Refused while the card carries a `players` source disagreement (the operator
 *   picks a source first), when the text holds no name, and when it names more
 *   players than a card holds.
 * - Returns the names written (as waiting) and the names the link step linked by
 *   NEO-680's lone match, the shape `linkOnOpen` answers.
 */
import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import { requireAdmin } from "./auth";
import { splitMarketplacePlayerNames } from "./adapters/marketplaceNames";
import { takeTrailingStaffCodes } from "../lib/cards/staff-code-tokens";
import { loadStaffCodes } from "./lib/staffCodeStore";
import { CARD_NAME_TOO_LONG, cleanCardNameForWrite } from "./lib/cardNameWrite";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { createCardYearTeamCache } from "./players";
import { entryFor, linkWaitingPlayerNames } from "./tidyPickSource";
import { nameFieldsOf, newNameWriteCache, writeNameChange } from "./tidyCardWrites";
import { skipKeysOf } from "./tidyCards";

export const EDIT_NAMES_CARD_GONE = "That card is gone. Refresh and try again.";
export const EDIT_NAMES_EMPTY = "Type the players' names on the card.";
export const EDIT_NAMES_SOURCES_DISAGREE =
  "This card's sources disagree on its players. Pick a source first.";
export const EDIT_NAMES_TOO_LONG =
  "That's too long for the players' names. Trim it and try again.";
export const EDIT_NAMES_TOO_MANY =
  "That is more names than a card can hold. Trim the text and try again.";

export const editCardNames = mutation({
  args: {
    cardId: v.id("cardChecklist"),
    text: v.string(),
    skip: v.optional(v.array(v.string())),
  },
  returns: v.object({
    names: v.array(v.string()),
    linked: v.array(v.object({ printed: v.string(), player: v.string() })),
  }),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const skip = skipKeysOf(args.skip);
    const card = await ctx.db.get(args.cardId);
    if (!card) throw new ConvexError(EDIT_NAMES_CARD_GONE);
    if (entryFor(card, "players")) throw new ConvexError(EDIT_NAMES_SOURCES_DISAGREE);

    // The cleanse is the card-name one; its length refusal speaks of a card
    // name, and this edit holds the players' names, so it says that instead.
    let text: string;
    try {
      text = cleanCardNameForWrite(args.text);
    } catch (error) {
      if (error instanceof ConvexError && error.data === CARD_NAME_TOO_LONG) {
        throw new ConvexError(EDIT_NAMES_TOO_LONG);
      }
      throw error;
    }
    if (text.length === 0) throw new ConvexError(EDIT_NAMES_EMPTY);
    // NEO-871: a trailing run of staff codes comes off before the names are split.
    // NEO-915: the codes in force, one read of the table.
    const staffCodes = await loadStaffCodes(ctx);
    const split = splitMarketplacePlayerNames(takeTrailingStaffCodes(text, staffCodes).name);
    if (split.unrepresentable) throw new ConvexError(EDIT_NAMES_TOO_MANY);
    const seen = new Set<string>();
    const names: string[] = [];
    for (const part of split.names) {
      const key = normalizeEntityName(part);
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      names.push(part);
    }

    const cache = newNameWriteCache(ctx);
    await writeNameChange(
      ctx,
      card,
      { ...nameFieldsOf(card), playerIds: [], playerLinks: [], pendingPlayerNames: names },
      cache,
      userId,
    );

    const written = await ctx.db.get(card._id);
    if (!written) throw new ConvexError(EDIT_NAMES_CARD_GONE);
    const linked = await linkWaitingPlayerNames(ctx, written, {
      userId,
      cache,
      teamCache: createCardYearTeamCache(),
      skip,
      dropLinkedDuplicates: true,
    });
    return {
      names,
      linked: linked
        .filter((l) => l.via === "lone")
        .map(({ printed, player }) => ({ printed, player })),
    };
  },
});
