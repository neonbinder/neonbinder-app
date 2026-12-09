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

import { isInformationalSyncReason } from "@/lib/collection/sync-report";

/**
 * True for a held-back reason the dashboard doesn't show: the ones that tell
 * the collector something and ask nothing of them (`INFORMATIONAL_SYNC_REASONS`,
 * the one list the Sync status tab leaves out too). No code is never informational.
 */
export function isInformationalHold(code: string | undefined): boolean {
  return code !== undefined && isInformationalSyncReason(code);
}
