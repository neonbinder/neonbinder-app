/**
 * NEO-1107 — the SOURCE set's own marketplace list, read against the source's
 * NB cards on one side: what that marketplace calls each card (`asListed`, see
 * `parallelCardLink.ts`), and which listed rows no card holds (left out on the
 * source). Pure: no database, no network. Nothing here is stored.
 */

import { collapseIdenticalRows, identicalRowKey } from "./identicalMarketplaceRows";
import {
  fetchedIsVariation,
  linkCardsToSide,
  rowAsCard,
  sameWhoFinder,
  type FetchedParallelCard,
  type LinkableNbCard,
} from "./parallelCardLink";
import { exactChecklistNumber, isNoNumber } from "../../lib/cards/card-number";
import type { NameTagSet } from "../../lib/cards/staff-code-tokens";

export type ParallelSourceList = {
  /** NB card id → the listed row under the ref it holds. */
  rowByCardId: Map<string, FetchedParallelCard>;
  /**
   * Listed rows the source left out, in list order: no card holds them, they
   * are of a marketplace set some card's row came from, and no card without a
   * ref here could be them (its number and variation flag, or its players). A
   * row identical to a held one is not left out, and identical left-out rows
   * are one.
   */
  leftOut: FetchedParallelCard[];
};

/**
 * `cards` are the source's NB cards with the ref each holds on this side. A ref
 * listed on rows that differ names no one row, so its card gets none.
 */
export function readParallelSourceList(
  rows: readonly FetchedParallelCard[],
  cards: readonly (LinkableNbCard & { ref?: string })[],
  nameTags: NameTagSet,
): ParallelSourceList {
  const heldRefs = new Set(cards.flatMap((c) => (c.ref ? [c.ref] : [])));
  const byRef = new Map<string, FetchedParallelCard[]>();
  for (const row of rows) {
    const bucket = byRef.get(row.ref);
    if (bucket) bucket.push(row);
    else byRef.set(row.ref, [row]);
  }

  const rowByCardId = new Map<string, FetchedParallelCard>();
  for (const card of cards) {
    const listed = card.ref ? byRef.get(card.ref) : undefined;
    if (!listed) continue;
    const [first, ...rest] = listed;
    const key = identicalRowKey(first);
    if (rest.length > 0 && (key === null || rest.some((r) => identicalRowKey(r) !== key))) {
      continue;
    }
    rowByCardId.set(card.id, first);
  }

  const heldKeys = new Set(
    rows.flatMap((row) => {
      const key = heldRefs.has(row.ref) ? identicalRowKey(row) : null;
      return key === null ? [] : [key];
    }),
  );
  // A set no card's row came from says nothing about what the source left out.
  const heldSets = new Set(rows.filter((r) => heldRefs.has(r.ref)).map((r) => r.setId));
  // The cards with no ref here, by number and by who, read once.
  const refless = cards.filter((c) => !c.ref);
  const reflessNumbers = new Set(
    refless.map((c) => `${c.isVariation ? 1 : 0}\u0000${exactChecklistNumber(c.cardNumber)}`),
  );
  const reflessSameWho = sameWhoFinder(refless, nameTags);
  const couldBeRefless = (row: FetchedParallelCard): boolean =>
    (!isNoNumber(row.cardNumber) &&
      reflessNumbers.has(
        `${fetchedIsVariation(row) ? 1 : 0}\u0000${exactChecklistNumber(row.cardNumber)}`,
      )) ||
    reflessSameWho(row).some((positions) => positions.length > 0);
  const unheld = rows.filter((row) => {
    if (heldRefs.has(row.ref) || !heldSets.has(row.setId)) return false;
    const key = identicalRowKey(row);
    return (key === null || !heldKeys.has(key)) && !couldBeRefless(row);
  });
  return { rowByCardId, leftOut: collapseIdenticalRows(unheld, (r) => r).rows };
}

/**
 * Which of a parallel's leftover rows are a card the source left out: the
 * left-out rows read as cards and linked by the linker's own rules, exactly
 * one each way. `prefixes.nb` is the source's, `prefixes.fetched` the
 * parallel's.
 */
export function leftoversLeftOutOnSource(
  leftovers: readonly FetchedParallelCard[],
  leftOut: readonly FetchedParallelCard[],
  options: { nameTags: NameTagSet; prefixes?: { nb?: string; fetched?: string } },
): Set<FetchedParallelCard> {
  // Both are what is left of a list, never the whole of one.
  const result = linkCardsToSide(
    leftOut.map((row, i) => rowAsCard(row, String(i))),
    leftovers,
    options.prefixes,
    { nameTags: options.nameTags, partialList: true },
  );
  const matched = new Set<FetchedParallelCard>();
  for (const outcome of result.outcomes.values()) {
    if (outcome.kind === "linked") matched.add(outcome.card);
  }
  return matched;
}
