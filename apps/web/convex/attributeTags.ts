/**
 * NEO-743 — the card-tag vocabulary: what the admin says an unknown chip
 * means.
 *
 * Jason, 2026-12-07: "We should keep the mapping in a table so that we can
 * update it on the fly. Tidy Up should present an unknown tag to the admin to
 * define. They should have the option to fill in a name for it or drop it from
 * the listings."
 *
 * ## Contract
 *
 * NEO-915 (Jason, 2026-12-19: "If a tag has no name and no chip then it is
 * dropped"; a chip is free text of at most 4 characters, duplicates allowed;
 * "If a tag has a name then it is printed in the description"): a tag has an
 * optional chip and an optional name, saved together by ONE mutation.
 *
 * - `list` (admin): every tag in force, in token order, for the Admin → Tags
 *   page and the Tidy Up tile's live "known tags". `meaning` is `{chip?,
 *   name?}` whatever kind the stored row is (`readTagMeaning`).
 * - `save({ token, chip?, name?, cardId? })`: the tag's whole meaning. Neither
 *   field: the tag is left out of listings. Replaces `define`, `drop` and
 *   `mapToChip`, which each set a part of it.
 * - `add({ token })` (NEO-915, the Tags page): a new tag that starts with
 *   neither field (left out of listings); Edit does the rest. Refused when the
 *   tag is already on the list or NeonBinder already knows it. Not `save`: that
 *   would overwrite an existing meaning. Rewrites no stored text.
 * - `forget({ token })`: the row goes; the token is unknown again. Rewrites no
 *   stored text (a title written meanwhile keeps what it says). A STARTING tag
 *   (NEO-915, `STARTING_TAGS`) keeps its row with `forgotten: true`, which the
 *   reader hides, so it does not come back.
 *
 * ## The starting tags (NEO-915)
 *
 * Jason, 2026-12-19: "I'm still unclear why we don't want them to work the
 * same?" and "we should store them all". Every tag on the list comes off the
 * end of a name and is stored in the card's `attributes` (`takeTrailingStaffCodes`,
 * lib/cards/staff-code-tokens.ts). A fresh deployment starts with the staff
 * codes (neither chip nor name) and the thirteen card-type chips (their chip and
 * name filled in, Jason: "the 13 fixed card-type chips become starting tags"):
 * an overlay in the one reader, not a seed (`tagsInForce`), so a stored row
 * always wins.
 * - All writers are `requireAdmin`. A token the code already names
 *   (`isCodeAttributeToken`) is refused: the code table wins. At most
 *   `MAX_ATTRIBUTE_TAGS` rows. A chip is checked by `normalizeTagChip` (1-4
 *   characters, no brackets, never a built-in's text; RC is the alias).
 * - `cardId` is the card the admin has open (Tidy Up). The call rebuilds that
 *   card's title and description in the same transaction (the walk's rule,
 *   always rebuilt: `regenerateListingNow`), then schedules `retitleTagPage`
 *   over that card's leaf for the OTHER cards carrying the token. Only the
 *   leaf: every other set regenerates on demand (no backfill). Without
 *   `cardId` (the Tags page) nothing stored is rewritten.
 *
 * ## The page's rule (the `tidyCards.retitleLeafPage` shape)
 *
 * A card's title is rebuilt only when the stored one is the builder's own for
 * the card as it read BEFORE this call (`generatedTextForms` over the inputs
 * with the token's old meaning), and likewise its description; a hand edit is
 * left alone. The chain ends when the token's row is gone or was written again
 * (`lastUpdated` is the run id), so two quick saves leave one live chain.
 *
 * The table is read only through `lib/attributeTagStore.ts`.
 */

