/**
 * NEO-535 — a card's listing description follows its facts.
 *
 * `listingDescription` is what a collector's card search reads
 * (`search_listing_description`), and it is written at creation from the
 * card's facts (`generateListingDescription`). A fact corrected afterwards (a
 * team linked, a print run, RC/RELIC/SP, a variation, a player, the number)
 * used to leave the description saying the old thing, so a search for the new
 * fact missed the card.
 *
 * So every write that changes a fact the description carries rebuilds it, on
 * one rule: only when the stored description is exactly what the builder made
 * from the card's facts BEFORE the change. Anything else was written by a
 * person (or from facts changed some other way) and is left alone. No schema
 * flag says "hand-edited": the comparison is the flag.
 *
 * Further rules, each on purpose:
 *  - a write that sets the description itself wins (the operator's words);
 *  - no stored description: nothing is filled here (the description backfill
 *    fills; this only keeps a builder's description current);
 *  - a card whose new facts do not fully resolve (a dangling player or team
 *    id, its row gone) keeps its description: rebuilding from partial data
 *    would drop facts the stored text still carries (the backfill's rule).
 *
 * The card detail panel's Regenerate goes through `regeneratedDescription`,
 * which also rebuilds a description that merely READS as the builder's
 * (`readsAsGeneratedDescription`): the operator asked for a rebuild, and a
 * description built from older facts (a player renamed since) is exactly the
 * one they want rebuilt.
 *
 * Read-only: callers fold the answer into the patch they already write, so a
 * fact change and its description land in one write.
 *
 * A rename of a row many cards point at (a player, a team, a set, insert or
 * parallel) is judged by `renamedListingDescription`, on the same rule, and
 * driven over the cards by `cardDescriptionFanOut.ts`.
 */

import type { QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  generateListingDescription,
  readsAsGeneratedDescription,
} from "./features/generateListing";
import {
  generatedDescriptionForms,
  listingInputsForStoredCard,
  newStoredCardReadCache,
  type StoredCardReadCache,
  type StoredCardReader,
} from "./storedCardTitle";

type CardDoc = Doc<"cardChecklist">;

/**
 * The stored fields `listingInputsForStoredCard` reads. A patch touching none
 * of them cannot change the description, and costs no read.
 */
const DESCRIPTION_FACT_FIELDS = [
  "cardNumber",
  "playerIds",
  "pendingPlayerNames",
  "teamOnCardIds",
  "pendingTeamNames",
  "printRun",
  // NEO-714 — the print run that is not serial numbered has its own line.
  "unnumberedPrintRun",
  // NEO-693 — the chips are the record of a card's traits; the error note and
  // the variation link are read beside them.
  "attributes",
  "cardError",
  "variationOfCardId",
  "cardVariation",
  "features",
  "selectorOptionId",
  // NEO-773 — the card's Notes end its description.
  "notes",
] as const satisfies ReadonlyArray<keyof CardDoc>;

/**
 * Does `patch` name a field the description is built from? The cheap,
 * read-free pre-check a caller makes before loading the stored card.
 */
export function patchNamesDescriptionFacts(patch: object): boolean {
  return DESCRIPTION_FACT_FIELDS.some((field) => field in patch);
}

/** Does `patch` change a field the description is built from? */
export function patchTouchesDescriptionFacts(
  before: CardDoc,
  patch: Partial<CardDoc>,
): boolean {
  return DESCRIPTION_FACT_FIELDS.some(
    (field) =>
      field in patch && JSON.stringify(patch[field]) !== JSON.stringify(before[field]),
  );
}

/** The card as it reads once `patch` lands (`undefined` deletes, as in Convex). */
function afterPatch(before: CardDoc, patch: Partial<CardDoc>): CardDoc {
  return { ...before, ...patch };
}

/**
 * The builder's description for `card` as `ctx` reads it, with its cameo line
 * (NEO-528: the people also pictured on it, in stored order),
 * and the same text without that line: a card described before NEO-528 taught
 * the generator about cameos carries that one (`descriptionIsGenerated`'s
 * rule), and it still counts as the builder's. A cameo id that no longer
 * resolves makes the card unresolved, like a dangling player or team.
 */
async function descriptionFor(
  ctx: { db: StoredCardReader },
  card: CardDoc,
  cache: StoredCardReadCache,
): Promise<{
  description: string;
  withoutCameos: string;
  /** Every text the builder would have written (`generatedDescriptionForms`). */
  forms: string[];
  resolved: boolean;
}> {
  const { inputs, unresolved } = await listingInputsForStoredCard(ctx, card, cache);
  return {
    description: generateListingDescription(inputs),
    withoutCameos: generateListingDescription(inputs, { cameoNames: [] }),
    forms: generatedDescriptionForms(inputs),
    resolved:
      unresolved.players === 0 &&
      unresolved.teams === 0 &&
      !unresolved.parent &&
      unresolved.cameos === 0,
  };
}

