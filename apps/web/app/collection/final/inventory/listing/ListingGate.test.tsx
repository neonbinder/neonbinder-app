import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import {
  ChecklistGateText,
  NO_COMMON_PRICE_LINE,
  SETTINGS_PATH,
  SYNC_STATUS_LINK,
  SyncStatusLink,
  checklistGateLine,
  intakeGateLine,
  takeSyncStatusArrival,
  useIntakeRunLock,
  useListingLock,
} from "./ListingGate";
import SyncStatusTab from "./SyncStatusTab";
import { STUB_CREW, stubListing, stubPageApi } from "./stubListing";
import { CollectionModeProvider } from "../../mode";
import { PageApiContext } from "../../pageApi";
import { CollectionStoreContext, type CollectionData, type CollectionStoreValue } from "../../data/store";
import { REAL_CAPABILITIES, type ListingGateView, type PlatformSyncStatus } from "../../data/types";

/**
 * NEO-370 — the screens' copy of the listing gate: `useListingLock` combines
 * the server's answer (`listingGate.forHome`) with what the copy will carry,
 * by the same rule the writers enforce (`lib/listingReadiness`).
 */
function lockWith(gate: ListingGateView | undefined, input: Partial<Parameters<typeof useListingLock>[0]> = {}) {
  const value = {
    kind: "convex",
    capabilities: REAL_CAPABILITIES,
    data: {} as CollectionData,
    actions: {},
    listing: stubListing({ useGate: () => gate }),
  } as CollectionStoreValue;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <CollectionStoreContext.Provider value={value}>{children}</CollectionStoreContext.Provider>
  );
  return renderHook(() => useListingLock({ homeId: "box1", variantId: "v1", condition: "Excellent", ...input }), { wrapper })
    .result.current;
}

const HELD: ListingGateView = {
  syncing: true,
  applies: true,
  commonPriceRequired: true,
  commonPriceCents: null,
  variantHasCards: true,
};
/** A box of the collector's own that does not list (or a collector who syncs nowhere): the price is still needed (NEO-844). */
const BOX_NO_LISTING: ListingGateView = { ...HELD, syncing: false, applies: false };
/** A binder: nothing is needed. */
const BINDER: ListingGateView = { syncing: true, applies: false, commonPriceRequired: false, commonPriceCents: null, variantHasCards: true };

// The tab's report reads the collector's open reports from Convex; a test draws it with none.
vi.mock("@/app/dashboard/real/useCrewDesk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/dashboard/real/useCrewDesk")>()),
  useRealCrew: () => STUB_CREW,
}));

afterEach(cleanup);

describe("useListingLock", () => {
  it("holds a listed box with no price anywhere", () => {
    expect(lockWith(HELD)).toMatchObject({ locked: true, needsPrice: true, needsCondition: false, syncing: true });
  });

  it("NEO-844: a price of the copy's own, even $0, does not lift it; the common price does, $0 included", () => {
    expect(lockWith(HELD, { ownPriceCents: 0 })).toMatchObject({ locked: true, needsPrice: true });
    expect(lockWith(HELD, { ownPriceCents: 500 })).toMatchObject({ locked: true, needsPrice: true });
    expect(lockWith({ ...HELD, commonPriceCents: 25 }).locked).toBe(false);
    expect(lockWith({ ...HELD, commonPriceCents: 0 }).locked).toBe(false);
  });

  it("NEO-844: a box that does not list, or a collector who syncs nowhere, is held for the price alone", () => {
    expect(lockWith(BOX_NO_LISTING, { condition: undefined })).toMatchObject({
      locked: true,
      needsPrice: true,
      needsCondition: false,
      syncing: false,
    });
    expect(lockWith({ ...BOX_NO_LISTING, commonPriceCents: 25 }, { condition: undefined }).locked).toBe(false);
    // A slab needs the price too.
    expect(lockWith(BOX_NO_LISTING, { graded: true })).toMatchObject({ locked: true, needsPrice: true });
  });

  it("NEO-844: a binder is never held", () => {
    expect(lockWith(BINDER, { condition: undefined, ownPriceCents: undefined }).locked).toBe(false);
  });

  it("a missing condition holds it too; a graded copy is held for the price only", () => {
    expect(lockWith({ ...HELD, commonPriceCents: 25, variantHasCards: true }, { condition: undefined })).toMatchObject({
      locked: true,
      needsCondition: true,
    });
    expect(lockWith(HELD, { graded: true, condition: undefined })).toMatchObject({ locked: true, needsPrice: true, needsCondition: false });
    expect(lockWith({ ...HELD, commonPriceCents: 25 }, { graded: true, condition: undefined }).locked).toBe(false);
  });

  it("nothing is held while the gate loads, where it does not apply, or in a store with no listing", () => {
    expect(lockWith(undefined)).toMatchObject({ locked: false, syncing: false });
    expect(lockWith(BINDER).locked).toBe(false);
    const bare = renderHook(() => useListingLock({ homeId: "box1", variantId: "v1", condition: "Excellent" }), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <CollectionStoreContext.Provider
          value={{ kind: "demo", capabilities: { ...REAL_CAPABILITIES, marketplaceListing: false }, data: {}, actions: {} } as never}
        >
          {children}
        </CollectionStoreContext.Provider>
      ),
    }).result.current;
    expect(bare.locked).toBe(false);
  });
});

