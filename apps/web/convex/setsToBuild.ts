/**
 * NEO-780 — "Sets to build": the live list of this year's sets that carry a BSC
 * id whose Base has no linked first card.
 *
 * Jason, verbatim: "For every set that is already linked check to see if the
 * first card in Base is linked to BSC, if it is not then add it to the list."
 *
 * ## Live, nothing stored
 *
 * Read from the catalogue every time (the admin screens read it once on mount,
 * they do not subscribe). A set leaves the list the moment its Base's first
 * card carries a BSC ref, so no flag, queue or answer is kept (invariant 9).
 *
 * ## The rule
 *
 *   - Scope: `setName` rows under a `year` row of the CURRENT UTC year (the
 *     year row's value is read with `parseYear`, so "2026-27" counts as 2026),
 *     under a `sport` row that carries a BSC id.
 *   - A set is listed when it carries a BSC id AND the first card of its Base
 *     has no BSC link. "First" is the order the Set Builder's card list
 *     shows (`getCardChecklist`: `compareCardNumbers`); the stable first
 *     minimum wins, as a stable sort puts it first.
 *   - A Base with no cards has no linked first card, so it is listed. So is a
 *     set with no Base variant type yet (it has no linked first card either).
 *     A set with SEVERAL Base rows has no single Base to read and is not
 *     listed (nothing is guessed).
 *   - `hasBaseCards` tells the UI which door to show: no cards, the Set Up
 *     wizard; cards, the Set Builder.
 *
 * ## Read cost
 *
 * Every read goes through `by_level` / `by_level_and_parent` /
 * `by_selector_option` (no new index). Rough shape per call: sports (a dozen)
 * + that sport's years (~30 each) + the current year's brands (~40 each) +
 * those brands' sets (a few hundred rows) + each BSC-carrying set's variant
 * types (~3-5) + one card probe per set. Then the only unbounded part, the
 * Base cards of sets that HAVE them (a set's first card by `compareCardNumbers`
 * needs the whole Base, ~100-500 cards), is spent from a shared budget of
 * `CARD_READ_BUDGET` cards, newest sets first. When the budget runs out the
 * rest are not examined and `capped` is true (the list is "at least this
 * long"). Sets with an empty Base cost nothing from the budget, so they are
 * all found before any card is read.
 */
import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { parseYear } from "./lib/selectorAncestry";
import {
  BLOCKED_NO_BASE,
  MAX_VARIANT_TYPES_PER_SET,
  pickBaseVariantType,
} from "./parallelChecklistBuild";
import { slotIds } from "./platformSlots";
import { compareCardNumbers } from "../lib/cards/card-number";

/** The most sets the list returns. `total` still counts every set found. */
export const SETS_TO_BUILD_CAP = 50;

/**
 * Cards read across every Base with cards in one call. A card row is ~1-1.5 KB,
 * so this keeps the call well under the 8 MiB read limit, with room for the
 * tree walk above it.
 */
export const CARD_READ_BUDGET = 4000;

/** Years under one sport, brands under one year, sets under one brand. */
const MAX_YEARS_PER_SPORT = 200;
const MAX_BRANDS_PER_YEAR = 500;
const MAX_SETS_PER_BRAND = 1000;
const MAX_SPORTS = 100;

type Row = Doc<"selectorOptions">;

type Candidate = {
  set: Row;
  label: string;
  sportLabel: string;
};

type Listed = Candidate & { hasBaseCards: boolean };

function carriesBscId(row: Row): boolean {
  return slotIds(row, "bsc").length > 0;
}

/** The first card of a Base in the Set Builder's order; ties keep the earlier read. */
function firstInChecklistOrder(
  cards: ReadonlyArray<Doc<"cardChecklist">>,
): Doc<"cardChecklist"> | undefined {
  let first: Doc<"cardChecklist"> | undefined;
  for (const card of cards) {
    if (first === undefined || compareCardNumbers(card.cardNumber, first.cardNumber) < 0) {
      first = card;
    }
  }
  return first;
}

function cardIsBscLinked(card: Doc<"cardChecklist">): boolean {
  return !!card.platformData?.bsc?.ref;
}

/**
 * The BSC-carrying sets of the current year, under BSC-carrying sports, each
 * with its Set Builder label ("2026 Topps Chrome"). `truncated` is true when a
 * walk hit one of its bounds.
 */
