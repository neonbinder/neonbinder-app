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
 *   3. The NEW cards go to `linkCardsToSide` against the insert's source cards
 *      (the build's own source linking, `buildParallelChecklist` step 4, with
 *      the source's prefix on the NB end and the parallel's on the fetched
 *      end). A new card that pairs with a source card whose `cardKey` is not on
 *      the parallel is a COPY of it. One whose key is already on the parallel
 *      is a TIE. A card no source card claims is BORN from the marketplace
 *      row.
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
 * number the sides paired it by in the prefix alone) and the action applies
 * `buildParallelChecklist`'s own `ownNumber` expression to it.
 */

import {
  cardKey,
  fetchedIsVariation,
  linkCardsToSide,
  sameWhoAsCard,
  type FetchedParallelCard,
  type LinkableNbCard,
} from "./parallelCardLink";
import { exactChecklistNumber, preferCardNumber } from "../../lib/cards/card-number";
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
};

/** A new marketplace card that pairs with a source card the parallel lacks. */
export type PlannedCopy = {
  sourceCardId: string;
  bsc?: FetchedParallelCard;
  sportlots?: FetchedParallelCard;
  /**
   * NEO-616 — the number a side paired this copy by when it differs from the
   * source's in the prefix alone (both sides: the one `preferCardNumber` picks,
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
    const across = linkCardsToSide(asNb, slLeft, {
      nb: parallelPrefix,
      fetched: parallelPrefix,
    }, { nameTags });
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
 * NEO-917 (rebuild only) — a leftover marketplace card from one side is NOT
 * born when a copy in this build lacks that side and is plausibly the same card:
 * the same player(s) (the linker's own name test, `sameWhoAsCard`), or the same
 * number and variation flag. It stays counted in `extraOnMarketplace`, as on
 * main, instead of becoming a second card beside the copy. The add-new build
 * does not use it.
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
    const lacking = copies.filter((c) => !c.linked[side]);
    for (const f of leftover[side]) {
      const number = exactChecklistNumber(f.cardNumber);
      const seen = lacking.some(
        (c) =>
          sameWhoAsCard(c.card, f, nameTags) ||
          ((exactChecklistNumber(c.cardNumber) === number ||
            exactChecklistNumber(c.card.cardNumber) === number) &&
            fetchedIsVariation(f) === c.card.isVariation),
      );
      (seen ? withheld : kept)[side].push(f);
    }
  }
  return { kept, withheld };
}

export function planNewParallelCards(
  input: NewParallelCardsInput,
): NewParallelCardsPlan {
  const { existing, source, fetched, prefixes, nameTags } = input;
  const parallelKeys = new Set(existing.map((c) => cardKey(c, nameTags)));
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
  /** Per source card, the parallel's own number a side paired it by, prefix tier only (NEO-616). */
  const prefixNumbers = new Map<string, Partial<Record<PlatformSide, string>>>();
  /** Per side, the new cards no source card claims. */
  const leftover: Record<PlatformSide, FetchedParallelCard[]> = {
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
    const unlinkedExisting = existing.filter((c) => !refOn(c, side));
    const own = linkCardsToSide(unlinkedExisting, rest, {
      nb: prefixes.parallel,
      fetched: prefixes.parallel,
    }, { nameTags });
    const taken = new Set<FetchedParallelCard>();
    for (const [cardId, outcome] of own.outcomes) {
      if (outcome.kind !== "linked") continue;
      taken.add(outcome.card);
      attachBySide[side].set(outcome.card, cardId);
    }
    const unclaimed = new Set(own.unclaimed);
    const fresh: FetchedParallelCard[] = [];
    for (const f of rest) {
      if (taken.has(f)) alreadyHere[side].add(f);
      else if (unclaimed.has(f)) fresh.push(f);
      else ties[side].add(f);
    }
    if (fresh.length === 0) continue;

    // 3. The new cards against the insert's source cards.
    // NEO-917 — a source card already on the parallel takes no ending: a new
    // card "S-ABA" is not its twin when the parallel already holds "S-AB".
    const toSource = linkCardsToSide(
      source,
      fresh,
      { nb: prefixes.source, fetched: prefixes.parallel },
      {
        nameTags,
        noEndingFor: new Set(
          source.filter((c) => parallelKeys.has(cardKey(c, nameTags))).map((c) => c.id),
        ),
      },
    );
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
      if (outcome.via === "prefix" || outcome.via === "ending") {
        const numbers = prefixNumbers.get(sourceId) ?? {};
        numbers[side] = outcome.card.cardNumber.trim();
        prefixNumbers.set(sourceId, numbers);
      }
      copiesBySource.set(sourceId, copy);
    }
    const sourceUnclaimed = new Set(toSource.unclaimed);
    for (const f of fresh) {
      if (claimed.has(f)) continue;
      if (sourceUnclaimed.has(f)) leftover[side].push(f);
      else ties[side].add(f);
    }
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