import { ConvexError, v, type ObjectType } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { attributeTagMeaningValidator } from "./schema";
import {
  MAX_ATTRIBUTE_TAGS,
  normalizeTagChip,
  normalizeTagName,
  normalizeTagToken,
  readTagMeaning,
  sameTagMeaning,
  storedTagMeaning,
  tagMeaningBeforeWrite,
  tagTokenProblem,
  withTagMeaning,
  type AttributeTagMeaning,
} from "./lib/attributeTags";
import { attributeTagWireMeaningValidator } from "./lib/attributeTagValidators";
import { findTagRow, loadTagRows, tagMapForAttributes } from "./lib/attributeTagStore";
import { STARTING_TAG_TOKENS } from "../lib/cards/staff-code-tokens";
import { cardTraits, isCodeAttributeToken } from "./lib/cardAttributes";
import {
  generatedTextForms,
  listingInputsForStoredCard,
  newStoredCardReadCache,
} from "./storedCardTitle";
import { regenerateListingNow, rebuildListingText } from "./tidyListingText";
import { queueRetitledCardNow } from "./listingTitleRequeue";

/** Cards one scheduled page examines (the `retitleLeafPage` size). */
export const RETITLE_TAG_PAGE_SIZE = 100;

const tagRowValidator = v.object({
  token: v.string(),
  meaning: attributeTagWireMeaningValidator,
  lastUpdated: v.number(),
});

const saveResultValidator = v.object({
  /** The token as stored (trimmed, upper-cased). */
  token: v.string(),
  /** The open card's title moved. */
  openCardRetitled: v.boolean(),
  /** A page over the leaf's other cards was scheduled. */
  scheduled: v.boolean(),
});

export const list = query({
  args: {},
  returns: v.array(tagRowValidator),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await loadTagRows(ctx);
    return rows.map((r) => ({ token: r.token, meaning: r.meaning, lastUpdated: r.lastUpdated }));
  },
});

/**
 * NEO-915 — the tokens of the tags in force, for an action to read ONCE (an
 * action has no `ctx.db`): it hands them to `nameTagSetOf` and from there to
 * every name it parses. Internal: an adapter's action calls it, never a client.
 */
export const nameTagTokens = internalQuery({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => (await loadTagRows(ctx)).map((row) => row.token),
});

/** The one writer of a token's meaning. See the module note. */
async function saveMeaning(
  ctx: MutationCtx,
  args: { token: string; cardId?: Id<"cardChecklist"> },
  meaning: AttributeTagMeaning,
): Promise<{ token: string; openCardRetitled: boolean; scheduled: boolean }> {
  const problem = tagTokenProblem(args.token);
  if (problem) throw new ConvexError(problem);
  const token = normalizeTagToken(args.token);
  if (isCodeAttributeToken(token)) {
    throw new ConvexError("NeonBinder already knows that tag, so it can't be renamed.");
  }
  const card = args.cardId ? await ctx.db.get(args.cardId) : null;
  if (args.cardId && !card) throw new ConvexError("That card is gone. Refresh and try again.");

  const existing = await findTagRow(ctx, token);
  // What readers saw before this call: a starting tag with no row was its
  // starting record (not absent); a forgotten one was absent.
  const before = tagMeaningBeforeWrite(existing, token);
  if (before === undefined && (await loadTagRows(ctx)).length >= MAX_ATTRIBUTE_TAGS) {
    throw new ConvexError(
      `There are already ${MAX_ATTRIBUTE_TAGS} tags. Forget one before adding another.`,
    );
  }

  let scheduled = false;
  if (before === undefined || !sameTagMeaning(before, meaning)) {
    // A run id nothing else holds: two quick saves leave one live chain.
    const runId = Math.max(Date.now(), (existing?.lastUpdated ?? 0) + 1);
    // `forgotten: undefined` clears the flag: saving a meaning brings the tag back.
    const stored = storedTagMeaning(meaning);
    if (existing) {
      await ctx.db.patch(existing._id, { meaning: stored, lastUpdated: runId, forgotten: undefined });
    } else {
      await ctx.db.insert("attributeTags", { token, meaning: stored, lastUpdated: runId });
    }
    if (card) {
      await ctx.scheduler.runAfter(0, internal.attributeTags.retitleTagPage, {
        leafId: card.selectorOptionId,
        token,
        // The job's arg keeps the stored union, so a job scheduled before
        // NEO-915 (any kind) still validates.
        ...(before ? { oldMeaning: storedTagMeaning(before) } : {}),
        runId,
        cursor: null,
        openCardId: card._id,
      });
      scheduled = true;
    }
  }
  // The open card is rebuilt whatever it was: the walk's rule (T4), and it
  // reads the row written above.
  const openCardRetitled = card
    ? (await regenerateListingNow(ctx, card._id)).titleChanged
    : false;
  return { token, openCardRetitled, scheduled };
}

