import { useCallback } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";

/**
 * NEO-681 — settle the walk's leaf after the operator makes a team or saves an
 * alias from inside the walk, so the other cards waiting on that name drop out of
 * the walk as the new answer links them. Fire and forget: a refusal or a network
 * blip leaves the cards as they were, and the walk still asks.
 */
export function useSettleTeamNames(leafId: Id<"selectorOptions">): () => void {
  const settle = useAction(api.tidySettleTeamNames.settleTeamNames);
  return useCallback(() => {
    void Promise.resolve(settle({ leafId })).catch(() => undefined);
  }, [settle, leafId]);
}
