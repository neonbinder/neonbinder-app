/**
 * NEO-779 — an NB card read as one row of a checklist.
 *
 * The Set Up wizard's link mode (an existing set's cards get marketplace ids
 * attached) uses the leaf's OWN cards where a build uses the uploaded
 * checklist: each card becomes one `PublishedChecklistStoredRow`, so the fetch
 * runs the one matcher (`matchPublishedChecklist`, names first, numbers
 * confirm) unchanged. Nothing here is stored, and nothing is derived from a
 * marketplace: it reads the card's own fields.
 *
 * Pure: no database, no env. The team names are handed in already resolved
 * (`teamFullName` of each `teamOnCardIds` row).
 */
import {
  compareChecklistRow,
  matchPublishedChecklist,
  rowHasNoNumber,
  type ChecklistCardInput,
  type ChecklistCardMatch,
  type ChecklistMatchResult,
} from "../../lib/checklists/match-published-checklist";
import { claimedChipTokens, hasAttribute } from "./cardAttributes";
import type { PublishedChecklistStoredRow } from "./publishedChecklistCheck";

/** The fields of a stored card the row reads. */
export type NbCardForRow = {
  cardNumber: string;
  cardName: string;
  /** The names the card printed (`playerLinks.nameOnCard`), in card order. */
  playerLinks?: ReadonlyArray<{ nameOnCard: string }>;
  pendingPlayerNames?: ReadonlyArray<string>;
  pendingTeamNames?: ReadonlyArray<string>;
  /** An operator ruled this card shows no team. */
  teamNoneConfirmedAt?: number;
  cardVariation?: string;
  attributes?: ReadonlyArray<string>;
  printRun?: number;
  unnumberedPrintRun?: number;
};

/**
 * The row an NB card stands for. `teamNames` are the full names of the card's
 * own team rows, in order.
 *
 * - players: the names the card printed; a card with none of those reads its
 *   pending (unresolved) names, so a hand-added card still pairs by name;
 * - teams: the team rows' names, then pending team names not already listed;
 * - `noTeam`: the operator's no-team ruling, and only on a card that names no
 *   team (the ruling is cleared whenever a team is written);
 * - claims: RC, MGR and the card-type chips the card carries, its print runs;
 * - `variationName`: the card's own variation name.
 */
export function nbCardChecklistRow(
  card: NbCardForRow,
  teamNames: ReadonlyArray<string>,
): PublishedChecklistStoredRow {
  const number = card.cardNumber.trim();
  const printed = (card.playerLinks ?? []).map((l) => l.nameOnCard.trim()).filter(Boolean);
  const players =
    printed.length > 0
      ? printed
      : (card.pendingPlayerNames ?? []).map((n) => n.trim()).filter(Boolean);
  const teams: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...teamNames, ...(card.pendingTeamNames ?? [])]) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    teams.push(name);
  }
  const noTeam = card.teamNoneConfirmedAt !== undefined && teams.length === 0;
  const chips = claimedChipTokens(card.attributes).tokens;
  const variationName = card.cardVariation?.trim();
  return {
    number,
    players,
    teams,
    // A card with a player is named for the player; the card's own name stands
    // in only where there is none.
    ...(players.length === 0 && card.cardName.trim() ? { cardName: card.cardName.trim() } : {}),
    ...(rowHasNoNumber({ number }) ? { noNumber: true as const } : {}),
    ...(noTeam ? { noTeam: true as const } : {}),
    ...(card.printRun !== undefined ? { printRun: card.printRun } : {}),
    ...(card.unnumberedPrintRun !== undefined
      ? { unnumberedPrintRun: card.unnumberedPrintRun }
      : {}),
    ...(hasAttribute(card.attributes, "RC") ? { rookie: true as const } : {}),
    ...(hasAttribute(card.attributes, "MGR") ? { manager: true as const } : {}),
    ...(chips.length > 0 ? { chips } : {}),
    ...(variationName ? { variationName } : {}),
  };
}

/** The marketplace refs an NB card already holds, per side. */
export type NbRowRefs = { bsc?: string; sportlots?: string };

