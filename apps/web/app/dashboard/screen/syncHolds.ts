/**
 * NEO-759 — which held-back cards the dashboard's Sync status leaves out.
 *
 * Jason: "Those [the ones a seller can fix] should stay in the sync dashboard.
 * The ones that are purely informational should go away." A graded card (or one
 * whose grader NB doesn't list yet) isn't something to fix: the Sync status
 * tab says so, the dashboard doesn't. The seller-fix reasons (noPrice,
 * noCondition, noPhoto, priceTooHigh, setupIncomplete) stay, in yellow; the
 * reasons only the crew can fix (`isReportableSyncReason`) are errors, in pink.
 */

/** Held-back reasons that tell the collector something and ask nothing of them. */
const INFORMATIONAL_HOLDS: ReadonlySet<string> = new Set(["graded", "graderNotTaken"]);

/** True for a held-back reason the dashboard doesn't show. No code is never informational. */
export function isInformationalHold(code: string | undefined): boolean {
  return code !== undefined && INFORMATIONAL_HOLDS.has(code);
}
