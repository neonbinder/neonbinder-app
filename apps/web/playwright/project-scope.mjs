// Specs that skip a project, read by playwright.config.ts (testIgnore) and
// shard-plan.mjs (planning and e2e.yml's gate) so the three always agree.
// Paths are relative to playwright/tests/.
//
// Every spec runs on both projects unless it is listed here, and a listing
// needs a reason: the phone run of it must add no UI coverage. A skipped
// result would fail the gate, so a spec never skips a project with
// test.skip(); it is left out of that project's plan instead.
/** @type {Record<string, string[]>} */
export const PROJECT_IGNORE = {
  e2e: [],
  // NEO-555: desktop only. What it proves is server behaviour on the stand-in
  // eBay (a refusal becomes an error on the Sync status tab, a 401 forces one
  // token refresh and a retry, a second eBay account connects after a
  // Disconnect), and each shows on a screen the phone run already checks: the
  // Sync status error list through
  // `collection/inventory-sync-status-errors-report-and-panel` and
  // `collection/inventory-myslabs-listing-and-sale`, and the consent page, the
  // connection card and Disconnect through `profile/ebay-connect-and-setup`.
  // The one screen state it alone reaches is NEO-762's "Open eBay settings"
  // link shown (Sync status tab and dashboard): only eBay's 25007 refusal draws
  // it, NB stores that sentence only from a live publish refusal, and no
  // testing seed writes it (`seedMyTestSync`'s `rejected` carries its own
  // marked sentence). The phone run of this spec would add that link's phone
  // render and nothing else; the link's absence is read on the phone by
  // `collection/inventory-sync-status-errors-report-and-panel`.
  "e2e-mobile": ["profile/ebay-refusals-and-sign-out.spec.ts"],
};

/**
 * The specs `project` leaves out, relative to playwright/tests/.
 * @param {string} project
 * @returns {string[]}
 */
export function ignoredSpecs(project) {
  return PROJECT_IGNORE[project] ?? [];
}
