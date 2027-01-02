/**
 * NEO-645 — the order Tidy Up walks a checklist in (membership and order).
 *
 * Pure. Nothing here reads a marketplace value: a card is in the walk when
 * `deriveCardAttention` says it needs a person, whatever the sources called
 * anything.
 *
 * NEO-906: moved out of `components/SetSelector/tidy/walk-order.ts` unchanged,
 * so the web and the server share one implementation. The sitting's
 * sessionStorage helpers stay there.
 *
 * ## Membership and order
 *
 * The walk is every card whose attention level is not "none": the same rule
 * the badge, the pill count and the grid filter use, so count = walk = pill.
 * NEO-656: the level is read from the data every time, including the career
 * gaps (`useLeafCareerGaps`), so a card the sitting saved still counts while
 * anything on it holds.
 *
 *   1. lookups finished first. A card whose automatic team lookup has not
 *      landed yet sorts after the ones that have, so the operator does not open
 *      a half-loaded card while a loaded one is waiting. (NEO-656: the name
 *      lookups run when a card opens, so they no longer order the walk.)
 *   2. then the leaf's own order (`leafRank`; the Base checklist first). One
 *      checklist is one leaf, so this is a constant today. It is a parameter
 *      so a walk that spans leaves needs no new sort;
 *   3. then the natural card number (USC2 before USC10).
 *
 * `fixFirst` (NEO-1086, off by default) puts pink before blue, between 1 and 2:
 * Tidy Up opened from the "N need you, M to fix" pill starts with those cards.
 * The level is read live, so a card that turns blue under the operator moves
 * down that order; Next and Back go by card id.
 */
import { compareCardNumbers } from "../../lib/cards/card-number";
import {
  deriveCardAttention,
  isAwaitingTeamLookup,
  type AttentionCardRow,
  type LiveCareerGap,
  type TitleDrops,
} from "../features/cardAttention";
import { liveAttentionFor } from "../features/cardAttentionLive";
import type { AttributeTagMap } from "./attributeTags";

type TidyAttention = ReturnType<typeof deriveCardAttention>;

/** The career gaps read live, by card id (`useLeafCareerGaps`). A card with none is absent. */
export type CareerGapsByCard = ReadonlyMap<string, readonly LiveCareerGap[]>;
const NO_GAPS: CareerGapsByCard = new Map();

/** The row fields the walk reads, on top of what the attention rule reads. */
export type WalkRow = AttentionCardRow & {
  _id: string;
  cardNumber: string;
  /** The checklist the card was printed in; on a guest it is the home set (NEO-710 reads it). */
  selectorOptionId?: string;
};

/**
 * Have this card's lookups finished? Its automatic team lookup has answered.
 * A lookup never blocks a card, it only moves it later.
 */
export function lookupsFinished(row: WalkRow): boolean {
  return !isAwaitingTeamLookup(row);
}

export type WalkEntry<Row extends WalkRow> = {
  row: Row;
  attention: TidyAttention;
  /** The card's lookups have finished. */
  ready: boolean;
};

/** Every card that needs a person, in walk order. */
export function walkOrder<Row extends WalkRow>(
  rows: readonly Row[],
  careerGaps: CareerGapsByCard = NO_GAPS,
  leafRank: (row: Row) => number = () => 0,
  /**
   * NEO-710: the checklist's own leaf and its default Print run, so a home card
   * whose run differs joins the walk (blue). Omitted: no card raises that item.
   * NEO-711: and its "Drop Team / Drop Number when necessary" settings, so a
   * home card whose cut title they release leaves the walk. Omitted: none is
   * released.
   */
  leaf?: {
    leafId: string;
    printRun: number | undefined;
    titleDrops?: TitleDrops;
    /**
     * NEO-743: the card-tag vocabulary, so a card carrying an unknown tag joins
     * the walk (blue). Omitted (not read yet): no card raises it.
     */
    knownTags?: AttributeTagMap;
  },
  { fixFirst = false }: { fixFirst?: boolean } = {},
): WalkEntry<Row>[] {
  const entries: WalkEntry<Row>[] = [];
  for (const row of rows) {
    const attention = deriveCardAttention(
      row,
      leaf
        ? liveAttentionFor(row, leaf.leafId, careerGaps.get(row._id), leaf.printRun, leaf.titleDrops, leaf.knownTags)
        : { careerGaps: careerGaps.get(row._id) },
    );
    if (attention.level === "none") continue;
    entries.push({ row, attention, ready: lookupsFinished(row) });
  }
  // The rank is computed once per card, not inside the comparator.
  const rank = new Map(entries.map((e) => [e.row._id, leafRank(e.row)]));
  return entries.sort(
    (a, b) =>
      Number(!a.ready) - Number(!b.ready) ||
      (fixFirst ? Number(b.attention.level === "fix") - Number(a.attention.level === "fix") : 0) ||
      (rank.get(a.row._id) ?? 0) - (rank.get(b.row._id) ?? 0) ||
      compareCardNumbers(a.row.cardNumber, b.row.cardNumber),
  );
}