/**
 * Is `stored` the builder's text in `was`: with or without the cameo line, or
 * as the builder wrote it before NEO-693 (`generatedDescriptionForms`)?
 */
function wasBuilders(stored: string, was: { forms: ReadonlyArray<string> }): boolean {
  return was.forms.includes(stored);
}

/**
 * The description to write alongside `patch`, or `undefined` to leave the
 * stored one as it is. `before` is the card as stored; `patch` is the write
 * about to land on it. Share `cache` across the cards of one transaction.
 */
export async function refreshedListingDescription(
  ctx: { db: QueryCtx["db"] },
  before: CardDoc,
  patch: Partial<CardDoc>,
  cache: StoredCardReadCache = newStoredCardReadCache(),
): Promise<string | undefined> {
  if (patch.listingDescription !== undefined) return undefined;
  const stored = before.listingDescription?.trim();
  if (!stored) return undefined;
  if (!patchTouchesDescriptionFacts(before, patch)) return undefined;

  const was = await descriptionFor(ctx, before, cache);
  if (!wasBuilders(stored, was)) return undefined;
  const next = await descriptionFor(ctx, afterPatch(before, patch), cache);
  if (!next.resolved || next.description === stored) return undefined;
  return next.description;
}

/**
 * Regenerate's description: the builder's description for the card's facts
 * now, when the stored one is absent or reads as the builder's own; otherwise
 * `undefined` (an operator wrote it, so it stays). Also `undefined` when the
 * description is already current, or the facts do not fully resolve.
 */
export async function regeneratedDescription(
  ctx: { db: QueryCtx["db"] },
  card: CardDoc,
): Promise<string | undefined> {
  const stored = card.listingDescription?.trim() ?? "";
  // NEO-773 — a Notes block counts only when it is the card's own notes.
  if (stored && !readsAsGeneratedDescription(stored, card.notes ?? "")) return undefined;
  const next = await descriptionFor(ctx, card, newStoredCardReadCache());
  if (!next.resolved || next.description === stored) return undefined;
  return next.description;
}

/**
 * NEO-535 — the rows a rename (or a re-parent) changed, as they read BEFORE
 * it: keyed by row id, the old values of the fields that changed (a player's
 * `name`; a team's `name` and `location`; a set, insert or parallel row's
 * `value`, or its `parentId` after a brand move).
 *
 * The fan-out after a rename reads every card beneath it long after the
 * rename committed, so "the card's facts before the change" cannot be read
 * from the database any more. Laying these values over the reads rebuilds
 * them: the card's own fields, and every other row, are as they are now.
 */
export type DescriptionOverlay = ReadonlyMap<string, Readonly<Record<string, unknown>>>;

/** `db.get`, with `overlay`'s old values laid over the rows it names. */
function overlaidReader(db: StoredCardReader, overlay: DescriptionOverlay): {
  db: StoredCardReader;
} {
  const read = db.get as (...args: unknown[]) => Promise<Record<string, unknown> | null>;
  const get = async (...args: unknown[]) => {
    const doc = await read(...args);
    if (!doc) return doc;
    const before = overlay.get(String(doc._id));
    return before ? { ...doc, ...before } : doc;
  };
  // NEO-743 — the card-tag vocabulary is not renamed by the overlay, but the
  // reader must still be able to read it (`tagMapForAttributes`), or a card
  // with a defined tag would read as it did before the tag was defined.
  const query = (db as { query?: unknown }).query;
  return {
    db: {
      get: get as StoredCardReader["get"],
      ...(typeof query === "function" ? { query: query.bind(db) } : {}),
    } as StoredCardReader,
  };
}

/** The two lookup caches of one fan-out page: the old reads and the new. */
export type RenameLookupCaches = {
  before: StoredCardReadCache;
  after: StoredCardReadCache;
};

export function newRenameLookupCaches(): RenameLookupCaches {
  return { before: newStoredCardReadCache(), after: newStoredCardReadCache() };
}

/**
 * The description a card should carry now that the rows in `overlay` were
 * renamed, or `undefined` to leave it. The same rule as
 * `refreshedListingDescription`: rebuilt only when the stored description is
 * exactly the builder's for the card as it read before the rename (here, the
 * card read through `overlay`), and only to a description whose facts fully
 * resolve. No stored description: nothing is filled.
 *
 * Judged against the database as it is NOW, so a second rename in between
 * (or one undone) converges: the card is rebuilt once, from the latest names,
 * or left alone because its text no longer matches the older ones.
 */
export async function renamedListingDescription(
  ctx: { db: StoredCardReader },
  card: CardDoc,
  overlay: DescriptionOverlay,
  caches: RenameLookupCaches,
): Promise<string | undefined> {
  const stored = card.listingDescription?.trim();
  if (!stored) return undefined;
  const was = await descriptionFor(overlaidReader(ctx.db, overlay), card, caches.before);
  if (!wasBuilders(stored, was)) return undefined;
  const next = await descriptionFor(ctx, card, caches.after);
  if (!next.resolved || next.description === stored) return undefined;
  return next.description;
}
