/**
 * NEO-752 — which of a collected parallel's marketplace cards are NEW.
 *
 * Jason, 2026-12-07: "If there are any listings associated with a card then
 * we should not do a full rebuild, rather we should query all marketplaces
 * and see if there are any additional new cards to add and only add those."
 *
 * Pure: no database, no network. The caller fetches each side, reads the
 * parallel's existing cards and the insert's source cards, and writes what
 * this returns. Nothing here deletes, renames or re-links an existing card.
 *
 * Every pairing is production's own, called as it is, never re-derived:
 *
 *   1. A fetched card whose ref a parallel card already holds on that side is
 *      ALREADY HERE.
 *   2. The rest go to `linkCardsToSide` against the parallel's cards that hold
 *      no ref on that side, with the parallel's prefix on both ends (as the
 *      build links the parallel's own cards). A match is ALREADY HERE and
 *      untouched. A card the linker left claimed but unlinked (a rival, an
 *      ambiguity) is a TIE, never given to the first candidate. A card nobody
 *      claimed is NEW. (NEO-779: the linker's `linked` pairs are also returned
 *      as `attach`, for the link mode to put the fetched ref on that card.)
 *
 *      NEO-1107 — a held variation's letter could be NB's own
 *      (`bornVariationNumbers`) when the parent has no card on that number and
 *      has that player's regular card on the plain one. Such a letter is not
 *      read as printed:
 *        - its ref on the other side is on a row fetched in this run: the
 *          linker gets the card under that row's number (the stored number
 *          never changes);
 *        - no such row: a pair is kept only on equal variation names
 *          (`variationNamesEqual`), else card and row are left a TIE; and a
 *          row of that card's number stem, player(s) and variation name that
 *          nothing took is a TIE too, never NEW.
 *   3. The NEW cards go to `linkCardsToSide` against the insert's source cards
 *      (the build's own source linking, `buildParallelChecklist` step 4, with
 *      the source's prefix on the NB end and the parallel's on the fetched
 *      end). A new card that pairs with a source card whose `cardKey` is not on
 *      the parallel is a COPY of it. One whose key is already on the parallel
 *      is a TIE. A card no source card claims is BORN from the marketplace
 *      row, and so (NEO-1107) is one that source cards claim and none is paired
 *      with, unless a claimant is already on the parallel or an unlinked copy
 *      is plausibly that card: those are TIES. A card the source left out of
 *      its own list is not born (`leftOut`), unless the parallel's own
 *      checklist section lists it.
 *   4. Across sides, a BORN card of one side and a BORN card of the other
 *      share one NB card only on an exactly-one pair (`linkCardsToSide` with
 *      one side's cards as the NB cards and the other's as the fetched ones);
 *      a rival is a TIE on both sides.
 *
 * A BORN card's number is the marketplace's number as given, trimmed, as the
 * checklist commit stores a synced card's: the one `preferCardNumber` picks
 * across sides (BSC first on a tie). Nothing strips the parallel's prefix, so a
 * born "CH-142" reads like a copy paired by prefix, which keeps "CH-142".
 * A COPY's number is the build's own rule (NEO-616), which needs the checklist
 * facts the action reads: the planner hands back each copy's `prefixNumber` (the
 * number a side prints for its own copy, the linker's `ownNumbers`), and the
 * action applies `buildParallelChecklist`'s own `ownNumber` expression to it.
 */

import {
  cardKey,
  fetchedIsVariation,
  linkCardsToSide,
  rowClaimants,
  sameWhoFinder,
  stemKeyOf,
  variationNameKeys,
  variationNamesEqual,
  type FetchedParallelCard,
  type LinkableNbCard,
} from "./parallelCardLink";
import { leftoversLeftOutOnSource } from "./parallelSourceList";
import {
  cardNumberAgreeKeys,
  cardNumberClass,
  exactChecklistNumber,
  isNoNumber,
  MAX_CARD_NUMBER_LENGTH,
  preferCardNumber,
  strippedCardNumber,
} from "../../lib/cards/card-number";
import { nextVariationNumber } from "../../lib/cards/variations";
import type { NameTagSet } from "../../lib/cards/staff-code-tokens";
import type { PlatformSide } from "../platformSlots";

const SIDES: readonly PlatformSide[] = ["bsc", "sportlots"];

/** One card already on the parallel, with the refs it holds. */
export type ExistingParallelCard = LinkableNbCard & {
  bscRef?: string;
  slRef?: string;
};

