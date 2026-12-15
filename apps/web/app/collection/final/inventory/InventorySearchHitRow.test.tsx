import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { HIT_NO_PRICE_MESSAGE, InventorySearchHitRow, PRICE_LOADING_MESSAGE } from "./QuantityRow";
import { QuickEntryProvider } from "./QuickEntry";
import { CollectionModeProvider } from "../mode";
import { PageApiContext, type PageApi } from "../pageApi";
import { CollectionStoreContext, type CollectionActions, type CollectionData, type CollectionStoreValue } from "../data/store";
import { REAL_CAPABILITIES, type Card, type Container, type Copy } from "../data/types";

/**
 * NEO-844 — a search hit on the inventory side holds a raise by the card's own
 * checklist: no common price, or one still loading, turns the + off with the
 * reason; a price lets it go. A hit spans checklists, so the row reads its own
 * variant's price.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

const SET = {
  id: "set1",
  name: "Topps Chrome",
  season: "2024",
  year: 2024,
  brand: { id: "b", name: "Topps" },
  sport: { id: "s", name: "Baseball" },
};
const VARIANT = {
  id: "base1",
  kind: "base" as const,
  name: null,
  insertName: null,
  displayName: null,
  insertDisplayName: null,
  printRun: null,
  order: 0,
  path: { typeId: "base1", variantId: null, subVariantId: null },
  finish: { kind: "standard" as const },
  cardCount: 3,
  baseCardCount: 3,
};
const CARD: Card = {
  id: "k1",
  set: SET,
  variant: VARIANT,
  cardNumber: "12",
  players: [{ id: "p-k1", name: "Elly De La Cruz" }],
  teams: [{ id: "t", location: "Cincinnati", name: "Reds" }],
  printRun: null,
  unnumberedPrintRun: null,
  features: [],
  cardVariation: null,
  isVariation: false,
  sortOrder: 12,
  finish: { kind: "standard" },
};
const SHELF: Container[] = [
  { id: "main", kind: "binder", system: "main", name: "Main", count: null },
  { id: "unsorted", kind: "box", system: "unsorted", name: "Unsorted", count: null },
];
const BOXED: Copy = {
  id: "line1",
  cardId: CARD.id,
  variantId: VARIANT.id,
  setId: SET.id,
  homeId: "unsorted",
  homeKind: "box",
  homeName: "Unsorted",
  upForTrade: false,
  quantity: 2,
  acquiredAt: "2026-10-01",
  notes: "",
};

/** `prices`: the caller's common prices by variant; undefined = still loading. */
function renderHit(prices: Record<string, number> | undefined) {
  const data = {
    useContainers: () => SHELF,
    useDemoExtension: () => undefined,
    useDefaultCondition: () => "Excellent",
    useCopiesOf: () => [BOXED],
    useCommonPrices: (ids: string[] | null) => (ids === null ? undefined : prices),
  } as unknown as CollectionData;
  const value = {
    kind: "convex",
    capabilities: REAL_CAPABILITIES,
    data,
    actions: { setBoxQuantity: vi.fn(), updateCopy: vi.fn(), removeCopy: vi.fn() } as unknown as CollectionActions,
  } as CollectionStoreValue;
  const pageApi = { openCard: vi.fn(), goToChecklists: vi.fn(), openSuggestion: vi.fn(), notify: vi.fn(), inform: vi.fn(), undoLast: vi.fn(), run: vi.fn() } as PageApi;
  return render(
    <Theme>
      <MemoryRouter initialEntries={["/inventory?q=elly"]}>
        <CollectionStoreContext.Provider value={value}>
          <CollectionModeProvider mode="app" surface="inventory">
            <PageApiContext.Provider value={pageApi}>
              <QuickEntryProvider>
                <ul data-qty-list="">
                  <InventorySearchHitRow card={CARD} actions={{ open: vi.fn() }} showSet />
                </ul>
              </QuickEntryProvider>
            </PageApiContext.Provider>
          </CollectionModeProvider>
        </CollectionStoreContext.Provider>
      </MemoryRouter>
    </Theme>,
  );
}

const plus = () => screen.getByRole("button", { name: /^(Add one|Open details to add one) / }) as HTMLButtonElement;

afterEach(cleanup);

describe("InventorySearchHitRow holds a raise by its own checklist's common price (NEO-844)", () => {
  it("with no common price for the card's variant the + is off and says to set one on its checklist", () => {
    renderHit({});
    expect(plus().disabled).toBe(true);
    expect(plus().title).toBe(HIT_NO_PRICE_MESSAGE);
    expect(document.getElementById(plus().getAttribute("aria-describedby")!)?.textContent).toBe(HIT_NO_PRICE_MESSAGE);
  });

  it("another variant's price is no stand-in", () => {
    renderHit({ other: 0.25 });
    expect(plus().disabled).toBe(true);
    expect(plus().title).toBe(HIT_NO_PRICE_MESSAGE);
  });

  it("while the price loads the + is off and says to try again in a moment", () => {
    renderHit(undefined);
    expect(plus().disabled).toBe(true);
    expect(plus().title).toBe(PRICE_LOADING_MESSAGE);
  });

  it("with a common price the + works", () => {
    renderHit({ [VARIANT.id]: 0.25 });
    expect(plus().disabled).toBe(false);
  });
});