describe("the gate's lines", () => {
  it("say what is missing and where to fix it, on each screen", () => {
    expect(checklistGateLine("Show box", { needsPrice: true, needsCondition: true })).toBe(
      "Price and condition first! Set a common price above, and since Show box sells on your marketplaces, pick a default condition in Profile → Settings before you stock it.",
    );
    expect(checklistGateLine("Show box", { needsPrice: false, needsCondition: true })).toBe(
      "Condition first! Show box sells on your marketplaces, so pick a default condition in Profile → Settings before you stock it.",
    );
  });

  it("a missing price is the plain line, syncing or not: no marketplace is named for it (NEO-844)", () => {
    expect(checklistGateLine("Unsorted", { needsPrice: true, needsCondition: false })).toBe(
      "Price tag first! Set a common price above before you stock this checklist.",
    );
    expect(checklistGateLine("Unsorted", { needsPrice: true, needsCondition: false })).toBe(NO_COMMON_PRICE_LINE);
    expect(intakeGateLine("Unsorted", "1988 Topps Base", { needsPrice: true, needsCondition: false })).not.toMatch(/marketplace/i);
  });

  it("a non-syncing lock as the server returns it (applies false, price required, none set) reads the plain price line", () => {
    const lock = lockWith({ syncing: false, applies: false, commonPriceRequired: true, commonPriceCents: null, variantHasCards: true });
    expect(lock).toMatchObject({ locked: true, needsPrice: true, needsCondition: false, syncing: false });
    expect(checklistGateLine("Unsorted", lock)).toBe("Price tag first! Set a common price above before you stock this checklist.");
    const run = renderHook(
      () => useIntakeRunLock({ homeId: "box1", variantId: "v1", condition: undefined }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <CollectionStoreContext.Provider
            value={
              {
                kind: "convex",
                capabilities: REAL_CAPABILITIES,
                data: {} as CollectionData,
                actions: {},
                listing: stubListing({
                  useGate: () => ({ syncing: false, applies: false, commonPriceRequired: true, commonPriceCents: null, variantHasCards: true }),
                }),
              } as CollectionStoreValue
            }
          >
            {children}
          </CollectionStoreContext.Provider>
        ),
      },
    ).result.current;
    // NEO-975: a run says the price is missing, but is not held on it.
    expect(run).toMatchObject({ locked: false, needsPrice: true, needsCondition: false });
    expect(intakeGateLine("Unsorted", "1988 Topps Base", run)).toBe(
      "Price tag first! 1988 Topps Base has no common price yet. Set one, or price each card as you go.",
    );
  });

  it("intake: a price is asked for in the set's name with both ways out, a condition alone is not", () => {
    expect(intakeGateLine("Show box", "1988 Topps Base", { needsPrice: true, needsCondition: false })).toBe(
      "Price tag first! 1988 Topps Base has no common price yet. Set one, or price each card as you go.",
    );
    expect(intakeGateLine("Show box", "1988 Topps Base", { needsPrice: false, needsCondition: true })).toBe(
      "Condition first! Show box sells on your marketplaces. Pick one in Defaults and your photos go up.",
    );
    expect(intakeGateLine("Show box", "1988 Topps Base", { needsPrice: true, needsCondition: true })).toBe(
      "Price and condition first! 1988 Topps Base has no common price yet, and Show box sells on your marketplaces. Pick a condition in Defaults and your photos go up. Set a common price in Common Prices, or price each card as you go.",
    );
  });

  it("intake: a set with no known title is still named, and a run that stopped taking photos talks about saving", () => {
    expect(intakeGateLine("Show box", null, { needsPrice: true, needsCondition: false })).toBe(
      "Price tag first! This set has no common price yet. Set one, or price each card as you go.",
    );
    // NEO-975: the price line holds nothing, so it reads the same once photos stop.
    expect(intakeGateLine("Show box", "1988 Topps Base", { needsPrice: true, needsCondition: false }, { collecting: false })).toBe(
      "Price tag first! 1988 Topps Base has no common price yet. Set one, or price each card as you go.",
    );
    expect(intakeGateLine("Show box", "1988 Topps Base", { needsPrice: true, needsCondition: true }, { collecting: false })).toBe(
      "Price and condition first! 1988 Topps Base has no common price yet, and Show box sells on your marketplaces. Pick a condition in Defaults before you save these cards. Set a common price in Common Prices, or price each card as you go.",
    );
    expect(intakeGateLine("Show box", null, { needsPrice: false, needsCondition: true }, { collecting: false })).toBe(
      "Condition first! Show box sells on your marketplaces. Pick one in Defaults before you save these cards.",
    );
  });
});

