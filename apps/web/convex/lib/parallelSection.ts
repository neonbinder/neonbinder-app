/**
 * NEO-1107 — the parallel's OWN checklist section defines extra cards. Its
 * rows are read as a third list beside the two marketplaces and paired by the
 * linker's own rules (`parallelCardLink.ts`), so ties and variations follow one
 * rule. Jason, 2026-12-31: "if we have a checklist that explicitly states this
 * then fine". Pure: no database, no network. Nothing here is stored.
 */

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

/** The fields of a stored checklist row read here. */
export type SectionRow = {
  number: string;
  players: string[];
  teams: string[];
  noNumber?: boolean;
  cardName?: string;
  variationName?: string;
  chips?: string[];
};

/** One section row in the linker's shape; `index` is its place in the section. */
export type SectionCard = FetchedParallelCard & { index: number };

export type Prefixes = { nb?: string; fetched?: string };

/** The numbers, as printed, that are variations among `cards`. */
export function variationNumbersOf(
  cards: readonly Pick<FetchedParallelCard, "cardNumber" | "isVariation" | "cardVariation">[],
): Set<string> {
  return new Set(
    cards
      .filter((c) => !isNoNumber(c.cardNumber) && fetchedIsVariation(c))
      .map((c) => exactChecklistNumber(c.cardNumber)),
  );
}

/** A number with letters straight after its digits ("38b"). */
const LETTERED = /\d[A-Za-z]+$/;

/**
 * The section's rows as the linker reads a list. A row is a variation when it
 * carries a variation note, or when it prints the lettered number of a card
 * that is one (`variationNumbers`): the linker only pairs a variation with a
 * variation, and most files print a variation's number without a note.
 */
export function sectionRowsAsCards(
  rows: readonly SectionRow[],
  variationNumbers: ReadonlySet<string>,
): SectionCard[] {
  return rows.map((row, index) => {
    const number = row.noNumber ? "" : row.number.trim();
    const name = row.variationName?.trim();
    const isVariation =
      !!name || (LETTERED.test(number) && variationNumbers.has(exactChecklistNumber(number)));
    return {
      index,
      ref: `section:${index}`,
      cardNumber: number,
      cardName: row.players.length > 0 ? row.players.join(" / ") : (row.cardName ?? ""),
      players: row.players,
      teams: row.teams,
      ...(isVariation ? { isVariation: true } : {}),
      ...(name ? { cardVariation: name } : {}),
      ...(row.chips?.length ? { attributes: row.chips } : {}),
    };
  });
}

/**
 * NEO-1109 — how the section spells a card's number: its rows of that number,
 * capitals aside, with the same player(s), regular or variation. Undefined when
 * there is none, or when they are spelled two ways. By player, because numbers
 * made of initials ("SA-JD", "SA-Jd") can be two people's cards.
 */
export function sectionSpelling(
  section: readonly SectionCard[],
  nameTags: NameTagSet,
): (card: FetchedParallelCard) => string | undefined {
  const byNumber = new Map<string, SectionCard[]>();
  for (const row of section) {
    if (isNoNumber(row.cardNumber)) continue;
    const key = row.cardNumber.trim().toLowerCase();
    const on = byNumber.get(key);
    if (on) on.push(row);
    else byNumber.set(key, [row]);
  }
  const finders = new Map<string, ReturnType<typeof sameWhoFinder>>();
  return (card) => {
    const key = card.cardNumber.trim().toLowerCase();
    const on = byNumber.get(key);
    if (!on) return undefined;
    let sameWhoAs = finders.get(key);
    if (!sameWhoAs) {
      sameWhoAs = sameWhoFinder(on.map((row) => rowAsCard(row, row.ref)), nameTags);
      finders.set(key, sameWhoAs);
    }
    const spellings = new Set(sameWhoAs(card).flat().map((i) => on[i].cardNumber.trim()));
    return spellings.size === 1 ? [...spellings][0] : undefined;
  };
}

export type SectionPairs = {
  /** NB card id → the one section row that is it. */
  rowBySourceId: Map<string, SectionCard>;
  /** Rows no NB card matches at all. */
  unpaired: SectionCard[];
  /** Rows some NB card matches and none is paired with: a tie. */
  tied: SectionCard[];
};

export function pairSectionWithSource(
  section: readonly SectionCard[],
  source: readonly LinkableNbCard[],
  prefixes: Prefixes,
  nameTags: NameTagSet,
): SectionPairs {
  const result = linkCardsToSide(source, section, prefixes, { nameTags });
  const rowBySourceId = new Map<string, SectionCard>();
  for (const [id, outcome] of result.outcomes) {
    if (outcome.kind === "linked") rowBySourceId.set(id, outcome.card as SectionCard);
  }
  return {
    rowBySourceId,
    unpaired: result.unclaimed as SectionCard[],
    tied: [...result.contested, ...result.tied] as SectionCard[],
  };
}

/**
 * Which of `targets` any of `claimers` matches, paired or tied. Used both ways:
 * the marketplace rows a section lists, and the section rows a list carries.
 * `partialList`: one of the two is only part of a list (see `LinkOptions`).
 */
export function claimedByAny<T extends FetchedParallelCard>(
  claimers: readonly FetchedParallelCard[],
  targets: readonly T[],
  prefixes: Prefixes,
  nameTags: NameTagSet,
  partialList?: boolean,
): Set<T> {
  if (claimers.length === 0 || targets.length === 0) return new Set();
  return claimedByCards(
    claimers.map((row, i) => rowAsCard(row, String(i))),
    targets,
    prefixes,
    nameTags,
    partialList,
  );
}

/** `claimedByAny` with NB cards as the claimers. */
export function claimedByCards<T extends FetchedParallelCard>(
  cards: readonly LinkableNbCard[],
  targets: readonly T[],
  prefixes: Prefixes,
  nameTags: NameTagSet,
  partialList?: boolean,
): Set<T> {
  if (cards.length === 0 || targets.length === 0) return new Set();
  const unclaimed = new Set<FetchedParallelCard>(
    linkCardsToSide(cards, targets, prefixes, { nameTags, partialList }).unclaimed,
  );
  return new Set(targets.filter((t) => !unclaimed.has(t)));
}

/**
 * NEO-1107 — per born card, the number on its OWN section row: the one of
 * `rows` the linker pairs with it and with no other born card. `rows` are the
 * section rows that are no other card's. That number holds no letter against
 * the card itself (`bornVariationNumbers`).
 */
export function ownSectionNumbers<C extends Omit<FetchedParallelCard, "ref">>(
  born: readonly C[],
  rows: readonly SectionCard[],
  prefixes: Prefixes,
  nameTags: NameTagSet,
): Map<C, string> {
  const out = new Map<C, string>();
  if (born.length === 0 || rows.length === 0) return out;
  // The born cards are part of the parallel's list, so no name-only pair.
  const { outcomes } = linkCardsToSide(
    born.map((card, i) => rowAsCard({ ...card, ref: "" }, String(i))),
    rows,
    prefixes,
    { nameTags, partialList: true },
  );
  born.forEach((card, i) => {
    const outcome = outcomes.get(String(i));
    if (outcome?.kind === "linked") out.set(card, outcome.card.cardNumber);
  });
  return out;
}