/**
 * NEO-779 — pair the fetched cards against the NB cards (as rows).
 *
 * Before names-first, a fetched card whose marketplace ref an NB card already
 * holds pairs with that card: an identity link, the same first tier the commit
 * resolves by, at full confidence. It pairs only on an exactly-one match on
 * each side: a card whose refs name two different NB cards, or a card an NB
 * card's ref is claimed by twice, is left to the matcher and, at the commit,
 * refused (the commit's own guards). Everything else is
 * `matchPublishedChecklist`, unchanged, over what the ref tier left.
 *
 * Returns the matcher's own result shape (indices into `cards` and `rows`
 * as given) and which cards the ref tier paired.
 */
export function matchAgainstNbCards(
  cards: readonly (ChecklistCardInput & { platformData?: { bsc?: { ref?: string }; sportlots?: { ref?: string } } })[],
  rows: readonly PublishedChecklistStoredRow[],
  rowRefs: readonly NbRowRefs[],
  options: { prefix?: string } = {},
): { result: ChecklistMatchResult; refPaired: Set<number> } {
  const rowsByRef = new Map<string, number[]>();
  rowRefs.forEach((refs, rowIndex) => {
    for (const [side, ref] of [["bsc", refs.bsc], ["sportlots", refs.sportlots]] as const) {
      if (!ref) continue;
      const key = `${side}\u0000${ref}`;
      const list = rowsByRef.get(key);
      if (list) list.push(rowIndex);
      else rowsByRef.set(key, [rowIndex]);
    }
  });
  // A card's candidate row: the one row any of its refs names, when that is one.
  const candidateRow = new Map<number, number>();
  cards.forEach((card, cardIndex) => {
    const hits = new Set<number>();
    for (const [side, ref] of [
      ["bsc", card.platformData?.bsc?.ref],
      ["sportlots", card.platformData?.sportlots?.ref],
    ] as const) {
      if (!ref) continue;
      for (const rowIndex of rowsByRef.get(`${side}\u0000${ref}`) ?? []) hits.add(rowIndex);
    }
    if (hits.size === 1) candidateRow.set(cardIndex, [...hits][0]);
  });
  const cardsPerRow = new Map<number, number>();
  for (const rowIndex of candidateRow.values()) {
    cardsPerRow.set(rowIndex, (cardsPerRow.get(rowIndex) ?? 0) + 1);
  }
  const refPairs: Array<{ cardIndex: number; rowIndex: number }> = [];
  candidateRow.forEach((rowIndex, cardIndex) => {
    if (cardsPerRow.get(rowIndex) === 1) refPairs.push({ cardIndex, rowIndex });
  });

  const pairedCards = new Set(refPairs.map((p) => p.cardIndex));
  const pairedRows = new Set(refPairs.map((p) => p.rowIndex));
  const restCards = cards.map((_, i) => i).filter((i) => !pairedCards.has(i));
  const restRows = rows.map((_, i) => i).filter((i) => !pairedRows.has(i));
  const sub = matchPublishedChecklist(
    restCards.map((i) => cards[i]),
    restRows.map((i) => rows[i]),
    options,
  );
  const cardAt = (i: number) => restCards[i];
  const rowAt = (i: number) => restRows[i];

  const matches: ChecklistCardMatch[] = [
    ...refPairs.map(({ cardIndex, rowIndex }): ChecklistCardMatch => ({
      cardIndex,
      rowIndex,
      via: "number",
      ...compareChecklistRow(cards[cardIndex], rows[rowIndex]),
    })),
    ...sub.matches.map((m) => ({ ...m, cardIndex: cardAt(m.cardIndex), rowIndex: rowAt(m.rowIndex) })),
  ].sort((a, b) => a.cardIndex - b.cardIndex);
  const unmatchedCardIndices = sub.unmatchedCardIndices.map(cardAt);
  const unusedRowIndices = sub.unusedRowIndices.map(rowAt);
  return {
    refPaired: pairedCards,
    result: {
      matches,
      unmatchedCardIndices,
      misreads: sub.misreads.map((m) => ({ cardIndex: cardAt(m.cardIndex), rowIndex: rowAt(m.rowIndex) })),
      misreadCount: sub.misreadCount,
      needsOperator: unmatchedCardIndices.length > 0 && unusedRowIndices.length > 0,
      unusedRowIndices,
      tiedCardIndices: sub.tiedCardIndices.map(cardAt),
      tiedRowIndices: sub.tiedRowIndices.map(rowAt),
      siblingRows: sub.siblingRows.map((s) => ({
        rowIndex: rowAt(s.rowIndex),
        parentCardIndex: cardAt(s.parentCardIndex),
      })),
    },
  };
}