export type NewParallelCardsInput = {
  /** Every card already on the parallel. */
  existing: readonly ExistingParallelCard[];
  /** The insert's NB cards the parallel is a copy of. */
  source: readonly LinkableNbCard[];
  /**
   * What each side that was asked returned. A side that was skipped (paused,
   * not attached) is absent, and contributes nothing.
   */
  fetched: Partial<Record<PlatformSide, readonly FetchedParallelCard[]>>;
  /**
   * `source`: the `cardNumberPrefix` in force on the insert's chain;
   * `parallel`: the one on the parallel's.
   */
  prefixes: { source?: string; parallel?: string };
  /** NEO-915 — the tags a name's end may hold, read once per action (see `LinkOptions`). */
  nameTags: NameTagSet;
  /**
   * NEO-1107 — `source` with each card's `asListed` for that side. Absent, the
   * side reads `source`.
   */
  sourceBySide?: Partial<Record<PlatformSide, readonly LinkableNbCard[]>>;
  /**
   * NEO-1107 — ids of the source cards that hold a ref on each side: only
   * their variation names are that marketplace's own (see `LinkOptions`).
   */
  sourceRefs?: Partial<Record<PlatformSide, ReadonlySet<string>>>;
  /** NEO-1107 — the source's own listed rows no source card holds, per side. */
  sourceLeftOut?: Partial<Record<PlatformSide, readonly FetchedParallelCard[]>>;
  /** NEO-1107 — fetched cards the parallel's own checklist section lists. */
  listedBySection?: ReadonlySet<FetchedParallelCard>;
  /**
   * NEO-1107 — the copies the caller will make from no marketplace row (its
   * checklist section's), chosen provisionally against the rows that may be born
   * (`candidates`): a contested row is withheld beside one of them too.
   * `copied` are the source cards this plan already copies.
   */
  otherCopies?: (
    candidates: readonly FetchedParallelCard[],
    copied: ReadonlySet<string>,
  ) => readonly RebuildCopyFacts[];
};

/** A new marketplace card that pairs with a source card the parallel lacks. */
export type PlannedCopy = {
  sourceCardId: string;
  bsc?: FetchedParallelCard;
  sportlots?: FetchedParallelCard;
  /**
   * NEO-616 — the number a side prints for this copy when the copy has its own
   * (`SideLinkResult.ownNumbers`; both sides: the one `preferCardNumber` picks,
   * BSC first on a tie). The build's `candidateNumber`: absent, the action falls
   * back to the parallel's own published-checklist row, exactly as the rebuild
   * does, then lets `preferCardNumber` weigh it against the source's number.
   */
  prefixNumber?: string;
};

/** A new marketplace card no source card claims. */
export type PlannedBorn = {
  /** The marketplace's number as given, trimmed; across sides the one NB prefers. */
  cardNumber: string;
  bsc?: FetchedParallelCard;
  sportlots?: FetchedParallelCard;
};

export type NewParallelCardsPlan = {
  /** In source order. */
  copies: PlannedCopy[];
  /** BSC's cards first (fetch order), then SportLots-only ones. */
  born: PlannedBorn[];
  /**
   * Cards left for the operator, per side, in fetch order: a rival, an
   * ambiguity, a source card already on the parallel, or a cross-side rival.
   */
  ties: Record<PlatformSide, FetchedParallelCard[]>;
  /** NEO-1107 — new cards not born because the source left them out, in fetch order. */
  leftOut: Record<PlatformSide, FetchedParallelCard[]>;
  /**
   * Cards the parallel already has, per side, in fetch order: a ref one of its
   * cards holds, or a card the linker pairs with one that holds none.
   */
  alreadyHere: Record<PlatformSide, FetchedParallelCard[]>;
  /**
   * NEO-779 — step 2's pairs: a fetched card that pairs exactly once (the
   * linker's own `linked`) with a parallel card holding NO ref on that side.
   * Read by the link mode, which attaches the ref to that card; the add-only
   * build (NEO-752) never reads it. A tie is never here. In fetch order per
   * side, BSC first.
   */
  attach: PlannedAttach[];
};

/** One existing parallel card and the fetched card whose ref it is to hold. */
export type PlannedAttach = {
  cardId: string;
  side: PlatformSide;
  card: FetchedParallelCard;
};

const refOn = (card: ExistingParallelCard, side: PlatformSide): string | undefined =>
  side === "bsc" ? card.bscRef : card.slRef;

/** A fetched card read as an NB card, to ask the linker about the other side. */
function asLinkable(f: FetchedParallelCard, id: string): LinkableNbCard {
  return {
    id,
    cardNumber: f.cardNumber,
    cardName: f.cardName,
    namesOnCard: (f.players ?? []).map((n) => n.trim()).filter(Boolean),
    isTeamCard: false,
    isVariation: fetchedIsVariation(f),
    ...(f.cardVariation?.trim() ? { cardVariation: f.cardVariation } : {}),
  };
}

