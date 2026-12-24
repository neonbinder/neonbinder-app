/**
 * NEO-941 (P2-B2) — what the Base picker lists and pre-picks, as pure functions, so the MCP's
 * `setUpBase.options` and `setUpBase.map` read the same lists the dialog shows.
 *
 * Ported from `components/SetSelector/BaseSetPicker.tsx` (`sortedSlOptions`, `bscCandidates` and
 * the two pre-select effects that follow them); the scores, the sole-exact-match guard and the
 * pre-selected checklist sections are `convex/lib/baseSetScore.ts` (moved there in B1), called
 * unchanged. `baseSetPicks.parity.test.tsx` renders the dialog on the same data and pins the two
 * to each other.
 */
import type { PlatformItem } from "./reconcile/reconciliationSources";
import { scoreBaseSetMatch, soleExactMatch } from "./baseSetScore";

/** A SportLots row with the score it earns as the Base, best first. */
export type ScoredSportLots = PlatformItem & { score: number };

/** A BSC row: scored, or the set's own listing (never scored, see `bscCandidatesOf`). */
export type BscCandidate = {
  item: PlatformItem;
  /** `null` for the set-listing row. */
  score: number | null;
  isSetListing: boolean;
};

/**
 * The SportLots list as the picker shows it: every row scored against the set, best first (a paused
 * side lists nothing).
 */
export function scoredSportLotsOf(
  slOptions: readonly PlatformItem[],
  setName: string,
  manufacturer: string,
  slPaused: boolean,
): ScoredSportLots[] {
  if (slPaused) return [];
  const scored = slOptions.map((opt) => ({
    ...opt,
    score: scoreBaseSetMatch(opt.value, setName, manufacturer),
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

/**
 * The BSC list as the picker shows it: the marketplace's own rows scored and best first, then the
 * set's own listing row, deliberately unscored (scoring it would hand it the exact-name score and it
 * would pre-select itself over every real row, the substitution NEO-219 removed). A paused side
 * offers nothing, the set listing included.
 */
export function bscCandidatesOf(
  bscOptions: readonly PlatformItem[],
  setListing: PlatformItem | undefined,
  setName: string,
  manufacturer: string,
  bscPaused: boolean,
): BscCandidate[] {
  if (bscPaused) return [];
  const scored: BscCandidate[] = bscOptions
    .map((item) => ({
      item,
      score: scoreBaseSetMatch(item.value, setName, manufacturer) as number | null,
      isSetListing: false,
    }))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  if (setListing) scored.push({ item: setListing, score: null, isSetListing: true });
  return scored;
}

/** Only a SOLE exact match is pre-picked: two twins that both match the set exactly pre-pick nothing. */
export function preselectedSportLots(sorted: readonly ScoredSportLots[]): ScoredSportLots | null {
  return soleExactMatch(sorted, (opt) => opt.score);
}

/**
 * The BSC pre-pick. The set listing is pre-picked only when it is the SOLE candidate (nothing else it
 * could be); otherwise the sole exact match among the scored rows (the unscored listing never counts).
 */
export function preselectedBsc(candidates: readonly BscCandidate[]): BscCandidate | null {
  if (candidates.length === 1 && candidates[0].isSetListing) return candidates[0];
  return soleExactMatch(candidates, (c) => c.score);
}
