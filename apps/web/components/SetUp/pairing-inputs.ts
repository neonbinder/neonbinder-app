/**
 * NEO-681 (D8) — what Match Cards needs to open on a parked job.
 *
 * Both functions are ports of the two pieces `CardChecklist` builds for its own
 * `<CardPairingModal>` (`streamedPairing`, the memo near line 3114, and
 * `resolveChecklistPairs`, near line 828), lifted out of the component so a
 * Set Up row can open the same dialog from the stored fetch. The bodies are
 * the production ones; `leaf-build.parity.test.tsx` pins their field lists to
 * CardChecklist's source so a field added there cannot be missed here.
 */

import type { ComponentProps } from "react";
import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type CardPairingModal from "../SetSelector/CardPairingModal";
import { candidateToPairingCard } from "../SetSelector/pairing-cards";
import type { ChecklistPairAnswer, ChecklistPairRequest } from "../SetSelector/checklist-match-apply";
import type { CandidateBatch } from "./leaf-build";

/** `CardPairingModal`'s `initialData`. */
export type PairingInitialData = ComponentProps<typeof CardPairingModal>["initialData"];

/**
 * `CardChecklist.streamedPairing`: the dialog's three-plus-one columns off the
 * staged batch. `null` while there is no batch or it is empty (production's
 * "no dialog yet"). The phase check (`pairingPhase === "closed"`) is the
 * caller's: a row opens Match Cards, so the caller only asks when it is open.
 */
export function streamedPairing(liveCandidates: CandidateBatch | null | undefined): PairingInitialData | null {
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

/**
 * `CardChecklist.resolveChecklistPairs` (NEO-490): what the operator's
 * checklist links mean for their cards, asked at Match Cards' Confirm.
 */
export function resolveChecklistPairs(
  convex: Pick<ConvexReactClient, "action">,
  variantId: Id<"selectorOptions">,
): (pairs: ChecklistPairRequest[]) => Promise<ChecklistPairAnswer[]> {
  return async (pairs) => {
    const answers = await convex.action(api.publishedChecklistPairs.applyPublishedChecklistPairs, {
      selectorOptionId: variantId,
      pairs: pairs.map((p) => ({
        card: { players: p.card.players, teams: p.card.teams },
        row: {
          number: p.row.number,
          players: p.row.players,
          teams: p.row.teams,
          ...(p.row.noNumber ? { noNumber: true } : {}),
          ...(p.row.noTeam ? { noTeam: true } : {}),
          // NEO-591: a Prospect row is a claim about the card; the server
          // reads it the way it does for its own pairs.
          ...(p.row.prospect ? { prospect: true } : {}),
          // NEO-715: and so are its rookie and manager claims.
          ...(p.row.rookie ? { rookie: true } : {}),
          ...(p.row.manager ? { manager: true } : {}),
          // NEO-743: and its card-type chips.
          ...(p.row.chips && p.row.chips.length > 0 ? { chips: p.row.chips } : {}),
        },
      })),
    });
    return answers.map((a, i) => ({
      cardKey: pairs[i].cardKey,
      ...(a.teams ? { teams: a.teams } : {}),
      ...(a.teamLookup ? { teamLookup: a.teamLookup } : {}),
      ...(a.checklistConflict ? { checklistConflict: a.checklistConflict } : {}),
      ...(a.players ? { fillPlayers: a.players } : {}),
      ...(a.isProspect ? { isProspect: true as const } : {}),
      ...(a.isRookie ? { isRookie: true as const } : {}),
      ...(a.isManager ? { isManager: true as const } : {}),
      ...(a.claimedChips && a.claimedChips.length > 0 ? { claimedChips: a.claimedChips } : {}),
    }));
  };
}