/**
 * Step 4 of the add-new plan, and the rebuild's too (NEO-917): the marketplace
 * cards no source card claims, on each side, become the cards BORN from them.
 * A BSC card and a SportLots card share one born card only on an exactly-one
 * pair (`linkCardsToSide` with one side's cards as the NB cards and the other's
 * as the fetched ones); a rival is a TIE on both sides, left for the operator.
 * A born card's number is the marketplace's number as given, trimmed; across
 * sides the one `preferCardNumber` picks (BSC first on a tie). BSC's cards
 * first (fetch order), then SportLots-only ones.
 */
export function pairLeftoverAcrossSides(
  leftover: Record<PlatformSide, readonly FetchedParallelCard[]>,
  parallelPrefix: string | undefined,
  nameTags: NameTagSet,
): { born: PlannedBorn[]; ties: Record<PlatformSide, FetchedParallelCard[]> } {
  const ties: Record<PlatformSide, FetchedParallelCard[]> = { bsc: [], sportlots: [] };
  const born: PlannedBorn[] = [];
  const strip = (f: FetchedParallelCard): string => f.cardNumber.trim();
  const bscLeft = leftover.bsc;
  const slLeft = leftover.sportlots;
  const paired = new Set<FetchedParallelCard>();
  if (bscLeft.length > 0 && slLeft.length > 0) {
    const asNb = bscLeft.map((f, i) => asLinkable(f, String(i)));
    // Leftovers of each side, named by two marketplaces (NEO-1107).
    const across = linkCardsToSide(asNb, slLeft, {
      nb: parallelPrefix,
      fetched: parallelPrefix,
    }, { nameTags, partialList: true, variationNamesFrom: new Set() });
    const slUnclaimed = new Set(across.unclaimed);
    const slTaken = new Set<FetchedParallelCard>();
    bscLeft.forEach((b, i) => {
      const outcome = across.outcomes.get(String(i));
      if (outcome?.kind === "linked") {
        slTaken.add(outcome.card);
        paired.add(b);
        paired.add(outcome.card);
        born.push({
          cardNumber: preferCardNumber(strip(b), strip(outcome.card)),
          bsc: b,
          sportlots: outcome.card,
        });
      } else if (outcome?.kind === "ambiguous") {
        paired.add(b);
        ties.bsc.push(b);
      }
    });
    for (const s of slLeft) {
      if (slTaken.has(s)) continue;
      if (!slUnclaimed.has(s)) {
        paired.add(s);
        ties.sportlots.push(s);
      }
    }
  }
  for (const b of bscLeft) {
    if (!paired.has(b)) born.push({ cardNumber: strip(b), bsc: b });
  }
  for (const s of slLeft) {
    if (!paired.has(s)) born.push({ cardNumber: strip(s), sportlots: s });
  }
  return { born, ties };
}

/** A number ending in letters straight after its digits ("401b"). */
const LETTERED_NUMBER = /^(.*\d)[A-Za-z]+$/;

/**
 * NEO-1107 — is the parent's REGULAR card of `who` on `number` (its set prefix
 * already off; `cardNumbersAgree`, `sameWhoFinder`)? One finder per agree key:
 * many numbers can share a key ("AAA1" and "BAA1" both read as "1").
 */
function parentRegularCards(
  parents: readonly LinkableNbCard[],
  sourcePrefix: string | undefined,
  nameTags: NameTagSet,
): (number: string, who: FetchedParallelCard) => boolean {
  const byKey = new Map<string, LinkableNbCard[]>();
  for (const card of parents) {
    if (card.isVariation) continue;
    const number = strippedCardNumber(card.cardNumber, sourcePrefix, false);
    for (const key of cardNumberAgreeKeys(number).held) {
      const on = byKey.get(key);
      if (on) on.push(card);
      else byKey.set(key, [card]);
    }
  }
  const finders = new Map<string, ReturnType<typeof sameWhoFinder>>();
  return (number, who) =>
    cardNumberAgreeKeys(number).sought.some((key) => {
      let sameWhoAs = finders.get(key);
      if (!sameWhoAs) {
        const on = byKey.get(key);
        if (!on) return false;
        finders.set(key, (sameWhoAs = sameWhoFinder(on, nameTags)));
      }
      return sameWhoAs(who).some((positions) => positions.length > 0);
    });
}

/** A card about to be born, as `bornVariationNumbers` reads it. */
export type BornNumbered = {
  cardNumber: string;
  cardName: string;
  players: readonly string[];
  isVariation?: boolean;
  cardVariation?: string;
};

