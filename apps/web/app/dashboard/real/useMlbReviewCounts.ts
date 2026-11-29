/**
 * NEO-677 — the signed-in dashboard's MLB review counts (`../screen/mlbReview`):
 * `mlbSyncSuggestions.pendingTargets` for each admin screen, counted as the
 * "Needs review (N)" button counts it (`reviewCountOf`: distinct players or
 * teams, so the tile and the button it opens agree). Both reads are
 * admin-only, so anyone else skips them. Kept apart from the screen so the
 * demo never loads Convex.
 */

import { useQuery } from "convex/react";
import { useMemo } from "react";
import { api } from "@/convex/_generated/api";
import { reviewCountOf } from "@/lib/mlb-sync/review-count";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";
import type { MlbReviewCounts } from "../screen/mlbReview";

export function useRealMlbReviewCounts(): MlbReviewCounts {
  const { isAdmin } = useIsAdmin();
  const players = useQuery(api.mlbSyncSuggestions.pendingTargets, isAdmin ? { screen: "players" } : "skip");
  const teams = useQuery(api.mlbSyncSuggestions.pendingTargets, isAdmin ? { screen: "teams" } : "skip");
  return useMemo(() => ({ players: reviewCountOf(players), teams: reviewCountOf(teams) }), [players, teams]);
}