describe("useIntakeRunLock (NEO-452)", () => {
  function intakeLock(gate: ListingGateView | undefined, input: Partial<Parameters<typeof useIntakeRunLock>[0]> = {}) {
    const value = {
      kind: "convex",
      capabilities: REAL_CAPABILITIES,
      data: {} as CollectionData,
      actions: {},
      listing: stubListing({ useGate: () => gate }),
    } as CollectionStoreValue;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <CollectionStoreContext.Provider value={value}>{children}</CollectionStoreContext.Provider>
    );
    return renderHook(
      () => useIntakeRunLock({ homeId: "box1", variantId: "v1", condition: "Excellent", ...input }),
      { wrapper },
    ).result.current;
  }

  it("while the gate loads it is never ready and says it has not loaded, where useListingLock reads open", () => {
    expect(intakeLock(undefined)).toEqual({
      ready: false,
      needsSet: false,
      needsPrice: false,
      needsCondition: false,
      locked: false,
      syncing: false,
      loaded: false,
      setHasNoCards: false,
    });
    expect(lockWith(undefined).locked).toBe(false);
  });

  it("while the gate loads with no set it still says the set is missing", () => {
    expect(intakeLock(undefined, { variantId: null })).toMatchObject({ needsSet: true, ready: false, loaded: false });
  });

  it("a set with no cards is never ready and asks for nothing else, whatever the price or condition", () => {
    for (const gate of [HELD, { ...HELD, commonPriceCents: 25, variantHasCards: true }, BINDER]) {
      expect(intakeLock({ ...gate, variantHasCards: false }, { condition: undefined })).toEqual({
        ready: false,
        needsSet: false,
        needsPrice: false,
        needsCondition: false,
        locked: false,
        syncing: true,
        loaded: true,
        setHasNoCards: true,
      });
    }
  });

  it("a gate that says nothing of cards, or says the set has them, doesn't flag an empty set", () => {
    expect(intakeLock(HELD).setHasNoCards).toBe(false);
    expect(intakeLock({ ...HELD, variantHasCards: true }).setHasNoCards).toBe(false);
  });

  it("with no set there is no empty set to flag", () => {
    expect(intakeLock({ ...HELD, variantHasCards: true }, { variantId: null }).setHasNoCards).toBe(false);
  });

  it("NEO-975: a listed box with no price says so once it has a set, and is ready all the same", () => {
    expect(intakeLock(HELD)).toMatchObject({ loaded: true, ready: true, needsSet: false, needsPrice: true, locked: false, syncing: true });
  });

  it("with no set it asks for the set, never the price, and is not locked on a price it can't look up", () => {
    expect(intakeLock(HELD, { variantId: null })).toMatchObject({
      loaded: true,
      ready: false,
      needsSet: true,
      needsPrice: false,
      locked: false,
    });
  });

  it("NEO-975: only the set's common price, $0 included, stops it saying the price is missing", () => {
    expect(intakeLock(HELD, { ownPriceCents: 0 })).toMatchObject({ ready: true, needsPrice: true, locked: false });
    expect(intakeLock({ ...HELD, commonPriceCents: 25, variantHasCards: true })).toMatchObject({ ready: true, needsPrice: false });
    expect(intakeLock({ ...HELD, commonPriceCents: 0 })).toMatchObject({ ready: true, needsPrice: false });
  });

  it("NEO-975: a box that does not list says the price is missing too, syncing or not, and holds nothing", () => {
    expect(intakeLock(BOX_NO_LISTING)).toMatchObject({ ready: true, needsPrice: true, locked: false, syncing: false });
    expect(intakeLock({ ...BOX_NO_LISTING, syncing: true })).toMatchObject({ ready: true, needsPrice: true, locked: false });
    expect(intakeLock({ ...BOX_NO_LISTING, commonPriceCents: 25 })).toMatchObject({ ready: true, needsPrice: false });
  });

  it("a missing condition locks it, with or without a common price; a graded run needs no condition", () => {
    expect(intakeLock({ ...HELD, commonPriceCents: 25, variantHasCards: true }, { condition: undefined })).toMatchObject({
      ready: false,
      needsCondition: true,
      locked: true,
    });
    expect(intakeLock(HELD, { condition: undefined })).toMatchObject({ ready: false, needsPrice: true, needsCondition: true, locked: true });
    expect(intakeLock(HELD, { graded: true, condition: undefined })).toMatchObject({ ready: true, needsPrice: true, needsCondition: false, locked: false });
  });

  it("a binder is ready with a set, whether or not the collector syncs", () => {
    expect(intakeLock(BINDER)).toMatchObject({ ready: true, locked: false, loaded: true });
    expect(intakeLock({ ...BINDER, syncing: false })).toMatchObject({ ready: true, syncing: false });
  });

  it("NEO-939: a wide pick starts without a common price, but a box still needs a condition", () => {
    const wide = { wide: true, variantId: null };
    expect(intakeLock(HELD, wide)).toMatchObject({ ready: true, needsSet: false, needsPrice: false, locked: false });
    expect(intakeLock(HELD, { ...wide, condition: undefined })).toMatchObject({
      ready: false,
      needsPrice: false,
      needsCondition: true,
      locked: true,
    });
    expect(intakeLock(HELD, { ...wide, graded: true, condition: undefined })).toMatchObject({ ready: true });
  });
});

