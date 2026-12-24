/**
 * NEO-681 (D8) — what Match Cards needs to open on a parked job.
 *
 * Both are the two pieces `CardChecklist` builds for its own `<CardPairingModal>`
 * (`streamedPairing`, the memo near line 3114, and `resolveChecklistPairs`, near
 * line 828), lifted out of the component so a Set Up row can open the same dialog
 * from the stored fetch. NEO-942 moved their bodies to `convex/lib/matchCards/`
 * (`streamedPairing.ts`, `checklistPairs.ts`) so the server answers Match Cards with
 * the very same functions; this module keeps the web's names and the Convex-client
 * binding. `leaf-build.parity.test.tsx` pins the field lists to CardChecklist's source.
 */

import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChecklistPairAnswer, ChecklistPairRequest } from "../SetSelector/checklist-match-apply";
import { checklistPairAnswers, checklistPairsArgs } from "../../convex/lib/matchCards/checklistPairs";
import type { PairingInitialData } from "../../convex/lib/matchCards/pairingState";

export { streamedPairing } from "../../convex/lib/matchCards/streamedPairing";

/** `CardPairingModal`'s `initialData`. */
export type { PairingInitialData };

/**
 * `CardChecklist.resolveChecklistPairs` (NEO-490): what the operator's
 * checklist links mean for their cards, asked at Match Cards' Confirm.
 */
export function resolveChecklistPairs(
  convex: Pick<ConvexReactClient, "action">,
  variantId: Id<"selectorOptions">,
): (pairs: ChecklistPairRequest[]) => Promise<ChecklistPairAnswer[]> {
  return async (pairs) => {
    const answers = await convex.action(
      api.publishedChecklistPairs.applyPublishedChecklistPairs,
      checklistPairsArgs(variantId, pairs),
    );
    return checklistPairAnswers(pairs, answers);
  };
}