const saveArgs = {
  token: v.string(),
  /** The chip: 1-4 characters, shown in the card's attributes and in its title. Blank or absent: none. */
  chip: v.optional(v.string()),
  /** The name the description says. Blank or absent: none. */
  name: v.optional(v.string()),
  /** The card open in Tidy Up, rebuilt in this call. */
  cardId: v.optional(v.id("cardChecklist")),
};
export type SaveTagArgs = ObjectType<typeof saveArgs>;

/**
 * The body of `save`, callable without a browser identity: the caller owns the
 * authorization (`save` checks admin first).
 */
export async function saveTagImpl(ctx: MutationCtx, args: SaveTagArgs) {
  const meaning: AttributeTagMeaning = {};
  // A blank field says nothing: it is "no chip" or "no name", never an error.
  if (args.chip !== undefined && args.chip.trim() !== "") {
    const chip = normalizeTagChip(args.chip);
    if (!chip.ok) throw new ConvexError(chip.message);
    meaning.chip = chip.chip;
  }
  if (args.name !== undefined && args.name.trim() !== "") {
    const name = normalizeTagName(args.name);
    if (!name.ok) throw new ConvexError(name.message);
    meaning.name = name.name;
  }
  return await saveMeaning(ctx, args, meaning);
}

export const save = mutation({
  args: saveArgs,
  returns: saveResultValidator,
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await saveTagImpl(ctx, args);
  },
});

export const add = mutation({
  args: { token: v.string() },
  returns: v.object({ token: v.string() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const problem = tagTokenProblem(args.token);
    if (problem) throw new ConvexError(problem);
    const token = normalizeTagToken(args.token);
    if (isCodeAttributeToken(token)) {
      throw new ConvexError("NeonBinder already knows that tag, so it can't be added.");
    }
    const existing = await findTagRow(ctx, token);
    if (tagMeaningBeforeWrite(existing, token) !== undefined) {
      throw new ConvexError(`${token} is already on the list.`);
    }
    if ((await loadTagRows(ctx)).length >= MAX_ATTRIBUTE_TAGS) {
      throw new ConvexError(
        `There are already ${MAX_ATTRIBUTE_TAGS} tags. Forget one before adding another.`,
      );
    }
    const meaning = storedTagMeaning({});
    const lastUpdated = Math.max(Date.now(), (existing?.lastUpdated ?? 0) + 1);
    // A forgotten starting tag keeps its row: adding it again clears the flag.
    if (existing) await ctx.db.patch(existing._id, { meaning, lastUpdated, forgotten: undefined });
    else await ctx.db.insert("attributeTags", { token, meaning, lastUpdated });
    return { token };
  },
});

export const forget = mutation({
  args: { token: v.string() },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    // A token no row could hold is not looked up (and never indexed on).
    if (tagTokenProblem(args.token)) return { removed: false };
    const token = normalizeTagToken(args.token);
    // A row per token, but handle every one a race might have left.
    const rows = await ctx.db
      .query("attributeTags")
      .withIndex("by_token", (q) => q.eq("token", token))
      .take(10);
    if (STARTING_TAG_TOKENS.includes(token)) {
      // NEO-915: a starting tag keeps its row, hidden, so it does not come back.
      const [row, ...extra] = rows;
      for (const dup of extra) await ctx.db.delete(dup._id);
      if (row?.forgotten === true) return { removed: false };
      const lastUpdated = Date.now();
      if (row) await ctx.db.patch(row._id, { forgotten: true, lastUpdated });
      else {
        await ctx.db.insert("attributeTags", {
          token,
          meaning: storedTagMeaning({}),
          lastUpdated,
          forgotten: true,
        });
      }
      return { removed: true };
    }
    for (const row of rows) await ctx.db.delete(row._id);
    return { removed: rows.length > 0 };
  },
});

/**
 * One scheduled page of `save`: the leaf's cards in sort order,
 * the ones carrying the token rebuilt where their text is the builder's own.
 */
