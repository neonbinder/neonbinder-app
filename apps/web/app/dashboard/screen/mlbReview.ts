import { createContext, useContext } from "react";
import type { MlbReviewCount } from "@/lib/mlb-sync/review-count";

/**
 * NEO-677 — the admin's MLB sync review counts, as the dashboard draws them
 * ("Needs review" on Catalog → Players and Catalog → Teams). Only the signed-in
 * page supplies them (`../real/useMlbReviewCounts`, through
 * `MlbReviewProvider`); the logged-out demo has none, so it never loads
 * Convex and draws nothing here.
 */

export type { MlbReviewCount };

export interface MlbReviewCounts {
  /** Undefined while the read settles, and for anyone who is not an admin. */
  players: MlbReviewCount | undefined;
  teams: MlbReviewCount | undefined;
  /** An admin's counts are still being read (NEO-845): the tiles hold their place. */
  loading?: boolean;
}

const MlbReviewContext = createContext<MlbReviewCounts | null>(null);

export const MlbReviewProvider = MlbReviewContext.Provider;

/** The counts, or null on a page that has none (the demo). */
export function useMlbReviewCounts(): MlbReviewCounts | null {
  return useContext(MlbReviewContext);
}

/** Where each screen opens with "Needs review" on. */
export const MLB_REVIEW_PLAYERS_HREF = "/catalog/players?review=1";
export const MLB_REVIEW_TEAMS_HREF = "/catalog/teams?review=1";
