/**
 * NEO-681 (D8), moved to `convex/` by NEO-942: the Match Cards dialog's columns off a staged candidate
 * batch. The body is `CardChecklist.streamedPairing`'s (the memo near line 3114), lifted out of the
 * component first for a Set Up row (NEO-681) and now out of the web for the server (a parked leaf's
 * Match Cards answered over the MCP), so the dialog and `convex/matchCards.ts` seed from one function.
 * `leaf-build.parity.test.tsx` pins its field list to CardChecklist's source.
 */

import { candidateToPairingCard } from "../setUp/pairingCards";
import type { MatchCandidate } from "../setUp/matchCardsNeeded";
import type { PairingInitialData } from "./pairingState";

/**
 * `CardChecklist.streamedPairing`: the dialog's three-plus-one columns off the
 * staged batch. `null` while there is no batch or it is empty (production's
 * "no dialog yet"). The phase check (`pairingPhase === "closed"`) is the
 * caller's: a row opens Match Cards, so the caller only asks when it is open.
 */
export function streamedPairing(
  liveCandidates: { total: number; cards: readonly MatchCandidate[] } | null | undefined,
): PairingInitialData | null {
  if (!liveCandidates || liveCandidates.total === 0) {
    return null;
  }
  const toCard = candidateToPairingCard;
  return {
    autoMatched: liveCandidates.cards
      .filter((c) => c.bucket === "matched")
      .map((c) => ({
        card: toCard(c),
        confidence: c.confidence ?? 1,
        // NEO-717: the filter reads how the pair was made (see `IncomingPair`).
        ...(c.pairedBy ? { pairedBy: c.pairedBy } : {}),
      })),
    unmatchedBsc: liveCandidates.cards.filter((c) => c.bucket === "bscOnly").map(toCard),
    unmatchedSl: liveCandidates.cards.filter((c) => c.bucket === "slOnly").map(toCard),
    // NEO-496 — publisher checklist rows no card paired.
    checklistOnly: liveCandidates.cards.filter((c) => c.bucket === "checklistOnly").map(toCard),
  };
}