const retitleTagPageArgs = {
  leafId: v.id("selectorOptions"),
  token: v.string(),
  /**
   * What the token meant before the save (absent: it was unknown). The full
   * stored union: a job scheduled before NEO-915 may hold any of the four.
   */
  oldMeaning: v.optional(attributeTagMeaningValidator),
  /** The row's `lastUpdated` the save wrote. */
  runId: v.number(),
  cursor: v.union(v.string(), v.null()),
  /** The card the save already rebuilt; the pages skip it. */
  openCardId: v.optional(v.id("cardChecklist")),
};
export type RetitleTagPageArgs = ObjectType<typeof retitleTagPageArgs>;

/** The body of `retitleTagPage`; `pageSize` lets a caller run one smaller page inline. */
export async function retitleTagPageImpl(
  ctx: MutationCtx,
  args: RetitleTagPageArgs,
  pageSize: number = RETITLE_TAG_PAGE_SIZE,
): Promise<{ retitled: number; done: boolean }> {
  // A newer save, or a forget, ends this chain.
  const row = await findTagRow(ctx, args.token);
  if (!row || row.forgotten === true || row.lastUpdated !== args.runId) {
    return { retitled: 0, done: true };
  }

  const page = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option_and_sort", (q) => q.eq("selectorOptionId", args.leafId))
    .paginate({ numItems: pageSize, cursor: args.cursor });
  const cache = newStoredCardReadCache();
  let retitled = 0;
  for (const card of page.page) {
    if (card._id === args.openCardId) continue;
    const carries = cardTraits({ attributes: card.attributes }).other.some(
      (t) => normalizeTagToken(t) === args.token,
    );
    if (!carries) continue;
    const oldMeaning = args.oldMeaning ? readTagMeaning(args.oldMeaning) : undefined;
    if (await retitleCardForTag(ctx, card, args.token, oldMeaning, cache)) retitled += 1;
  }
  if (!page.isDone) {
    await ctx.scheduler.runAfter(0, internal.attributeTags.retitleTagPage, {
      ...args,
      cursor: page.continueCursor,
    });
  }
  return { retitled, done: page.isDone };
}

export const retitleTagPage = internalMutation({
  args: retitleTagPageArgs,
  returns: v.object({ retitled: v.number(), done: v.boolean() }),
  handler: async (ctx, args) => await retitleTagPageImpl(ctx, args),
});

/**
 * One card under a changed token: the title (and its cut facts) is rebuilt
 * only when the stored one is the builder's own for the card as it read before,
 * and the description likewise. Returns whether the title moved.
 */
async function retitleCardForTag(
  ctx: MutationCtx,
  card: Doc<"cardChecklist">,
  token: string,
  oldMeaning: AttributeTagMeaning | undefined,
  cache: ReturnType<typeof newStoredCardReadCache>,
): Promise<boolean> {
  // The card as it read BEFORE the save: the whole vocabulary with this one
  // token as it was, so a chip mapping (which moves the token in and out of
  // the card's own chips) reads as it did too.
  const current = await tagMapForAttributes(ctx, card.attributes, cache.attributeTags);
  const { inputs: before } = await listingInputsForStoredCard(ctx, card, cache, {
    attributeTags: withTagMeaning(current, token, oldMeaning),
  });
  const forms = generatedTextForms(before);
  const patch: Partial<Doc<"cardChecklist">> = {};
  await rebuildListingText(ctx, card, patch, cache);
  if (!forms.titles.includes(card.listingTitle)) {
    delete patch.listingTitle;
    delete patch.listingTitleTruncated;
    delete patch.listingTitleCutReason;
  }
  if (!forms.descriptions.includes(card.listingDescription ?? "")) {
    delete patch.listingDescription;
  }
  // NEO-831 — a tag's meaning is not a caption fact: this job leaves it be.
  delete patch.stickerCaption;
  if (Object.keys(patch).length === 0) return false;
  await ctx.db.patch(card._id, { ...patch, lastUpdated: Date.now() });
  if (patch.listingTitle !== undefined) await queueRetitledCardNow(ctx, card._id);
  return patch.listingTitle !== undefined;
}
