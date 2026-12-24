/**
 * NEO-490, moved to `convex/` by NEO-942: what the operator's checklist links mean for their cards, asked
 * at Match Cards' Confirm. The two halves of `CardChecklist.resolveChecklistPairs` (near line 828): the
 * request `applyPublishedChecklistPairs` takes, and the answers folded back onto the dialog's card keys.
 * The web calls the action through its Convex client and the server through its own, both through these
 * two functions. `leaf-build.parity.test.tsx` pins the field lists to CardChecklist's source.
 */

import type { Infer } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { publishedChecklistRowValidator } from "../publishedChecklistCheck";
import type { ChecklistPairAnswer, ChecklistPairRequest } from "../setUp/checklistMatchApply";

/**
 * `applyPublishedChecklistPairs`' arguments, written out (not read off `api`): this module is imported by
 * a Convex module that is itself in `api`, so a type read from `api` would be a cycle.
 */
type PairsArgs = {
  selectorOptionId: Id<"selectorOptions">;
  pairs: Array<{
    card: { players: string[]; teams: string[] };
    row: Infer<typeof publishedChecklistRowValidator>;
  }>;
};

/** `applyPublishedChecklistPairs`' answer for one pair, as the action returns it. */
export type PairAnswerWire = {
  teams?: string[];
  teamLookup?: ChecklistPairAnswer["teamLookup"];
  checklistConflict?: ChecklistPairAnswer["checklistConflict"];
  players?: string[];
  isProspect?: boolean;
  isRookie?: boolean;
  isManager?: boolean;
  claimedChips?: string[];
};

/** The arguments `applyPublishedChecklistPairs` takes for these links. */
export function checklistPairsArgs(
  variantId: Id<"selectorOptions">,
  pairs: ChecklistPairRequest[],
): PairsArgs {
  return {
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
  };
}

/** The server's answers, keyed back to the dialog's cards (in pair order). */
export function checklistPairAnswers(
  pairs: ChecklistPairRequest[],
  answers: readonly PairAnswerWire[],
): ChecklistPairAnswer[] {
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
}
