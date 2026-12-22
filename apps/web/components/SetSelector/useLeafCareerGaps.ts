import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  CAREER_GAPS_MAX_PAIRS,
  careerGapPairs,
  careerGapsByCardFrom,
  type CareerGapCard,
  type CareerGapPair,
} from "../../convex/lib/careerGapPairs";
import { useStaleWhileLoading } from "../../src/hooks/useStaleWhileLoading";
import type { LiveCareerGap } from "./card-attention";

// NEO-906: the cap and the card shape live with the pair building in `convex/lib/careerGapPairs.ts`.
export { CAREER_GAPS_MAX_PAIRS, type CareerGapCard };

export type LeafCareerGaps = {
  /** Cards with a gap, by card id. A card with none is absent. */
  gapsByCard: ReadonlyMap<string, readonly LiveCareerGap[]>;
  /**
   * The answer is for the pairs the cards name NOW (or there is nothing to
   * ask). It drops to false while a changed question is in flight, even
   * though `gapsByCard` keeps showing the last answer, so a decision that
   * must read the real gaps (the post-commit walk) never acts on a stale one.
   */
  ready: boolean;
};

const NO_GAPS: ReadonlyMap<string, readonly LiveCareerGap[]> = new Map();
const NO_ANSWER: ReadonlyArray<CareerGapPair> = [];

/**
 * NEO-656 (Jason: "it should read real data and display pink/blue as
 * appropriate depending on the current state of the data") — the career gaps
 * of a checklist's cards, read live.
 *
 * ONE subscribed query (`careerCoverage.careerGaps`) for the leaf. It is asked
 * about the pairs the cards in hand already name: a card with exactly ONE
 * player (nobody can say which of several a team belongs to, the same rule as
 * the commit's), and each team it carries. It reads players and teams only,
 * never a card, so a card write does not re-run it; adding a stint, or
 * changing a team, does. The answer is the pairs no stint covers, and each one
 * is handed back on its card. Nothing is stored.
 *
 * The last answer is held while the next loads (a team change re-keys the
 * query), so a badge never blinks off for the round trip. `ready` is not held:
 * it is true only when the answer in hand was asked for the current pairs.
 *
 * NEO-626 — `paused` is a save in flight. Every committed page of cards re-keys
 * the query, and the save waits behind each re-run, so nothing is asked while
 * paused: the last answer stays on screen, `ready` is false, and the cards'
 * pairs are asked once the pause lifts.
 */
export function useLeafCareerGaps(
  cards: readonly CareerGapCard[] | undefined,
  { paused = false }: { paused?: boolean } = {},
): LeafCareerGaps {
  const pairs = useMemo(() => careerGapPairs(cards), [cards]);

  const answer = useQuery(
    api.careerCoverage.careerGaps,
    !paused && pairs.length > 0 ? { pairs } : "skip",
  );
  const held = useStaleWhileLoading(pairs.length > 0 ? answer : NO_ANSWER, "career-gaps");

  const gapsByCard = useMemo(() => {
    if (!held || held.length === 0) return NO_GAPS;
    return careerGapsByCardFrom(cards, held);
  }, [cards, held]);

  // `answer` is `undefined` from the moment the pairs change until the query
  // answers THEM, so it (not the held copy, which is the previous question's)
  // says the gaps match the cards in hand.
  return {
    gapsByCard,
    ready: !paused && cards !== undefined && (pairs.length === 0 || answer !== undefined),
  };
}