/**
 * NEO-1107 — the lettered numbers for the born variations the parent set does
 * not have. Jason, 2027-01-01: "when a parallel has a variation that its parent
 * set doesn't, and its plain number belongs to that player's regular card in
 * the parent, NB gives it the next free letter, starting at 'b'. The BSC link
 * isn't affected." "The 'b' rule would only apply to cards BSC marks, or that
 * the checklist names as a variation."
 *
 * A born card takes a letter when all of these hold:
 *   - its row marks it a variation (the flag, or a variation name);
 *   - its number ends in a digit (no letter of its own, not NNO);
 *   - a parent card that is not a variation agrees on that number
 *     (`cardNumbersAgree`, each side's own set prefix off) and shows the same
 *     player(s) (`sameWhoFinder`).
 * A number here is taken when the parent has it, it is in `taken` (the
 * parallel's cards, this run's copies, and every row the lists and the
 * checklist section print, built or not), or a born card has it. A card's own
 * checklist row (`ownRowNumbers`) is the one thing in `taken` that holds
 * nothing against it: the row is that card.
 *
 * When that row prints the card's number with letters ("401c" for "401"), the
 * card takes the row's number if nothing else holds it, since NB prefers
 * letters when sources differ. The row is in `taken`, so no other card can be
 * given that number first. Every other card takes the first free letter from
 * "b", in `born`'s order. With none free, or past `MAX_CARD_NUMBER_LENGTH`,
 * the card keeps the source's number. The answer holds only the cards
 * renumbered.
 *
 * Numbers are looked up by their `cardNumberAgreeKeys`, never compared pair by
 * pair: a set can put thousands of variations on one number.
 */
export function bornVariationNumbers<C extends BornNumbered>(
  born: readonly C[],
  input: {
    /** Every card of the parent set. */
    parents: readonly LinkableNbCard[];
    taken: readonly string[];
    /**
     * Per born card, the number on its own checklist section row
     * (`ownSectionNumbers`). Each is one of `taken`.
     */
    ownRowNumbers?: ReadonlyMap<C, string>;
    prefixes: { source?: string; parallel?: string };
    nameTags: NameTagSet;
  },
): Map<C, string> {
  const out = new Map<C, string>();
  const variations = born.filter(fetchedIsVariation);
  if (variations.length === 0) return out;
  const { parents, prefixes, nameTags } = input;
  const ofSource = (n: string) => strippedCardNumber(n, prefixes.source, false);
  const ofParallel = (n: string) => strippedCardNumber(n, prefixes.parallel, false);

  /** Every number spoken for, counted by the keys an agreeing number seeks. */
  const takenKeys = new Map<string, number>();
  const take = (number: string) => {
    for (const key of cardNumberAgreeKeys(number).held) {
      takenKeys.set(key, (takenKeys.get(key) ?? 0) + 1);
    }
  };
  for (const card of parents) take(ofSource(card.cardNumber));
  for (const number of input.taken) take(ofParallel(number));
  for (const card of born) take(ofParallel(card.cardNumber));
  /** Is the number taken by anything but the one holder of `own`'s keys? */
  const isTaken = (candidate: string, own?: ReadonlySet<string>): boolean =>
    cardNumberAgreeKeys(ofParallel(candidate)).sought.some(
      (key) => (takenKeys.get(key) ?? 0) > (own?.has(key) ? 1 : 0),
    );

  const onRegularCard = parentRegularCards(parents, prefixes.source, nameTags);

  /**
   * Numbers with no letter left: taken only grows, so none comes free. A card
   * with its own checklist row is asked for itself.
   */
  const full = new Set<string>();
  for (const card of variations) {
    if (!/\d$/.test(exactChecklistNumber(card.cardNumber))) continue;
    const ownRow = input.ownRowNumbers?.get(card);
    const own =
      ownRow === undefined
        ? undefined
        : new Set(cardNumberAgreeKeys(ofParallel(ownRow)).held);
    if (!own && full.has(card.cardNumber)) continue;
    const who = { ref: "", cardNumber: card.cardNumber, cardName: card.cardName, players: [...card.players] };
    const number = ofParallel(card.cardNumber);
    if (!onRegularCard(number, who)) continue;
    // The card's own row, when it prints this number with letters and no one
    // else holds it.
    const printed = ownRow === undefined ? "" : ofParallel(ownRow);
    const listedLetter =
      ownRow !== undefined &&
      ownRow.length <= MAX_CARD_NUMBER_LENGTH &&
      printed.startsWith(number) &&
      /^[A-Z]+$/.test(printed.slice(number.length)) &&
      !isTaken(ownRow, own)
        ? ownRow
        : undefined;
    const lettered =
      listedLetter ??
      nextVariationNumber(card.cardNumber, (candidate) => isTaken(candidate, own));
    if (lettered === undefined) {
      if (!own) full.add(card.cardNumber);
      continue;
    }
    if (lettered.length > MAX_CARD_NUMBER_LENGTH) continue;
    take(ofParallel(lettered));
    out.set(card, lettered);
  }
  return out;
}

