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
  // NEO-762's "Open eBay settings" link (shown for eBay's 25007 refusal, on the
  // tab and the dashboard, and absent for any other refusal) is read on the
  // phone by `collection/inventory-sync-status-errors-report-and-panel` too,
  // from a seeded 25007 refusal (`syncHeld=rejectedShipping`). The phone run
  // adds no UI coverage.
  //
  // NEO-928: desktop only. The remote MCP endpoint has no screen of its own;
  // the spec drives it through Playwright's request API, and the screens it
  // reads (the Tidy Up walk, the card drawer, Profile -> API Keys) are checked
  // on the phone by their own specs. The phone run adds no UI coverage.
  //
  // NEO-940: desktop only, for the same reason. The Set Up tools (set_setup,
  // set_fetch, set_build, set_build_job) are driven through the request API
  // with no wizard tab open, and the screens the spec reads (the wizard's
  // earlier steps, the Build step's ledger, Profile -> API Keys) are checked on
  // the phone by the Set Up wizard specs and profile/api-keys. The phone run
  // adds no UI coverage.
  //
  // NEO-941: desktop only, for the same reason. The stages before Build
  // (set_checklist_*, set_base_*, set_reconcile_*, set_group_*,
  // set_attributes*) are driven through the request API, and the screens the
  // spec reads afterwards (each wizard step, the Set Builder, Profile -> API
  // Keys) are checked on the phone by the Set Up wizard specs and
  // profile/api-keys. The phone run adds no UI coverage. The same holds for
  // the BSC-linked set's Map Base and Reconcile over the MCP (its screens are
  // the wizard's Map Base and Reconcile Inserts, checked on the phone by their
  // own specs).
  //
  // NEO-1185: desktop only, for the same reason. One Clerk session per user
  // across reconnects shows on no screen: the spec reads the endpoint's answers
  // and opens only Profile -> API Keys, checked on the phone by
  // profile/api-keys. The phone run adds no UI coverage.
  //
  // NEO-942's mcp-match-cards-confirms-a-parked-row is NOT listed: besides the
  // request API it reads screens of its own (the Build step's held "Match
  // Cards for <row>" and its refusal alert), so it runs on the phone too.
  "e2e-mobile": [
    "profile/ebay-refusals-and-sign-out.spec.ts",
    "admin/mcp-set-building-clears-a-pending-name-over-the-remote-endpoint.spec.ts",
    "admin/mcp-set-up-fetches-and-builds-a-set-over-the-remote-endpoint.spec.ts",
    "admin/mcp-set-setup-from-checklist-text-to-build.spec.ts",
    "admin/mcp-set-setup-maps-base-and-reconciles-bsc-sets.spec.ts",
    "admin/mcp-card-edit-swaps-a-team-and-carries-to-parallels.spec.ts",
    "admin/mcp-set-build-links-remaining-cards-after-a-fetch.spec.ts",
    "admin/mcp-reconnects-reuse-one-session.spec.ts",
  ],
};

/**
 * The specs `project` leaves out, relative to playwright/tests/.
 * @param {string} project
 * @returns {string[]}
 */
export function ignoredSpecs(project) {
  return PROJECT_IGNORE[project] ?? [];
}
