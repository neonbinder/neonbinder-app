/** A screen's pending count: `capped` when the count is a floor. */
export interface MlbReviewCount {
  count: number;
  capped: boolean;
}

/**
 * The "Needs review (N)" number, from `mlbSyncSuggestions.pendingTargets`: the
 * players or teams with at least one pending suggestion, never the number of
 * suggestions. The admin screens' toggle and the dashboard's tiles both read
 * it here, so they cannot disagree.
 */
export function reviewCountOf(
  targets: { targetIds: readonly string[]; capped: boolean } | undefined,
): MlbReviewCount | undefined {
  return targets === undefined ? undefined : { count: new Set<string>(targets.targetIds).size, capped: targets.capped };
}
