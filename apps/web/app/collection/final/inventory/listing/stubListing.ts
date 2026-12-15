import type { Crew } from "@/app/dashboard/screen/crew";
import type { ListingExtension } from "../../data/store";
import type { ListingPlatformSettings, SyncStatus } from "../../data/types";
import type { PageApi } from "../../pageApi";

/**
 * NEO-370 — a listing extension for component tests: everything answers
 * "nothing yet" unless the test passes its own. Test-only (nothing in the app
 * imports it); it holds no test runner calls, so spies stay in the test.
 */

/** Connected and listing, nothing wrong. */
export const LISTING: ListingPlatformSettings = {
  connected: true,
  listing: true,
  listingSince: new Date(2026, 9, 30).getTime(),
  needsReauth: false,
  paused: false,
  sellerConflict: false,
};

/** Connected but not syncing, for none of the named reasons (a testing account). */
export const NOT_SYNCING: ListingPlatformSettings = {
  connected: true,
  listing: false,
  needsReauth: false,
  paused: false,
  sellerConflict: false,
};

/** No connection saved (NEO-415: eBay, in every stub unless a test connects it). */
export const NOT_CONNECTED: ListingPlatformSettings = {
  connected: false,
  listing: false,
  needsReauth: false,
  paused: false,
  sellerConflict: false,
};

export const EMPTY_SYNC_STATUS: SyncStatus = { platforms: [] };

/**
 * NEO-759 — the crew a Sync status tab test hands in for `useRealCrew`
 * (`vi.mock` it where the tab is drawn outside the signed-in app): no open or
 * fixed report, and a report that is refused.
 */
export const STUB_CREW: Crew = {
  desk: undefined,
  openReportOf: () => null,
  awaitingOf: () => null,
  report: async () => ({ error: "Nothing sends from a test." }),
  withdraw: async () => null,
};

/** A page API whose every call does nothing, for a tab drawn outside the collection page. */
export function stubPageApi(over: Partial<PageApi> = {}): PageApi {
  return {
    openCard: () => {},
    goToChecklists: () => {},
    openSuggestion: () => {},
    notify: () => {},
    inform: () => {},
    undoLast: () => {},
    run: async () => null,
    ...over,
  };
}

export function stubListing(over: Partial<ListingExtension> = {}): ListingExtension {
  return {
    useSettings: () => ({ bsc: LISTING, ebay: NOT_CONNECTED, myslabs: NOT_CONNECTED }),
    syncVariant: async () => ({ queued: true }),
    setContainerListed: async () => {},
    useSyncStatus: () => EMPTY_SYNC_STATUS,
    loadSetProblems: async () => ({ problems: [], problemsTotal: 0 }),
    useSales: () => ({ sales: [], canLoadMore: false, loadingMore: false, loadMore: () => {} }),
    // Syncing, and no box held: a test that wants the gate passes its own.
    useGate: () => ({ syncing: true, applies: false, commonPriceRequired: false, commonPriceCents: null, variantHasCards: true }),
    ...over,
  };
}