/** One copy of a rebuild, reduced to what `withholdLeftoverSeenOnACopy` reads. */
export type RebuildCopyFacts = {
  /** The insert card the copy is made from (who is on it, whether a variation). */
  card: LinkableNbCard;
  /** The number the copy will carry. */
  cardNumber: string;
  /** Which sides the copy holds a link on. */
  linked: Record<PlatformSide, boolean>;
};

/**
 * NEO-1107 — the parallel's cards as the plan reads their numbers. Only a
 * variation whose letter could be NB's is read differently: the parent has no
 * card on that number, and has that player's regular card on the plain one.
 * Its ref on a row fetched in this run gives that row's number (both sides: the
 * one `preferCardNumber` picks, BSC first on a tie). `unsure` are the ids of
 * those with no such row.
 */
function heldAsPrinted(
  input: NewParallelCardsInput,
): { read: ExistingParallelCard[]; unsure: Set<string> } {
  const { existing, source, fetched, prefixes, nameTags } = input;
  /** Per side, ref → its row's number; null where one ref's rows differ. */
  const numberByRef: Record<PlatformSide, Map<string, string | null>> = {
    bsc: new Map(),
    sportlots: new Map(),
  };
  for (const side of SIDES) {
    for (const f of fetched[side] ?? []) {
      const seen = numberByRef[side].get(f.ref);
      const number = f.cardNumber.trim();
      numberByRef[side].set(f.ref, seen === undefined || seen === number ? number : null);
    }
  }
  let parentKeys: Set<string> | undefined;
  let onRegularCard: ReturnType<typeof parentRegularCards> | undefined;
  const letterCouldBeNbs = (card: ExistingParallelCard): boolean => {
    const number = strippedCardNumber(card.cardNumber, prefixes.parallel, false);
    const plain = LETTERED_NUMBER.exec(number)?.[1];
    if (plain === undefined) return false;
    parentKeys ??= new Set(
      source.flatMap(
        (c) =>
          cardNumberAgreeKeys(strippedCardNumber(c.cardNumber, prefixes.source, false)).held,
      ),
    );
    if (cardNumberAgreeKeys(number).sought.some((key) => parentKeys!.has(key))) return false;
    onRegularCard ??= parentRegularCards(source, prefixes.source, nameTags);
    return onRegularCard(plain, {
      ref: "",
      cardNumber: card.cardNumber,
      cardName: card.cardName,
      players: card.namesOnCard,
    });
  };

  const unsure = new Set<string>();
  const read = existing.map((card) => {
    if (!card.isVariation || !letterCouldBeNbs(card)) return card;
    let printed: string | undefined;
    for (const side of SIDES) {
      const ref = refOn(card, side);
      const number = ref ? numberByRef[side].get(ref) : undefined;
      if (typeof number !== "string") continue;
      printed = printed === undefined ? number : preferCardNumber(printed, number);
    }
    if (printed !== undefined) return { ...card, cardNumber: printed };
    unsure.add(card.id);
    return card;
  });
  return { read, unsure };
}

/**
 * NEO-1107 — may a row be one of `cards`: the same number stem (the parallel's
 * prefix off), player(s) and variation name? A row with no number is not.
 */
function namesakeOnStem(
  cards: readonly ExistingParallelCard[],
  prefix: string | undefined,
  nameTags: NameTagSet,
): (row: FetchedParallelCard) => boolean {
  const keysOf = (cardNumber: string, variation: string | undefined): string[] =>
    variationNameKeys(variation).map((name) => `${stemKeyOf(cardNumber, prefix)}\u0000${name}`);
  const byKey = new Map<string, ExistingParallelCard[]>();
  for (const card of cards) {
    for (const key of keysOf(card.cardNumber, card.cardVariation)) {
      const on = byKey.get(key);
      if (on) on.push(card);
      else byKey.set(key, [card]);
    }
  }
  const finders = new Map<string, ReturnType<typeof sameWhoFinder>>();
  return (row) =>
    !isNoNumber(row.cardNumber) &&
    keysOf(row.cardNumber, row.cardVariation).some((key) => {
      let sameWhoAs = finders.get(key);
      if (!sameWhoAs) {
        const on = byKey.get(key);
        if (!on) return false;
        finders.set(key, (sameWhoAs = sameWhoFinder(on, nameTags)));
      }
      return sameWhoAs(row).some((positions) => positions.length > 0);
    });
}