describe("the checklist note's Profile → Settings link", () => {
  it("reads exactly as the line, with Profile → Settings a real link there", () => {
    const missing = { needsPrice: true, needsCondition: true };
    const { container } = render(
      <MemoryRouter>
        <p>
          <ChecklistGateText homeName="Show box" missing={missing} />
        </p>
      </MemoryRouter>,
    );
    expect(container.textContent).toBe(checklistGateLine("Show box", missing));
    expect(screen.getByRole("link", { name: "Profile → Settings" }).getAttribute("href")).toBe(SETTINGS_PATH);
  });

  it("no link when only the price is missing", () => {
    render(
      <MemoryRouter>
        <ChecklistGateText homeName="Show box" missing={{ needsPrice: true, needsCondition: false }} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("arriving on Sync status by \"See what's syncing\"", () => {
  const platform: PlatformSyncStatus = {
    platform: "bsc",
    connected: true,
    listing: true,
    needsReauth: false,
    paused: false,
    sellerConflict: false,
    running: null,
    queued: { cards: [], more: false },
    sets: [],
  };
  function tab() {
    const value = {
      kind: "convex",
      capabilities: REAL_CAPABILITIES,
      data: {} as CollectionData,
      actions: {},
      listing: stubListing({ useSyncStatus: () => ({ platforms: [platform] }) }),
    } as CollectionStoreValue;
    return render(
      <MemoryRouter initialEntries={["/inventory?tab=sync"]}>
        <CollectionStoreContext.Provider value={value}>
          <PageApiContext.Provider value={stubPageApi()}>
            <SyncStatusTab />
          </PageApiContext.Provider>
        </CollectionStoreContext.Provider>
      </MemoryRouter>,
    );
  }

  it("a plain click on the link puts the keyboard on Sync status's first heading", async () => {
    render(
      <MemoryRouter initialEntries={["/inventory?tab=checklists"]}>
        <CollectionModeProvider mode="app" surface="inventory">
          <SyncStatusLink />
        </CollectionModeProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: SYNC_STATUS_LINK }));
    cleanup();
    tab();
    await act(async () => {});
    const heading = screen.getByRole("heading", { level: 2, name: "Listed now" });
    expect(document.activeElement).toBe(heading);
    expect(heading.getAttribute("tabindex")).toBe("-1");
    // Once: the next visit (a tab click, a Back) leaves focus alone.
    expect(takeSyncStatusArrival()).toBe(false);
  });

  it("lands on Listed now even while a sync is running above it, since that heading outlives the run", async () => {
    const running: PlatformSyncStatus = {
      ...platform,
      running: { setLabel: "2024 Topps Chrome Base", startedAt: Date.now(), steps: [] },
    };
    const value = {
      kind: "convex",
      capabilities: REAL_CAPABILITIES,
      data: {} as CollectionData,
      actions: {},
      listing: stubListing({ useSyncStatus: () => ({ platforms: [running] }) }),
    } as CollectionStoreValue;
    render(
      <MemoryRouter initialEntries={["/inventory?tab=sync"]}>
        <CollectionModeProvider mode="app" surface="inventory">
          <SyncStatusLink />
        </CollectionModeProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: SYNC_STATUS_LINK }));
    cleanup();
    render(
      <MemoryRouter initialEntries={["/inventory?tab=sync"]}>
        <CollectionStoreContext.Provider value={value}>
          <PageApiContext.Provider value={stubPageApi()}>
            <SyncStatusTab />
          </PageApiContext.Provider>
        </CollectionStoreContext.Provider>
      </MemoryRouter>,
    );
    await act(async () => {});
    expect(screen.getByRole("heading", { level: 2, name: "Syncing now" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Listed now" }));
  });

  it("with nothing synced yet it lands on the empty line, which has no heading to land on", async () => {
    const empty = { platforms: [] } as { platforms: PlatformSyncStatus[] };
    const value = {
      kind: "convex",
      capabilities: REAL_CAPABILITIES,
      data: {} as CollectionData,
      actions: {},
      listing: stubListing({ useSyncStatus: () => empty }),
    } as CollectionStoreValue;
    render(
      <MemoryRouter initialEntries={["/inventory?tab=sync"]}>
        <CollectionModeProvider mode="app" surface="inventory">
          <SyncStatusLink />
        </CollectionModeProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: SYNC_STATUS_LINK }));
    cleanup();
    render(
      <MemoryRouter initialEntries={["/inventory?tab=sync"]}>
        <CollectionStoreContext.Provider value={value}>
          <PageApiContext.Provider value={stubPageApi()}>
            <SyncStatusTab />
          </PageApiContext.Provider>
        </CollectionStoreContext.Provider>
      </MemoryRouter>,
    );
    await act(async () => {});
    const line = screen.getByText("Nothing has synced yet. Press Sync on a checklist and it shows up here.");
    expect(document.activeElement).toBe(line);
    expect(takeSyncStatusArrival()).toBe(false);
  });

  it("any other way in leaves focus where it was", async () => {
    tab();
    await act(async () => {});
    expect(document.activeElement).toBe(document.body);
  });
});
