/**
 * NEO-982 — the card panel says a stuck listing above "Your copies", from the
 * listing extension; the demo's store has none.
 */
import { useContext, type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cardsInSet, sets } from "../prototypes/_shared/data";
import CardDetail from "./CardDetail";
import { DemoCollectionProvider, demoCard } from "./data/demoStore";
import { CollectionStoreContext } from "./data/store";
import type { StuckListing } from "./data/types";
import { stubListing } from "./inventory/listing/stubListing";
import { PageApiContext, type PageApi } from "./pageApi";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));

const card = demoCard(cardsInSet(sets[0].id)[0].id)!;

const api: PageApi = {
  openCard: () => {},
  goToChecklists: () => {},
  openSuggestion: () => {},
  notify: () => {},
  inform: () => {},
  undoLast: () => {},
  run: async (write) => write(),
};

const asked: (string | null)[] = [];

function WithStuck({ items, children }: { items: StuckListing[]; children: ReactNode }) {
  const store = useContext(CollectionStoreContext)!;
  return (
    <CollectionStoreContext.Provider
      value={{
        ...store,
        capabilities: { ...store.capabilities, marketplaceListing: true },
        listing: stubListing({
          useStuckListings: (cardId) => {
            asked.push(cardId);
            return cardId ? items : undefined;
          },
          markStuckListingFixed: async () => ({ ok: true }),
        }),
      }}
    >
      {children}
    </CollectionStoreContext.Provider>
  );
}

function show(wrap: (node: ReactNode) => ReactNode) {
  render(
    <Theme>
      <MemoryRouter>
        <DemoCollectionProvider storageKey="nb-test-card-stuck">
          <PageApiContext.Provider value={api}>{wrap(<CardDetail card={card} onCancelAdd={() => {}} />)}</PageApiContext.Provider>
        </DemoCollectionProvider>
      </MemoryRouter>
    </Theme>,
  );
}

afterEach(() => {
  cleanup();
  asked.length = 0;
  window.sessionStorage.clear();
});

describe("CardDetail, a stuck listing", () => {
  it("reads this card's and says it above Your copies", () => {
    const item: StuckListing = {
      platform: "myslabs",
      linkId: "link-1",
      kind: "up",
      cardId: card.id,
      title: "A listed title",
      url: "https://myslabs.com",
      urlIsListing: false,
    };
    show((node) => <WithStuck items={[item]}>{node}</WithStuck>);
    expect(asked).toContain(card.id);
    const button = screen.getByRole("button", { name: "I took it down on MySlabs" });
    const copies = screen.getByRole("region", { name: /^Your copies of/ });
    expect(button.compareDocumentPosition(copies) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says nothing in a store with no listing (the demo)", () => {
    show((node) => node);
    expect(screen.queryByText(/Still up on/)).toBeNull();
    expect(screen.queryByRole("button", { name: /I took it down|It's at/ })).toBeNull();
  });
});