/**
 * NEO-917 — a leftover marketplace card from one side is NOT born when a copy
 * lacks that side and is plausibly the same card: the same player(s) (the
 * linker's own name test, `sameWhoFinder`), or the same number and variation
 * flag. It stays counted for the operator instead of becoming a second card
 * beside the copy. The add-new build applies it (NEO-1107) only to cards the
 * source cards contest.
 *
 * NEO-1107 — a card with no number never matches by number. And a copy linked
 * on NEITHER side is the same player's card only when the numbers agree or are
 * of different kinds: unlinked copies are common, and a player's second card
 * is not the first one.
 */
export function withholdLeftoverSeenOnACopy(
  leftover: Record<PlatformSide, readonly FetchedParallelCard[]>,
  copies: readonly RebuildCopyFacts[],
  nameTags: NameTagSet,
): {
  kept: Record<PlatformSide, FetchedParallelCard[]>;
  withheld: Record<PlatformSide, FetchedParallelCard[]>;
} {
  const kept: Record<PlatformSide, FetchedParallelCard[]> = { bsc: [], sportlots: [] };
  const withheld: Record<PlatformSide, FetchedParallelCard[]> = { bsc: [], sportlots: [] };
  for (const side of SIDES) {
    if (leftover[side].length === 0) continue;
    // The copies lacking this side, by number and by who, read once.
    const lacking = copies.filter((c) => !c.linked[side]);
    const numbersOf = lacking.map((c) => ({
      own: exactChecklistNumber(c.cardNumber),
      insert: exactChecklistNumber(c.card.cardNumber),
      cardClass: cardNumberClass(c.cardNumber),
    }));
    const byNumber = new Set<string>();
    lacking.forEach((c, i) => {
      for (const n of [numbersOf[i].own, numbersOf[i].insert]) {
        byNumber.add(`${c.card.isVariation ? 1 : 0}\u0000${n}`);
      }
    });
    const sameWhoAs = sameWhoFinder(lacking.map((c) => c.card), nameTags);
    for (const f of leftover[side]) {
      const number = isNoNumber(f.cardNumber) ? null : exactChecklistNumber(f.cardNumber);
      const fetchedClass = cardNumberClass(f.cardNumber);
      const sameNumberAndFlag =
        number !== null && byNumber.has(`${fetchedIsVariation(f) ? 1 : 0}\u0000${number}`);
      const seen =
        sameNumberAndFlag ||
        sameWhoAs(f).some((positions) =>
          positions.some((i) => {
            const c = lacking[i];
            const numberAgrees =
              number !== null &&
              (numbersOf[i].own === number || numbersOf[i].insert === number);
            return (
              c.linked.bsc ||
              c.linked.sportlots ||
              numberAgrees ||
              numbersOf[i].cardClass !== fetchedClass
            );
          }),
        );
      (seen ? withheld : kept)[side].push(f);
    }
  }
  return { kept, withheld };
}

/**
 * NEO-1107 — how many cards a per-side list of rows is (a card both sides list
 * counts once, paired as the born cards are), and the rows to name them by.
 */
export function cardsAcrossSides(
  rows: Record<PlatformSide, readonly FetchedParallelCard[]>,
  parallelPrefix: string | undefined,
  nameTags: NameTagSet,
): FetchedParallelCard[] {
  const paired = pairLeftoverAcrossSides(rows, parallelPrefix, nameTags);
  return [
    ...paired.born.map((b) => (b.bsc ?? b.sportlots)!),
    ...paired.ties.bsc,
    ...paired.ties.sportlots,
  ];
}