async function currentYearBscSets(
  ctx: Pick<QueryCtx, "db">,
  currentYear: number,
): Promise<{ candidates: Candidate[]; truncated: boolean }> {
  let truncated = false;
  const candidates: Candidate[] = [];

  const sports = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level", (q) => q.eq("level", "sport"))
    .take(MAX_SPORTS + 1);
  if (sports.length > MAX_SPORTS) truncated = true;

  for (const sport of sports.slice(0, MAX_SPORTS)) {
    if (!carriesBscId(sport)) continue;
    const years = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "year").eq("parentId", sport._id),
      )
      .take(MAX_YEARS_PER_SPORT + 1);
    if (years.length > MAX_YEARS_PER_SPORT) truncated = true;

    for (const year of years.slice(0, MAX_YEARS_PER_SPORT)) {
      if (parseYear(year.value) !== currentYear) continue;
      const brands = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "manufacturer").eq("parentId", year._id),
        )
        .take(MAX_BRANDS_PER_YEAR + 1);
      if (brands.length > MAX_BRANDS_PER_YEAR) truncated = true;

      const setsByBrand = await Promise.all(
        brands.slice(0, MAX_BRANDS_PER_YEAR).map(async (brand) => {
          const sets = await ctx.db
            .query("selectorOptions")
            .withIndex("by_level_and_parent", (q) =>
              q.eq("level", "setName").eq("parentId", brand._id),
            )
            .take(MAX_SETS_PER_BRAND + 1);
          return { brand, sets };
        }),
      );
      for (const { brand, sets } of setsByBrand) {
        if (sets.length > MAX_SETS_PER_BRAND) truncated = true;
        for (const set of sets.slice(0, MAX_SETS_PER_BRAND)) {
          if (!carriesBscId(set)) continue;
          candidates.push({
            set,
            // The Set Builder's own label: year, brand, set name, space-joined
            // (`buildSetLabel` in selectorOptions.ts, which is module-private).
            label: [year.value, brand.value, set.value].filter(Boolean).join(" "),
            sportLabel: sport.value,
          });
        }
      }
    }
  }
  return { candidates, truncated };
}

export const setsToBuild = query({
  args: {},
  returns: v.object({
    sets: v.array(
      v.object({
        setId: v.id("selectorOptions"),
        label: v.string(),
        sportLabel: v.string(),
        hasBaseCards: v.boolean(),
      }),
    ),
    total: v.number(),
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    await requireAdmin(ctx);

    const currentYear = new Date().getUTCFullYear();
    const { candidates, truncated } = await currentYearBscSets(ctx, currentYear);

    // Newest set first: the order of the list, and the order the card budget
    // is spent in.
    candidates.sort((a, b) => b.set._creationTime - a.set._creationTime);

    const listed: Listed[] = [];
    // A set whose Base has cards, waiting on the budgeted read below.
    const withCards: Array<Candidate & { baseId: Row["_id"] }> = [];

    // Pass 1: every set's Base, and whether it has any card at all. One card
    // probe each; an empty or missing Base is listed without spending budget.
    for (const candidate of candidates) {
      const variantTypes = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "variantType").eq("parentId", candidate.set._id),
        )
        .take(MAX_VARIANT_TYPES_PER_SET + 1);
      // Too many variant types to tell whether there is exactly one Base.
      if (variantTypes.length > MAX_VARIANT_TYPES_PER_SET) continue;

      const picked = pickBaseVariantType(variantTypes);
      if (!("base" in picked)) {
        // No Base yet: no linked first card, so it is listed. Several Bases:
        // no single Base to read, so it is not.
        if (picked.blockedReason === BLOCKED_NO_BASE) {
          listed.push({ ...candidate, hasBaseCards: false });
        }
        continue;
      }
      const probe = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) =>
          q.eq("selectorOptionId", picked.base._id),
        )
        .first();
      if (probe === null) {
        listed.push({ ...candidate, hasBaseCards: false });
      } else {
        withCards.push({ ...candidate, baseId: picked.base._id });
      }
    }

    // Pass 2: the first card of each Base that has cards, newest set first,
    // out of one shared budget of card reads.
    let budgetLeft = CARD_READ_BUDGET;
    let unexamined = false;
    for (const candidate of withCards) {
      if (budgetLeft <= 0) {
        unexamined = true;
        break;
      }
      const cards = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) =>
          q.eq("selectorOptionId", candidate.baseId),
        )
        .take(budgetLeft + 1);
      if (cards.length > budgetLeft) {
        // This Base does not fit in what is left: its first card is unknown.
        unexamined = true;
        break;
      }
      budgetLeft -= cards.length;
      const first = firstInChecklistOrder(cards);
      if (first === undefined || !cardIsBscLinked(first)) {
        listed.push({ ...candidate, hasBaseCards: first !== undefined });
      }
    }

    listed.sort((a, b) => b.set._creationTime - a.set._creationTime);
    return {
      sets: listed.slice(0, SETS_TO_BUILD_CAP).map((entry) => ({
        setId: entry.set._id,
        label: entry.label,
        sportLabel: entry.sportLabel,
        hasBaseCards: entry.hasBaseCards,
      })),
      total: listed.length,
      capped: listed.length > SETS_TO_BUILD_CAP || truncated || unexamined,
    };
  },
});
