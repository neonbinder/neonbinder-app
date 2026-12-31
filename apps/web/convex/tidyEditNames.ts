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
 *   cameos and autograph as they are. Attributes only ever gain: NEO-915, the
 *   tags taken off the end of the text ("Brett Kennedy PC": PC) are added to
 *   the card's attributes before the write (a union, never removing one), so the
 *   title is rebuilt once with them. Then the walk's own link step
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
import { ConvexError, v, type Infer, type ObjectType } from "convex/values";
import { mutation, type MutationCtx } from "./_generated/server";
import { requireAdmin } from "./auth";
import { splitMarketplacePlayerNames } from "./adapters/marketplaceNames";
import { inChipOrder } from "../lib/cards/chip-name-tokens";
import { takeNameTags } from "../lib/cards/staff-code-tokens";
import { loadNameTags } from "./lib/attributeTagStore";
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

const editCardNamesArgs = {
  cardId: v.id("cardChecklist"),
  text: v.string(),
  skip: v.optional(v.array(v.string())),
};
export type EditCardNamesArgs = ObjectType<typeof editCardNamesArgs>;
const editCardNamesResultValidator = v.object({
  names: v.array(v.string()),
  linked: v.array(v.object({ printed: v.string(), player: v.string() })),
});

/** The body of `editCardNames`, callable with a user id and no browser identity; the caller owns the authorization. */
export async function editCardNamesImpl(
  ctx: MutationCtx,
  userId: string,
  args: EditCardNamesArgs,
): Promise<Infer<typeof editCardNamesResultValidator>> {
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
  // NEO-871 / NEO-1109: the tags come off before the names are split. The text
  // is typed, so a tag an ordinary word follows stays ("BC Place Stadium").
  // NEO-915: the tags a name may hold, one read of the Tags list, and the
  // codes taken are added to the card's attributes below (never dropped). The
  // card-type letters are tags on that list like any other: a typed "LL" comes
  // off the name and is stored, and one the admin has forgotten stays on it.
  const nameTags = await loadNameTags(ctx);
  const taken = takeNameTags(text, nameTags, { typed: true });
  const split = splitMarketplacePlayerNames(taken.name);
  if (split.unrepresentable) throw new ConvexError(EDIT_NAMES_TOO_MANY);
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of split.names) {
    const key = normalizeEntityName(part);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    names.push(part);
  }

  // The codes join the card's attributes first (a union: none is ever
  // removed), and the updated card goes to the name write, so the title is
  // rebuilt once, with them.
  let written = card;
  const have = new Set((card.attributes ?? []).map((a) => a.trim().toUpperCase()));
  const added = inChipOrder(taken.codes).filter((code) => !have.has(code));
  if (added.length > 0) {
    const attributes = [...(card.attributes ?? []), ...added];
    await ctx.db.patch(card._id, { attributes });
    written = { ...card, attributes };
  }

  const cache = newNameWriteCache(ctx);
  await writeNameChange(
    ctx,
    written,
    { ...nameFieldsOf(card), playerIds: [], playerLinks: [], pendingPlayerNames: names },
    cache,
    userId,
  );

  const after = await ctx.db.get(card._id);
  if (!after) throw new ConvexError(EDIT_NAMES_CARD_GONE);
  const linked = await linkWaitingPlayerNames(ctx, after, {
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
}

export const editCardNames = mutation({
  args: editCardNamesArgs,
  returns: editCardNamesResultValidator,
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    return await editCardNamesImpl(ctx, userId, args);
  },
});
