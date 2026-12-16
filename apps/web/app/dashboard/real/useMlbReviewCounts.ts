/**
 * NEO-677 — the signed-in dashboard's MLB review counts (`../screen/mlbReview`):
 * `mlbSyncSuggestions.pendingTargets` for each admin screen, counted as the
 * "Needs review (N)" button counts it (`reviewCountOf`: distinct players or
 * teams, so the tile and the button it opens agree). Both reads are
 * admin-only, so anyone else skips them. Kept apart from the screen so the
 * demo never loads Convex.
 *
 * NEO-845: each is read once on the one-off lane (the read takes about 1.5 s,
 * so as a subscription it held the other sections back); a failed read counts
 * nothing, so its tile is not drawn. While an admin's counts are out, `loading`
 * is true.
 */

import { useMemo } from "react";
import { api } from "@/convex/_generated/api";
import { reviewCountOf } from "@/lib/mlb-sync/review-count";
import { useIsAdmin } from "@/src/hooks/useIsAdmin";
import type { MlbReviewCounts } from "../screen/mlbReview";
import { useReadOnce } from "./useDashboardServer";

const NO_TARGETS = { targetIds: [] as string[], capped: false };

export function useRealMlbReviewCounts(): MlbReviewCounts {
  const { isAdmin } = useIsAdmin();
  const players = useReadOnce(isAdmin ? "mlb-players" : null, (query) => query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" }), NO_TARGETS);
  const teams = useReadOnce(isAdmin ? "mlb-teams" : null, (query) => query(api.mlbSyncSuggestions.pendingTargets, { screen: "teams" }), NO_TARGETS);
  return useMemo(
    () => ({
      players: reviewCountOf(players),
      teams: reviewCountOf(teams),
      loading: isAdmin && (players === undefined || teams === undefined),
    }),
    [isAdmin, players, teams],
  );
}