export function planNewParallelCards(
  input: NewParallelCardsInput,
): NewParallelCardsPlan {
  const { existing, source, fetched, prefixes, nameTags } = input;
  const { read, unsure } = heldAsPrinted(input);
  const variationOf = new Map(existing.map((c) => [c.id, c.cardVariation]));
  // A source card is on the parallel under a held card's stored number or its
  // printed one.
  const parallelKeys = new Set([...existing, ...read].map((c) => cardKey(c, nameTags)));
  const sourceById = new Map(source.map((c) => [c.id, c]));
  const sourceOrder = new Map(source.map((c, i) => [c.id, i]));

  const alreadyHere: Record<PlatformSide, Set<FetchedParallelCard>> = {
    bsc: new Set(),
    sportlots: new Set(),
  };
  const ties: Record<PlatformSide, Set<FetchedParallelCard>> = {
    bsc: new Set(),
    sportlots: new Set(),
  };
  const attachBySide: Record<PlatformSide, Map<FetchedParallelCard, string>> = {
    bsc: new Map(),
    sportlots: new Map(),
  };
  const copiesBySource = new Map<string, PlannedCopy>();
  /** Per source card, the number a side prints for its own copy (NEO-616). */
  const prefixNumbers = new Map<string, Partial<Record<PlatformSide, string>>>();
  /** Per side, the new cards no source card claims. */
  const leftover: Record<PlatformSide, FetchedParallelCard[]> = {
    bsc: [],
    sportlots: [],
  };
  /** Per side, the new cards source cards claim and none is paired with. */
  const contested: Record<PlatformSide, FetchedParallelCard[]> = {
    bsc: [],
    sportlots: [],
  };

  for (const side of SIDES) {
    const list = fetched[side] ?? [];
    if (list.length === 0) continue;

    // 1. A ref a parallel card already holds on this side.
    const heldRefs = new Set<string>();
    for (const card of existing) {
      const ref = refOn(card, side);
      if (ref) heldRefs.add(ref);
    }
    const rest: FetchedParallelCard[] = [];
    for (const f of list) {
      if (heldRefs.has(f.ref)) alreadyHere[side].add(f);
      else rest.push(f);
    }

    // 2. The parallel's own cards that hold no ref here, against the rest.
    const unlinkedExisting = read.filter((c) => !refOn(c, side));
    // Part of each list, and none of these cards is named by this side.
    const own = linkCardsToSide(unlinkedExisting, rest, {
      nb: prefixes.parallel,
      fetched: prefixes.parallel,
    }, { nameTags, partialList: true, variationNamesFrom: new Set() });
    const taken = new Set<FetchedParallelCard>();
    for (const [cardId, outcome] of own.outcomes) {
      if (outcome.kind !== "linked") continue;
      // NEO-1107 — a card whose letter could be NB's pairs on equal names
      // only; otherwise the row stays claimed and unlinked, a tie.
      if (
        unsure.has(cardId) &&
        !variationNamesEqual(variationOf.get(cardId), outcome.card.cardVariation)
      ) {
        continue;
      }
      taken.add(outcome.card);
      attachBySide[side].set(outcome.card, cardId);
    }
    const unclaimed = new Set(own.unclaimed);
    // NEO-1107 — a row an unsure card may be is never a new card.
    const mayBeUnsure = namesakeOnStem(
      unlinkedExisting.filter((c) => unsure.has(c.id)),
      prefixes.parallel,
      nameTags,
    );
    const fresh: FetchedParallelCard[] = [];
    for (const f of rest) {
      if (taken.has(f)) alreadyHere[side].add(f);
      else if (unclaimed.has(f) && !mayBeUnsure(f)) fresh.push(f);
      else ties[side].add(f);
    }
    if (fresh.length === 0) continue;

    // 3. The new cards against the insert's source cards.
    // NEO-917 — a source card already on the parallel takes no ending: a new
    // card "S-ABA" is not its twin when the parallel already holds "S-AB".
    const sideSource = input.sourceBySide?.[side] ?? source;
    const onParallel = sideSource.filter((c) => parallelKeys.has(cardKey(c, nameTags)));
    const sourcePrefixes = { nb: prefixes.source, fetched: prefixes.parallel };
    // `fresh` is what is left of the side's list (NEO-1107).
    const sourceOptions = {
      nameTags,
      partialList: true,
      variationNamesFrom: input.sourceRefs?.[side] ?? new Set<string>(),
    };
    const toSource = linkCardsToSide(sideSource, fresh, sourcePrefixes, {
      ...sourceOptions,
      noEndingFor: new Set(onParallel.map((c) => c.id)),
    });
    // A source card already on the parallel claims this card by its key; those
    // cards are indexed once, and only when a card is contested.
    let onParallelClaimants: ReturnType<typeof rowClaimants> | undefined;
    const claimedOnParallel = (f: FetchedParallelCard): boolean => {
      if (onParallel.length === 0) return false;
      onParallelClaimants ??= rowClaimants(onParallel, sourcePrefixes, sourceOptions);
      return onParallelClaimants(f) > 0;
    };
    const claimed = new Set<FetchedParallelCard>();
    for (const [sourceId, outcome] of toSource.outcomes) {
      if (outcome.kind !== "linked") continue;
      claimed.add(outcome.card);
      const sourceCard = sourceById.get(sourceId);
      if (!sourceCard) continue;
      if (parallelKeys.has(cardKey(sourceCard, nameTags))) {
        ties[side].add(outcome.card);
        continue;
      }
      const copy = copiesBySource.get(sourceId) ?? { sourceCardId: sourceId };
      copy[side] = outcome.card;
      const own = toSource.ownNumbers.get(sourceId);
      if (own !== undefined) {
        const numbers = prefixNumbers.get(sourceId) ?? {};
        numbers[side] = own;
        prefixNumbers.set(sourceId, numbers);
      }
      copiesBySource.set(sourceId, copy);
    }
    const sourceUnclaimed = new Set(toSource.unclaimed);
    const sourceContested = new Set(toSource.contested);
    for (const f of fresh) {
      if (claimed.has(f)) continue;
      if (sourceUnclaimed.has(f)) leftover[side].push(f);
      else if (sourceContested.has(f) && !claimedOnParallel(f)) contested[side].push(f);
      else ties[side].add(f);
    }
  }

  // A contested card is not born beside an unlinked copy that is plausibly it,
  // whether this run makes the copy or the parallel already holds it.
  const attached: Record<PlatformSide, Set<string>> = {
    bsc: new Set(attachBySide.bsc.values()),
    sportlots: new Set(attachBySide.sportlots.values()),
  };
  const unlinkedCopies: RebuildCopyFacts[] = [
    ...[...copiesBySource.values()].flatMap((copy): RebuildCopyFacts[] => {
      const card = sourceById.get(copy.sourceCardId);
      if (!card) return [];
      return [
        {
          card,
          cardNumber: card.cardNumber,
          linked: { bsc: copy.bsc !== undefined, sportlots: copy.sportlots !== undefined },
        },
      ];
    }),
    ...read.map((card) => ({
      card,
      cardNumber: card.cardNumber,
      linked: {
        bsc: card.bscRef !== undefined || attached.bsc.has(card.id),
        sportlots: card.slRef !== undefined || attached.sportlots.has(card.id),
      },
    })),
  ];
  if (input.otherCopies && SIDES.some((side) => contested[side].length > 0)) {
    const candidates = SIDES.flatMap((side) => {
      const open = new Set([...leftover[side], ...contested[side]]);
      return (fetched[side] ?? []).filter((f) => open.has(f));
    });
    unlinkedCopies.push(...input.otherCopies(candidates, new Set(copiesBySource.keys())));
  }
  const checked = withholdLeftoverSeenOnACopy(contested, unlinkedCopies, nameTags);
  const leftOut: Record<PlatformSide, FetchedParallelCard[]> = { bsc: [], sportlots: [] };
  for (const side of SIDES) {
    for (const f of checked.withheld[side]) ties[side].add(f);
    const born = new Set([...leftover[side], ...checked.kept[side]]);
    const inOrder = (fetched[side] ?? []).filter((f) => born.has(f));
    // NEO-1107 — a card the source left out is left out here too.
    const rows = input.sourceLeftOut?.[side] ?? [];
    const omitted =
      rows.length > 0
        ? leftoversLeftOutOnSource(inOrder, rows, {
            nameTags,
            prefixes: { nb: prefixes.source, fetched: prefixes.parallel },
          })
        : new Set<FetchedParallelCard>();
    const isLeftOut = (f: FetchedParallelCard): boolean =>
      omitted.has(f) && !input.listedBySection?.has(f);
    leftOut[side] = inOrder.filter(isLeftOut);
    leftover[side] = inOrder.filter((f) => !isLeftOut(f));
  }

  // 4. Across sides: one card holds both links only on an exactly-one pair.
  const across = pairLeftoverAcrossSides(leftover, prefixes.parallel, nameTags);
  const born = across.born;
  for (const side of SIDES) for (const f of across.ties[side]) ties[side].add(f);

  const copies = [...copiesBySource.values()]
    .sort(
      (a, b) =>
        (sourceOrder.get(a.sourceCardId) ?? 0) - (sourceOrder.get(b.sourceCardId) ?? 0),
    )
    .map((copy) => {
      // The build's `candidateNumber` (NEO-616), the prefix-paired part: the
      // number NB prefers across sides (BSC first on a tie).
      const numbers = prefixNumbers.get(copy.sourceCardId);
      if (!numbers) return copy;
      const prefixNumber =
        numbers.bsc !== undefined && numbers.sportlots !== undefined
          ? preferCardNumber(numbers.bsc, numbers.sportlots)
          : (numbers.bsc ?? numbers.sportlots);
      return prefixNumber !== undefined ? { ...copy, prefixNumber } : copy;
    });

  const inFetchOrder = (
    side: PlatformSide,
    set: Set<FetchedParallelCard>,
  ): FetchedParallelCard[] => (fetched[side] ?? []).filter((f) => set.has(f));
  const attach: PlannedAttach[] = SIDES.flatMap((side) =>
    (fetched[side] ?? []).flatMap((f) => {
      const cardId = attachBySide[side].get(f);
      return cardId === undefined ? [] : [{ cardId, side, card: f }];
    }),
  );
  return {
    copies,
    born,
    attach,
    leftOut,
    ties: {
      bsc: inFetchOrder("bsc", ties.bsc),
      sportlots: inFetchOrder("sportlots", ties.sportlots),
    },
    alreadyHere: {
      bsc: inFetchOrder("bsc", alreadyHere.bsc),
      sportlots: inFetchOrder("sportlots", alreadyHere.sportlots),
    },
  };
}
